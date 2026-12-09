"""跨网远控编排测试：绑定、会话、控制权、业务请求、sidecar 进程守护。

sidecar 全部打桩：进程用内存 fake，HTTP 用 FakeClient；不触碰真实 DB
（审计/会话写入被替换为记录器），不启动真实网络。
"""
import io
from types import SimpleNamespace

import pytest

from backend.app.devices.remote import RemoteService, SidecarError, SidecarManager
from backend.app.devices.remote_config import RemoteConfig
from backend.app.devices.store import DeviceStore

HOST_KEY = "ab" * 32


class FakeClient:
    def __init__(self):
        self.calls = []
        self.responses = {}

    def request(self, method, path, body=None, timeout=None):
        self.calls.append((method, path, body))
        resp = self.responses.get(path, {})
        if callable(resp):
            return resp(method, body)
        if isinstance(resp, Exception):
            raise resp
        return resp


class FakeManager:
    def __init__(self, relay, pin):
        self.relay = relay
        self.relay_pin = pin
        self.stopped = 0
        self.described = 0

    def ensure(self):
        return 53111, "tok"

    def stop(self):
        self.stopped += 1

    def describe(self):
        self.described += 1
        return {"pid": 4242, "port": 53111}

    def log_tail(self, limit=10):
        return []


@pytest.fixture()
def env(tmp_path):
    store = DeviceStore(tmp_path / "devices.json")
    store.register(name="PC-A", device_id="a1b2c3d4e5f6", ip="192.168.3.10",
                   port=51888, identity="a4agent", token="ab" * 32,
                   cert_fingerprint="f" * 64, hostname="PC-A")
    cfg = RemoteConfig(tmp_path / "remote_config.json")
    cfg.save("127.0.0.1:4433", "f" * 64)
    fake = FakeClient()
    managers = []

    def factory(relay, pin):
        m = FakeManager(relay, pin)
        managers.append(m)
        return m

    svc = RemoteService(store=store, cfg=cfg, manager_factory=factory,
                        client_factory=lambda port, token: fake)
    events = []
    svc._audit = lambda entry, actor, session_id, req_id, op, code, size: events.append(
        {"kind": "audit", "op": op, "code": code, "actor": actor,
         "reqId": req_id, "bytes": size, "sessionId": session_id})
    svc._insert_session = lambda entry, sid, path: events.append(
        {"kind": "session.start", "sid": sid, "path": path})
    svc._end_session = lambda entry, sid, error: events.append(
        {"kind": "session.end", "sid": sid, "error": error})
    return SimpleNamespace(svc=svc, store=store, cfg=cfg, fake=fake,
                           managers=managers, events=events)


def _connect_ok(env, host_key=HOST_KEY):
    env.fake.responses["/control/connect"] = {
        "sid": 3, "hostKey": host_key, "safety": "051-537", "path": "relay"}
    env.fake.responses["/control/ui-token"] = {
        "token": "t" * 64, "sid": 3, "role": "viewer", "expiresAt": 99}


# ---------------- 连接与绑定 ----------------

def test_connect_without_binding_requires_confirmation(env):
    _connect_ok(env)
    out = env.svc.connect("PC-A", {"code": "123456"})
    assert out["sid"] == 3
    assert out["bindingRequired"] is True
    assert out["bound"] is False
    assert out["uiUrl"].startswith("ws://127.0.0.1:53111/ui?token=")
    body = [b for (m, p, b) in env.fake.calls if p == "/control/connect"][0]
    assert body["deviceId"] == "a1b2c3d4e5f6"
    assert "hostKey" not in body
    assert any(e["kind"] == "session.start" and e["sid"] == 3 for e in env.events)
    assert any(e["kind"] == "audit" and e["op"] == "connect" for e in env.events)


def test_connect_with_binding_pins_host_key(env):
    _connect_ok(env)
    env.store.bind_airhand("PC-A", HOST_KEY, "127.0.0.1:4433")
    out = env.svc.connect("PC-A", {"code": "123456"})
    body = [b for (m, p, b) in env.fake.calls if p == "/control/connect"][0]
    assert body["hostKey"] == HOST_KEY
    assert out["bindingRequired"] is False
    assert out["bound"] is True


def test_connect_marks_official_relay(env, monkeypatch):
    from backend.app.devices import remote_config
    _connect_ok(env)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "127.0.0.1:4433")
    out = env.svc.connect("PC-A", {"code": "123456"})
    assert out["officialRelay"] is True


def test_connect_marks_custom_relay(env):
    _connect_ok(env)
    out = env.svc.connect("PC-A", {"code": "123456"})
    assert out["officialRelay"] is False


def test_connect_host_key_changed(env):
    env.store.bind_airhand("PC-A", HOST_KEY, "127.0.0.1:4433")
    env.fake.responses["/control/connect"] = SidecarError(
        "HOST_KEY_CHANGED", "对端身份变化，需重新确认", 409)
    with pytest.raises(SidecarError) as ei:
        env.svc.connect("PC-A", {"code": "123456"})
    assert ei.value.code == "HOST_KEY_CHANGED"
    assert any(e["kind"] == "audit" and e["code"] == "HOST_KEY_CHANGED"
               for e in env.events)


def test_connect_pairs_with_code(env):
    _connect_ok(env)
    env.svc.connect("PC-A", {"code": "123456", "pairing": "654321"})
    body = [b for (m, p, b) in env.fake.calls if p == "/control/connect"][0]
    assert body["pairing"] == "654321"


def test_connect_remembers_control_code(env):
    _connect_ok(env)
    env.svc.connect("PC-A", {"code": "123 456"})
    assert env.store.airhand_of("PC-A")["lastCode"] == "123456"


# ---------------- 剪贴板同步（契约：clipboardSync 缺省 true / clipboardMode） ----------------

def test_connect_passes_clipboard_sync(env):
    _connect_ok(env)
    env.svc.connect("PC-A", {"code": "123456", "clipboardSync": False})
    body = [b for (m, p, b) in env.fake.calls if p == "/control/connect"][0]
    assert body["clipboardSync"] is False


def test_connect_clipboard_sync_defaults_true(env):
    _connect_ok(env)
    env.svc.connect("PC-A", {"code": "123456"})
    body = [b for (m, p, b) in env.fake.calls if p == "/control/connect"][0]
    assert body["clipboardSync"] is True


def test_connect_exposes_clipboard_mode(env):
    env.fake.responses["/control/connect"] = {
        "sid": 3, "hostKey": HOST_KEY, "safety": "051-537", "path": "relay",
        "clipboardMode": "desktop"}
    env.fake.responses["/control/ui-token"] = {
        "token": "t" * 64, "sid": 3, "role": "viewer", "expiresAt": 99}
    out = env.svc.connect("PC-A", {"code": "123456"})
    assert out["clipboardMode"] == "desktop"
    # 组件初始化失败的回退态原样透传
    env.fake.responses["/control/connect"] = {
        "sid": 4, "hostKey": HOST_KEY, "safety": "051-537", "path": "relay",
        "clipboardMode": "browser"}
    out = env.svc.connect("PC-A", {"code": "123456"})
    assert out["clipboardMode"] == "browser"


def test_connect_clipboard_mode_defaults_to_browser(env):
    # 旧 sidecar 不带 clipboardMode：按回退态处理（前端据此禁用开关）
    _connect_ok(env)
    out = env.svc.connect("PC-A", {"code": "123456"})
    assert out["clipboardMode"] == "browser"


def test_set_clipboard_switch_and_audit(env):
    env.fake.responses["/control/clipboard"] = {"ok": True, "enabled": False}
    out = env.svc.set_clipboard("PC-A", 3, False)
    assert out == {"ok": True, "enabled": False}
    body = [b for (m, p, b) in env.fake.calls if p == "/control/clipboard"][0]
    assert body == {"sid": 3, "enabled": False}
    assert any(e["kind"] == "audit" and e["op"] == "clipboard.off"
               and e["code"] == "" for e in env.events)


def test_set_clipboard_unknown_device_is_404(env):
    with pytest.raises(SidecarError) as ei:
        env.svc.set_clipboard("PC-B", 3, True)
    assert ei.value.code == "NOT_FOUND" and ei.value.status == 404


def test_set_clipboard_session_missing_is_404(env):
    env.fake.responses["/control/clipboard"] = SidecarError(
        "SESSION_NOT_FOUND", "会话不存在或已结束", 404)
    with pytest.raises(SidecarError) as ei:
        env.svc.set_clipboard("PC-A", 9, True)
    assert ei.value.status == 404 and ei.value.code == "SESSION_NOT_FOUND"
    assert any(e["kind"] == "audit" and e["op"] == "clipboard.on"
               and e["code"] == "SESSION_NOT_FOUND" for e in env.events)


def test_set_clipboard_sidecar_unavailable_is_502(env):
    env.fake.responses["/control/clipboard"] = SidecarError(
        "SIDECAR_UNAVAILABLE", "sidecar 连接失败", 502)
    with pytest.raises(SidecarError) as ei:
        env.svc.set_clipboard("PC-A", 3, True)
    assert ei.value.status == 502 and ei.value.code == "SIDECAR_UNAVAILABLE"


def test_bind_requires_explicit_confirm(env):
    with pytest.raises(SidecarError) as ei:
        env.svc.bind("PC-A", {"hostKey": HOST_KEY, "confirm": False})
    assert ei.value.code == "BAD_ARGS"
    with pytest.raises(SidecarError):
        env.svc.bind("PC-A", {"hostKey": "xyz", "confirm": True})
    assert env.store.airhand_of("PC-A") == {}
    out = env.svc.bind("PC-A", {"hostKey": HOST_KEY, "confirm": True})
    assert out["bound"] is True
    assert env.store.airhand_of("PC-A")["hostKey"] == HOST_KEY
    assert any(e["kind"] == "audit" and e["op"] == "bind" for e in env.events)


def test_trust_reset(env):
    env.store.bind_airhand("PC-A", HOST_KEY, "127.0.0.1:4433")
    env.svc.trust_reset("PC-A")
    assert env.store.airhand_of("PC-A") == {}
    assert any(e["kind"] == "audit" and e["op"] == "trust.reset"
               for e in env.events)


# ---------------- 断开 / 控制权 ----------------

def test_disconnect_ends_session(env):
    env.fake.responses["/control/disconnect"] = {"disconnected": True}
    out = env.svc.disconnect("PC-A", 3)
    assert out == {"disconnected": True}
    assert any(e["kind"] == "session.end" and e["sid"] == 3 for e in env.events)


def test_takeover_issues_controller_token(env):
    env.fake.responses["/control/lease"] = {
        "sid": 3, "holder": "human", "sessionId": "s-1",
        "expiresAt": 1.0, "preempted": False}
    env.fake.responses["/control/ui-token"] = {
        "token": "c" * 64, "sid": 3, "role": "controller", "expiresAt": 9}
    out = env.svc.takeover("PC-A", 3, "s-1")
    assert out["role"] == "controller"
    assert out["uiToken"] == "c" * 64
    assert out["uiUrl"].endswith("c" * 64)
    lease_call = [b for (m, p, b) in env.fake.calls if p == "/control/lease"][0]
    assert lease_call["holder"] == "human" and lease_call["sessionId"] == "s-1"
    assert any(e["kind"] == "audit" and e["op"] == "takeover" for e in env.events)


def test_release_sets_none(env):
    env.fake.responses["/control/lease"] = {
        "sid": 3, "holder": "none", "sessionId": "",
        "expiresAt": 0.0, "preempted": False}
    env.fake.responses["/control/ui-token"] = {
        "token": "v" * 64, "sid": 3, "role": "viewer", "expiresAt": 9}
    out = env.svc.release("PC-A", 3, "s-1")
    lease_call = [b for (m, p, b) in env.fake.calls if p == "/control/lease"][0]
    assert lease_call == {"sid": 3, "holder": "none"}
    # 释放后界面退回只读查看者
    assert out["role"] == "viewer"
    assert out["uiToken"] == "v" * 64


# ---------------- 业务请求与审计 ----------------

def test_device_op_passes_metadata_and_audits(env):
    env.fake.responses["/control/device"] = {
        "reqId": 7, "ok": True, "code": "",
        "data": {"reachable": True}, "bytes": 18}
    data, status = env.svc.device_op("PC-A", {
        "sid": 3, "op": "probe", "reqId": 7, "actor": "agent",
        "sessionId": "agent-1", "args": {}})
    assert status == 200 and data["ok"] is True
    body = [b for (m, p, b) in env.fake.calls if p == "/control/device"][0]
    assert body["reqId"] == 7 and body["actor"] == "agent"
    assert body["sessionId"] == "agent-1"
    audit = [e for e in env.events if e["kind"] == "audit" and e["op"] == "probe"][0]
    assert audit["code"] == "" and audit["bytes"] == 18
    # 审计只含元数据：不记录 args 内容
    assert all("args" not in e for e in env.events)


def test_device_op_result_unknown_is_202(env):
    env.fake.responses["/control/device"] = {
        "reqId": 8, "ok": False, "code": "RESULT_UNKNOWN",
        "data": None, "bytes": 0}
    data, status = env.svc.device_op("PC-A", {"sid": 3, "op": "job",
                                              "args": {"jobId": "x"}})
    assert status == 202 and data["code"] == "RESULT_UNKNOWN"


def test_device_op_error_audits_code(env):
    env.fake.responses["/control/device"] = SidecarError(
        "INPUT_LEASE_TAKEN", "被拒", 409)
    with pytest.raises(SidecarError):
        env.svc.device_op("PC-A", {"sid": 3, "op": "input",
                                   "args": {"actions": []}})
    assert any(e["kind"] == "audit" and e["code"] == "INPUT_LEASE_TAKEN"
               for e in env.events)


def test_device_op_auto_reqid(env):
    env.fake.responses["/control/device"] = {
        "reqId": 1, "ok": True, "code": "", "data": {}, "bytes": 0}
    env.svc.device_op("PC-A", {"sid": 3, "op": "probe"})
    env.svc.device_op("PC-A", {"sid": 3, "op": "probe"})
    reqs = [b["reqId"] for (m, p, b) in env.fake.calls if p == "/control/device"]
    assert reqs == [1, 2]


# ---------------- 状态 ----------------

def test_status_unconfigured(env, monkeypatch):
    from backend.app.devices import remote_config
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "")
    env.cfg.save("", "")
    out = env.svc.status()
    assert out["config"]["configured"] is False
    assert out["sidecar"]["state"] == "stopped"


def test_status_configured(env):
    env.fake.responses["/control/status"] = {
        "protocolVersion": 1, "state": "ready",
        "relay": {"connected": True}, "sessions": []}
    out = env.svc.status()
    assert out["sidecar"]["state"] == "ready"
    assert out["sidecar"]["process"]["port"] == 53111


def test_relay_not_configured_on_connect(env, monkeypatch):
    from backend.app.devices import remote_config
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "")
    env.cfg.save("", "")
    with pytest.raises(SidecarError) as ei:
        env.svc.connect("PC-A", {"code": "123456"})
    assert ei.value.code == "RELAY_NOT_CONFIGURED"


# ---------------- sidecar 进程守护 ----------------

class FakeProc:
    def __init__(self, lines):
        self.stdin = io.BytesIO()
        self.stdout = io.BytesIO(b"".join(line + b"\n" for line in lines))
        self.stderr = io.BytesIO(b"")
        self.pid = 424242
        self.returncode = None

    def poll(self):
        return None if not self.stdin.closed else 0

    def wait(self, timeout=None):
        self.returncode = 0
        return 0


def test_manager_default_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    mgr = SidecarManager("127.0.0.1:4433", "")
    assert mgr.data_dir.name == "remote_sidecar"
    assert str(tmp_path / "data") in str(mgr.data_dir)


def test_manager_binary_discovery(tmp_path, monkeypatch):
    # 候选顺序：环境变量 → 打包位置 → 仓内 target；这里直接替换候选列表保持确定性
    exe = tmp_path / "airhand-sidecar.exe"
    exe.write_bytes(b"x")
    mgr = SidecarManager("127.0.0.1:4433", "", data_dir=tmp_path)
    mgr._binary_candidates = lambda: [tmp_path / "missing.exe"]
    with pytest.raises(SidecarError):
        mgr.binary()
    mgr._binary_candidates = lambda: [exe]
    assert mgr.binary() == exe


def test_manager_ready_and_stop(tmp_path, monkeypatch):
    exe = tmp_path / "airhand-sidecar.exe"
    exe.write_bytes(b"x")
    monkeypatch.setenv("A4AGENT_SIDECAR_BIN", str(exe))
    mgr = SidecarManager("127.0.0.1:4433", "", data_dir=tmp_path)
    procs = []

    def spawn(cmd, env):
        assert "--relay" in cmd and "127.0.0.1:4433" in cmd
        assert len(env["A4AGENT_SIDECAR_TOKEN"]) == 64
        proc = FakeProc([b'{"event":"ready","port":53111,"protocolVersion":1}'])
        procs.append(proc)
        return proc

    mgr.spawn_impl = spawn
    port, token = mgr.ensure()
    assert port == 53111 and len(token) == 64
    assert mgr.alive()
    assert any("ready" in line for line in mgr.log_tail())
    mgr.stop()
    assert procs[0].stdin.closed
    assert mgr.describe()["pid"] is None


def test_manager_timeout(tmp_path, monkeypatch):
    exe = tmp_path / "airhand-sidecar.exe"
    exe.write_bytes(b"x")
    monkeypatch.setenv("A4AGENT_SIDECAR_BIN", str(exe))
    mgr = SidecarManager("127.0.0.1:4433", "", data_dir=tmp_path)
    mgr.READY_TIMEOUT = 0.2
    proc = FakeProc([b"starting..."])
    mgr.spawn_impl = lambda cmd, env: proc
    with pytest.raises(SidecarError):
        mgr.ensure()


def test_connect_drops_stale_sessions(env):
    env.fake.responses["/control/status"] = {"sessions": [
        {"sid": 1, "deviceId": "a1b2c3d4e5f6", "state": "connected"},
        {"sid": 2, "deviceId": "other", "state": "connected"},
        {"sid": 3, "deviceId": "a1b2c3d4e5f6", "state": "closed"},
    ]}
    _connect_ok(env)
    env.svc.connect("PC-A", {"code": "123456"})
    disconnects = [b for (m, p, b) in env.fake.calls if p == "/control/disconnect"]
    assert disconnects == [{"sid": 1}]
    assert any(e["kind"] == "session.end" and e["sid"] == 1 for e in env.events)
