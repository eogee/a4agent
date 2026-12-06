"""组件下载/解压（对齐 llama/downloader.py 的进度状态与取消语义）。

与 llama 的差异：这里需要保留目录结构（control zip 含 python/、serve/ 等），
因此解压不做平铺，但同样拒绝路径穿越。下载后可校验 sha256 与字节数。
"""
import hashlib
import logging
import shutil
import tarfile
import threading
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path

from . import net

logger = logging.getLogger(__name__)

_CHUNK = 1 << 16


def _open(url: str, proxy: str = ""):
    return net.open_url(url, 60, proxy=proxy,
                        headers={"User-Agent": "a4agent"})


class Cancelled(Exception):
    pass


class Downloader:
    """同一时刻仅一个任务；进度通过 progress() 轮询。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._cancel = threading.Event()
        self._thread = None
        self.proxy = ""
        self._state = {
            "running": False, "stage": "", "received_bytes": 0,
            "total_bytes": 0, "indeterminate": False, "error": "", "done": False,
        }

    def progress(self) -> dict:
        with self._lock:
            return dict(self._state)

    def cancel(self) -> dict:
        self._cancel.set()
        return self.progress()

    def start(self, task, on_done=None) -> dict:
        """task(Downloader) 在工作线程内执行；on_done(error) 结束时回调。"""
        with self._lock:
            if self._state["running"]:
                return {"ok": False, "error": "已有下载任务在进行中"}
            self._cancel.clear()
            self._state = {
                "running": True, "stage": "准备中…", "received_bytes": 0,
                "total_bytes": 0, "indeterminate": False, "error": "",
                "done": False,
            }
            self._thread = threading.Thread(
                target=self._run, args=(task, on_done),
                name="strata-downloader", daemon=True)
            self._thread.start()
        return {"ok": True}

    def _run(self, task, on_done) -> None:
        error = ""
        try:
            task(self)
        except Cancelled:
            error = "已取消"
        except Exception as e:  # noqa: BLE001 - 任务失败统一回报
            logger.warning("strata 下载/更新失败：%s", e)
            error = str(e)
        with self._lock:
            self._state["running"] = False
            self._state["error"] = error
            if not error:
                self._state["done"] = True
        if on_done is not None:
            try:
                on_done(error)
            except Exception as e:  # noqa: BLE001
                logger.warning("strata 下载完成回调失败：%s", e)

    # ───────────────────────── 供任务使用 ─────────────────────────

    def report(self, stage=None, received=None, total=None,
               indeterminate=None) -> None:
        with self._lock:
            if stage is not None:
                self._state["stage"] = stage
            if received is not None:
                self._state["received_bytes"] = received
            if total is not None:
                self._state["total_bytes"] = total
            if indeterminate is not None:
                self._state["indeterminate"] = indeterminate

    def check_cancel(self) -> None:
        if self._cancel.is_set():
            raise Cancelled()

    def download(self, url: str, dest: Path, expected_size: int = 0,
                 expected_sha256: str = "") -> int:
        """下载到 dest，校验字节数与 sha256（给了就必须匹配）。"""
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        received = 0
        digest = hashlib.sha256()
        last = 0.0
        with _open(url, self.proxy) as resp, open(dest, "wb") as fp:
            total = int(resp.headers.get("Content-Length") or 0) \
                or expected_size
            while True:
                self.check_cancel()
                chunk = resp.read(_CHUNK)
                if not chunk:
                    break
                fp.write(chunk)
                digest.update(chunk)
                received += len(chunk)
                now = time.monotonic()
                if now - last > 0.2:
                    last = now
                    self.report(received=received, total=total)
        if expected_size and received != expected_size:
            raise IOError(f"下载不完整（{received}/{expected_size} 字节）")
        if expected_sha256:
            got = digest.hexdigest()
            if got.lower() != expected_sha256.lower():
                raise IOError("下载内容 sha256 校验失败")
        return received


def _safe_join(dest: Path, name: str) -> Path | None:
    target = (dest / name).resolve()
    try:
        if not target.is_relative_to(dest.resolve()):
            return None
    except ValueError:
        return None
    return target


def extract(archive: Path, dest: Path, downloader: Downloader | None = None) -> None:
    """按原目录结构解压 zip / tar(.gz)，拒绝路径穿越。"""
    archive = Path(archive)
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as zf:
            for entry in zf.infolist():
                if downloader:
                    downloader.check_cancel()
                if entry.filename.endswith("/"):
                    continue
                target = _safe_join(dest, entry.filename)
                if target is None:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(entry) as src, open(target, "wb") as fp:
                    shutil.copyfileobj(src, fp)
        return
    try:
        with tarfile.open(archive, "r:*") as tf:
            for member in tf.getmembers():
                if downloader:
                    downloader.check_cancel()
                if not member.isfile():
                    continue
                target = _safe_join(dest, member.name)
                if target is None:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                src = tf.extractfile(member)
                if src is None:
                    continue
                with src, open(target, "wb") as fp:
                    shutil.copyfileobj(src, fp)
    except tarfile.TarError as e:
        raise IOError(f"压缩包无法识别：{e}") from None


def staging_dir(parent: Path, prefix: str = ".strata-") -> Path:
    path = Path(parent) / f"{prefix}{uuid.uuid4().hex}"
    path.mkdir(parents=True, exist_ok=False)
    return path
