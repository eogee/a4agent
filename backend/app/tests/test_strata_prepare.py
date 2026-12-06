import json
from pathlib import Path
from types import SimpleNamespace

from backend.app.strata import prepare


def _fake_control(tmp_path):
    control = tmp_path / "control"
    (control / "python").mkdir(parents=True)
    (control / "python" / "python.exe").write_bytes(b"MZ")
    (control / "tools").mkdir()
    for name in ("qwen4_split_gguf.py", "iq_pack.py", "mtp_qwen4_rt.py"):
        (control / "tools" / name).write_text("# stub", encoding="utf-8")
    return control


def _setup(monkeypatch, tmp_path, engine=None):
    control = _fake_control(tmp_path)
    rt = SimpleNamespace(control_dir=lambda: control, engine_dir=lambda: engine)
    monkeypatch.setattr(prepare.runtime_mod, "runtime", lambda: rt)
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(prepare, "_free_bytes", lambda p: 10 ** 12)
    monkeypatch.setattr(prepare, "MIN_FREE_BYTES", 1)
    monkeypatch.setattr(prepare, "TRUNK_MIN_BYTES", 1)
    monkeypatch.setattr(prepare, "PACK_DENSE_MIN_BYTES", 1)
    monkeypatch.setattr(prepare, "PROFILE_MIN_BYTES", 1)
    monkeypatch.setattr(prepare, "MTP_FILE_MIN_BYTES", 1)
    return control


def _inputs(tmp_path):
    src = tmp_path / "src.gguf"
    src.write_bytes(b"x")
    mtp = tmp_path / "mtp.gguf"
    mtp.write_bytes(b"x")
    mm = tmp_path / "mm.gguf"
    mm.write_bytes(b"x")
    return src, mtp, mm


def _fake_tool(self, ctx, args, log):
    first = Path(args[0]).name
    out = Path(args[args.index("--out") + 1])
    if first == "qwen4_split_gguf.py":
        out.write_bytes(b"trunk")
    elif first == "iq_pack.py":
        out.mkdir()
        (out / "index.txt").write_text("x", encoding="utf-8")
        (out / "dense.bin").write_bytes(b"d")
        (out / "tokenizer").mkdir()
    elif first == "make_profile.py":
        out.write_bytes(b"p" * 16)
    elif first == "mtp_qwen4_rt.py":
        out.mkdir()
        (out / "dense.bin").write_bytes(b"d")
        (out / "experts.bin").write_bytes(b"e")
    else:
        raise AssertionError(f"unexpected tool {first}")


def _params(tmp_path, src, mtp=None, mm=None, model="qwen4-test"):
    return {"source_gguf": str(src), "out_dir": str(tmp_path / "out"),
            "mtp_gguf": str(mtp) if mtp else "", "mmproj": str(mm) if mm else "",
            "model_name": model}


def _run_job(monkeypatch, job):
    monkeypatch.setattr(prepare.PrepareJob, "_tool", _fake_tool)
    job._thread.join(timeout=10)


def test_prepare_full_run(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path, engine=tmp_path / "engine")
    src, mtp, mm = _inputs(tmp_path)
    job = prepare.PrepareJob()
    result = job.start(_params(tmp_path, src, mtp, mm))
    assert result["ok"], result
    _run_job(monkeypatch, job)
    progress = job.progress()
    assert progress["done"] and not progress["running"], progress
    assert progress["error"] == ""
    cfg = Path(progress["run_config_path"])
    assert cfg.is_file()
    doc = json.loads(cfg.read_text(encoding="utf-8"))
    assert "--mtp" in doc["args"]
    assert doc["vision"]["mmproj"] == str(mm.resolve())
    assert doc["model_name"] == "qwen4-test"
    assert progress["stage_index"] == len(progress["stages"]) - 1


def test_refuses_existing_targets(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    src, _mtp, _mm = _inputs(tmp_path)
    out = tmp_path / "out"
    out.mkdir()
    (out / prepare.TRUNK_NAME).write_bytes(b"x")
    job = prepare.PrepareJob()
    result = job.start(_params(tmp_path, src))
    assert not result["ok"]
    assert "已存在同名产物" in result["error"]


def test_disk_shortage(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    monkeypatch.setattr(prepare, "MIN_FREE_BYTES", 10 ** 18)
    src, _mtp, _mm = _inputs(tmp_path)
    job = prepare.PrepareJob()
    result = job.start(_params(tmp_path, src))
    assert not result["ok"]
    assert "磁盘剩余不足" in result["error"]


def test_failure_cleans_created(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    src, _mtp, _mm = _inputs(tmp_path)

    def failing(self, ctx, args, log):
        first = Path(args[0]).name
        if first == "qwen4_split_gguf.py":
            _fake_tool(self, ctx, args, log)
            return
        raise RuntimeError("iq_pack 崩溃")

    monkeypatch.setattr(prepare.PrepareJob, "_tool", failing)
    job = prepare.PrepareJob()
    assert job.start(_params(tmp_path, src))["ok"]
    job._thread.join(timeout=10)
    progress = job.progress()
    assert not progress["done"]
    assert "iq_pack" in progress["error"]
    assert not (tmp_path / "out" / prepare.TRUNK_NAME).exists()


def test_cancel_cleans_created(monkeypatch, tmp_path):
    _setup(monkeypatch, tmp_path)
    src, _mtp, _mm = _inputs(tmp_path)

    def cancelling(self, ctx, args, log):
        if Path(args[0]).name == "qwen4_split_gguf.py":
            _fake_tool(self, ctx, args, log)
            raise prepare.Cancelled()
        raise AssertionError("should not reach")

    monkeypatch.setattr(prepare.PrepareJob, "_tool", cancelling)
    job = prepare.PrepareJob()
    assert job.start(_params(tmp_path, src))["ok"]
    job._thread.join(timeout=10)
    progress = job.progress()
    assert progress["error"] == "已取消"
    assert not (tmp_path / "out" / prepare.TRUNK_NAME).exists()
