"""被控端管理命令通道：数据目录命令文件（方案 A，第六阶段 WP0 冻结）。

后端把操作写进 ``<data-dir>/hostcmd.json``：``{ts, nonce, op}``；host 侧每 1 s
轮询一次，校验时间戳新鲜（≤10 s）与 nonce 后执行，写 ``hostcmd.ack.json`` 并
删除命令文件。码只进 codes.json：本通道与 ack 都不携带配对码/控制码。

op 取值：``pairing.reset``（换配对码）、``pairing.forget``（忘记已配对）、
``stop``（停止被控端；a4agent 的 /host/stop 仍走命名事件，不依赖本通道）。
"""
import json
import logging
import os
import subprocess
import time
import uuid
from pathlib import Path

logger = logging.getLogger(__name__)

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
ACK_TIMEOUT = 6.0
COMMAND_FILE = "hostcmd.json"
ACK_FILE = "hostcmd.ack.json"


class HostCmdError(Exception):
    """命令通道不可用/未响应；code/status 供接口层原样返回。"""

    def __init__(self, code: str, message: str, status: int = 502):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def _restrict_acl(path: Path) -> None:
    """命令文件只当前用户（+SYSTEM）可读写；收紧失败只告警，不阻塞管理操作。"""
    if os.name != "nt":
        return
    user = os.environ.get("USERNAME") or ""
    if not user:
        return
    try:
        subprocess.run(
            ["icacls", str(path), "/inheritance:r",
             "/grant:r", f"{user}:(R,W,D)", "/grant:r", "SYSTEM:(R,W,D)"],
            creationflags=CREATE_NO_WINDOW, timeout=10,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        logger.warning("无法限制 %s 的访问权限：%s", path.name, e)


def _reset_acl(path: Path) -> None:
    """把文件 ACL 恢复为继承（覆盖被旧版本仅授 R,W 的文件时用；失败忽略）。"""
    if os.name != "nt":
        return
    try:
        subprocess.run(["icacls", str(path), "/reset"],
                       creationflags=CREATE_NO_WINDOW, timeout=10,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        pass


def _write_json(path: Path, doc: dict) -> None:
    tmp = path.parent / (path.name + ".tmp")
    tmp.write_text(json.dumps(doc), encoding="utf-8")
    try:
        os.replace(tmp, path)
    except PermissionError:
        # 旧版本留下的命令文件只授了 (R,W)，rename 覆盖需要 DELETE：清一次 ACL 再替换
        _reset_acl(path)
        os.replace(tmp, path)
    _restrict_acl(path)


def _read_json(path: Path) -> dict | None:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def send(manager, op: str, timeout: float = ACK_TIMEOUT) -> dict:
    """下发管理命令并等待 ack；host 未运行/超时抛 HostCmdError。"""
    if manager.running_pid() is None:
        raise HostCmdError("HOST_NOT_RUNNING", "被控端未在运行", 409)
    data_dir = Path(manager.data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    cmd_path = data_dir / COMMAND_FILE
    ack_path = data_dir / ACK_FILE
    try:
        ack_path.unlink()
    except OSError:
        pass
    nonce = uuid.uuid4().hex
    _write_json(cmd_path, {"ts": int(time.time()), "nonce": nonce, "op": op})
    deadline = time.time() + timeout
    while time.time() < deadline:
        doc = _read_json(ack_path)
        if doc is not None and doc.get("nonce") == nonce:
            return doc
        time.sleep(0.15)
    raise HostCmdError(
        "HOST_CMD_TIMEOUT",
        "被控端未在限时内响应管理命令（可能仍在运行不含命令通道的旧版本）", 504)


def audit_host(op: str, code: str = "", device_id: str = "local-host") -> None:
    """被控端生命周期审计：只元数据（操作/结果/时间），不含码。"""
    try:
        from ..database import SessionLocal
        from ..models import RemoteAudit

        db = SessionLocal()
        try:
            db.add(RemoteAudit(
                ts=time.time(), device_id=device_id, actor="local-ui",
                session_id="", req_id=0, op=op[:50], code=code[:50], bytes=0))
            db.commit()
        finally:
            db.close()
    except Exception:  # noqa: BLE001 - 审计失败不阻塞业务，但要留日志
        logger.exception("被控端审计写入失败")
