from types import SimpleNamespace

from backend.app.strata import config, feed, update


def _fake_rt(tmp_path, control="", engine=""):
    cfg = config.StrataConfig(run_config_path=str(tmp_path / "run.json"))
    cfg.update.feed_url = "http://x/strata-feed.json"
    rt = SimpleNamespace(
        cfg=cfg, state="stopped",
        control_version=lambda: control,
        engine_version=lambda: engine,
        stop=lambda: None,
        store=lambda: SimpleNamespace(prune=lambda keep: None),
    )
    return rt


def _feed_doc():
    return {
        "schema_version": 1, "sequence": 149,
        "control": {"version": "0.1.75.2", "packages": [
            {"platform": "windows-x86_64", "size": 100, "sha256": "a" * 64,
             "url": "control.zip"}]},
        "shape_engines": {"packages": [
            {"shape": "q4_lite", "platform": "windows-x86_64",
             "backend": "cuda", "variant": "cuda12", "version": "0.1.75.1",
             "min_driver": {"nvidia": "576.02"}, "size": 200,
             "sha256": "b" * 64, "url": "engine.tar.gz"}]},
    }


def test_check_finds_update_and_persists_sequence(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    rt = _fake_rt(tmp_path)
    up = update.Updater(rt)
    monkeypatch.setattr(feed, "load",
                        lambda url, last_sequence=None, proxy="": _feed_doc())
    monkeypatch.setattr(feed, "nvidia_driver_major", lambda: 610)
    info = up.check(force=True)
    assert info["error"] == ""
    assert info["update_available"] and info["can_update"]
    assert info["latest"]["engine"]["variant"] == "cuda12"
    assert rt.cfg.update.last_sequence == 149
    saved = config.load_config()
    assert saved.update.last_sequence == 149
    # 24h 缓存：不调用 feed.load 也能命中
    monkeypatch.setattr(feed, "load", lambda *a, **k: (_ for _ in ()).throw(
        AssertionError("should use cache")))
    again = up.check(force=False)
    assert again["update_available"]


def test_check_no_update_when_versions_equal(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    rt = _fake_rt(tmp_path, control="0.1.75.2", engine="0.1.75.1")
    up = update.Updater(rt)
    monkeypatch.setattr(feed, "load",
                        lambda url, last_sequence=None, proxy="": _feed_doc())
    monkeypatch.setattr(feed, "nvidia_driver_major", lambda: 610)
    info = up.check(force=True)
    assert not info["update_available"]


def test_check_surfaces_feed_error(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    rt = _fake_rt(tmp_path)
    up = update.Updater(rt)

    def boom(url, last_sequence=None, proxy=""):
        raise feed.FeedError("签名与内容不匹配")

    monkeypatch.setattr(feed, "load", boom)
    info = up.check(force=True)
    assert "签名" in info["error"]
    assert not info["update_available"]


def test_applied_availability_rules():
    assert update.Updater._available(
        {"control": "", "engine": ""},
        {"control": {"version": "0.1.75.2"}, "engine": {"version": "0.1.75.1"}})
    assert not update.Updater._available(
        {"control": "0.1.75.2", "engine": "0.1.75.1"},
        {"control": {"version": "0.1.75.2"}, "engine": {"version": "0.1.75.1"}})
    assert update.Updater._available(
        {"control": "0.1.74", "engine": "0.1.75.1"},
        {"control": {"version": "0.1.75.2"}, "engine": {"version": "0.1.75.1"}})


def test_trial_doc_managed_ready(monkeypatch, tmp_path):
    rt = _fake_rt(tmp_path)
    rt.cfg.mode = "managed"
    up = update.Updater(rt)
    monkeypatch.setattr(update.runtime_mod, "validate_managed",
                        lambda cfg: {"ok": True, "missing": [],
                                     "model_name": "m"})
    monkeypatch.setattr(update.runtime_mod, "managed_run_doc",
                        lambda cfg: {"args": ["--x"]})
    doc, reason = up._trial_doc()
    assert doc == {"args": ["--x"]} and reason == ""


def test_trial_doc_managed_missing_skips(monkeypatch, tmp_path):
    rt = _fake_rt(tmp_path)
    rt.cfg.mode = "managed"
    up = update.Updater(rt)
    monkeypatch.setattr(update.runtime_mod, "validate_managed",
                        lambda cfg: {"ok": False,
                                     "missing": ["缺少模型目录"],
                                     "model_name": ""})
    doc, reason = up._trial_doc()
    assert doc is None and "缺少模型目录" in reason


def test_trial_doc_file_mode(monkeypatch, tmp_path):
    rt = _fake_rt(tmp_path)
    rt.cfg.mode = "file"
    rt.cfg.run_config_path = ""
    up = update.Updater(rt)
    doc, reason = up._trial_doc()
    assert doc is None and "尚未配置" in reason
    cfgp = tmp_path / "r.json"
    cfgp.write_text("{}", encoding="utf-8")
    rt.cfg.run_config_path = str(cfgp)
    monkeypatch.setattr(update.runtime_mod, "validate_doc",
                        lambda d: {"ok": False, "missing": ["x"],
                                   "model_name": ""})
    doc, reason = up._trial_doc()
    assert doc is None and "不完整" in reason
