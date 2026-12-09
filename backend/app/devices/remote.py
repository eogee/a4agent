"""跨网远控（Airhand 共享通道）：sidecar 守护、设备身份绑定、会话与审计。

架构（契约 V0.1）：
- 本模块是后端与 sidecar 的唯一边界：`/control/*` 只走 127.0.0.1 + 一次性令牌；
- 视频与输入不经后端：后端只签发会话令牌，浏览器直连 sidecar（DD-3）；
- 设备身份显式绑定（DD-4）：`devices.json` 的 `airhand.hostKey` 只在用户确认后写入；
- 审计只记元数据（时间/设备/主体/会话/请求号/操作/结果码/字节数），正文不入库。

sidecar 可执行文件由 build.py 随安装包分发（DD-5）；本轮开发态从
`backend/app/airhand_sidecar/target/{release,debug}/airhand-sidecar.exe` 发现。
"""
import http.client
import itertools
import json
import logging
import os
import secrets
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path

from . import remote_config
from .store import get_store

logger = logging.getLogger(__name__)

SIDECAR_NAME = "a4agent"
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


class SidecarError(Exception):
    """sidecar 协议错误或不可用；code 对齐契约 §5（补充码见 README）。"""

    def __init__(self, code: str, message: str, status: int = 502):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


# --------------------------------------------------------------------------
# sidecar 本地 HTTP 客户端（回环 + Bearer 令牌）
# --------------------------------------------------------------------------

class SidecarClient:
    def __init__(self, port: int, token: str, timeout: float = 30.0):
        self.port = int(port)
        self.token = token
        self.timeout = timeout

    def request(self, method: str, path: str, body=None, timeout=None):
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=timeout or self.timeout)
        headers = {"Authorization": f"Bearer {self.token}"}
        payload = None
        if body is not None:
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        try:
            conn.request(method, path, body=payload, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
        except OSError as e:
            raise SidecarError("SIDECAR_UNAVAILABLE", f"sidecar 连接失败（{e}）") from e
        finally:
            try:
                conn.close()
            except OSError:
                pass
        try:
            doc = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise SidecarError(
                "SIDECAR_UNAVAILABLE",
                f"sidecar 响应不是有效 JSON（HTTP {resp.status}）")
        if resp.status >= 400:
            raise SidecarError(
                str(doc.get("code") or "INTERNAL"),
                str(doc.get("message") or "sidecar 返回错误"),
                resp.status)
        return doc


# --------------------------------------------------------------------------
# sidecar 进程守护
# --------------------------------------------------------------------------

class SidecarManager:
    """启动/守护/回收 sidecar 子进程；一律按 PID 结束，不按进程名。"""

    READY_TIMEOUT = 10.0
    LOG_LIMIT = 200

    def __init__(self, relay: str, relay_pin: str, data_dir: Path | None = None):
        self.relay = relay
        self.relay_pin = relay_pin or ""
        if data_dir is None:
            from ..database import get_data_dir

            data_dir = get_data_dir() / "remote_sidecar"
        self.data_dir = data_dir
        self._lock = threading.Lock()
        self._proc = None
        self._port = None
        self._token = None
        self._log = deque(maxlen=self.LOG_LIMIT)
        self._ready = threading.Event()
        self._pumps = []
        self._started_at = 0.0
        # 测试钩子：不起真实进程
        self.spawn_impl = None

    # ---------- 可执行文件与数据目录 ----------

    def binary(self) -> Path:
        candidates = self._binary_candidates()
        for path in candidates:
            if path.is_file():
                return path
        raise SidecarError(
            "SIDECAR_UNAVAILABLE",
            "未找到 airhand-sidecar 可执行文件（找过："
            + "、".join(str(c) for c in candidates)
            + "；可用 A4AGENT_SIDECAR_BIN 指定，构建见 backend/app/airhand_sidecar/README.md）")

    def _binary_candidates(self) -> list[Path]:
        candidates = []
        env = os.environ.get("A4AGENT_SIDECAR_BIN")
        if env:
            candidates.append(Path(env))
        if getattr(sys, "frozen", False):
            base = Path(getattr(sys, "_MEIPASS", ""))
            candidates.append(base / "airhand_sidecar" / "airhand-sidecar.exe")
            candidates.append(Path(sys.executable).parent / "airhand_sidecar" / "airhand-sidecar.exe")
        repo = Path(__file__).resolve().parents[3]
        sidecar_dir = repo / "backend" / "app" / "airhand_sidecar" / "target"
        candidates.append(sidecar_dir / "release" / "airhand-sidecar.exe")
        candidates.append(sidecar_dir / "debug" / "airhand-sidecar.exe")
        return candidates

    # ---------- 生命周期 ----------

    def alive(self) -> bool:
        proc = self._proc
        return proc is not None and proc.poll() is None

    def ensure(self):
        """确保 sidecar 在跑；返回 (port, token)。"""
        with self._lock:
            if self.alive() and self._port:
                return self._port, self._token
            # 回收已退出的旧进程
            if self._proc is not None:
                try:
                    if self._proc.poll() is None:
                        self._terminate_locked()
                except OSError:
                    pass
            self._spawn_locked()
            return self._port, self._token

    def _spawn_locked(self):
        binary = self.binary()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        token = secrets.token_hex(32)
        cmd = [
            str(binary),
            "--relay", self.relay,
            "--relay-pin", self.relay_pin,
            "--data-dir", str(self.data_dir),
            "--name", SIDECAR_NAME,
        ]
        env = dict(os.environ)
        env["A4AGENT_SIDECAR_TOKEN"] = token
        self._log.clear()
        self._ready.clear()
        self._port = None
        self._token = token
        try:
            if self.spawn_impl is not None:
                proc = self.spawn_impl(cmd, env)
            else:
                proc = subprocess.Popen(
                    cmd, env=env,
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, bufsize=0,
                    creationflags=CREATE_NO_WINDOW)
        except OSError as e:
            raise SidecarError("SIDECAR_UNAVAILABLE", f"sidecar 启动失败（{e}）") from e
        self._proc = proc
        self._started_at = time.time()
        self._pumps = []
        threading.Thread(target=self._pump_stdout, args=(proc,), daemon=True,
                         name="a4agent-sidecar-out").start()
        threading.Thread(target=self._pump_stderr, args=(proc,), daemon=True,
                         name="a4agent-sidecar-err").start()
        if not self._ready.wait(self.READY_TIMEOUT):
            self._terminate_locked()
            tail = "；".join(list(self._log)[-3:])
            raise SidecarError(
                "SIDECAR_UNAVAILABLE",
                f"sidecar 在 {self.READY_TIMEOUT:.0f} 秒内未就绪" + (f"（{tail}）" if tail else ""))

    def _pump_stdout(self, proc):
        try:
            while True:
                line = proc.stdout.readline()
                if not line:
                    break
                text = line.decode("utf-8", "replace").strip()
                if not text:
                    continue
                try:
                    doc = json.loads(text)
                except ValueError:
                    self._log.append(text)
                    continue
                if doc.get("event") == "ready" and isinstance(doc.get("port"), int):
                    self._port = int(doc["port"])
                    self._log.append(f"ready port={self._port}")
                    self._ready.set()
                else:
                    self._log.append(text)
        except (OSError, ValueError):
            pass

    def _pump_stderr(self, proc):
        try:
            while True:
                line = proc.stderr.readline()
                if not line:
                    break
                self._log.append(line.decode("utf-8", "replace").strip())
        except (OSError, ValueError):
            pass

    def _terminate_locked(self):
        proc = self._proc
        self._proc = None
        self._port = None
        if proc is None:
            return
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
            return
        except subprocess.TimeoutExpired:
            pass
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                creationflags=CREATE_NO_WINDOW, timeout=10,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            logger.warning("sidecar pid=%s 未能在回收期限内退出", proc.pid)

    def stop(self):
        with self._lock:
            self._terminate_locked()

    def log_tail(self, limit: int = 20) -> list:
        return list(self._log)[-limit:]

    def describe(self) -> dict:
        proc = self._proc
        return {
            "pid": proc.pid if proc is not None and proc.poll() is None else None,
            "port": self._port,
            "relay": self.relay,
            "pinned": bool(self.relay_pin),
            "uptimeSeconds": round(time.time() - self._started_at, 1) if self.alive() else 0,
        }


# --------------------------------------------------------------------------
# 远程服务编排：绑定、会话、控制权、业务请求、审计
# --------------------------------------------------------------------------

class RemoteService:
    def __init__(self, store=None, cfg=None, manager_factory=None,
                 client_factory=None):
        self._store = store
        self._cfg = cfg
        self._manager_factory = manager_factory or SidecarManager
        self._client_factory = client_factory  # 测试注入：(port, token) -> client
        self._manager = None
        self._lock = threading.Lock()
        self._req = itertools.count(1)

    # ---------- 依赖 ----------

    @property
    def store(self):
        return self._store or get_store()

    @property
    def config(self):
        return self._cfg or remote_config.get_config()

    def _ensure_manager(self):
        cfg = self.config.load()
        relay = cfg["relay"]
        if not relay:
            raise SidecarError(
                "RELAY_NOT_CONFIGURED",
                "尚未配置 Airhand 中转服务器（跨网远控不可用）", 409)
        with self._lock:
            m = self._manager
            if m is None or m.relay != relay or m.relay_pin != cfg["relayPin"]:
                if m is not None:
                    m.stop()
                m = self._manager_factory(relay, cfg["relayPin"])
                self._manager = m
        return m

    def client(self):
        manager = self._ensure_manager()
        port, token = manager.ensure()
        if self._client_factory is not None:
            return self._client_factory(port, token)
        return SidecarClient(port, token)

    def shutdown(self):
        with self._lock:
            if self._manager is not None:
                self._manager.stop()
                self._manager = None

    # ---------- 状态 ----------

    def status(self) -> dict:
        cfg = self.config.load()
        entry_binding = {}
        out = {
            "config": {
                "relay": cfg["relay"],
                "relayPin": cfg["relayPin"],
                "configured": bool(cfg["relay"]),
                "official": bool(cfg.get("official")),
                "hasDefault": bool(cfg.get("hasDefault")),
                "defaultRelay": cfg.get("defaultRelay", ""),
                "defaultPin": cfg.get("defaultPin", ""),
            },
            "sidecar": {"state": "stopped"},
            "sessions": [],
        }
        if not cfg["relay"]:
            return out
        try:
            client = self.client()
            out["sidecar"] = client.request("GET", "/control/status", timeout=10)
            manager = self._manager
            if manager is not None:
                out["sidecar"]["process"] = manager.describe()
                out["sidecar"]["logTail"] = manager.log_tail(10)
        except SidecarError as e:
            manager = self._manager
            out["sidecar"] = {
                "state": "failed",
                "lastError": {"code": e.code, "message": e.message},
                "process": manager.describe() if manager is not None else None,
                "logTail": manager.log_tail(10) if manager is not None else [],
            }
        return out

    def binding_of(self, name: str) -> dict:
        return self.store.airhand_of(name)

    # ---------- 连接 ----------

    def connect(self, name: str, body: dict) -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        code = str(body.get("code") or "").strip()
        if not code:
            raise SidecarError("BAD_ARGS", "缺少控制码", 400)
        device_id = entry.get("device_id") or name
        # 同一设备只保留一个会话：页面刷新/崩溃不会走断开流程，遗留会话会占满被控端名额
        self._drop_stale_sessions(entry, device_id)
        binding = self.store.airhand_of(name)
        req = {"deviceId": device_id, "code": code}
        if body.get("pairing"):
            req["pairing"] = str(body["pairing"]).strip()
        if binding.get("hostKey"):
            req["hostKey"] = binding["hostKey"]
        if isinstance(body.get("settings"), dict):
            req["settings"] = body["settings"]
        # 剪贴板同步（契约：缺省 true，对应 D1「默认开」）：由 sidecar 在本机同步文本与文件
        sync = body.get("clipboardSync")
        req["clipboardSync"] = True if sync is None else bool(sync)
        try:
            data = self.client().request("POST", "/control/connect", req, timeout=40)
        except SidecarError as e:
            self._audit(entry, "human", "", 0, "connect", e.code, 0)
            raise
        host_key = str(data.get("hostKey") or "")
        binding_required = (not binding.get("hostKey")) or binding.get("hostKey") != host_key
        sid = int(data.get("sid"))
        # 连接成功即记住控制码：下次同设备连接弹窗自动带入，不再要求输入
        self.store.remember_airhand_code(name, code)
        self._insert_session(entry, sid, data.get("path") or "relay")
        ui = self._issue_ui_token(sid, "viewer", secrets.token_hex(8), 6 * 3600)
        self._audit(entry, "human", "", 0, "connect", "", 0)
        cfg = self.config.load()
        return {
            "sid": sid,
            "hostKey": host_key,
            "safety": data.get("safety"),
            "path": data.get("path") or "relay",
            "bindingRequired": binding_required,
            "bound": not binding_required,
            "uiToken": ui["token"],
            "uiUrl": ui["uiUrl"],
            "role": "viewer",
            # 本机剪贴板同步形态：desktop（sidecar 内已启用）/ browser（组件初始化失败的回退态）
            "clipboardMode": str(data.get("clipboardMode") or "browser"),
            # 官方默认中继只承载信令：前端据此在“打洞失败/数据面走中继”时限时中止会话
            "officialRelay": bool(cfg.get("official")),
        }

    def _drop_stale_sessions(self, entry: dict, device_id: str) -> None:
        """连接前清理该设备的遗留会话（刷新/崩溃不会走断开流程，会占满被控端名额）。"""
        try:
            client = self.client()
            status = client.request("GET", "/control/status", timeout=10)
        except SidecarError:
            return
        for item in status.get("sessions") or []:
            if item.get("deviceId") != device_id or item.get("state") != "connected":
                continue
            sid = item.get("sid")
            if not isinstance(sid, int):
                continue
            try:
                client.request("POST", "/control/disconnect", {"sid": sid}, timeout=10)
            except SidecarError:
                continue
            self._end_session(entry, sid, "replaced")
            self._audit(entry, "human", "", 0, "disconnect.replaced", "", 0)

    def bind(self, name: str, body: dict) -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        host_key = str(body.get("hostKey") or "").strip().lower()
        if len(host_key) != 64 or any(c not in "0123456789abcdef" for c in host_key):
            raise SidecarError("BAD_ARGS", "hostKey 必须是 64 位十六进制", 400)
        if body.get("confirm") is not True:
            raise SidecarError("BAD_ARGS", "绑定需要显式确认（confirm=true）", 400)
        relay = self.config.load()["relay"]
        try:
            self.store.bind_airhand(name, host_key, relay)
        except (KeyError, ValueError) as e:
            raise SidecarError("BAD_ARGS", str(e), 400) from e
        self._audit(entry, "human", "", 0, "bind", "", 0)
        return {"bound": True, "airhand": self.store.airhand_of(name)}

    def trust_reset(self, name: str) -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        self.store.unbind_airhand(name)
        self._audit(entry, "human", "", 0, "trust.reset", "", 0)
        return {"reset": True}

    def disconnect(self, name: str, sid: int) -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        try:
            self.client().request(
                "POST", "/control/disconnect", {"sid": int(sid)}, timeout=15)
        finally:
            self._end_session(entry, int(sid), "")
            self._audit(entry, "human", "", 0, "disconnect", "", 0)
        return {"disconnected": True}

    # ---------- 控制权 ----------

    def set_clipboard(self, name: str, sid: int, enabled: bool) -> dict:
        """会话内开关本机剪贴板同步（sidecar `POST /control/clipboard`）。

        只动开关，不碰剪贴板内容；审计只记「开/关」与结果码。
        """
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        op = "clipboard.on" if enabled else "clipboard.off"
        try:
            data = self.client().request(
                "POST", "/control/clipboard",
                {"sid": int(sid), "enabled": bool(enabled)}, timeout=10)
        except SidecarError as e:
            self._audit(entry, "human", "", 0, op, e.code, 0)
            raise
        self._audit(entry, "human", "", 0, op, "", 0)
        return {"ok": True, "enabled": bool(data.get("enabled", enabled))}

    def takeover(self, name: str, sid: int, session_id: str = "") -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        session_id = session_id or secrets.token_hex(8)
        try:
            lease = self.client().request(
                "POST", "/control/lease",
                {"sid": int(sid), "holder": "human",
                 "sessionId": session_id, "ttlSec": 3600},
                timeout=15)
        except SidecarError as e:
            self._audit(entry, "human", session_id, 0, "takeover", e.code, 0)
            raise
        ui = self._issue_ui_token(sid, "controller", session_id, 6 * 3600)
        self._audit(entry, "human", session_id, 0, "takeover", "", 0)
        return {
            "lease": lease,
            "sessionId": session_id,
            "role": "controller",
            "uiToken": ui["token"],
            "uiUrl": ui["uiUrl"],
        }

    def release(self, name: str, sid: int, session_id: str = "") -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        data = self.client().request(
            "POST", "/control/lease", {"sid": int(sid), "holder": "none"},
            timeout=15)
        self._audit(entry, "human", session_id, 0, "release", "", 0)
        # 释放后界面退回只读查看者
        ui = self._issue_ui_token(sid, "viewer", "", 6 * 3600)
        return {"lease": data, "role": "viewer",
                "uiToken": ui["token"], "uiUrl": ui["uiUrl"]}

    def ui_token(self, name: str, sid: int, role: str, session_id: str = "") -> dict:
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        if role not in ("viewer", "controller"):
            raise SidecarError("BAD_ARGS", "role 只能是 viewer / controller", 400)
        return self._issue_ui_token(sid, role, session_id, 6 * 3600)

    def _issue_ui_token(self, sid: int, role: str, session_id: str, ttl: int) -> dict:
        data = self.client().request(
            "POST", "/control/ui-token",
            {"sid": int(sid), "role": role, "sessionId": session_id, "ttlSec": ttl},
            timeout=10)
        manager = self._manager
        port = 0
        if manager is not None:
            try:
                port = int(manager.describe().get("port") or 0)
            except Exception:  # noqa: BLE001 - 进程描述失败不影响令牌下发
                port = 0
        data["uiUrl"] = f"ws://127.0.0.1:{port}/ui?token={data['token']}"
        data["sessionId"] = session_id
        return data

    # ---------- 业务请求（AI / 审计） ----------

    def device_op(self, name: str, body: dict) -> tuple:
        """返回 (payload, http_status)。"""
        entry = self.store.get(name)
        if entry is None:
            raise SidecarError("NOT_FOUND", f"设备「{name}」不存在", 404)
        sid = body.get("sid")
        op = str(body.get("op") or "")
        actor = str(body.get("actor") or "agent")
        session_id = str(body.get("sessionId") or ("agent" if actor == "agent" else ""))
        if sid is None or not op:
            raise SidecarError("BAD_ARGS", "缺少 sid 或 op", 400)
        req_id = body.get("reqId")
        req_id = int(req_id) if req_id is not None else next(self._req)
        payload = {
            "reqId": req_id,
            "sid": int(sid),
            "op": op,
            "args": body.get("args") or {},
            "timeoutMs": int(body.get("timeoutMs") or 30_000),
            "actor": actor,
            "sessionId": session_id,
        }
        try:
            data = self.client().request(
                "POST", "/control/device", payload,
                timeout=min(140.0, payload["timeoutMs"] / 1000 + 10))
        except SidecarError as e:
            self._audit(entry, actor, session_id, req_id, op, e.code, 0)
            raise
        status = 200
        if data.get("code") == "RESULT_UNKNOWN":
            status = 202
        self._audit(entry, actor, session_id, req_id, op,
                    str(data.get("code") or ""), int(data.get("bytes") or 0))
        return data, status

    # ---------- 数据库：会话与审计 ----------

    def _db(self):
        from ..database import SessionLocal

        return SessionLocal()

    def _insert_session(self, entry: dict, sid: int, path: str) -> None:
        try:
            from ..models import RemoteSession

            with self._db() as db:
                db.add(RemoteSession(
                    device_id=entry.get("device_id") or entry.get("name") or "",
                    sid=int(sid), started_at=time.time(), path=path))
                db.commit()
        except Exception:  # noqa: BLE001 - 审计/会话落库失败不阻塞远控
            logger.exception("remote_sessions 写入失败")

    def _end_session(self, entry: dict, sid: int, error: str) -> None:
        try:
            from sqlalchemy import select

            from ..models import RemoteSession

            with self._db() as db:
                rows = db.execute(
                    select(RemoteSession).where(
                        RemoteSession.device_id == (entry.get("device_id") or entry.get("name") or ""),
                        RemoteSession.sid == int(sid),
                        RemoteSession.ended_at.is_(None))).scalars().all()
                for row in rows:
                    row.ended_at = time.time()
                    row.last_error = error[:200]
                db.commit()
        except Exception:  # noqa: BLE001
            logger.exception("remote_sessions 收尾失败")

    def _audit(self, entry: dict, actor: str, session_id: str, req_id: int,
               op: str, code: str, size: int) -> None:
        try:
            from ..models import RemoteAudit

            with self._db() as db:
                db.add(RemoteAudit(
                    ts=time.time(),
                    device_id=entry.get("device_id") or entry.get("name") or "",
                    actor=actor[:20], session_id=session_id[:100],
                    req_id=int(req_id), op=op[:50], code=code[:50],
                    bytes=int(size or 0)))
                db.commit()
        except Exception:  # noqa: BLE001 - 审计失败不阻塞业务，但要留日志
            logger.exception("remote_audit 写入失败")

    def sessions(self, device_id: str, limit: int = 20) -> list:
        try:
            from sqlalchemy import select

            from ..models import RemoteSession

            with self._db() as db:
                rows = db.execute(
                    select(RemoteSession)
                    .where(RemoteSession.device_id == device_id)
                    .order_by(RemoteSession.id.desc()).limit(limit)).scalars().all()
                return [{
                    "sid": r.sid, "startedAt": r.started_at,
                    "endedAt": r.ended_at, "path": r.path,
                    "lastError": r.last_error,
                } for r in rows]
        except Exception:  # noqa: BLE001
            logger.exception("remote_sessions 查询失败")
            return []

    def audit(self, device_id: str, limit: int = 100) -> list:
        try:
            from sqlalchemy import select

            from ..models import RemoteAudit

            with self._db() as db:
                rows = db.execute(
                    select(RemoteAudit)
                    .where(RemoteAudit.device_id == device_id)
                    .order_by(RemoteAudit.id.desc()).limit(limit)).scalars().all()
                return [{
                    "ts": r.ts, "actor": r.actor, "sessionId": r.session_id,
                    "reqId": r.req_id, "op": r.op, "code": r.code, "bytes": r.bytes,
                } for r in rows]
        except Exception:  # noqa: BLE001
            logger.exception("remote_audit 查询失败")
            return []


service = None


def get_remote() -> RemoteService:
    global service
    if service is None:
        service = RemoteService()
    return service
