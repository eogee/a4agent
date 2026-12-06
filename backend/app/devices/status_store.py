"""A 侧状态存储：sqlite 表 device_status，按 (device, session_id) 唯一。"""
import time
from datetime import datetime

from ..database import SessionLocal
from ..models import DeviceStatus
from . import status_schema

# 首次入库的旧事件阈值（秒）：对端积压的旧 hook.stop 在首次拉取时会一次性
# 补发，如果照单提醒就是第三阶段的通知风暴；事件时间早于该阈值只入库不提醒。
NOTIFY_MAX_AGE_SECONDS = 600
# 同一 (device, session_id) 的 hook.stop 合并窗口（秒）：窗口内 seq 递增的
# 重复 stop 只提醒第一条，仍入库并更新 seq。
NOTIFY_DEDUPE_SECONDS = 30


def _event_ts(payload: dict):
    """取事件时间戳；非法/缺失返回 None（按旧事件处理）。"""
    try:
        return float(payload.get("ts"))
    except (TypeError, ValueError):
        return None


def _fresh_enough(payload: dict, now: float) -> bool:
    """事件时间是否足够新；ts 非法/缺失按旧事件处理（不提醒）。"""
    ts = _event_ts(payload)
    return ts is not None and (now - ts) <= NOTIFY_MAX_AGE_SECONDS


def _apply(row: DeviceStatus, payload: dict) -> None:
    row.seq = payload["seq"]
    row.event = payload["event"]
    row.state = payload["state"]
    row.agent = payload["agent"]
    row.workspace = payload["workspace"]
    row.summary = payload["summary"]
    row.ts = _event_ts(payload) or 0
    row.updated_at = datetime.now()


def upsert(device: str, payload: dict, db=None):
    """写入或更新一条状态，返回 (changed, should_notify)。

    - 同一 (device, session_id) 只保留 seq 最大的一条，旧值直接丢弃；
    - 首次插入照常入库，但只在「关键事件且事件时间足够新」时提醒，
      避免对端积压的旧状态在首次同步时掀起通知风暴；
    - 更新时仍按 seq / notified_seq 判定提醒，另把 30 秒内重复的
      hook.stop（seq 递增）合并为一条；非 hook.stop 的关键事件不受该窗口限制；
    - changed 只表示入库成功，与是否提醒无关。
    """
    own = db is None
    db = db or SessionLocal()
    try:
        row = (db.query(DeviceStatus)
               .filter(DeviceStatus.device == device,
                       DeviceStatus.session_id == payload["session_id"])
               .one_or_none())
        now = time.time()
        if row is None:
            row = DeviceStatus(device=device,
                               session_id=payload["session_id"],
                               notified_seq=0)
            _apply(row, payload)
            db.add(row)
            notify = (payload["event"] in status_schema.KEY_EVENTS
                      and _fresh_enough(payload, now))
        else:
            if payload["seq"] <= (row.seq or 0):
                return False, False
            notify = (payload["event"] in status_schema.KEY_EVENTS
                      and payload["seq"] > (row.notified_seq or 0))
            if (notify and payload["event"] == "hook.stop"
                    and row.event == "hook.stop"
                    and now - float(row.notified_at or 0)
                    <= NOTIFY_DEDUPE_SECONDS):
                notify = False  # 同一会话的重复 stop：入库/更新 seq，不重复打扰
            _apply(row, payload)
        db.commit()
        return True, notify
    except Exception:
        db.rollback()
        raise
    finally:
        if own:
            db.close()


def mark_notified(device: str, session_id: str, seq: int, db=None,
                  now=None) -> None:
    """记录已发过人读提醒的序号与时间；提醒失败也调用，避免每拍重复打扰。

    notified_at 供 hook.stop 的 30 秒合并窗口使用；now 可显式传入（测试用）。
    """
    own = db is None
    db = db or SessionLocal()
    try:
        row = (db.query(DeviceStatus)
               .filter(DeviceStatus.device == device,
                       DeviceStatus.session_id == session_id)
               .one_or_none())
        if row is not None:
            if seq > (row.notified_seq or 0):
                row.notified_seq = seq
            row.notified_at = time.time() if now is None else float(now)
            db.commit()
    finally:
        if own:
            db.close()


def list_sessions(device: str, limit: int = 50, db=None) -> list:
    """返回每个会话的最新一条，按时间倒序；附带展示文案与陈旧标记。"""
    own = db is None
    db = db or SessionLocal()
    try:
        rows = (db.query(DeviceStatus)
                .filter(DeviceStatus.device == device)
                .order_by(DeviceStatus.ts.desc())
                .limit(status_schema.MAX_ROWS_PER_DEVICE)
                .all())
        now = time.time()
        out = []
        seen = set()
        for row in rows:
            if row.session_id in seen:
                continue
            seen.add(row.session_id)
            ts = float(row.ts or 0)
            item = {
                "session_id": row.session_id,
                "event": row.event,
                "state": row.state,
                "agent": row.agent,
                "workspace": row.workspace,
                "summary": row.summary,
                "ts": ts,
                "age_seconds": max(0, int(now - ts)),
                "stale": (now - ts) > status_schema.STALE_AFTER_SECONDS,
            }
            item.update(status_schema.labels(item))
            out.append(item)
            if len(out) >= limit:
                break
        return out
    finally:
        if own:
            db.close()


def cleanup(now=None, db=None) -> None:
    """按 7 天 + 每设备 1000 条清理；先到先清。"""
    own = db is None
    db = db or SessionLocal()
    try:
        now = time.time() if now is None else now
        cutoff = now - status_schema.RETENTION_DAYS * 86400
        db.query(DeviceStatus).filter(
            DeviceStatus.ts < cutoff).delete(synchronize_session=False)
        devices = [row[0] for row in
                   db.query(DeviceStatus.device).distinct().all()]
        for device in devices:
            ids = [row[0] for row in
                   (db.query(DeviceStatus.id)
                    .filter(DeviceStatus.device == device)
                    .order_by(DeviceStatus.ts.desc())
                    .offset(status_schema.MAX_ROWS_PER_DEVICE)
                    .all())]
            if ids:
                db.query(DeviceStatus).filter(
                    DeviceStatus.id.in_(ids)).delete(synchronize_session=False)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        if own:
            db.close()
