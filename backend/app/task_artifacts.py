"""任务产出文件采集：hook 事件 spool 摄取 + 引擎事件流适配。

数据流（见 docs/任务产出文件链接-设计方案.md v2）：
  宿主 hook ──> a4agent-hook.exe ──> <数据目录>/hooks_spool/<task_id>.jsonl
  任务收尾 ──> 引擎输出适配（pi / codex / zcode / opencode）
每行事件只含路径元数据；本模块负责规范化（必须在任务工作目录内）、
去重、动作判定与入库，供任务详情与打开接口使用。

纪律：
- 只保存路径；不落任何文件内容；
- 越界路径（工作目录之外）一律丢弃；
- 文件已不存在的不展示；单任务上限 100 条。
"""
import json
import logging
import ntpath
import os
import re
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

from sqlalchemy import select

from .database import SessionLocal, get_data_dir
from .models import AgentTask, TaskArtifact

logger = logging.getLogger(__name__)

POLL_INTERVAL = 0.5
MAX_ARTIFACTS = 100
SPOOL_KEEP_SECONDS = 7 * 86400
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

_offsets: dict[str, int] = {}
_offsets_lock = threading.Lock()
_acl_done = False


# --------------------------------------------------------------------------
# 目录与 ACL
# --------------------------------------------------------------------------

def spool_dir() -> Path:
    env = os.environ.get("A4AGENT_HOOK_SPOOL", "").strip()
    return Path(env) if env else get_data_dir() / "hooks_spool"


def ensure_spool_dir() -> Path:
    global _acl_done
    d = spool_dir()
    try:
        d.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        logger.warning("无法创建 hooks_spool 目录 %s：%s", d, e)
        return d
    if os.name == "nt" and not _acl_done:
        user = os.environ.get("USERNAME", "")
        if user:
            try:
                subprocess.run(
                    ["icacls", str(d), "/inheritance:r",
                     "/grant:r", f"{user}:(OI)(CI)(R,W,D)",
                     "/grant:r", "SYSTEM:(OI)(CI)(R,W,D)"],
                    creationflags=CREATE_NO_WINDOW, timeout=10,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except (OSError, subprocess.TimeoutExpired) as e:
                logger.warning("无法限制 hooks_spool 的访问权限：%s", e)
        _acl_done = True
    return d


# --------------------------------------------------------------------------
# 路径规范化与入库
# --------------------------------------------------------------------------

def normalize_path(path_text, workdir: str) -> "str | None":
    """绝对化并校验在工作目录内；越界/空值返回 None。"""
    if not isinstance(path_text, str):
        return None
    p = path_text.strip().strip('"').strip("'")
    if not p or "\x00" in p:
        return None
    base = workdir.strip() if workdir else str(Path.home())
    if not ntpath.isabs(p):
        p = ntpath.join(base, p)
    p = ntpath.normpath(p)
    root = ntpath.normpath(base)
    low_p = os.path.normcase(p)
    low_root = os.path.normcase(root)
    if low_p == low_root:
        return None
    if not low_p.startswith(low_root.rstrip("\\") + "\\"):
        return None
    return p


def _classify(task: AgentTask, path: str) -> "str | None":
    """created / modified；文件不存在返回 None（不展示）。"""
    try:
        st = os.stat(path)
    except OSError:
        return None
    started = task.started_at
    if started is not None and os.name == "nt":
        # Windows 的 st_ctime 是创建时间；任务开始后创建的才算 created
        if datetime.fromtimestamp(st.st_ctime) >= started:
            return "created"
    return "modified"


def record_paths(db, task: AgentTask, paths, source: str,
                 session_id: str = "") -> int:
    """把候选路径写入 task_artifacts；返回实际新增条数。"""
    workdir = task.working_dir or ""
    added = 0
    seen_in_event = set()
    for raw in paths or []:
        if not isinstance(raw, str):
            continue
        norm = normalize_path(raw, workdir)
        if norm is None:
            continue
        key = os.path.normcase(norm)
        if key in seen_in_event:
            continue
        seen_in_event.add(key)
        exists = db.execute(
            select(TaskArtifact.id).where(
                TaskArtifact.task_id == task.id,
                TaskArtifact.path == norm)).first()
        if exists:
            continue
        count = db.query(TaskArtifact).filter(
            TaskArtifact.task_id == task.id).count()
        if count >= MAX_ARTIFACTS:
            break
        action = _classify(task, norm)
        if action is None:
            continue
        db.add(TaskArtifact(
            task_id=task.id, path=norm, action=action,
            source=(source or "hook")[:20], session_id=(session_id or "")[:200]))
        added += 1
    return added


# --------------------------------------------------------------------------
# spool 摄取
# --------------------------------------------------------------------------

def _apply_event(db, task: AgentTask, ev: dict) -> int:
    if str(ev.get("task_id", "")) != str(task.id):
        return 0
    source = str(ev.get("agent") or ev.get("source") or "hook")
    return record_paths(db, task, ev.get("paths") or [], source,
                        str(ev.get("session_id") or ""))


def _ingest_file_with(db, path: Path) -> int:
    """按偏移增量摄取单个 spool 文件（调用方提供 db 会话）。"""
    try:
        task_id = int(path.stem)
    except ValueError:
        return 0
    with _offsets_lock:
        offset = _offsets.get(str(path), 0)
        try:
            size = path.stat().st_size
        except OSError:
            return 0
        if size < offset:
            offset = 0  # 文件被截断/重建
        if size == offset:
            return 0
        try:
            with path.open("rb") as f:
                f.seek(offset)
                data = f.read()
        except OSError:
            return 0
        _offsets[str(path)] = offset + len(data)

    try:
        task = db.get(AgentTask, task_id)
        if task is None:
            return 0
        added = 0
        for line in data.decode("utf-8", "replace").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if isinstance(ev, dict):
                added += _apply_event(db, task, ev)
        if added:
            db.commit()
        return added
    except Exception:  # noqa: BLE001 - 摄取旁路不得影响服务
        logger.exception("摄取 hook spool 失败：%s", path)
        db.rollback()
        return 0


def _ingest_file(path: Path) -> int:
    db = SessionLocal()
    try:
        return _ingest_file_with(db, path)
    finally:
        db.close()


def ingest_task_into(db, task_id: int) -> int:
    """用给定会话做一次该任务的即时摄取（详情/收尾路径用，保证测试可隔离）。"""
    f = spool_dir() / f"{task_id}.jsonl"
    return _ingest_file_with(db, f) if f.is_file() else 0


def ingest_task(task_id: int) -> int:
    f = spool_dir() / f"{task_id}.jsonl"
    return _ingest_file(f) if f.is_file() else 0


def ingest_spool_once() -> int:
    d = spool_dir()
    if not d.is_dir():
        return 0
    total = 0
    for f in sorted(d.glob("*.jsonl")):
        try:
            total += _ingest_file(f)
        except Exception:  # noqa: BLE001
            logger.exception("摄取失败：%s", f)
    _cleanup_old(d)
    return total


def _cleanup_old(d: Path) -> None:
    cutoff = time.time() - SPOOL_KEEP_SECONDS
    for f in d.glob("*.jsonl"):
        try:
            if f.stat().st_mtime < cutoff:
                f.unlink(missing_ok=True)
                with _offsets_lock:
                    _offsets.pop(str(f), None)
        except OSError:
            continue


def ingest_loop() -> None:
    ensure_spool_dir()
    while True:
        try:
            ingest_spool_once()
        except Exception:  # noqa: BLE001 - 循环兜底
            logger.exception("task_artifacts 摄取循环异常")
        time.sleep(POLL_INTERVAL)


# --------------------------------------------------------------------------
# 引擎输出适配（兜底采集）
# --------------------------------------------------------------------------

def _patch_paths(text: str) -> list:
    out = []
    for line in (text or "").splitlines():
        line = line.strip()
        for prefix in ("*** Add File:", "*** Update File:", "*** Move to:"):
            if line.startswith(prefix):
                p = line[len(prefix):].strip()
                if p:
                    out.append(p)
        if line.startswith("+++ b/") and line[6:].strip() not in ("", "/dev/null"):
            out.append(line[6:].strip())
    return out


def _paths_from_toolcall(tc: dict) -> list:
    name = str(tc.get("name") or tc.get("tool") or "").lower()
    args = tc.get("arguments")
    if not isinstance(args, dict):
        args = tc.get("input") if isinstance(tc.get("input"), dict) else {}
    out = []
    if name in ("write", "edit", "multiedit", "multi_edit", "notebookedit",
                "write_file", "edit_file", "apply_patch", "patch"):
        for k in ("path", "file_path", "filePath", "notebook_path"):
            v = args.get(k)
            if isinstance(v, str) and v.strip():
                out.append(v)
        if name in ("apply_patch", "patch"):
            for k in ("patch", "input", "text"):
                v = args.get(k)
                if isinstance(v, str):
                    out.extend(_patch_paths(v))
    return out


def paths_from_pi(content: str) -> list:
    out = []
    for line in content.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if not isinstance(ev, dict):
            continue
        if ev.get("type") == "message_update":
            tc = (ev.get("assistantMessageEvent") or {}).get("toolCall")
            if isinstance(tc, dict):
                out.extend(_paths_from_toolcall(tc))
        elif ev.get("type") == "message_end":
            for part in ((ev.get("message") or {}).get("content") or []):
                if isinstance(part, dict) and part.get("type") == "toolCall":
                    out.extend(_paths_from_toolcall(part))
    return out


# 保守的 shell 写文件启发式：只认明确的写动词；最终还会经过
# 「路径存在 + 在工作目录内」两道校验，假阳性会被过滤。
_SHELL_WRITE_PATTERNS = [
    re.compile(r"-FilePath\s+[\"']?([^\s\"'>|]+)", re.I),
    re.compile(r"WriteAllText\(\s*[\"']([^\"']+)[\"']", re.I),
    re.compile(r"(?:Set-Content|Add-Content)\s+(?:-Path\s+)?[\"']([^\"']+)[\"']", re.I),
    re.compile(r"(?:Set-Content|Add-Content)\s+-Path\s+[\"']?([^\s\"'>|]+)", re.I),
    re.compile(r"New-Item[^|\n]*-Path\s+[\"']?([^\s\"'|]+)[\"']?", re.I),
    re.compile(r"-Destination\s+[\"']?([^\s\"'|]+)[\"']?", re.I),
    re.compile(r"\btee\s+(?:-FilePath\s+)?[\"']?([^\s\"'|]+)", re.I),
    re.compile(r">>?\s*[\"']?([^\s\"'|<>]+)[\"']?", re.I),
]


def _paths_from_shell_command(command: str) -> list:
    out = []
    for pat in _SHELL_WRITE_PATTERNS:
        for m in pat.finditer(command or ""):
            p = (m.group(1) or "").strip()
            if p and not p.startswith("-") and p.lower() not in ("nul", "null"):
                out.append(p)
    return out


def paths_from_codex(content: str) -> list:
    out = []
    for line in content.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if not isinstance(ev, dict) or ev.get("type") != "item.completed":
            continue
        item = ev.get("item") or {}
        if not isinstance(item, dict):
            continue
        itype = item.get("type")
        if itype == "file_change":
            for ch in item.get("changes") or []:
                if isinstance(ch, dict):
                    p = ch.get("path") or ch.get("file")
                    if isinstance(p, str) and p.strip():
                        out.append(p)
            p = item.get("path")
            if isinstance(p, str) and p.strip():
                out.append(p)
        elif itype == "command_execution":
            out.extend(_paths_from_shell_command(str(item.get("command") or "")))
    return out


def paths_from_zcode(content: str) -> list:
    try:
        doc = json.loads(content)
    except ValueError:
        return []
    if not isinstance(doc, dict):
        return []
    out = []
    for tc in doc.get("toolCalls") or []:
        if isinstance(tc, dict):
            out.extend(_paths_from_toolcall(tc))
    return out


def paths_from_opencode(messages: list) -> list:
    out = []
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        for part in m.get("content") or []:
            if not isinstance(part, dict):
                continue
            if part.get("type") not in ("tool", "tool_call", "tool-use", "toolCall"):
                continue
            state = part.get("state") if isinstance(part.get("state"), dict) else {}
            args = state.get("input") if isinstance(state.get("input"), dict) else None
            if args is None:
                args = part.get("input") if isinstance(part.get("input"), dict) else {}
            name = str(part.get("tool") or part.get("name") or "").lower()
            for k in ("filePath", "file_path", "path"):
                v = args.get(k)
                if isinstance(v, str) and v.strip():
                    out.append(v)
            if name in ("apply_patch", "patch"):
                out.extend(_patch_paths(str(args.get("patch") or "")))
    return out


def spool_event(task_id, source: str, paths, session_id: str = "") -> int:
    """把后端侧采集到的候选路径写成一条 spool 事件（不直接写库）。

    用于无外部 hook 的引擎（当前是 OpenCode 会话消息）；随后由统一摄取器
    或任务收尾的 collect_for_task 入库，保持「一条事件总线」的语义。
    """
    try:
        clean = [p for p in (paths or []) if isinstance(p, str) and p.strip()]
        if not clean:
            return 0
        d = ensure_spool_dir()
        record = {
            "task_id": str(int(task_id)),
            "session_id": session_id or "",
            "agent": source,
            "tool": "",
            "paths": clean,
            "cwd": "",
            "ts": int(time.time() * 1000),
        }
        with (d / f"{int(task_id)}.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
        return len(clean)
    except Exception:  # noqa: BLE001 - 采集旁路
        logger.exception("写入 spool 事件失败（task=%s）", task_id)
        return 0


def collect_for_task(task: AgentTask, db=None) -> int:
    """任务收尾后用引擎输出补采（hook 缺失时的兜底）。

    db 为空时自开会话（生产路径）；执行器测试会传入它自己的会话，
    避免摸到真实数据库。
    """
    own = db is None
    if own:
        db = SessionLocal()
    try:
        ingest_task_into(db, task.id)
        path = Path(task.output_path) if task.output_path else None
        if path is None or not path.is_file():
            return 0
        fn = {"pi": paths_from_pi, "codex": paths_from_codex,
              "zcode": paths_from_zcode}.get(task.tool)
        if fn is None:
            return 0
        content = path.read_text(encoding="utf-8", errors="replace")
        paths = fn(content)
        if not paths:
            return 0
        added = record_paths(db, task, paths, task.tool)
        if added:
            db.commit()
        return added
    except Exception:  # noqa: BLE001 - 兜底采集失败不影响任务结果
        logger.exception("任务 #%s 产出文件兜底采集失败", getattr(task, "id", "?"))
        return 0
    finally:
        if own:
            db.close()


# --------------------------------------------------------------------------
# 查询
# --------------------------------------------------------------------------

def list_for_task(db, task: AgentTask) -> list:
    """详情用：先做一次该任务的即时摄取，再返回仍存在的文件清单。"""
    try:
        ingest_task_into(db, task.id)
    except Exception:  # noqa: BLE001
        logger.exception("任务 #%s 即时摄取失败", task.id)
    workdir = task.working_dir or str(Path.home())
    rows = (db.query(TaskArtifact)
            .filter(TaskArtifact.task_id == task.id)
            .order_by(TaskArtifact.id)
            .limit(MAX_ARTIFACTS)
            .all())
    out = []
    for row in rows:
        try:
            exists = os.path.isfile(row.path)
        except OSError:
            exists = False
        if not exists:
            continue
        try:
            rel = ntpath.relpath(row.path, workdir)
        except ValueError:
            rel = row.path
        out.append({"path": row.path, "rel": rel,
                    "kind": row.action or "modified", "exists": True})
    return out


def find_artifact(db, task: AgentTask, path_text: str):
    """打开接口用：只接受本任务清单内的路径（大小写不敏感比对）。"""
    want = os.path.normcase(ntpath.normpath(str(path_text or "").strip()))
    if not want:
        return None
    rows = (db.query(TaskArtifact)
            .filter(TaskArtifact.task_id == task.id)
            .all())
    for row in rows:
        if os.path.normcase(ntpath.normpath(row.path)) == want:
            return row
    return None
