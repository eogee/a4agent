"""模型预处理：GGUF → 引擎私有制品 → 运行配置（仅本地文件，不下载）。

工具来源：
- `qwen4_split_gguf.py` / `iq_pack.py` / `mtp_qwen4_rt.py` 使用已安装 Strata Control
  自带 `tools/`（版本随组件仓库锁步）；
- `make_profile.py` 为内置副本（Niko1221/Strata v0.2.28，MIT，见
  assets/Strata-LICENSE.txt），补上 Control 包未携带的专家画像生成。
单任务后台线程；取消/失败只清理本任务自建产物，绝不删除已有文件。
"""
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from ..database import get_data_dir
from . import runtime as runtime_mod

logger = logging.getLogger(__name__)

_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
TRUNK_NAME = "trunk40.gguf"
PACK_NAME = "pack-trunk40"
PROFILE_NAME = "expert-profile-40x256.bin"
MTP_DIR_NAME = "mtp-rt"
PROFILE_LAYERS = 40
PROFILE_EXPERTS = 256

MIN_FREE_BYTES = 30 * 1024 ** 3        # 输出约 25 GB，硬门槛 30 GB
TRUNK_MIN_BYTES = 10 * 1024 ** 3
PACK_DENSE_MIN_BYTES = 100 * 1024 ** 2
PROFILE_MIN_BYTES = 81920
MTP_FILE_MIN_BYTES = 50 * 1024 ** 2

_REQUIRED_TOOLS = ("qwen4_split_gguf.py", "iq_pack.py", "mtp_qwen4_rt.py")


class Cancelled(Exception):
    pass


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _free_bytes(path: Path) -> int:
    p = path
    while not p.exists() and p.parent != p:
        p = p.parent
    try:
        return shutil.disk_usage(p).free
    except OSError:
        return 0


def _last_detail(text: str) -> str:
    parts = [p.strip() for p in re.split(r"[\r\n]+", text) if p.strip()]
    return parts[-1][:200] if parts else ""


class PrepareJob:
    def __init__(self):
        self._lock = threading.Lock()
        self._thread = None
        self._cancel = threading.Event()
        self._proc = None
        self._created = []
        self._state = {
            "running": False, "done": False, "error": "",
            "stage": "", "stage_index": 0, "stages": [],
            "detail": "", "started_at": "", "finished_at": "",
            "run_config_path": "", "log_path": "",
        }

    def progress(self) -> dict:
        with self._lock:
            return dict(self._state)

    def running(self) -> bool:
        with self._lock:
            return self._state["running"]

    def _report(self, **fields) -> None:
        with self._lock:
            self._state.update(fields)

    def _detail(self, text: str) -> None:
        line = _last_detail(text)
        if line:
            with self._lock:
                self._state["detail"] = line

    def cancel(self) -> dict:
        self._cancel.set()
        proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                               capture_output=True, timeout=15,
                               creationflags=_CREATE_NO_WINDOW)
            except Exception:  # noqa: BLE001
                pass
        return self.progress()

    # ───────────────────────── 启动与校验 ─────────────────────────

    def start(self, params: dict) -> dict:
        with self._lock:
            if self._state["running"]:
                return {"ok": False, "error": "已有预处理任务在进行中"}
        checked = self._validate(params)
        if checked.get("error"):
            return {"ok": False, "error": checked["error"]}
        self._cancel.clear()
        self._created = []
        stages = ["生成主干视图", "打包私有包", "生成专家画像"]
        if checked.get("mtp") is not None:
            stages.append("转换 MTP 草稿")
        stages += ["生成运行配置", "完整性校验"]
        self._report(running=True, done=False, error="", stage="准备中…",
                     stage_index=0, stages=stages, detail="",
                     started_at=_now_iso(), finished_at="",
                     run_config_path="", log_path=checked["log_path"])
        self._thread = threading.Thread(
            target=self._run, args=(checked,), daemon=True,
            name="strata-prepare")
        self._thread.start()
        return {"ok": True}

    def _validate(self, params: dict) -> dict:
        rt = runtime_mod.runtime()
        control = rt.control_dir()
        engine = rt.engine_dir()
        if not control or not (control / "python" / "python.exe").is_file():
            return {"error": "Strata Control 未安装，请先检查更新/下载组件"}
        tools_dir = control / "tools"
        missing = [n for n in _REQUIRED_TOOLS
                   if not (tools_dir / n).is_file()]
        if missing:
            return {"error": "Control 缺少预处理工具：" + "、".join(missing)}
        source = Path(str(params.get("source_gguf") or "")).resolve()
        if not source.is_file():
            return {"error": f"源 GGUF 不存在：{source}"}
        out_raw = str(params.get("out_dir") or "").strip()
        if not out_raw:
            return {"error": "缺少输出目录"}
        out_dir = Path(out_raw).resolve()
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
        except OSError as e:
            return {"error": f"输出目录不可创建：{e}"}
        mtp_raw = str(params.get("mtp_gguf") or "").strip()
        mtp = Path(mtp_raw).resolve() if mtp_raw else None
        if mtp is not None and not mtp.is_file():
            return {"error": f"MTP GGUF 不存在：{mtp}"}
        mmproj_raw = str(params.get("mmproj") or "").strip()
        mmproj = Path(mmproj_raw).resolve() if mmproj_raw else None
        if mmproj is not None and not mmproj.is_file():
            return {"error": f"视觉投影器不存在：{mmproj}"}
        model = re.sub(r"[^A-Za-z0-9._-]", "-",
                       str(params.get("model_name")
                           or "qwen4-35b-a3b-q4km").strip())
        ctx_model = model or "qwen4-35b-a3b-q4km"
        cfg = out_dir / f"strata-{model}.json"
        targets = [out_dir / TRUNK_NAME, out_dir / PACK_NAME,
                   out_dir / PROFILE_NAME]
        if mtp is not None:
            targets.append(out_dir / MTP_DIR_NAME)
        targets.append(cfg)
        existing = [str(t) for t in targets if t.exists()]
        if existing:
            return {"error": "输出目录已存在同名产物，请换目录或先清理：\n"
                             + "\n".join(existing)}
        free = _free_bytes(out_dir)
        if free < MIN_FREE_BYTES:
            return {"error": f"磁盘剩余不足（{free / 1024 ** 3:.1f} GB < "
                             f"{MIN_FREE_BYTES / 1024 ** 3:.0f} GB），"
                             "请清理后再试"}
        log_path = Path(get_data_dir()) / "logs" / "strata-prepare.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        return {"control": control, "engine": engine, "source": source,
                "out_dir": out_dir, "mtp": mtp, "mmproj": mmproj,
                "model_name": ctx_model, "config_path": cfg,
                "log_path": str(log_path)}

    # ───────────────────────── 执行 ─────────────────────────

    def _run(self, ctx: dict) -> None:
        log = open(ctx["log_path"], "a", encoding="utf-8", errors="replace")
        error = ""
        stages = list(self.progress()["stages"])
        try:
            log.write(f"\n===== prepare {_now_iso()} source={ctx['source']} =====\n")
            trunk = ctx["out_dir"] / TRUNK_NAME
            self._created.append(trunk)
            self._enter(stages, 0)
            self._tool(ctx, ["qwen4_split_gguf.py", "--gguf",
                             str(ctx["source"]), "--out", str(trunk)], log)
            self._check_file(trunk, TRUNK_MIN_BYTES, "主干视图")
            pack = ctx["out_dir"] / PACK_NAME
            self._created.append(pack)
            self._enter(stages, 1)
            self._tool(ctx, ["iq_pack.py", "--gguf", str(trunk),
                             "--out", str(pack), "--compat-bf16"], log)
            self._check_pack(pack)
            profile = ctx["out_dir"] / PROFILE_NAME
            self._created.append(profile)
            self._enter(stages, 2)
            vendored = Path(__file__).parent / "assets" / "make_profile.py"
            self._tool(ctx, [str(vendored), "--no-base",
                             "--n-layer", str(PROFILE_LAYERS),
                             "--n-expert", str(PROFILE_EXPERTS),
                             "--out", str(profile)], log)
            self._check_file(profile, PROFILE_MIN_BYTES, "专家画像")
            idx = 3
            if ctx["mtp"] is not None:
                mtp_rt = ctx["out_dir"] / MTP_DIR_NAME
                self._created.append(mtp_rt)
                self._enter(stages, idx)
                self._tool(ctx, ["mtp_qwen4_rt.py", "--gguf",
                                 str(ctx["mtp"]), "--out", str(mtp_rt)], log)
                self._check_file(mtp_rt / "dense.bin",
                                 MTP_FILE_MIN_BYTES, "MTP dense.bin")
                self._check_file(mtp_rt / "experts.bin",
                                 MTP_FILE_MIN_BYTES, "MTP experts.bin")
                idx += 1
            self._enter(stages, idx)
            cfg = self._write_config(ctx)
            self._enter(stages, idx + 1)
            check = runtime_mod.validate_run_config(str(cfg))
            if not check["ok"]:
                raise RuntimeError(
                    "完整性校验失败：" + "；".join(check["missing"]))
            self._report(run_config_path=str(cfg), detail="预处理完成")
        except Cancelled:
            error = "已取消"
        except Exception as e:  # noqa: BLE001 - 统一回报并清理
            logger.warning("预处理失败：%s", e)
            error = str(e)
        finally:
            try:
                log.close()
            except OSError:
                pass
        if error:
            self._cleanup_created()
            self._report(running=False, done=False, error=error,
                         finished_at=_now_iso())
        else:
            self._report(running=False, done=True, error="",
                         finished_at=_now_iso())

    def _enter(self, stages: list, index: int) -> None:
        stage = stages[index] if index < len(stages) else stages[-1]
        self._report(stage=stage, stage_index=index)
        self._detail(stage)

    def _tool(self, ctx: dict, args: list, log) -> None:
        python = ctx["control"] / "python" / "python.exe"
        first = args[0]
        script = first if os.path.isabs(first) \
            else str(ctx["control"] / "tools" / first)
        argv = [str(python), script, *args[1:]]
        env = os.environ.copy()
        env["PYTHONPATH"] = str(ctx["control"])
        env["PYTHONUTF8"] = "1"
        log.write("$ " + " ".join(argv) + "\n")
        log.flush()
        proc = subprocess.Popen(
            argv, cwd=str(ctx["control"]), env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            creationflags=_CREATE_NO_WINDOW)
        self._proc = proc

        def pump():
            assert proc.stdout is not None
            while True:
                chunk = proc.stdout.read(4096)
                if not chunk:
                    return
                text = chunk.decode("utf-8", errors="replace")
                try:
                    log.write(text)
                    log.flush()
                except (OSError, ValueError):
                    return
                self._detail(text)

        reader = threading.Thread(target=pump, daemon=True)
        reader.start()
        try:
            while proc.poll() is None:
                if self._cancel.is_set():
                    self.cancel()
                    raise Cancelled()
                time.sleep(0.5)
        finally:
            try:
                proc.wait(timeout=10)
            except Exception:  # noqa: BLE001
                pass
            self._proc = None
            reader.join(timeout=5)
        if proc.returncode != 0:
            raise RuntimeError(
                f"{Path(script).name} 退出码 {proc.returncode}（详见日志）")

    @staticmethod
    def _check_file(path: Path, min_bytes: int, label: str) -> None:
        if not path.is_file():
            raise IOError(f"{label} 未生成：{path}")
        if path.stat().st_size < min_bytes:
            raise IOError(f"{label} 体积异常：{path.stat().st_size} 字节")

    @staticmethod
    def _check_pack(pack: Path) -> None:
        for name in ("index.txt", "dense.bin"):
            if not (pack / name).is_file():
                raise IOError(f"私有包缺少 {name}：{pack}")
        if (pack / "dense.bin").stat().st_size < PACK_DENSE_MIN_BYTES:
            raise IOError("私有包 dense.bin 体积异常")
        if not (pack / "tokenizer").is_dir():
            raise IOError("私有包缺少 tokenizer/ 目录")

    def _write_config(self, ctx: dict) -> Path:
        out_dir = ctx["out_dir"]
        trunk = out_dir / TRUNK_NAME
        pack = out_dir / PACK_NAME
        profile = out_dir / PROFILE_NAME
        engine_dir = ctx.get("engine")
        exe = str(engine_dir / "strata.exe") if engine_dir \
            else "strata.exe"
        args = ["--pack", str(pack), "--native", str(trunk),
                "--native-dense-gguf", str(trunk),
                "--ple-gguf", str(ctx["source"]),
                "--expert-profile", str(profile),
                "--expert-cache", "auto", "--prefill", "4096",
                "--max-context", "409600", "--kv", "int8",
                "--spec", "2", "--vram-reserve-mib", "512"]
        if ctx["mtp"] is not None:
            args += ["--mtp", str(out_dir / MTP_DIR_NAME)]
        doc = {
            "exe": exe, "args": args, "cwd": str(out_dir),
            "tokenizer": str(pack / "tokenizer"),
            "model_name": ctx["model_name"], "arch": "qwen4exp",
            "log": str(out_dir / "engine-official.log"),
            "gpu": 0, "layer_split": "auto", "parallel": 1,
            "env": {"STRATA_NO_ARENA_THP": "1"},
        }
        if ctx["mmproj"] is not None:
            vision_exe = str(engine_dir / "strata-vision.exe") \
                if engine_dir else "strata-vision.exe"
            doc["vision"] = {
                "exe": vision_exe, "mmproj": str(ctx["mmproj"]),
                "model": str(trunk), "gpu": True,
                "max_tokens": 300,
                "threads": max(4, os.cpu_count() or 8),
            }
        ctx["config_path"].write_text(
            json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        return ctx["config_path"]

    def _cleanup_created(self) -> None:
        for path in reversed(self._created):
            try:
                if path.is_dir():
                    shutil.rmtree(path, ignore_errors=True)
                elif path.exists():
                    path.unlink()
            except OSError as e:
                logger.warning("清理预处理产物失败：%s", e)
        self._created = []


_singleton: PrepareJob | None = None
_singleton_lock = threading.Lock()


def job() -> PrepareJob:
    global _singleton
    with _singleton_lock:
        if _singleton is None:
            _singleton = PrepareJob()
        return _singleton
