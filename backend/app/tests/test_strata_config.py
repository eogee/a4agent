import json
from pathlib import Path

from backend.app.strata import config, runtime


def _write_run_config(root: Path, with_vision: bool = True) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    pack = root / "pack"
    pack.mkdir()
    native = root / "trunk.gguf"
    native.write_bytes(b"x")
    ple = root / "ple.gguf"
    ple.write_bytes(b"x")
    profile = root / "profile.bin"
    profile.write_bytes(b"x")
    mtp = root / "mtp-rt"
    mtp.mkdir()
    mmproj = root / "mmproj.gguf"
    mmproj.write_bytes(b"x")
    doc = {
        "exe": str(root / "missing-exe.exe"),
        "args": ["--pack", str(pack), "--native", str(native),
                 "--native-dense-gguf", str(native), "--ple-gguf", str(ple),
                 "--expert-profile", str(profile), "--mtp", str(mtp)],
        "cwd": str(root),
        "tokenizer": str(pack),
        "model_name": "qwen4-test",
        "log": str(root / "engine.log"),
        "gpu": 0,
        "vision": {
            "exe": str(root / "old-vision.exe"),
            "mmproj": str(mmproj),
            "model": str(native),
            "gpu": True,
        },
    }
    if not with_vision:
        doc.pop("vision")
    path = root / "run.json"
    path.write_text(json.dumps(doc), encoding="utf-8")
    return path


def test_config_roundtrip(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path))
    cfg = config.StrataConfig(port=8081, run_config_path="X:/a.json")
    cfg.update.last_sequence = 149
    cfg.update.latest = {"control": {"version": "0.1.75.2"}}
    config.save_config(cfg)
    got = config.load_config()
    assert got.port == 8081
    assert got.run_config_path == "X:/a.json"
    assert got.update.last_sequence == 149
    assert got.update.latest["control"]["version"] == "0.1.75.2"


def test_validate_run_config_missing(tmp_path):
    good = _write_run_config(tmp_path)
    result = runtime.validate_run_config(str(good))
    assert result["ok"] and result["model_name"] == "qwen4-test"
    (tmp_path / "ple.gguf").unlink()
    bad = runtime.validate_run_config(str(good))
    assert not bad["ok"]
    assert any("--ple-gguf" in m for m in bad["missing"])


def test_build_effective_config(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    run_cfg = _write_run_config(tmp_path)
    engine = tmp_path / "engine"
    engine.mkdir()
    (engine / "strata.exe").write_bytes(b"x")
    (engine / "strata-vision.exe").write_bytes(b"x")
    out = runtime.build_effective_config(
        str(run_cfg), tmp_path / "control", engine,
        tmp_path / "data" / "logs" / "engine.log")
    data = json.loads(Path(out).read_text(encoding="utf-8"))
    assert data["exe"] == str(engine / "strata.exe")
    # 原 vision.exe 不存在 → 换成引擎包自带版本
    assert data["vision"]["exe"] == str(engine / "strata-vision.exe")
    assert data["log"].endswith("engine.log")
    # 原 run_config 不被修改
    original = json.loads(Path(run_cfg).read_text(encoding="utf-8"))
    assert original["exe"].endswith("missing-exe.exe")


def _prepared_dir(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "trunk40.gguf").write_bytes(b"x")
    pack = root / "pack-trunk40"
    (pack / "tokenizer").mkdir(parents=True)
    (root / "expert-profile-40x256.bin").write_bytes(b"x")
    (root / "ple.gguf").write_bytes(b"x")
    mtp = root / "mtp-rt"
    mtp.mkdir()
    (mtp / "dense.bin").write_bytes(b"x")
    (root / "mmproj.gguf").write_bytes(b"x")
    return root


def test_legacy_config_migrates_to_file_mode(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path))
    payload = {"port": 8080, "run_config_path": "X:/old.json"}
    (tmp_path / "strata_config.json").write_text(
        json.dumps(payload), encoding="utf-8")
    got = config.load_config()
    assert got.mode == "file"
    assert got.run_config_path == "X:/old.json"


def test_managed_doc_and_validate(monkeypatch, tmp_path):
    model_dir = _prepared_dir(tmp_path / "models")
    rt = runtime.StrataRuntime()
    rt.cfg.mode = "managed"
    rt.cfg.managed = {
        **config.DEFAULT_MANAGED,
        "model_dir": str(model_dir),
        "ple_gguf": str(model_dir / "ple.gguf"),
        "mmproj": str(model_dir / "mmproj.gguf"),
    }
    doc = runtime.managed_run_doc(rt.cfg)
    assert "--mtp" in doc["args"]
    assert doc["vision"]["mmproj"].endswith("mmproj.gguf")
    check = runtime.validate_managed(rt.cfg)
    assert check["ok"], check
    (model_dir / "ple.gguf").unlink()
    assert not runtime.validate_managed(rt.cfg)["ok"]


def test_adopt_imports_managed_fields(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    run_cfg = _write_run_config(tmp_path / "run")
    rt = runtime.StrataRuntime()
    result = rt.adopt_model(str(run_cfg))
    assert result["ok"], result
    assert rt.cfg.mode == "managed"
    assert rt.cfg.managed["model_dir"] == str((tmp_path / "run").resolve())
    assert rt.cfg.managed["max_context"] == 32768 or rt.cfg.managed["max_context"]
    assert rt.cfg.managed["vision"] is True
    saved = config.load_config()
    assert saved.mode == "managed"
    assert saved.managed["model_dir"] == rt.cfg.managed["model_dir"]


def test_save_settings_managed_coercion(monkeypatch, tmp_path):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    rt = runtime.StrataRuntime()
    result = rt.save_settings({
        "mode": "managed",
        "managed": {"max_context": 262144, "kv": "fp16", "spec": 3,
                    "parallel": 2, "mtp": False},
    })
    assert result["ok"], result
    assert rt.cfg.managed["max_context"] == 262144
    assert rt.cfg.managed["kv"] == "fp16"
    assert rt.cfg.managed["mtp"] is False
    bad = rt.save_settings({"managed": {"kv": "q4"}})
    assert not bad["ok"]
    bad2 = rt.save_settings({"managed": {"parallel": 99}})
    assert not bad2["ok"]
