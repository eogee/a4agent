"""本机被控端（跨网远控 host）：随 a4agent 安装分发的 airhand-host.exe 生命周期。

与 remote.py 的 SidecarManager 同构：只按 PID 结束、日志走内存环、数据目录在
用户配置目录；区别是 host 是一个带托盘的 GUI 进程（Tauri），没有 stdout 握手，
就绪与否以 <data-dir>/codes.json 出现为准（由实验副本补丁在码/中继变化时写入）。

进程启动环境（实验副本补丁约定）：
- AIRHAND_PORTABLE=1      跳过上游 release 构建的「未安装不许运行」判据；
- AIRHAND_DATA_DIR=<dir>  config.toml 与 codes.json 落在这个目录（不写安装目录）；
- AIRHAND_SERVER / AIRHAND_SERVER_FP  运行时覆盖中转地址/指纹（来自 remote_config）；
- 码文件固定为 <data-dir>/codes.json（实验副本 codes.rs 的约定，无独立环境变量）。
"""
import ctypes
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path

from . import remote_config

logger = logging.getLogger(__name__)

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
QUIT_EVENT_NAME = "Local\\Airhand.Quit"
# 被控端自身日志里可能带控制码（例如 code=123456）：入库与界面一律脱敏
CODE_IN_LOG = re.compile(r"code=\d{6}")

CONFIG_TEMPLATE = """# 由 a4agent 生成的跨网被控端配置（Airhand host）。
# 中转地址与证书指纹由 a4agent 启动时注入，不写入本文件；
# 其余项按 a4agent 的产品口径固定。手动改动会被保留，但重装/升级不改写本文件。
autostart = false
privacy_mode = false
lock_on_end = false
check_updates = false
"""


class HostError(Exception):
    """host 不可用/操作失败；code 供接口层原样返回。"""

    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


HOST_IMAGE_NAMES = ("airhand-host.exe", "airhand.exe")


def _pid_alive(pid: int) -> bool:
    """PID 存活且镜像名是 Airhand（防 PID 复用误杀无关进程）。"""
    if os.name != "nt":
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    kernel32 = ctypes.windll.kernel32
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    STILL_ACTIVE = 259
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return False
    try:
        code = ctypes.c_ulong(0)
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return False
        if code.value != STILL_ACTIVE:
            return False
        buf = ctypes.create_unicode_buffer(1024)
        size = ctypes.c_ulong(len(buf))
        if not kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return False
        return Path(buf.value).name.lower() in HOST_IMAGE_NAMES
    finally:
        kernel32.CloseHandle(handle)


def _signal_quit_event() -> bool:
    """让本会话里的 Airhand 托盘进程退出（上游 watch_quit 的命名事件，自动复位）。"""
    if os.name != "nt":
        return False
    try:
        kernel32 = ctypes.windll.kernel32
        EVENT_MODIFY_STATE = 0x0002
        handle = kernel32.OpenEventW(EVENT_MODIFY_STATE, False, QUIT_EVENT_NAME)
        if not handle:
            return False
        try:
            return bool(kernel32.SetEvent(handle))
        finally:
            kernel32.CloseHandle(handle)
    except OSError:
        return False


def _kill_tree(pid: int, timeout: float = 5.0) -> None:
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                creationflags=CREATE_NO_WINDOW, timeout=timeout,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.TimeoutExpired):
            pass
    else:
        try:
            os.kill(pid, 9)
        except OSError:
            pass


class HostManager:
    """启动/停止/观察 airhand-host.exe；pid 文件供后端重启后识别遗留实例。"""

    READY_TIMEOUT = 15.0
    LOG_LIMIT = 200

    def __init__(self, data_dir: Path | None = None):
        if data_dir is None:
            from ..database import get_data_dir

            data_dir = get_data_dir() / "airhand_host"
        self.data_dir = data_dir
        self._lock = threading.Lock()
        self._proc = None
        self._log = deque(maxlen=self.LOG_LIMIT)
        self._started_at = 0.0
        self._last_error = None
        self._pumps = []
        # 当前运行形态：headless（托管默认，无托盘）/ tray（回退或旧行为）
        self._mode = None
        # 测试钩子：不起真实进程
        self.spawn_impl = None
        # 测试钩子：替换 PID 存活判断（默认真实探测）
        self.pid_alive_impl = None
        # 测试钩子：替换 icacls 执行（默认 subprocess.run）
        self.icacls_impl = None
        # 最近一次已收紧 ACL 的码文件版本（updatedAt），避免重复执行 icacls
        self._codes_acl_stamp = None

    # ---------- 可执行文件与数据目录 ----------

    def binary(self) -> Path:
        candidates = self._binary_candidates()
        for path in candidates:
            if path.is_file():
                return path
        raise HostError(
            "HOST_UNAVAILABLE",
            "未找到 airhand-host.exe（找过："
            + "、".join(str(c) for c in candidates)
            + "；可用 A4AGENT_HOST_BIN 指定）", 503)

    def _binary_candidates(self) -> list[Path]:
        candidates = []
        env = os.environ.get("A4AGENT_HOST_BIN")
        if env:
            candidates.append(Path(env))
        if getattr(sys, "frozen", False):
            base = Path(getattr(sys, "_MEIPASS", ""))
            candidates.append(base / "airhand_host" / "airhand-host.exe")
            candidates.append(Path(sys.executable).parent / "airhand_host" / "airhand-host.exe")
        repo = Path(__file__).resolve().parents[3]
        candidates.append(repo / "build" / "airhand_host" / "airhand-host.exe")
        return candidates

    def codes_path(self) -> Path:
        return self.data_dir / "codes.json"

    def pid_path(self) -> Path:
        return self.data_dir / "host.pid"

    def log_path(self) -> Path:
        return self.data_dir / "host.log"

    def _ensure_data_dir(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        config = self.data_dir / "config.toml"
        if not config.exists():
            config.write_text(CONFIG_TEMPLATE, encoding="utf-8")

    # ---------- 生命周期 ----------

    def _alive_proc(self):
        proc = self._proc
        if proc is not None and proc.poll() is None:
            return proc
        return None

    def _orphan_pid(self) -> int | None:
        try:
            pid = int(self.pid_path().read_text(encoding="utf-8").strip())
        except (OSError, ValueError):
            return None
        alive = self.pid_alive_impl or _pid_alive
        if alive(pid):
            return pid
        return None

    def running_pid(self) -> int | None:
        proc = self._alive_proc()
        if proc is not None:
            return proc.pid
        return self._orphan_pid()

    def start(self) -> dict:
        cfg = remote_config.get_config().load()
        relay = cfg["relay"]
        if not relay:
            raise HostError(
                "RELAY_NOT_CONFIGURED",
                "尚未配置 Airhand 中转服务器，被控端无法上线", 409)
        with self._lock:
            proc = self._alive_proc()
            if proc is not None:
                return self.status()
            orphan = self._orphan_pid()
            if orphan is not None:
                return self.status()
            self._spawn_locked(relay, cfg["relayPin"])
        return self.status()

    def _spawn_locked(self, relay: str, pin: str, headless: bool = True) -> None:
        self._ensure_data_dir()
        self._codes_acl_stamp = None
        # 清掉上一次运行留下的码文件：否则「就绪」判定会被旧文件立即满足，
        # 界面会显示上次的控制码，而上线与否无从判断
        try:
            self.codes_path().unlink()
        except OSError:
            pass
        env = dict(os.environ)
        env["AIRHAND_PORTABLE"] = "1"
        env["AIRHAND_DATA_DIR"] = str(self.data_dir)
        env["AIRHAND_SERVER"] = relay
        env["AIRHAND_SERVER_FP"] = pin or ""
        # 托管默认 headless（无托盘、无窗口）；早退且未产出码文件时回退托盘一次（见下）
        if headless:
            env["AIRHAND_HEADLESS"] = "1"
        else:
            env.pop("AIRHAND_HEADLESS", None)
        self._mode = "headless" if headless else "tray"
        # a4agent 管理的 node 配置存在时转给 host 的设备适配层（第三阶段实测：
        # 托管 node 需显式指向 a4agent 的 node.json，否则设备业务报 ADAPTER_ERROR）
        try:
            from ..database import get_data_dir

            node_cfg = get_data_dir() / "node" / "node.json"
            if node_cfg.is_file():
                env["A4AGENT_NODE_CONFIG"] = str(node_cfg)
        except Exception:  # noqa: BLE001 - 找不到配置不影响视频/输入
            pass
        self._log.clear()
        self._last_error = None
        try:
            if self.spawn_impl is not None:
                proc = self.spawn_impl([], env)
            else:
                binary = self.binary()
                proc = subprocess.Popen(
                    [str(binary)], env=env, cwd=str(self.data_dir),
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, bufsize=0,
                    creationflags=CREATE_NO_WINDOW)
        except OSError as e:
            raise HostError("HOST_UNAVAILABLE", f"被控端启动失败（{e}）", 503) from e
        self._proc = proc
        self._started_at = time.time()
        try:
            self.pid_path().write_text(str(proc.pid), encoding="utf-8")
        except OSError:
            pass
        self._pumps = [
            threading.Thread(target=self._pump, args=(proc.stdout,), daemon=True,
                             name="a4agent-host-out"),
            threading.Thread(target=self._pump, args=(proc.stderr,), daemon=True,
                             name="a4agent-host-err"),
        ]
        for pump in self._pumps:
            pump.start()
        deadline = time.time() + self.READY_TIMEOUT
        while time.time() < deadline:
            if proc.poll() is not None:
                break
            if self.codes_path().is_file():
                # 码文件出现即收紧 ACL：去掉继承，只留当前用户与 SYSTEM 读写
                self._apply_codes_acl()
                return
            time.sleep(0.2)
        if proc.poll() is not None:
            self._proc = None
            tail = "；".join(list(self._log)[-3:])
            if headless:
                # headless 早退且没有码文件：回退托盘形态一次（逃生通道，记日志供界面查看）
                self._spawn_locked(relay, pin, headless=False)
                self._log.append("headless 形态未能就绪，已回退托盘形态重试")
                return
            self._last_error = {
                "code": "HOST_UNAVAILABLE",
                "message": "被控端进程启动后立即退出"
                + (f"（{tail}）" if tail else "（可能与本机已运行的 Airhand 单实例冲突）"),
            }
            raise HostError(self._last_error["code"], self._last_error["message"], 503)
        # 进程活着但码文件还没出现：继续等状态接口轮询即可，不算失败

    def _apply_codes_acl(self) -> None:
        """codes.json 收紧 ACL：去掉继承，只留当前用户与 SYSTEM 的读写。

        失败不阻塞启动（码仍可生成与读取），但记一条不含码的警告。命令一律 argv 列表，
        不经过 shell，用户名取自环境变量，避免注入。
        """
        if os.name != "nt":
            return
        user = os.environ.get("USERNAME", "")
        if not user:
            return
        argv = [
            "icacls", str(self.codes_path()),
            "/inheritance:r",
            # D（删除）不能省：host 换码/换中继时用「临时文件+rename」原子重写 codes.json，
            # Windows 的 rename 覆盖已存在目标需要目标的 DELETE 权限
            "/grant:r", f"{user}:(R,W,D)",
            "/grant:r", "SYSTEM:(R,W,D)",
        ]
        runner = self.icacls_impl or subprocess.run
        try:
            result = runner(
                argv, capture_output=True, text=True, timeout=10,
                creationflags=CREATE_NO_WINDOW)
            ok = getattr(result, "returncode", 1) == 0
        except (OSError, subprocess.TimeoutExpired):
            ok = False
        if not ok:
            logger.warning("codes.json 收紧访问控制失败（不影响码生成与读取）")

    def _pump(self, stream) -> None:
        try:
            while True:
                line = stream.readline()
                if not line:
                    break
                # 写内存环与日志文件前统一脱敏控制码（code=123456 → code=***）
                text = CODE_IN_LOG.sub("code=***", line.decode("utf-8", "replace").strip())
                self._log.append(text)
                self._append_log_file(text)
        except (OSError, ValueError):
            pass

    def _append_log_file(self, text: str) -> None:
        try:
            path = self.log_path()
            if path.exists() and path.stat().st_size > 256 * 1024:
                path.write_text("", encoding="utf-8")
            with path.open("a", encoding="utf-8") as f:
                f.write(text + "\n")
        except OSError:
            pass

    def stop(self, grace: float = 3.0, kill_timeout: float = 5.0) -> dict:
        with self._lock:
            proc = self._proc
            self._proc = None
            target_pid = proc.pid if proc is not None else self._orphan_pid()
            if target_pid is None:
                self._clear_pid_file()
                return {"stopped": False}
            _signal_quit_event()
            deadline = time.time() + grace
            while time.time() < deadline:
                if not (self.pid_alive_impl or _pid_alive)(target_pid):
                    break
                time.sleep(0.1)
            if (self.pid_alive_impl or _pid_alive)(target_pid):
                _kill_tree(target_pid, timeout=kill_timeout)
                deadline = time.time() + 2.0
                while time.time() < deadline:
                    if not (self.pid_alive_impl or _pid_alive)(target_pid):
                        break
                    time.sleep(0.1)
            self._clear_pid_file()
            return {"stopped": True, "pid": target_pid}

    def _clear_pid_file(self) -> None:
        try:
            self.pid_path().unlink()
        except OSError:
            pass

    # ---------- 状态 ----------

    def codes(self) -> dict:
        try:
            doc = json.loads(self.codes_path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(doc, dict):
            return {}
        # host 换码/换中继时原子重写文件，新文件的继承 ACL 会回填：观察到版本变化就再收紧一次
        stamp = doc.get("updatedAt")
        if stamp != self._codes_acl_stamp:
            self._codes_acl_stamp = stamp
            self._apply_codes_acl()
        return doc

    def status(self) -> dict:
        cfg = remote_config.get_config().load()
        codes = self.codes()
        pid = self.running_pid()
        relay_state = str(codes.get("relay") or "")
        if not cfg["relay"]:
            state = "unconfigured"
        elif pid is None:
            state = "error" if self._last_error else "stopped"
        elif relay_state == "connected":
            state = "running"
        else:
            state = "starting"
        proc = self._alive_proc()
        out = {
            "state": state,
            "pid": pid,
            "relay": cfg["relay"],
            "configured": bool(cfg["relay"]),
            "adopted": proc is None and pid is not None,
            "mode": self._mode,
            "uptimeSeconds": round(time.time() - self._started_at, 1) if proc is not None else 0,
            "codes": {
                "controlCode": codes.get("controlCode"),
                "pairingCode": codes.get("pairingCode"),
                "pairingLocked": bool(codes.get("pairingLocked")),
                "relay": relay_state or None,
                "updatedAt": codes.get("updatedAt"),
            },
            "lastError": self._last_error,
            "logTail": list(self._log)[-10:],
        }
        return out

    def log_tail(self, limit: int = 20) -> list:
        return list(self._log)[-limit:]


manager = None
_lock = threading.Lock()


def get_manager() -> HostManager:
    global manager
    with _lock:
        if manager is None:
            manager = HostManager()
        return manager


def stop_for_exit() -> None:
    """应用退出时调用：有界回收本机被控端（无实例时零成本）。"""
    m = manager
    if m is None:
        return
    try:
        m.stop(grace=0.8, kill_timeout=2.0)
    except Exception:  # noqa: BLE001 - 退出收尾失败不阻塞退出
        logger.exception("被控端退出回收失败")
