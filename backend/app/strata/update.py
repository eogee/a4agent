"""组件更新：check（签名 feed 选包）/ apply（下载→校验→试启动门→切换）/ rollback。

与 runtime 解耦（鸭子类型）：Updater(rt) 只调用 rt.state/stop/cfg/store 等既有能力。
试启动门：候选栈在空闲端口完整拉起、/health loaded、一次短 chat 通过后才切换。
"""
import json
import logging
import socket
import subprocess
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from ..database import get_data_dir
from . import config, downloader, feed, store, runtime as runtime_mod

logger = logging.getLogger(__name__)
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
CHECK_TTL_SECONDS = 24 * 3600
TRIAL_TIMEOUT = 180


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _fresh(last_iso: str) -> bool:
    try:
        then = datetime.strptime(last_iso, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - then).total_seconds() < CHECK_TTL_SECONDS
    except (ValueError, TypeError):
        return False


class Updater:
    def __init__(self, rt):
        self.rt = rt
        self.dler = downloader.Downloader()
        self._lock = threading.Lock()
        self._thread = None
        self._state = {
            "running": False, "stage": "", "received_bytes": 0,
            "total_bytes": 0, "error": "", "done": False, "kind": "",
        }

    # ───────────────────────── 进度 ─────────────────────────

    def progress(self) -> dict:
        with self._lock:
            state = dict(self._state)
        state["download"] = self.dler.progress()
        return state

    def _report(self, stage: str) -> None:
        with self._lock:
            self._state["stage"] = stage

    def _finish(self, error: str = "", done: bool = False) -> None:
        with self._lock:
            self._state["running"] = False
            self._state["error"] = error
            self._state["done"] = done or (not error)
            if error:
                self._state["stage"] = "失败：" + error

    def _run(self, fn) -> None:
        try:
            fn()
            self._finish(done=True)
        except Exception as e:  # noqa: BLE001 - 更新失败统一回报
            logger.warning("strata 更新失败：%s", e)
            try:
                self.rt.stop()
            except Exception:  # noqa: BLE001
                pass
            self._finish(error=str(e))

    def _busy(self) -> bool:
        with self._lock:
            return self._state["running"]

    def _begin(self, kind: str) -> dict | None:
        with self._lock:
            if self._state["running"]:
                return {"ok": False, "error": "已有更新任务在进行中"}
            self._state = {
                "running": True, "stage": "准备中…", "received_bytes": 0,
                "total_bytes": 0, "error": "", "done": False, "kind": kind,
            }
        return None

    # ───────────────────────── check ─────────────────────────

    def check(self, force: bool = False) -> dict:
        cfg = self.rt.cfg
        current = {"control": self.rt.control_version(),
                   "engine": self.rt.engine_version()}
        base = {"checked_at": cfg.update.last_check_at,
                "current": current, "latest": cfg.update.latest,
                "update_available": False, "can_update": False,
                "block_reason": "", "error": ""}
        if not force and cfg.update.latest and _fresh(cfg.update.last_check_at):
            latest = cfg.update.latest
            available = self._available(current, latest)
            return {**base, "latest": latest,
                    "update_available": available,
                    "can_update": available, "from_cache": True}
        try:
            data = feed.load(cfg.update.feed_url,
                             last_sequence=cfg.update.last_sequence or 0,
                             proxy=str(cfg.update.proxy or ""))
        except feed.FeedError as e:
            return {**base, "error": str(e),
                    "block_reason": "更新源不可用，请稍后重试"}
        except OSError as e:
            return {**base, "error": str(e),
                    "block_reason": "更新源不可用，请稍后重试"}
        control = feed.pick_control(data)
        engine = feed.pick_engine(data, feed.nvidia_driver_major())
        if control is None or engine is None:
            return {**base, "error": "签名更新源中没有可用的 windows/cuda 组件",
                    "block_reason": "更新源缺少可用组件"}
        latest = {"control": control, "engine": engine,
                  "sequence": data.get("sequence")}
        cfg.update.latest = latest
        cfg.update.last_check_at = _now_iso()
        cfg.update.last_sequence = int(data.get("sequence") or 0)
        config.save_config(cfg)
        available = self._available(current, latest)
        return {**base, "checked_at": cfg.update.last_check_at,
                "latest": latest, "update_available": available,
                "can_update": available}

    @staticmethod
    def _available(current: dict, latest: dict) -> bool:
        try:
            lc = str((latest.get("control") or {}).get("version") or "")
            le = str((latest.get("engine") or {}).get("version") or "")
            cc = str(current.get("control") or "")
            ce = str(current.get("engine") or "")
            control_new = bool(lc) and (not cc or feed.newer(lc, cc))
            engine_new = bool(le) and (not ce or feed.newer(le, ce))
            return control_new or engine_new
        except Exception:  # noqa: BLE001
            return False

    # ───────────────────────── apply / rollback ─────────────────────────

    def start_apply(self) -> dict:
        busy = self._begin("apply")
        if busy:
            return busy
        self._thread = threading.Thread(target=self._run, args=(self._apply,),
                                        daemon=True, name="strata-update")
        self._thread.start()
        return {"ok": True}

    def start_rollback(self) -> dict:
        busy = self._begin("rollback")
        if busy:
            return busy
        self._thread = threading.Thread(target=self._run, args=(self._rollback,),
                                        daemon=True, name="strata-update")
        self._thread.start()
        return {"ok": True}

    def _stop_service(self) -> None:
        if self.rt.state in ("starting", "running"):
            self._report("停止现有服务…")
            self.rt.stop()

    def _download_component(self, kind: str, entry: dict, dest: Path) -> None:
        name = entry.get("asset") or ""
        if not name:
            raise IOError(f"更新源未提供 {kind} 资产名")
        url = feed.asset_url(self.rt.cfg.update.feed_url, name)
        self._report(f"下载 {kind} {entry.get('version')}（{name}）")
        self.dler.download(url, dest, int(entry.get("size") or 0),
                           str(entry.get("sha256") or ""))

    def _install_component(self, archive: Path, final: Path, version: str,
                           version_reader, kind: str) -> Path:
        if final.is_dir() and version_reader(final):
            return final
        self._report(f"解压 {kind} {version}…")
        incoming = final.with_name(final.name + ".incoming")
        if incoming.exists():
            downloader.shutil.rmtree(incoming, ignore_errors=True)
        downloader.extract(archive, incoming)
        if version_reader(incoming) != version:
            downloader.shutil.rmtree(incoming, ignore_errors=True)
            raise IOError(f"{kind} 解压后版本校验失败（期望 {version}）")
        final.parent.mkdir(parents=True, exist_ok=True)
        if final.exists():
            downloader.shutil.rmtree(final, ignore_errors=True)
        incoming.rename(final)
        return final

    def _apply(self) -> None:
        cfg = self.rt.cfg
        self.dler.proxy = str(cfg.update.proxy or "")
        self._stop_service()
        info = self.check(force=True)
        if info.get("error"):
            raise RuntimeError(info["error"])
        if not info.get("can_update"):
            raise RuntimeError("已是最新版本，无需更新")
        latest = info["latest"]
        control, engine = latest["control"], latest["engine"]
        tmp = Path(get_data_dir()) / "tmp" / "strata-update"
        tmp.mkdir(parents=True, exist_ok=True)
        control_zip = tmp / "control.zip"
        engine_tar = tmp / "engine.tar.gz"
        self._download_component("Control", control, control_zip)
        self._download_component("引擎", engine, engine_tar)
        st = self.rt.store()
        new_control = st.control_dir(str(control["version"]))
        new_engine = st.engine_dir(str(engine["version"]), str(engine["variant"] or ""))
        created = []
        try:
            if not (new_control.is_dir() and store.control_version(new_control)):
                created.append(new_control)
            self._install_component(control_zip, new_control,
                                    str(control["version"]),
                                    store.control_version, "Control")
            if not (new_engine.is_dir() and store.engine_version(new_engine)):
                created.append(new_engine)
            self._install_component(engine_tar, new_engine,
                                    str(engine["version"]),
                                    store.engine_version, "引擎")
            self._report("试启动验证（拉起候选栈 + 短对话）…")
            self._test_start(new_control, new_engine)
        except Exception:
            if created:
                keep = {str(p).lower() for p in created}
                for d in (new_control, new_engine):
                    if str(d).lower() in keep:
                        downloader.shutil.rmtree(d, ignore_errors=True)
            raise
        old_control = cfg.control_dir
        old_engine = cfg.engine_dir
        cfg.prev_control_dir = "" if not old_control else old_control
        cfg.prev_engine_dir = "" if not old_engine else old_engine
        cfg.control_dir = str(new_control)
        cfg.engine_dir = str(new_engine)
        config.save_config(cfg)
        st.prune([new_control, new_engine,
                  cfg.prev_control_dir, cfg.prev_engine_dir])
        self._report("✔ 更新完成并已切换")

    def _rollback(self) -> None:
        cfg = self.rt.cfg
        prev_control = Path(cfg.prev_control_dir) if cfg.prev_control_dir else None
        prev_engine = Path(cfg.prev_engine_dir) if cfg.prev_engine_dir else None
        if not (prev_control and prev_control.is_dir()
                and prev_engine and prev_engine.is_dir()):
            raise RuntimeError("没有可回滚的上一代组件")
        self._stop_service()
        self._report("试启动验证上一代组件…")
        self._test_start(prev_control, prev_engine)
        cfg.prev_control_dir, cfg.control_dir = cfg.control_dir, str(prev_control)
        cfg.prev_engine_dir, cfg.engine_dir = cfg.engine_dir, str(prev_engine)
        config.save_config(cfg)
        self.rt.store().prune([cfg.control_dir, cfg.engine_dir,
                               cfg.prev_control_dir, cfg.prev_engine_dir])
        self._report("✔ 已回滚到上一代")

    # ───────────────────────── 试启动门 ─────────────────────────

    def _trial_doc(self) -> tuple[dict | None, str]:
        """试启动用的运行配置：托管模式按参数生成，文件模式读文件。
        返回 (doc, "") 可用；(None, 原因) 表示未配置完整，调用方跳过试启动。"""
        cfg = self.rt.cfg
        if cfg.mode == "managed":
            check = runtime_mod.validate_managed(cfg)
            if check["ok"]:
                return runtime_mod.managed_run_doc(cfg), ""
            return None, "运行配置不完整：" + "；".join(check["missing"])
        path = str(cfg.run_config_path or "").strip()
        if not path:
            return None, "尚未配置模型运行配置"
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as e:
            return None, f"运行配置无法读取：{e}"
        check = runtime_mod.validate_doc(data)
        if not check["ok"]:
            return None, "运行配置不完整：" + "；".join(check["missing"])
        return data, ""

    def _test_start(self, control_dir: Path, engine_dir: Path) -> None:
        doc, reason = self._trial_doc()
        if doc is None:
            self._report(detail=f"已跳过试启动（{reason}），直接切换")
            return
        log = Path(get_data_dir()) / "logs" / "strata-trial-engine.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        effective = runtime_mod.build_effective_from_doc(
            doc, engine_dir, log)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        env = __import__("os").environ.copy()
        env["PYTHONPATH"] = str(control_dir)
        python = control_dir / "python" / "python.exe"
        out = open(log.parent / "strata-trial-serve.out.log", "ab")
        err = open(log.parent / "strata-trial-serve.err.log", "ab")
        proc = subprocess.Popen(
            [str(python), "-u", "-m", "serve.server", "--engine", "strata",
             "--config", str(effective), "--port", str(port)],
            cwd=str(control_dir), env=env, stdout=out, stderr=err,
            creationflags=_CREATE_NO_WINDOW)
        try:
            deadline = time.monotonic() + TRIAL_TIMEOUT
            ready = False
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    raise RuntimeError(
                        f"试启动失败：候选 serve 提前退出（退出码 {proc.poll()}）")
                if runtime_mod._health("127.0.0.1", port):
                    ready = True
                    break
                time.sleep(1)
            if not ready:
                raise RuntimeError("试启动失败：180 秒内未就绪")
            body = json.dumps({
                "model": "trial", "max_tokens": 16,
                "messages": [{"role": "user", "content": "hi"}],
            }).encode("utf-8")
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/v1/chat/completions", data=body,
                headers={"Content-Type": "application/json",
                         "User-Agent": "a4agent"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            if not data.get("choices"):
                raise RuntimeError("试启动失败：短对话无回复")
        finally:
            try:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                               capture_output=True, timeout=15,
                               creationflags=_CREATE_NO_WINDOW)
            except Exception:  # noqa: BLE001
                pass
            try:
                proc.wait(timeout=10)
            except Exception:  # noqa: BLE001
                pass
            out.close()
            err.close()


_singleton: Updater | None = None
_singleton_lock = threading.Lock()


def updater() -> Updater:
    global _singleton
    with _singleton_lock:
        if _singleton is None:
            _singleton = Updater(runtime_mod.runtime())
        return _singleton
