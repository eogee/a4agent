"""引擎包下载安装（移植自 a4agent EngineDownloader.cs）。

把 llama.cpp 官方 Release zip（CUDA 含 cudart 运行库包）下载、
解压合并到目标 engine 目录。全程先写临时目录，成功后原子换入，
失败/取消不会留下半个 engine 目录。后台线程执行，进度走轮询。
"""
import logging
import shutil
import subprocess
import threading
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path

from . import catalog

logger = logging.getLogger(__name__)

_CHUNK = 1 << 16
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_TRIAL_TIMEOUT = 20              # 升级/回滚前试运行 llama-server --version 的超时（秒）
BACKUP_SUFFIX = ".bak-"          # 上一代引擎目录名后缀：engine.bak-b12815


def is_engine_present(engine_dir) -> bool:
    return (Path(engine_dir) / "llama-server.exe").is_file()


def trial_run(engine_dir) -> None:
    """试运行新旧引擎（llama-server --version）：非 0 退出或超时抛 IOError。

    升级/回滚都必须在切换前跑通这一步，跑不通就保持现状，
    避免把用户换到一套起不来的引擎上。
    """
    exe = Path(engine_dir) / "llama-server.exe"
    try:
        proc = subprocess.run(
            [str(exe), "--version"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=_TRIAL_TIMEOUT, creationflags=_CREATE_NO_WINDOW,
        )
    except subprocess.TimeoutExpired as e:
        raise IOError(f"试运行超时（{_TRIAL_TIMEOUT} 秒），未通过校验") from e
    except OSError as e:
        raise IOError(f"试运行失败：{e}") from e
    if proc.returncode != 0:
        detail = ((proc.stderr or "") + (proc.stdout or "")).strip().splitlines()
        hint = detail[-1].strip() if detail else ""
        raise IOError(f"试运行失败（exit code {proc.returncode}）"
                      + (f"：{hint}" if hint else ""))


def _find_backups(engine_dir) -> list:
    """上一代引擎备份目录（engine.bak-<tag>），按修改时间从旧到新。"""
    d = Path(engine_dir)
    prefix = d.name + BACKUP_SUFFIX
    try:
        entries = list(d.parent.iterdir())
    except OSError:
        return []
    found = []
    for p in entries:
        if not p.is_dir() or not p.name.startswith(prefix):
            continue
        try:
            found.append((p.stat().st_mtime, p))
        except OSError:
            continue
    return [p for _m, p in sorted(found)]


def has_backup(engine_dir) -> bool:
    return bool(_find_backups(engine_dir))


def _remove_older_backups(engine_dir) -> None:
    """仅保留一代：换入前先把更早的备份清掉（只删本模块命名规则建出的目录）。"""
    for p in _find_backups(engine_dir):
        shutil.rmtree(p, ignore_errors=True)


def rollback(engine_dir) -> str:
    """把上一代备份换回当前目录；试运行通过才算成功，返回恢复的备份名。

    调用方须先停掉服务。无备份/备份不完整/试运行失败均抛 IOError，
    且失败路径把原目录与备份都还原到位，不留半个引擎。
    """
    old = Path(engine_dir)
    backups = _find_backups(old)
    if not backups:
        raise IOError("没有可回滚的上一代引擎备份")
    backup = backups[-1]
    if not is_engine_present(backup):
        raise IOError("上一代引擎备份不完整（缺少 llama-server.exe）")

    parked = old.with_name(f"{old.name}.new-{catalog.REPO_TAG}")
    if parked.exists():
        _try_delete(parked)
    moved = False
    if old.exists():
        old.rename(parked)
        moved = True
    try:
        backup.rename(old)
    except Exception:
        if moved and not old.exists():
            parked.rename(old)
        raise
    try:
        trial_run(old)
    except Exception:
        old.rename(backup)            # 起不来就还回去
        if moved:
            parked.rename(old)
        raise
    if moved:
        _try_delete(parked)           # 被换下的那一代不再保留（仅一代备份）
    return backup.name


class EngineDownloader:
    """同一时刻仅一个下载任务；进度/结果通过 progress() 轮询读取。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._cancel = threading.Event()
        self._on_done = None  # 结束回调(error: str)，空串表示成功
        self._state = {
            "running": False,
            "stage": "",
            "received_bytes": 0,
            "total_bytes": 0,
            "indeterminate": False,
            "error": "",
            "done": False,
        }

    def progress(self) -> dict:
        with self._lock:
            return dict(self._state)

    def cancel(self) -> dict:
        self._cancel.set()
        return self.progress()

    def start(self, pack: catalog.EnginePack, engine_dir, on_done=None) -> dict:
        """开始下载。on_done(error) 在任务结束时回调（接口线程内），error 空串表示成功。"""
        with self._lock:
            if self._state["running"]:
                return {"ok": False, "error": "已有下载任务在进行中"}
            self._cancel.clear()
            self._on_done = on_done
            self._state = {
                "running": True,
                "stage": f"准备下载：{pack.label}",
                "received_bytes": 0,
                "total_bytes": pack.total_bytes,
                "indeterminate": False,
                "error": "",
                "done": False,
            }
            self._thread = threading.Thread(
                target=self._run, args=(pack, str(engine_dir)),
                name="llama-engine-dl", daemon=True,
            )
            self._thread.start()
        return {"ok": True}

    # ───────────────────────── 后台执行 ─────────────────────────

    def _run(self, pack: catalog.EnginePack, engine_dir: str) -> None:
        error = ""
        try:
            self._download(pack, engine_dir)
        except _Cancelled:
            error = "已取消下载"
        except Exception as e:
            logger.warning("引擎下载失败：%s", e)
            error = str(e)
        if error:
            self._finish(error=error)
        callback, self._on_done = self._on_done, None
        if callback is not None:
            try:
                callback(error)
            except Exception as e:  # 回调失败不能污染下载结果
                logger.warning("引擎下载完成回调失败：%s", e)

    def _download(self, pack: catalog.EnginePack, engine_dir: str) -> None:
        root = str(Path(engine_dir).parent)
        Path(root).mkdir(parents=True, exist_ok=True)

        tmp_root = Path(root) / f".engine-dl-{uuid.uuid4().hex}"
        staging = Path(root) / f".engine-new-{uuid.uuid4().hex}"
        tmp_root.mkdir()
        staging.mkdir()

        try:
            grand_total = pack.total_bytes
            done_bytes = 0
            zips = []

            for i, asset in enumerate(pack.zips):
                if self._cancel.is_set():
                    raise _Cancelled()
                dest = tmp_root / f"{i}.zip"
                label = f"下载 {i + 1}/{len(pack.zips)}: {asset}"
                self._report(stage=label, received=done_bytes, total=grand_total)
                done_bytes += self._download_file(
                    catalog.pack_url(pack, i), dest, label, grand_total)
                zips.append(dest)

            self._report(stage="解压安装中…", received=done_bytes,
                         total=grand_total, indeterminate=True)
            for z in zips:
                _extract_flat(z, staging, self._cancel)

            # 换入前先确认关键文件在；再把旧目录整体改名保底，新目录就位后
            # 才删旧的。直接 rmtree 旧目录意味着 rename 一旦失败（杀软锁文件
            # 等）引擎就全没了，只能重下
            if not is_engine_present(staging):
                raise IOError("解压后未找到 llama-server.exe，引擎包内容异常")

            old = Path(engine_dir)
            old_bak = old.with_name(old.name + ".bak")
            if old_bak.exists():
                shutil.rmtree(old_bak, ignore_errors=True)
            if old.exists():
                old.rename(old_bak)
            try:
                Path(staging).rename(old)
            except Exception:
                if old_bak.exists() and not old.exists():
                    old_bak.rename(old)  # 换入失败就还回去，保住旧引擎
                raise
            shutil.rmtree(old_bak, ignore_errors=True)

            self._report(stage="✔ 引擎安装完成", received=grand_total,
                         total=grand_total, done=True)
            self._finish()
        finally:
            _try_delete(tmp_root)
            _try_delete(staging)

    # ───────────────────────── 升级安装 ─────────────────────────

    def install_update(self, pack: catalog.EnginePack, assets: list,
                       engine_dir, tag: str, on_done=None) -> dict:
        """升级到新版本（后台线程）：下载→解压→试运行→保留旧目录换入。

        assets 为 [{name, url, size}]，来自 update_check.resolve()。
        旧目录改名为 engine.bak-<当前已装 tag>（仅保留一代）供回滚；
        任何一步失败都不动旧目录。进度/取消复用同一份状态。
        """
        with self._lock:
            if self._state["running"]:
                return {"ok": False, "error": "已有下载任务在进行中"}
            self._cancel.clear()
            self._on_done = on_done
            total = sum(int(a.get("size") or 0) for a in assets)
            self._state = {
                "running": True,
                "stage": f"准备升级：{pack.label} → {tag}",
                "received_bytes": 0,
                "total_bytes": total,
                "indeterminate": False,
                "error": "",
                "done": False,
            }
            self._thread = threading.Thread(
                target=self._run_update,
                args=(pack, list(assets), str(engine_dir), str(tag)),
                name="llama-engine-upgrade", daemon=True,
            )
            self._thread.start()
        return {"ok": True}

    def start_rollback(self, engine_dir, on_done=None) -> dict:
        """回滚到上一代引擎（后台线程，状态与下载共用 progress）。"""
        with self._lock:
            if self._state["running"]:
                return {"ok": False, "error": "已有下载任务在进行中"}
            self._cancel.clear()
            self._on_done = on_done
            self._state = {
                "running": True,
                "stage": "准备回滚到上一代引擎",
                "received_bytes": 0,
                "total_bytes": 0,
                "indeterminate": True,
                "error": "",
                "done": False,
            }
            self._thread = threading.Thread(
                target=self._run_rollback, args=(str(engine_dir),),
                name="llama-engine-rollback", daemon=True,
            )
            self._thread.start()
        return {"ok": True}

    def _run_update(self, pack: catalog.EnginePack, assets: list,
                    engine_dir: str, tag: str) -> None:
        error = ""
        try:
            self._install_update(pack, assets, engine_dir, tag)
        except _Cancelled:
            error = "已取消下载"
        except Exception as e:
            logger.warning("引擎升级失败：%s", e)
            error = str(e)
        if error:
            self._finish(error=error)
        callback, self._on_done = self._on_done, None
        if callback is not None:
            try:
                callback(error)
            except Exception as e:  # 回调失败不能污染升级结果
                logger.warning("引擎升级完成回调失败：%s", e)

    def _run_rollback(self, engine_dir: str) -> None:
        error = ""
        try:
            restored = rollback(engine_dir)
            self._report(stage=f"✔ 已回滚到上一代引擎（{restored}）", done=True)
            self._finish()
        except Exception as e:
            logger.warning("引擎回滚失败：%s", e)
            error = str(e)
            self._finish(error=error)
        callback, self._on_done = self._on_done, None
        if callback is not None:
            try:
                callback(error)
            except Exception as e:
                logger.warning("引擎回滚完成回调失败：%s", e)

    def _install_update(self, pack: catalog.EnginePack, assets: list,
                        engine_dir: str, tag: str) -> None:
        if not assets:
            raise ValueError("没有可用的升级资产")
        root = str(Path(engine_dir).parent)
        Path(root).mkdir(parents=True, exist_ok=True)

        tmp_root = Path(root) / f".engine-dl-{uuid.uuid4().hex}"
        staging = Path(root) / f".engine-new-{uuid.uuid4().hex}"
        tmp_root.mkdir()
        staging.mkdir()

        try:
            grand_total = sum(int(a.get("size") or 0) for a in assets)
            done_bytes = 0
            zips = []

            for i, asset in enumerate(assets):
                if self._cancel.is_set():
                    raise _Cancelled()
                dest = tmp_root / f"{i}.zip"
                label = f"下载更新 {i + 1}/{len(assets)}: {asset.get('name')}"
                self._report(stage=label, received=done_bytes, total=grand_total)
                done_bytes += self._download_file(
                    str(asset.get("url") or ""), dest, label, grand_total)
                zips.append(dest)

            self._report(stage="解压新引擎…", received=done_bytes,
                         total=grand_total, indeterminate=True)
            for z in zips:
                _extract_flat(z, staging, self._cancel)

            if not is_engine_present(staging):
                raise IOError("解压后未找到 llama-server.exe，升级包内容异常")

            # 切换前先试运行：起不来的新引擎绝不落地
            self._report(stage="试运行新引擎…", received=done_bytes,
                         total=grand_total, indeterminate=True)
            trial_run(staging)

            self._report(stage="切换引擎目录…", received=done_bytes,
                         total=grand_total, indeterminate=True)
            old = Path(engine_dir)
            old_bak = old.with_name(old.name + BACKUP_SUFFIX + catalog.REPO_TAG)
            if old.exists():
                _remove_older_backups(old)   # 仅保留一代
                old.rename(old_bak)
                try:
                    Path(staging).rename(old)
                except Exception:
                    if old_bak.exists() and not old.exists():
                        old_bak.rename(old)  # 换入失败就还回去，保住旧引擎
                    raise
            else:
                Path(staging).rename(old)

            self._report(stage=f"✔ 引擎已升级到 {tag}（上一代已保留，可回滚）",
                         received=grand_total, total=grand_total, done=True)
            self._finish()
        finally:
            _try_delete(tmp_root)
            _try_delete(staging)

    def _download_file(self, url: str, dest: Path, label: str, grand_total: int) -> int:
        req = urllib.request.Request(url, headers={"User-Agent": "a4agent"})
        last_report = 0.0
        received = 0
        with urllib.request.urlopen(req, timeout=60) as resp, \
                open(dest, "wb") as fp:
            total = int(resp.headers.get("Content-Length") or 0)
            while True:
                if self._cancel.is_set():
                    raise _Cancelled()
                chunk = resp.read(_CHUNK)
                if not chunk:
                    break
                fp.write(chunk)
                received += len(chunk)
                now = time.monotonic()
                if now - last_report > 0.2:  # 限频，避免状态字典写爆
                    last_report = now
                    self._report(stage=label, received=received,
                                 total=total or grand_total)
        if total and received != total:
            # 断流/截断在此刻就报错，而不是等用户白等完整包下载后
            # 在解压阶段才收到 BadZipFile
            raise IOError(f"下载不完整（{received}/{total} 字节），请重试")
        return received

    def _report(self, stage="", received=None, total=None,
                indeterminate=None, done=None) -> None:
        with self._lock:
            if stage:
                self._state["stage"] = stage
            if received is not None:
                self._state["received_bytes"] = received
            if total is not None:
                self._state["total_bytes"] = total
            if indeterminate is not None:
                self._state["indeterminate"] = indeterminate
            if done is not None:
                self._state["done"] = done

    def _finish(self, error: str = "") -> None:
        with self._lock:
            self._state["running"] = False
            self._state["error"] = error
            if not error and not self._state["done"]:
                self._state["done"] = True


class _Cancelled(Exception):
    pass


def _extract_flat(zip_path: Path, dest: Path, cancel: threading.Event) -> None:
    """zip 内容全部平铺进 dest（llama.cpp 官方包内部结构是平的，
    CUDA 主包与 cudart 包文件名不重叠）。跳过试图逃出 dest 的恶意条目。"""
    dest = dest.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        for entry in zf.infolist():
            if cancel.is_set():
                raise _Cancelled()
            if entry.filename.endswith("/"):
                continue  # 目录条目
            target = (dest / entry.filename).resolve()
            if not target.is_relative_to(dest):
                continue  # 路径穿越，丢弃
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                continue  # 先到先得，主包优先
            with zf.open(entry) as src, open(target, "wb") as fp:
                shutil.copyfileobj(src, fp)


def _try_delete(path: Path) -> None:
    try:
        if path.exists():
            shutil.rmtree(path)
    except OSError as e:  # 清理失败不影响主流程
        logger.debug("临时目录清理失败：%s", e)
