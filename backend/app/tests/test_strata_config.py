import json
from pathlib import Path

from backend.app.strata import config, runtime


def _write_run_config(root: Path, with_vision: bool = True) -> Path:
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
