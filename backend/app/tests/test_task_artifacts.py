"""任务产出文件采集：路径规范化、spool 摄取、引擎适配、接口白名单。"""
import json
from datetime import datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.app import task_artifacts
from backend.app.database import Base
from backend.app.models import AgentTask, TaskArtifact


@pytest.fixture()
def env(tmp_path, monkeypatch):
    spool = tmp_path / "spool"
    monkeypatch.setenv("A4AGENT_HOOK_SPOOL", str(spool))
    engine = create_engine(f"sqlite:///{tmp_path / 'art.db'}")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    monkeypatch.setattr(task_artifacts, "SessionLocal", Session)
    task_artifacts._offsets.clear()
    db = Session()
    yield {"db": db, "spool": spool, "Session": Session, "tmp": tmp_path}
    db.close()


def _task(db, workdir, **kw):
    task = AgentTask(
        prompt="p", tool=kw.pop("tool", "claude"), working_dir=str(workdir),
        status="success",
        started_at=kw.pop("started_at", datetime.now() - timedelta(seconds=5)),
        finished_at=datetime.now(),
    )
    for key, value in kw.items():
        setattr(task, key, value)
    db.add(task)
    db.commit()
    db.refresh(task)
    return task


def _write(path, text="x"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


# ---------------- 路径规范化 ----------------

def test_normalize_inside_and_relative(env):
    work = env["tmp"] / "work"
    work.mkdir()
    inside = _write(work / "a.txt")
    assert task_artifacts.normalize_path(str(inside), str(work)) == str(inside)
    assert task_artifacts.normalize_path("a.txt", str(work)) == str(inside)
    assert task_artifacts.normalize_path("A.TXT", str(work))  # 大小写不敏感


def test_normalize_rejects_outside_and_escape(env):
    work = env["tmp"] / "work"
    work.mkdir()
    outside = _write(env["tmp"] / "other.txt")
    assert task_artifacts.normalize_path(str(outside), str(work)) is None
    assert task_artifacts.normalize_path("..\\other.txt", str(work)) is None
    assert task_artifacts.normalize_path("", str(work)) is None


# ---------------- 入库与判定 ----------------

def test_record_paths_created_modified_and_missing(env):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    fresh = _write(work / "new.txt")
    task = _task(db, work, started_at=datetime.now() - timedelta(seconds=30))
    added = task_artifacts.record_paths(
        db, task, [str(fresh), str(work / "missing.txt")], "hook")
    db.commit()
    assert added == 1
    row = db.query(TaskArtifact).filter_by(task_id=task.id).one()
    assert row.action == "created"

    # 未来开始时间 → 现有文件一律按 modified
    task2 = _task(db, work, started_at=datetime.now() + timedelta(hours=1))
    added = task_artifacts.record_paths(db, task2, [str(fresh)], "pi")
    db.commit()
    assert added == 1
    row2 = db.query(TaskArtifact).filter_by(task_id=task2.id).one()
    assert row2.action == "modified"


def test_record_paths_dedupes_and_caps(env, monkeypatch):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    files = [_write(work / f"f{i}.txt") for i in range(3)]
    task = _task(db, work)
    monkeypatch.setattr(task_artifacts, "MAX_ARTIFACTS", 2)
    added = task_artifacts.record_paths(db, task, [str(f) for f in files], "hook")
    db.commit()
    assert added == 2
    added = task_artifacts.record_paths(db, task, [str(files[0])], "hook")
    db.commit()
    assert added == 0


# ---------------- spool 摄取 ----------------

def test_ingest_spool_task_file(env):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    f = _write(work / "a.txt")
    task = _task(db, work)
    spool = env["spool"]
    spool.mkdir(exist_ok=True)
    lines = [
        json.dumps({"task_id": task.id, "agent": "claude", "tool": "Write",
                    "paths": [str(f)], "session_id": "s1", "content": "SECRET"}),
        "not-json",
        json.dumps({"task_id": 9999, "paths": [str(f)]}),  # 不存在的任务
        json.dumps({"task_id": task.id, "agent": "claude", "paths": ["..\\x.txt"]}),
    ]
    (spool / f"{task.id}.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    added = task_artifacts.ingest_task(task.id)
    assert added == 1
    row = db.query(TaskArtifact).filter_by(task_id=task.id).one()
    assert row.path == str(f) and row.source == "claude" and row.session_id == "s1"
    # 增量：再摄取不重复
    assert task_artifacts.ingest_task(task.id) == 0


def test_spool_event_roundtrip(env):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    f = _write(work / "a.txt")
    task = _task(db, work)
    added = task_artifacts.spool_event(task.id, "opencode", [str(f)])
    assert added == 1
    assert task_artifacts.ingest_task_into(db, task.id) == 1
    row = db.query(TaskArtifact).filter_by(task_id=task.id).one()
    assert row.source == "opencode" and row.path == str(f)


# ---------------- 引擎适配 ----------------

def test_paths_from_pi_events():
    content = "\n".join([
        json.dumps({"type": "message_update", "assistantMessageEvent": {
            "type": "toolcall_end",
            "toolCall": {"name": "write", "arguments": {"path": "C:\\w\\a.md"}}}}),
        json.dumps({"type": "message_end", "message": {"content": [
            {"type": "toolCall", "name": "edit", "arguments": {"path": "C:\\w\\b.md"}}]}}),
    ])
    assert task_artifacts.paths_from_pi(content) == ["C:\\w\\a.md", "C:\\w\\b.md"]


def test_paths_from_codex_file_change_and_shell():
    content = "\n".join([
        json.dumps({"type": "item.completed", "item": {
            "type": "file_change", "changes": [{"path": "src/a.rs"}]}}),
        json.dumps({"type": "item.completed", "item": {
            "type": "command_execution",
            "command": "powershell -Command \"'ok' | Out-File -FilePath pf2.txt -Encoding UTF8\""}}),
    ])
    paths = task_artifacts.paths_from_codex(content)
    assert "src/a.rs" in paths and "pf2.txt" in paths


def test_paths_from_codex_shell_false_positive_dropped_on_record(env):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    real = _write(work / "real.txt")
    task = _task(db, work)
    content = json.dumps({"type": "item.completed", "item": {
        "type": "command_execution",
        "command": f"echo x > {real.name} ; echo y > not-exists.txt"}})
    added = task_artifacts.collect_for_task(task)
    # 不通过 spool；用适配器路径写入 output 文件
    out = env["tmp"] / "out.jsonl"
    out.write_text(content, encoding="utf-8")
    task.tool = "codex"
    task.output_path = str(out)
    db.commit()
    added = task_artifacts.collect_for_task(task)
    assert added == 1
    assert db.query(TaskArtifact).filter_by(task_id=task.id).one().path == str(real)


def test_collect_for_task_pi(env):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    f = _write(work / "a.md")
    out = env["tmp"] / "pi.jsonl"
    out.write_text(json.dumps({"type": "message_update", "assistantMessageEvent": {
        "type": "toolcall_end",
        "toolCall": {"name": "write", "arguments": {"path": str(f)}}}}), encoding="utf-8")
    task = _task(db, work, tool="pi")
    task.output_path = str(out)
    db.commit()
    assert task_artifacts.collect_for_task(task) == 1


def test_paths_from_zcode_tool_calls():
    content = json.dumps({"text": "done", "toolCalls": [
        {"name": "write", "arguments": {"path": "C:\\w\\a.md"}},
        {"name": "read", "arguments": {"path": "C:\\w\\ignored.md"}},
    ]})
    assert task_artifacts.paths_from_zcode(content) == ["C:\\w\\a.md"]


def test_paths_from_opencode_tool_parts():
    messages = [{"type": "assistant", "content": [
        {"type": "tool", "tool": "write", "state": {"input": {"filePath": "C:\\w\\a.md"}}},
        {"type": "text", "text": "ok"},
    ]}]
    assert task_artifacts.paths_from_opencode(messages) == ["C:\\w\\a.md"]


def test_spool_emit_script_writes_metadata_only(env):
    import os
    import subprocess
    import sys
    from pathlib import Path

    script = Path(__file__).resolve().parents[1] / "hooks" / "spool_emit.py"
    spool = env["spool"]
    spool.mkdir(exist_ok=True)
    payload = json.dumps({
        "hook_event_name": "PostToolUse", "tool_name": "Write",
        "tool_input": {"file_path": "C:\\w\\a.txt", "content": "SECRET"},
        "session_id": "s1", "cwd": "C:\\w",
    })
    proc = subprocess.run(
        [sys.executable, str(script), "claude"],
        input=payload.encode("utf-8"), capture_output=True,
        env={**os.environ, "A4AGENT_TASK_ID": "7",
             "A4AGENT_HOOK_SPOOL": str(spool)},
    )
    assert proc.returncode == 0
    line = (spool / "7.jsonl").read_text(encoding="utf-8").strip()
    record = json.loads(line)
    assert record["paths"] == ["C:\\w\\a.txt"]
    assert record["agent"] == "claude" and record["session_id"] == "s1"
    assert "SECRET" not in line


# ---------------- 查询与接口 ----------------

def test_list_for_task_filters_missing(env):
    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    keep = _write(work / "keep.txt")
    gone = _write(work / "gone.txt")
    task = _task(db, work)
    task_artifacts.record_paths(db, task, [str(keep), str(gone)], "hook")
    db.commit()
    gone.unlink()
    items = task_artifacts.list_for_task(db, task)
    assert [i["path"] for i in items] == [str(keep)]
    assert items[0]["rel"] == "keep.txt"
    assert items[0]["kind"] == "created"


def test_open_artifact_whitelist(env, monkeypatch):
    from backend.app.api.v1 import tasks as tasks_api

    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    inside = _write(work / "a.txt")
    outside = _write(env["tmp"] / "out.txt")
    task = _task(db, work)
    task_artifacts.record_paths(db, task, [str(inside)], "hook")
    db.commit()

    with pytest.raises(HTTPException) as exc:
        tasks_api.open_artifact(task.id, {"path": str(outside)}, db)
    assert exc.value.status_code in (400, 404)

    opened = []
    monkeypatch.setattr(tasks_api.os, "startfile", lambda p: opened.append(p), raising=False)
    result = tasks_api.open_artifact(task.id, {"path": str(inside)}, db)
    assert result["opened"] == str(inside) and opened == [str(inside)]


def test_task_detail_includes_artifacts(env):
    from backend.app.api.v1 import tasks as tasks_api

    db = env["db"]
    work = env["tmp"] / "work"
    work.mkdir()
    f = _write(work / "a.txt")
    task = _task(db, work)
    task_artifacts.record_paths(db, task, [str(f)], "hook")
    db.commit()
    payload = tasks_api.task_detail(task.id, db)
    assert [a["path"] for a in payload["artifacts"]] == [str(f)]
