"""llama 引擎版本发现 / 升级安装 / 回滚（全程离线：网络与子进程全部打桩）。"""
import io
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from backend.app.api.v1 import llama as llama_api
from backend.app.llama import catalog, downloader, update_check


@pytest.fixture(autouse=True)
def _clear_release_cache():
    update_check.clear_cache()
    yield
    update_check.clear_cache()


# ───────────────────────── tag 解析与比较 ─────────────────────────

@pytest.mark.parametrize("tag,expected", [
    ("b12815", 12815),
    ("b999", 999),
    (" b42 ", 42),
    ("12815", None),
    ("B12815", None),
    ("v1.0.0", None),
    ("", None),
    (None, None),
])
def test_parse_tag(tag, expected):
    assert update_check.parse_tag(tag) == expected


def test_tag_compare():
    assert update_check.is_newer("b12815", "b12814")
    assert not update_check.is_newer("b12814", "b12815")
    assert not update_check.is_newer("b12815", "b12815")
    # 无法解析时一律视为「无更新」，不误报
    assert not update_check.is_newer("nope", "b12815")
    assert not update_check.is_newer("b12816", "")
    assert update_check.current_tag() == catalog.REPO_TAG


# ───────────────────────── 资产匹配（release JSON 夹具） ─────────────────────────

def _release(tag="b12816", names=None):
    if names is None:
        names = [
            f"llama-{tag}-bin-win-cuda-13.5-x64.zip",
            "cudart-llama-bin-win-cuda-13.5-x64.zip",
            f"llama-{tag}-bin-win-cuda-12.4-x64.zip",
            "cudart-llama-bin-win-cuda-12.4-x64.zip",
            f"llama-{tag}-bin-win-vulkan-x64.zip",
            f"llama-{tag}-bin-win-cpu-x64.zip",
            f"llama-{tag}-bin-ubuntu-x64.zip",   # 无关资产，不该被选
            f"llama-{tag}-bin-macos-arm64.zip",
        ]
    return {
        "tag_name": tag,
        "assets": [
            {"name": n, "size": 1000 + i,
             "browser_download_url": f"https://github.test/assets/{n}"}
            for i, n in enumerate(names)
        ],
    }


def test_expected_zips_per_pack():
    assert update_check.expected_zips("cuda135", "b9") == [
        "llama-b9-bin-win-cuda-13.5-x64.zip",
        "cudart-llama-bin-win-cuda-13.5-x64.zip",
    ]
    assert update_check.expected_zips("cuda124", "b9")[0].endswith("cuda-12.4-x64.zip")
    assert update_check.expected_zips("vulkan", "b9") == ["llama-b9-bin-win-vulkan-x64.zip"]
    assert update_check.expected_zips("cpu", "b9") == ["llama-b9-bin-win-cpu-x64.zip"]
    assert update_check.expected_zips("nope", "b9") == []


def test_resolve_packs_all_supported():
    packs = update_check.resolve_packs(_release(), "b12816")
    assert set(packs) == {"cuda135", "cuda124", "vulkan", "cpu"}
    assert packs["cuda135"]["supported"]
    assert [z["name"] for z in packs["cuda135"]["zips"]] == [
        "llama-b12816-bin-win-cuda-13.5-x64.zip",
        "cudart-llama-bin-win-cuda-13.5-x64.zip",
    ]
    assert packs["cuda135"]["zips"][0]["size"] == 1000
    assert len(packs["vulkan"]["zips"]) == 1
    assert len(packs["cpu"]["zips"]) == 1


def test_resolve_packs_marks_unsupported_when_asset_missing():
    names = [
        "llama-b12816-bin-win-cuda-13.5-x64.zip",
        "cudart-llama-bin-win-cuda-13.5-x64.zip",
        "llama-b12816-bin-win-vulkan-x64.zip",
    ]  # 缺 cuda12.4 与 cpu 资产
    packs = update_check.resolve_packs(_release(names=names), "b12816")
    assert packs["cuda135"]["supported"]
    assert not packs["cuda124"]["supported"] and packs["cuda124"]["zips"] == []
    assert not packs["cpu"]["supported"]

    # 资产名还停在旧 tag（版本号不匹配）同样视为不支持
    old = _release(tag="b12815")
    assert not update_check.resolve_packs(old, "b12816")["cuda135"]["supported"]


def test_resolve_returns_download_urls(monkeypatch):
    import time

    monkeypatch.setattr(update_check, "_fetch_release", lambda: _release())
    info = update_check.resolve("cuda124")
    assert info["tag"] == "b12816"
    assert [z["url"] for z in info["zips"]] == [
        "https://github.test/assets/llama-b12816-bin-win-cuda-12.4-x64.zip",
        "https://github.test/assets/cudart-llama-bin-win-cuda-12.4-x64.zip",
    ]
    with pytest.raises(ValueError, match="未知引擎包"):
        update_check.resolve("nope")

    # 目标资产缺失 → 抛可读错误（由 API 转 409）
    update_check._cache = {"data": _release(names=["llama-b12816-bin-win-vulkan-x64.zip"]),
                           "fetched_at": time.time()}
    with pytest.raises(ValueError, match="未提供"):
        update_check.resolve("cpu")


# ───────────────────────── check：缓存 / 降级 ─────────────────────────

def test_check_uses_cache_and_force(monkeypatch):
    calls = []

    def fake_fetch():
        calls.append(1)
        return _release()

    monkeypatch.setattr(update_check, "_fetch_release", fake_fetch)
    first = update_check.check()
    assert first["current"] == catalog.REPO_TAG
    assert first["latest"] == "b12816"
    assert first["update_available"] is True     # 12816 > 12815
    assert first["error"] == ""
    assert set(first["packs"]) == {"cuda135", "cuda124", "vulkan", "cpu"}

    update_check.check()                        # 命中缓存
    assert len(calls) == 1
    update_check.check(force=True)              # force 跳过缓存
    assert len(calls) == 2


def test_check_reports_no_update_for_older_tag(monkeypatch):
    monkeypatch.setattr(update_check, "_fetch_release",
                        lambda: _release(tag="b12000"))
    result = update_check.check()
    assert result["update_available"] is False
    assert result["latest"] == "b12000"


def test_check_reports_update_available(monkeypatch):
    monkeypatch.setattr(update_check, "_fetch_release",
                        lambda: _release(tag="b20000"))
    result = update_check.check()
    assert result["update_available"] is True
    assert result["latest"] == "b20000"
    assert result["packs"]["cuda135"]["supported"]


def test_check_silently_degrades_on_network_error(monkeypatch):
    import urllib.error

    def boom():
        raise urllib.error.URLError("no network")

    monkeypatch.setattr(update_check, "_fetch_release", boom)
    result = update_check.check()
    assert result["error"] and "无法连接 GitHub" in result["error"]
    assert result["latest"] == "" and result["update_available"] is False
    assert result["packs"] == {}
    assert result["current"] == catalog.REPO_TAG


def test_check_rate_limit_message(monkeypatch):
    import urllib.error

    def limited():
        raise urllib.error.HTTPError("https://api.github.com", 403,
                                     "Forbidden", {}, None)

    monkeypatch.setattr(update_check, "_fetch_release", limited)
    result = update_check.check()
    assert "限流" in result["error"]


def test_check_rejects_bad_tag(monkeypatch):
    monkeypatch.setattr(update_check, "_fetch_release",
                        lambda: {"tag_name": "v0.0.1", "assets": []})
    result = update_check.check()
    assert "无法识别的发布版本号" in result["error"]
    assert result["update_available"] is False


# ───────────────────────── 升级安装：离线夹具 ─────────────────────────

class _FakeResponse:
    def __init__(self, data: bytes, length=None):
        self._data = data
        self._pos = 0
        self.headers = {"Content-Length": str(len(data) if length is None else length)}

    def read(self, n=-1):
        chunk = self._data[self._pos:] if (n is None or n < 0) \
            else self._data[self._pos:self._pos + n]
        self._pos += len(chunk)
        return chunk

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def _fake_urlopen(payloads: dict):
    def opener(req, timeout=None):
        url = getattr(req, "full_url", str(req))
        data, length = payloads[url]
        return _FakeResponse(data, length)
    return opener


def _make_zip(files: dict) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, content in files.items():
            zf.writestr(name, content)
    return buf.getvalue()


def _new_engine_zip() -> bytes:
    return _make_zip({"llama-server.exe": "NEW", "ggml-cuda.dll": "NEWDLL"})


def _old_engine(tmp_path):
    d = tmp_path / "engine"
    d.mkdir()
    (d / "llama-server.exe").write_bytes(b"OLD")
    (d / "ggml-cuda.dll").write_bytes(b"OLDDLL")
    return d


def _run_install(monkeypatch, dl, engine_dir, zip_bytes, length=None,
                 trial_error=None):
    url = "https://github.test/assets/0.zip"
    monkeypatch.setattr(downloader.urllib.request, "urlopen",
                        _fake_urlopen({url: (zip_bytes, length)}))
    trials = []

    def fake_trial(path):
        trials.append(str(path))
        if trial_error:
            raise IOError(trial_error)

    monkeypatch.setattr(downloader, "trial_run", fake_trial)
    assets = [{"name": "llama-b12816-bin-win-cuda-13.5-x64.zip",
               "url": url, "size": len(zip_bytes)}]
    dl._run_update(catalog.find("cuda135"), assets, str(engine_dir), "b12816")
    return trials


def _temp_dirs(tmp_path):
    return [p.name for p in tmp_path.glob(".engine-*")]


def test_install_update_success_keeps_previous_generation(tmp_path, monkeypatch):
    engine = _old_engine(tmp_path)
    (tmp_path / "engine.bak-b999").mkdir()          # 更早的备份应被清掉
    dl = downloader.EngineDownloader()

    trials = _run_install(monkeypatch, dl, engine, _new_engine_zip())

    assert len(trials) == 1                        # 换入前先试运行
    assert (engine / "llama-server.exe").read_bytes() == b"NEW"
    assert (engine / "ggml-cuda.dll").read_bytes() == b"NEWDLL"
    backup = tmp_path / f"engine.bak-{catalog.REPO_TAG}"
    assert backup.is_dir()
    assert (backup / "llama-server.exe").read_bytes() == b"OLD"
    assert not (tmp_path / "engine.bak-b999").exists()   # 仅保留一代
    state = dl.progress()
    assert state["done"] and not state["running"] and state["error"] == ""
    assert "b12816" in state["stage"]
    assert _temp_dirs(tmp_path) == []              # 临时目录已清理


def test_install_update_trial_failure_keeps_old_engine(tmp_path, monkeypatch):
    engine = _old_engine(tmp_path)
    dl = downloader.EngineDownloader()

    _run_install(monkeypatch, dl, engine, _new_engine_zip(),
                 trial_error="试运行失败（exit code 1）")

    assert (engine / "llama-server.exe").read_bytes() == b"OLD"
    assert not list(tmp_path.glob("engine.bak-*"))
    state = dl.progress()
    assert not state["running"] and not state["done"]
    assert "试运行失败" in state["error"]
    assert _temp_dirs(tmp_path) == []


def test_install_update_bad_zip_keeps_old_engine(tmp_path, monkeypatch):
    engine = _old_engine(tmp_path)
    dl = downloader.EngineDownloader()

    _run_install(monkeypatch, dl, engine, b"this is not a zip")

    assert (engine / "llama-server.exe").read_bytes() == b"OLD"
    assert not list(tmp_path.glob("engine.bak-*"))
    assert dl.progress()["error"]
    assert _temp_dirs(tmp_path) == []


def test_install_update_truncated_download_keeps_old_engine(tmp_path, monkeypatch):
    engine = _old_engine(tmp_path)
    dl = downloader.EngineDownloader()
    payload = _new_engine_zip()

    # 声明长度与实际写入不一致（等价于坏 sha/断流）
    _run_install(monkeypatch, dl, engine, payload, length=len(payload) + 100)

    assert (engine / "llama-server.exe").read_bytes() == b"OLD"
    assert not list(tmp_path.glob("engine.bak-*"))
    assert "下载不完整" in dl.progress()["error"]
    assert _temp_dirs(tmp_path) == []


def test_install_update_without_existing_engine(tmp_path, monkeypatch):
    engine = tmp_path / "engine"                    # 目录尚不存在
    dl = downloader.EngineDownloader()

    _run_install(monkeypatch, dl, engine, _new_engine_zip())

    assert (engine / "llama-server.exe").read_bytes() == b"NEW"
    assert not list(tmp_path.glob("engine.bak-*"))  # 没有旧目录就不产生备份


def test_install_update_busy_guard(tmp_path):
    dl = downloader.EngineDownloader()
    dl._state["running"] = True
    assert dl.install_update(catalog.find("cpu"), [], tmp_path / "engine", "b1")["ok"] is False
    assert dl.start_rollback(tmp_path / "engine")["ok"] is False


# ───────────────────────── 回滚 ─────────────────────────

def test_rollback_success(tmp_path, monkeypatch):
    engine = _old_engine(tmp_path)
    (engine / "llama-server.exe").write_bytes(b"NEW")
    bak = tmp_path / "engine.bak-b12815"
    bak.mkdir()
    (bak / "llama-server.exe").write_bytes(b"OLD")
    assert downloader.has_backup(engine)

    monkeypatch.setattr(downloader, "trial_run", lambda p: None)
    restored = downloader.rollback(engine)

    assert restored == "engine.bak-b12815"
    assert (engine / "llama-server.exe").read_bytes() == b"OLD"
    assert not bak.exists()
    assert not list(tmp_path.glob("engine.new-*"))


def test_rollback_trial_failure_restores_everything(tmp_path, monkeypatch):
    engine = tmp_path / "engine"
    engine.mkdir()
    (engine / "llama-server.exe").write_bytes(b"NEW")
    bak = tmp_path / "engine.bak-b12815"
    bak.mkdir()
    (bak / "llama-server.exe").write_bytes(b"OLD")

    def bad_trial(path):
        raise IOError("试运行失败（exit code 1）")

    monkeypatch.setattr(downloader, "trial_run", bad_trial)
    with pytest.raises(IOError):
        downloader.rollback(engine)

    assert (engine / "llama-server.exe").read_bytes() == b"NEW"
    assert (bak / "llama-server.exe").read_bytes() == b"OLD"
    assert not list(tmp_path.glob("engine.new-*"))


def test_rollback_without_backup_raises(tmp_path):
    engine = _old_engine(tmp_path)
    assert not downloader.has_backup(engine)
    with pytest.raises(IOError, match="没有可回滚"):
        downloader.rollback(engine)
    assert (engine / "llama-server.exe").read_bytes() == b"OLD"


def test_rollback_incomplete_backup_rejected(tmp_path, monkeypatch):
    engine = _old_engine(tmp_path)
    bak = tmp_path / "engine.bak-b12815"
    bak.mkdir()
    (bak / "readme.txt").write_bytes(b"x")
    with pytest.raises(IOError, match="不完整"):
        downloader.rollback(engine)
    assert (engine / "llama-server.exe").read_bytes() == b"OLD"


# ───────────────────────── API：三个端点（桩运行时） ─────────────────────────

class _FakeEngine:
    def __init__(self, state="stopped"):
        self.state = state
        self.stopped = 0

    def stop(self):
        self.stopped += 1
        self.state = "stopped"


class _FakeDownloader:
    def __init__(self, running=False):
        self.running = running
        self.started = None

    def progress(self):
        return {"running": self.running}

    def install_update(self, pack, assets, engine_dir, tag, on_done=None):
        self.started = ("upgrade", pack.pack_id, assets, str(engine_dir), tag)
        if on_done:
            on_done("")
        return {"ok": True}

    def start_rollback(self, engine_dir, on_done=None):
        self.started = ("rollback", str(engine_dir))
        if on_done:
            on_done("")
        return {"ok": True}


class _FakeRuntime:
    def __init__(self, engine_dir, state="stopped", running=False):
        self.engine_dir = str(engine_dir)
        self.engine = _FakeEngine(state)
        self.downloader = _FakeDownloader(running)
        self.logs = SimpleNamespace(lines=[], append=self.logs_append)

    def logs_append(self, text):
        self.logs.lines.append(text)

    def locate_engine(self):
        return self.engine_dir

    def engine_dir_for(self, pack):
        return Path(self.engine_dir)


@pytest.fixture()
def api_rt(tmp_path, monkeypatch):
    engine = tmp_path / "engine"
    engine.mkdir()
    (engine / "llama-server.exe").write_bytes(b"OLD")

    def make(state="stopped", running=False):
        r = _FakeRuntime(engine, state=state, running=running)
        monkeypatch.setattr(llama_api.rt, "runtime", lambda: r)
        return r

    return make


def test_api_update_check_passthrough(api_rt, monkeypatch):
    api_rt()
    monkeypatch.setattr(update_check, "check",
                        lambda force=False: {"current": "b1", "latest": "b2",
                                             "update_available": True,
                                             "packs": {}, "error": ""})
    assert llama_api.engine_update_check(force=True)["latest"] == "b2"


def test_api_upgrade_unknown_pack(api_rt):
    api_rt()
    with pytest.raises(HTTPException) as ei:
        llama_api.engine_upgrade({"pack_id": "nope"})
    assert ei.value.status_code == 409


def test_api_upgrade_unsupported_pack(api_rt, monkeypatch):
    api_rt()

    def unsupported(pack_id, force=False):
        raise ValueError("最新版本 b2 未提供该后端引擎包匹配的资产，请到发布页查看")

    monkeypatch.setattr(update_check, "resolve", unsupported)
    with pytest.raises(HTTPException) as ei:
        llama_api.engine_upgrade({"pack_id": "cpu"})
    assert ei.value.status_code == 409
    assert "发布页" in ei.value.detail


def test_api_upgrade_stops_running_engine_and_starts_task(api_rt, monkeypatch):
    r = api_rt(state="running")
    monkeypatch.setattr(update_check, "resolve", lambda pack_id, force=False: {
        "tag": "b20000", "supported": True,
        "zips": [{"name": "z.zip", "url": "https://x/z.zip", "size": 10}],
    })

    result = llama_api.engine_upgrade({"pack_id": "cuda135"})

    assert result["ok"] and result["tag"] == "b20000"
    assert r.engine.stopped == 1                    # 运行中先停服务
    kind, pack_id, assets, target, tag = r.downloader.started
    assert (kind, pack_id, tag) == ("upgrade", "cuda135", "b20000")
    assert target == r.engine_dir
    assert any("已升级到 b20000" in line for line in r.logs.lines)


def test_api_upgrade_rejects_when_busy_or_missing_engine(api_rt, monkeypatch):
    monkeypatch.setattr(update_check, "resolve", lambda pack_id, force=False: {
        "tag": "b20000", "supported": True, "zips": []})
    api_rt(running=True)
    with pytest.raises(HTTPException) as ei:
        llama_api.engine_upgrade({"pack_id": "cpu"})
    assert ei.value.status_code == 409

    r = api_rt()
    (Path(r.engine_dir) / "llama-server.exe").unlink()
    with pytest.raises(HTTPException) as ei:
        llama_api.engine_upgrade({"pack_id": "cpu"})
    assert ei.value.status_code == 409
    assert "尚未安装" in ei.value.detail


def test_api_rollback_without_backup(api_rt):
    api_rt()
    with pytest.raises(HTTPException) as ei:
        llama_api.engine_rollback()
    assert ei.value.status_code == 409
    assert "备份" in ei.value.detail


def test_api_rollback_stops_engine_and_starts_task(api_rt):
    r = api_rt(state="running")
    bak = Path(r.engine_dir).with_name("engine.bak-" + catalog.REPO_TAG)
    bak.mkdir()
    (bak / "llama-server.exe").write_bytes(b"OLD")

    result = llama_api.engine_rollback()

    assert result["ok"]
    assert r.engine.stopped == 1
    assert r.downloader.started[0] == "rollback"
    assert any("已切回上一代引擎" in line for line in r.logs.lines)
