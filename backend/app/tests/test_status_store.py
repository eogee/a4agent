"""A 侧状态存储测试：序号去重、每会话取最新、提醒去重、旧事件静默、留存清理。"""
import time

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from backend.app import database
from backend.app.devices import status_schema, status_store
from backend.app.models import DeviceStatus


@pytest.fixture
def db(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'status.db'}")
    DeviceStatus.__table__.create(bind=engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _payload(session_id="s1", seq=1, ts=100.0,
             event="hook.stop", state="done"):
    return {
        "session_id": session_id, "seq": seq, "event": event,
        "state": state, "agent": "Claude Code", "workspace": "proj",
        "summary": "ok", "ts": ts,
    }


def test_upsert_newer_and_discard_older(db):
    now = time.time()
    changed, notify = status_store.upsert("pc-b", _payload(seq=2, ts=now), db)
    assert (changed, notify) == (True, True)
    changed, notify = status_store.upsert("pc-b", _payload(seq=1, ts=100), db)
    assert (changed, notify) == (False, False)
    sessions = status_store.list_sessions("pc-b", db=db)
    assert len(sessions) == 1
    assert sessions[0]["ts"] == now
    assert sessions[0]["event_label"] == "任务完成"


def test_list_sessions_latest_per_session(db):
    status_store.upsert("pc-b", _payload(
        session_id="s1", seq=1, ts=100, event="hook.question"), db)
    status_store.upsert("pc-b", _payload(
        session_id="s1", seq=2, ts=200, event="hook.stop"), db)
    status_store.upsert("pc-b", _payload(
        session_id="s2", seq=1, ts=150, event="hook.permission"), db)
    sessions = status_store.list_sessions("pc-b", db=db)
    assert [s["session_id"] for s in sessions] == ["s1", "s2"]
    assert sessions[0]["event"] == "hook.stop"
    assert sessions[0]["event_label"] == "任务完成"
    assert sessions[0]["state_label"] == "已完成"


def test_stale_flag(db):
    now = time.time()
    status_store.upsert("pc-b", _payload(ts=now - 60), db)
    assert status_store.list_sessions("pc-b", db=db)[0]["stale"] is True


def test_notify_only_for_key_events_and_after_notified_seq(db):
    """seq / notified_seq 判定：用非 stop 事件验证，避免撞上 stop 合并窗口。"""
    now = time.time()
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=1, ts=now, event="hook.foo"), db)
    assert changed and not notify
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=2, ts=now, event="hook.permission",
                         state="waiting"), db)
    assert changed and notify
    status_store.mark_notified("pc-b", "s1", 2, db)
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=3, ts=now, event="hook.permission",
                         state="waiting"), db)
    assert changed and notify
    status_store.mark_notified("pc-b", "s1", 3, db)
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=3, ts=now, event="hook.permission",
                         state="waiting"), db)
    assert not changed and not notify


def test_first_insert_old_event_is_stored_but_silent(db):
    """场景 a：首次插入的旧 hook.stop（积压一天）入库但不再提醒。"""
    now = time.time()
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=1, ts=now - 86400), db)
    assert (changed, notify) == (True, False)
    sessions = status_store.list_sessions("pc-b", db=db)
    assert [s["event"] for s in sessions] == ["hook.stop"]


def test_first_insert_fresh_key_event_notifies(db):
    """场景 b：首次插入的新关键事件正常提醒。"""
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=1, ts=time.time()), db)
    assert (changed, notify) == (True, True)


def test_first_insert_old_non_key_event_is_silent(db):
    """场景 c：旧事件且非关键事件不提醒。"""
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=1, ts=time.time() - 86400, event="hook.foo",
                         state="running"), db)
    assert (changed, notify) == (True, False)


def test_first_insert_invalid_ts_treated_as_old(db):
    """ts 非法/缺失按旧事件处理：入库但不提醒。"""
    payload = _payload(seq=1, ts=time.time(), session_id="s1")
    payload["ts"] = "not-a-number"
    changed, notify = status_store.upsert("pc-b", payload, db)
    assert (changed, notify) == (True, False)
    payload = _payload(seq=1, ts=time.time(), session_id="s2")
    payload.pop("ts")
    changed, notify = status_store.upsert("pc-b", payload, db)
    assert (changed, notify) == (True, False)


def test_duplicate_stop_within_window_is_merged(db):
    """场景 d：30 秒内两次 hook.stop（seq 1→2）只提醒第一条，seq 仍更新。"""
    now = time.time()
    changed, notify = status_store.upsert("pc-b", _payload(seq=1, ts=now), db)
    assert (changed, notify) == (True, True)
    status_store.mark_notified("pc-b", "s1", 1, db)
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=2, ts=now + 1), db)
    assert (changed, notify) == (True, False)
    row = (db.query(DeviceStatus)
           .filter(DeviceStatus.device == "pc-b").one())
    assert row.seq == 2
    assert (row.notified_seq or 0) == 1
    sessions = status_store.list_sessions("pc-b", db=db)
    assert sessions[0]["ts"] == now + 1


def test_stop_after_window_notifies_again(db):
    """场景 e：超过 30 秒后再次 hook.stop 重新提醒。"""
    now = time.time()
    changed, notify = status_store.upsert("pc-b", _payload(seq=1, ts=now), db)
    assert (changed, notify) == (True, True)
    status_store.mark_notified("pc-b", "s1", 1, db, now=now - 31)
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=2, ts=now + 1), db)
    assert (changed, notify) == (True, True)


def test_non_stop_key_event_not_limited_by_window(db):
    """场景 f：窗口内的非 stop 关键事件（hook.permission）照常提醒。"""
    now = time.time()
    changed, notify = status_store.upsert("pc-b", _payload(seq=1, ts=now), db)
    assert (changed, notify) == (True, True)
    status_store.mark_notified("pc-b", "s1", 1, db)
    changed, notify = status_store.upsert(
        "pc-b", _payload(seq=2, ts=now + 1, event="hook.permission",
                         state="waiting"), db)
    assert (changed, notify) == (True, True)


def test_list_sessions_unaffected_by_notify_rules(db):
    """场景 g：提醒口径变化不影响列表展示，最新行照常可读。"""
    now = time.time()
    status_store.upsert("pc-b", _payload(
        session_id="s1", seq=1, ts=now - 86400, event="hook.stop"), db)
    status_store.upsert("pc-b", _payload(
        session_id="s1", seq=2, ts=now, event="hook.permission",
        state="waiting"), db)
    sessions = status_store.list_sessions("pc-b", db=db)
    assert len(sessions) == 1
    assert sessions[0]["session_id"] == "s1"
    assert sessions[0]["event"] == "hook.permission"
    assert sessions[0]["event_label"] == "权限申请"
    assert sessions[0]["state_label"] == "等待处理"
    assert sessions[0]["age_seconds"] < 60


def test_cleanup_removes_old_rows(db):
    now = time.time()
    status_store.upsert("pc-b", _payload(
        session_id="old", ts=now - 8 * 86400), db)
    status_store.upsert("pc-b", _payload(session_id="new", ts=now), db)
    status_store.cleanup(now=now, db=db)
    sessions = status_store.list_sessions("pc-b", db=db)
    assert [s["session_id"] for s in sessions] == ["new"]


def test_cleanup_enforces_max_rows(db, monkeypatch):
    monkeypatch.setattr(status_schema, "MAX_ROWS_PER_DEVICE", 2)
    now = time.time()
    for i in range(3):
        status_store.upsert("pc-b", _payload(
            session_id=f"s{i}", ts=now + i), db)
    status_store.cleanup(now=now + 10, db=db)
    sessions = status_store.list_sessions("pc-b", db=db)
    assert len(sessions) == 2


def test_ensure_schema_adds_notified_at_to_old_device_status(tmp_path,
                                                             monkeypatch):
    """旧库 device_status 无 notified_at：ensure_schema 补列且历史行默认 0。

    手工建最小旧表再跑迁移，是「create_all 不会修改已存在表」的回归路径；
    configurations 也必须有（_migrate_targets_v2 会扫它）；providers 迁移没有
    表存在性守卫，旧库场景也需建最小表。
    """
    engine = create_engine(f"sqlite:///{tmp_path / 'old-status.db'}")
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE device_status ("
            "id INTEGER PRIMARY KEY, device VARCHAR(100) NOT NULL,"
            "session_id VARCHAR(200) NOT NULL, seq INTEGER, event VARCHAR(50),"
            "state VARCHAR(20), agent VARCHAR(50), workspace VARCHAR(200),"
            "summary TEXT, ts FLOAT, notified_seq INTEGER, updated_at DATETIME)"
        ))
        conn.execute(text(
            "CREATE TABLE configurations (id INTEGER PRIMARY KEY, targets VARCHAR(50))"
        ))
        conn.execute(text(
            "CREATE TABLE providers (id INTEGER PRIMARY KEY, name VARCHAR(100))"
        ))
        conn.execute(text(
            "INSERT INTO device_status (id, device, session_id, seq) "
            "VALUES (1, 'pc-b', 's1', 3)"
        ))
    monkeypatch.setattr(database, "engine", engine)

    database.ensure_schema()

    cols = {row[1] for row in engine.connect().execute(
        text("PRAGMA table_info(device_status)"))}
    assert "notified_at" in cols
    with engine.connect() as conn:
        assert conn.execute(
            text("SELECT notified_at FROM device_status WHERE id=1")
        ).scalar_one() == 0
