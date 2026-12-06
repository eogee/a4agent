"""Strata 运行时：官方 run_config → 受控有效配置 → 启动 control 自带的 serve 层。

进程模型（与实测一致）：
    control\\python\\python.exe -u -m serve.server --engine strata --config <有效配置> --port <port>
cwd 与 PYTHONPATH 都设为 control 根；停止时 taskkill /F /T 杀整棵进程树。
"""
import json
import logging
import os
import socket
import subprocess
import threading
import time
import urllib.request
from collections import deque
from pathlib import Path

from ..database import get_data_dir
from . import config, downloader, feed, store

logger = logging.getLogger(__name__)

LOG_CAPACITY = 800
READY_TIMEOUT = 180
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

_ARTIFACT_KEYS = (("--pack", "dir"), ("--native", "file"),
                  ("--native-dense-gguf", "file"), ("--ple-gguf", "file"),
                  ("--expert-profile", "file"), ("--mtp", "any"))


class _LogRing:
    def __init__(self, capacity: int = LOG_CAPACITY):
        self._lock = threading.Lock()
        self._lines: deque = deque(maxlen=capacity)
        self._next_id = 1

    def append(self, text: str) -> None:
        with self._lock:
            self._lines.append((self._next_id, text))
            self._next_id += 1

    def after(self, last_id: int = 0) -> list:
        with self._lock:
            return [{"id": i, "text": t} for i, t in self._lines if i > last_id]


def _health(host: str, port: int, timeout: float = 1.0) -> dict | None:
    try:
        url = f"http://{host}:{port}/health"
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _port_free(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.4):
            return False
    except OSError:
        return True


def _arg_value(args: list, flag: str) -> str:
    try:
        return str(args[args.index(flag) + 1])
    except (ValueError, IndexError):
        return ""


def validate_run_config(path: str) -> dict:
    """校验 run_config 引用的制品存在；返回 {ok, missing, model_name}。"""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        return {"ok": False, "missing": [f"run_config 无法读取：{e}"],
                "model_name": ""}
    args = [str(a) for a in data.get("args") or []]
    missing = []
    for flag, kind in _ARTIFACT_KEYS:
        value = _arg_value(args, flag)
        if not value:
            if flag != "--mtp":
                missing.append(f"{flag} 缺失")
            continue
        p = Path(value)
        if kind == "dir" and not p.is_dir():
            missing.append(f"{flag}={value}")
        elif kind == "file" and not p.is_file():
            missing.append(f"{flag}={value}")
        elif kind == "any" and not (p.is_dir() or p.is_file()):
            missing.append(f"{flag}={value}")
    vision = data.get("vision") or {}
    if isinstance(vision, dict) and vision.get("mmproj"):
        if not Path(str(vision["mmproj"])).is_file():
            missing.append(f"vision.mmproj={vision['mmproj']}")
    return {"ok": not missing, "missing": missing,
            "model_name": str(data.get("model_name") or "")}


def run_config_summary(path: str) -> dict:
    """运行配置关键参数摘要（只读展示；键与前端标签映射一致）。"""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    args = [str(a) for a in data.get("args") or []]
    summary = {}
    pairs = (("--max-context", "max_context"), ("--prefill", "prefill"),
             ("--kv", "kv"), ("--spec", "spec"),
             ("--vram-reserve-mib", "vram_reserve_mib"),
             ("--expert-cache", "expert_cache"))
    for flag, key in pairs:
        value = _arg_value(args, flag)
        if value:
            summary[key] = value
    summary["mtp"] = "--mtp" in args
    if data.get("parallel") is not None:
        summary["parallel"] = data.get("parallel")
    vision = data.get("vision")
    summary["vision"] = isinstance(vision, dict) and bool(vision)
    return summary


def build_effective_config(run_config_path: str, control_dir: Path,
                           engine_dir: Path, log_path: Path) -> Path:
    """生成受控有效配置：exe 指向当前引擎，vision.exe 指向引擎包自带版本（存在时），
    日志移入数据目录。原 run_config 不修改。"""
    data = json.loads(Path(run_config_path).read_text(encoding="utf-8-sig"))
    engine_exe = Path(engine_dir) / "strata.exe"
    if not engine_exe.is_file():
        raise IOError(f"引擎目录缺少 strata.exe：{engine_dir}")
    data["exe"] = str(engine_exe)
    vision = data.get("vision")
    if isinstance(vision, dict):
        bundled_vision = Path(engine_dir) / "strata-vision.exe"
        exe = str(vision.get("exe") or "")
        if bundled_vision.is_file() and (not exe or not Path(exe).is_file()):
            vision["exe"] = str(bundled_vision)
    data["log"] = str(log_path)
    out = Path(get_data_dir()) / "strata_run_effective.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    return out


class StrataRuntime:
    def __init__(self):
        self.cfg = config.load_config()
        self.logs = _LogRing()
        self.downloader = downloader.Downloader()
        self._lock = threading.Lock()
        self._state = "stopped"
        self._last_error = ""
        self._last_exit_code = None
        self._health = None
        self._proc = None
        self._out = None
        self._err = None
        self._ready_thread = None

    # ───────────────────────── 路径与版本 ─────────────────────────

    def component_root(self) -> Path:
        return self.cfg.effective_root()

    def store(self) -> store.ComponentStore:
        return store.ComponentStore(self.component_root())

    def control_dir(self) -> Path | None:
        if self.cfg.control_dir.strip():
            return Path(self.cfg.control_dir)
        return None

    def engine_dir(self) -> Path | None:
        if self.cfg.engine_dir.strip():
            return Path(self.cfg.engine_dir)
        return None

    def control_version(self) -> str:
        d = self.control_dir()
        return store.control_version(d) if d else ""

    def engine_version(self) -> str:
        d = self.engine_dir()
        return store.engine_version(d) if d else ""

    def component_ready(self) -> bool:
        c, e = self.control_dir(), self.engine_dir()
        return bool(c and e
                    and (c / "python" / "python.exe").is_file()
                    and (c / "serve" / "server.py").is_file()
                    and (e / "strata.exe").is_file())

    def _log_path(self) -> Path:
        d = Path(get_data_dir()) / "logs"
        d.mkdir(parents=True, exist_ok=True)
        return d / "strata-engine.log"

    @property
    def state(self) -> str:
        return self._state

    def is_busy(self) -> bool:
        return self.downloader.progress()["running"]

    # ───────────────────────── 服务控制 ─────────────────────────

    def _llama_busy(self) -> str:
        try:
            from ..llama.runtime import runtime as llama_runtime
            st = str(llama_runtime().status().get("state") or "")
            if st in ("starting", "running"):
                return st
        except Exception:
            pass
        return ""

    def _fail(self, message: str) -> None:
        self._state = "failed"
        self._last_error = message
        self.logs.append(f"[服务] {message}")

    def start(self) -> dict:
        if self.is_busy():
            return {"ok": False, "error": "组件下载/更新任务进行中，请等待完成"}
        with self._lock:
            if self._state in ("starting", "running"):
                return {"ok": False, "error": "服务已在运行"}
            if self._llama_busy():
                return {"ok": False,
                        "error": "llama.cpp 服务正在运行，请先停止后再启动 Strata"}
            if not self.component_ready():
                self._fail("Strata 组件未就绪（Control 或引擎缺失），请先检查更新/下载组件")
                return {"ok": False, "error": self._last_error}
            if not _port_free(self.cfg.host, int(self.cfg.port)):
                self._fail(f"端口 {self.cfg.port} 已被占用")
                return {"ok": False, "error": self._last_error}
            run_cfg = self.cfg.run_config_path.strip()
            check = validate_run_config(run_cfg)
            if not check["ok"]:
                self._fail("模型制品缺失：" + "；".join(check["missing"]))
                return {"ok": False, "error": self._last_error}
            try:
                effective = build_effective_config(
                    run_cfg, self.control_dir(), self.engine_dir(),
                    self._log_path())
            except Exception as e:  # noqa: BLE001 - 配置生成失败一律可读报错
                self._fail(f"生成有效配置失败：{e}")
                return {"ok": False, "error": self._last_error}
            self._spawn(effective)
        return {"ok": True}

    def _spawn(self, effective: Path) -> None:
        control = self.control_dir()
        python = control / "python" / "python.exe"
        env = os.environ.copy()
        env["PYTHONPATH"] = str(control)
        try:
            run_cfg = json.loads(effective.read_text(encoding="utf-8"))
            for k, v in (run_cfg.get("env") or {}).items():
                env[str(k)] = str(v)
        except (OSError, ValueError):
            pass
        logdir = Path(get_data_dir()) / "logs"
        logdir.mkdir(parents=True, exist_ok=True)
        self._out = open(logdir / "strata-serve.out.log", "ab")
        self._err = open(logdir / "strata-serve.err.log", "ab")
        cmd = [str(python), "-u", "-m", "serve.server", "--engine", "strata",
               "--config", str(effective), "--port", str(self.cfg.port)]
        self._state = "starting"
        self._last_error = ""
        self._last_exit_code = None
        self._health = None
        self.logs.append("[服务] 启动: " + " ".join(cmd))
        self._proc = subprocess.Popen(
            cmd, cwd=str(control), env=env, stdout=self._out,
            stderr=self._err, creationflags=_CREATE_NO_WINDOW)
        self._ready_thread = threading.Thread(
            target=self._wait_ready, args=(self._proc,),
            daemon=True, name="strata-ready")
        self._ready_thread.start()

    def _wait_ready(self, proc) -> None:
        deadline = time.monotonic() + READY_TIMEOUT
        while time.monotonic() < deadline:
            code = proc.poll()
            if code is not None:
                self._last_exit_code = code
                if self._state == "starting":
                    self._fail(f"serve 进程提前退出（退出码 {code}），详见日志")
                return
            h = _health(self.cfg.host, int(self.cfg.port))
            if h and h.get("loaded"):
                self._health = h
                self._state = "running"
                self.logs.append("[服务] 已就绪（/health loaded=true）")
                return
            time.sleep(1)
        self._fail("启动超时：180 秒内未就绪")
        self._kill_tree()

    def _kill_tree(self) -> None:
        proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    capture_output=True, timeout=15,
                    creationflags=_CREATE_NO_WINDOW)
            except Exception as e:  # noqa: BLE001
                logger.warning("taskkill 失败：%s", e)
            try:
                proc.wait(timeout=10)
            except Exception:  # noqa: BLE001
                try:
                    proc.kill()
                except Exception:  # noqa: BLE001
                    pass
        self._last_exit_code = proc.poll() if proc is not None else None
        self._proc = None
        for fh in (self._out, self._err):
            try:
                if fh:
                    fh.close()
            except Exception:  # noqa: BLE001
                pass
        self._out = self._err = None

    def stop(self) -> dict:
        self._kill_tree()
        self._state = "stopped"
        self._health = None
        self.logs.append("[服务] 已停止")
        return {"ok": True}

    def status(self) -> dict:
        proc = self._proc
        if self._state in ("starting", "running") and proc is not None:
            code = proc.poll()
            if code is not None:
                self._last_exit_code = code
                self._fail(f"serve 进程已退出（退出码 {code}）")
            elif self._state == "running":
                h = _health(self.cfg.host, int(self.cfg.port), timeout=0.8)
                if h is not None:
                    self._health = h
        if self.cfg.run_config_path:
            check = validate_run_config(self.cfg.run_config_path)
        else:
            check = {"ok": False, "missing": ["未设置 run_config"], "model_name": ""}
        latest = self.cfg.update.latest or {}
        update_available = False
        try:
            if latest.get("control") and feed.newer(
                    latest["control"].get("version"), self.control_version()):
                update_available = True
            if latest.get("engine") and feed.newer(
                    latest["engine"].get("version"), self.engine_version()):
                update_available = True
        except Exception:  # noqa: BLE001
            pass
        return {
            "state": self._state,
            "engine_present": self.component_ready(),
            "control_version": self.control_version(),
            "engine_version": self.engine_version(),
            "port": self.cfg.port,
            "host": self.cfg.host,
            "run_config_path": self.cfg.run_config_path,
            "run_config_summary": run_config_summary(self.cfg.run_config_path)
            if self.cfg.run_config_path else None,
            "model_name": check.get("model_name") or "",
            "health": self._health,
            "last_exit_code": self._last_exit_code,
            "last_error": self._last_error,
            "downloading": self.is_busy(),
            "download_progress": self.downloader.progress(),
            "update_available": update_available,
            "conflict": self.conflict(),
        }

    def conflict(self) -> dict:
        owner = ""
        port_free = True
        try:
            port_free = _port_free(self.cfg.host, int(self.cfg.port))
        except Exception:  # noqa: BLE001
            pass
        if not port_free:
            owner = "strata" if self._state in ("starting", "running") else "other"
        return {"llama_running": bool(self._llama_busy()),
                "port_free": port_free, "owner": owner}

    # ───────────────────────── 设置 / 日志 / 模型 ─────────────────────────

    def logs_after(self, last_id: int) -> list:
        return self.logs.after(last_id)

    def settings_payload(self) -> dict:
        return {
            "port": self.cfg.port,
            "host": self.cfg.host,
            "run_config_path": self.cfg.run_config_path,
            "run_config_summary": run_config_summary(self.cfg.run_config_path)
            if self.cfg.run_config_path else None,
            "component_root": self.cfg.component_root,
            "update": {
                "feed_url": self.cfg.update.feed_url,
                "last_check_at": self.cfg.update.last_check_at,
                "latest": self.cfg.update.latest,
            },
            "run": {"auto_restart_on_crash": self.cfg.run.auto_restart_on_crash},
        }

    def save_settings(self, data: dict) -> dict:
        if self._state in ("starting", "running"):
            if data.get("port") not in (None, self.cfg.port) \
                    or data.get("host") not in (None, self.cfg.host):
                return {"ok": False, "error": "服务运行中不能修改监听地址/端口"}
        if data.get("port") is not None:
            try:
                port = int(data["port"])
            except (TypeError, ValueError):
                return {"ok": False, "error": "端口必须是整数"}
            if not 1024 <= port <= 65535:
                return {"ok": False, "error": "端口需在 1024–65535 之间"}
            self.cfg.port = port
        if data.get("host") is not None:
            if data["host"] not in ("127.0.0.1", "0.0.0.0"):
                return {"ok": False, "error": "host 仅支持 127.0.0.1 / 0.0.0.0"}
            self.cfg.host = data["host"]
        if data.get("run_config_path") is not None:
            self.cfg.run_config_path = str(data["run_config_path"])
        if data.get("component_root") is not None:
            self.cfg.component_root = str(data["component_root"])
        run = data.get("run") or {}
        if "auto_restart_on_crash" in run:
            self.cfg.run.auto_restart_on_crash = bool(run["auto_restart_on_crash"])
        config.save_config(self.cfg)
        return {"ok": True}

    def adopt_model(self, path: str) -> dict:
        check = validate_run_config(path)
        if not check["ok"]:
            return {"ok": False, "error": "模型制品缺失",
                    "missing": check["missing"]}
        self.cfg.run_config_path = str(Path(path).resolve())
        config.save_config(self.cfg)
        return {"ok": True, "model_name": check["model_name"], "missing": []}

    def components_payload(self) -> dict:
        st = self.store()
        return {
            "control": {
                "active": self.control_dir().name if self.control_dir() else "",
                "installed": st.list_controls(),
            },
            "engine": {
                "active": self.engine_dir().name if self.engine_dir() else "",
                "installed": st.list_engines(),
            },
        }

    def shutdown(self) -> None:
        try:
            self.stop()
        except Exception as e:  # noqa: BLE001
            logger.warning("strata 停止失败：%s", e)


_instance: StrataRuntime | None = None
_instance_lock = threading.Lock()


def runtime() -> StrataRuntime:
    global _instance
    with _instance_lock:
        if _instance is None:
            _instance = StrataRuntime()
        return _instance


def shutdown() -> None:
    global _instance
    with _instance_lock:
        if _instance is not None:
            _instance.shutdown()

