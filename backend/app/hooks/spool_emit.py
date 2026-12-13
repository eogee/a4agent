"""开发态文件事件发射器（打包态使用 a4agent-hook.exe）。

宿主 hook 以 `python <本文件> <agent>` 调用；只依赖标准库，按脚本路径
直接运行，不要求 cwd 或 PYTHONPATH。语义与 Rust 发射器一致：
无任务号即退、只落路径元数据、任何异常退出 0。
"""
import json
import os
import sys
import time


def _patch_paths(text):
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


def _extract(payload):
    tool = str(payload.get("tool_name") or "")
    inp = payload.get("tool_input")
    paths = []
    if isinstance(inp, dict):
        for key in ("file_path", "notebook_path", "path"):
            v = inp.get(key)
            if isinstance(v, str) and v.strip():
                paths.append(v.strip())
        arr = inp.get("file_paths")
        if isinstance(arr, list):
            paths.extend(s.strip() for s in arr if isinstance(s, str) and s.strip())
        if not paths:
            for v in inp.values():
                if isinstance(v, str) and ("*** " in v or "+++ b/" in v):
                    paths.extend(_patch_paths(v))
    elif isinstance(inp, str):
        paths.extend(_patch_paths(inp))
    return tool, paths


def main():
    task_id = (os.environ.get("A4AGENT_TASK_ID") or "").strip()
    if not task_id.isdigit():
        return 0
    raw = sys.stdin.buffer.read().decode("utf-8", "replace")
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return 0
    if not isinstance(payload, dict) or payload.get("hook_event_name") != "PostToolUse":
        return 0
    tool, paths = _extract(payload)
    if not paths:
        return 0
    agent = sys.argv[1] if len(sys.argv) > 1 else ""
    spool = (os.environ.get("A4AGENT_HOOK_SPOOL") or "").strip()
    if not spool:
        appdata = os.environ.get("APPDATA") or ""
        spool = os.path.join(appdata, "a4agent", "hooks_spool") if appdata else ""
    if not spool:
        return 0
    os.makedirs(spool, exist_ok=True)
    record = {
        "task_id": task_id,
        "session_id": str(payload.get("session_id") or ""),
        "agent": agent,
        "tool": tool,
        "paths": paths,
        "cwd": str(payload.get("cwd") or ""),
        "ts": int(time.time() * 1000),
    }
    with open(os.path.join(spool, f"{task_id}.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:  # noqa: BLE001 - hook 永不阻塞宿主
        sys.exit(0)
