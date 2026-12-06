"""跨网远控接口层测试：参数校验、错误映射、202 透传（服务层打桩）。"""
import json

import pytest
from fastapi import HTTPException

from backend.app.api.v1 import devices as devices_api
from backend.app.devices.remote import SidecarError


class _Store:
    def __init__(self, entries):
        self._entries = entries

    def list(self):
        return list(self._entries)

    def get(self, name):
        for entry in self._entries:
            if entry["name"] == name:
                return dict(entry)
        return None


class _Svc:
    def __init__(self):
        self.calls = []

    def status(self):
        return {"config": {"relay": "r", "configured": True},
                "sidecar": {"state": "ready"}, "sessions": []}

    def binding_of(self, name):
        return {"hostKey": "ab" * 32, "boundAt": 1.0, "relayServer": "r"}

    def sessions(self, device_id, limit=20):
        return [{"sid": 3}]

    def connect(self, name, body):
        if body.get("code") == "bad":
            raise SidecarError("PAIRING_REQUIRED", "需要配对码", 409)
        return {"sid": 3, "hostKey": "ab" * 32, "bindingRequired": True,
                "uiUrl": "ws://x/ui?token=t", "uiToken": "t"}

    def bind(self, name, body):
        return {"bound": True}

    def trust_reset(self, name):
        return {"reset": True}

    def disconnect(self, name, sid):
        return {"disconnected": True}

    def takeover(self, name, sid, session_id=""):
        return {"lease": {"holder": "human"}, "role": "controller"}

    def release(self, name, sid, session_id=""):
        return {"ok": True}

    def ui_token(self, name, sid, role, session_id=""):
        return {"token": "t" * 64}

    def device_op(self, name, body):
        if body.get("op") == "probe":
            return ({"reqId": 1, "ok": True, "code": "", "data": {},
                     "bytes": 2}, 200)
        return ({"reqId": 2, "ok": False, "code": "RESULT_UNKNOWN",
                 "data": None, "bytes": 0}, 202)

    def audit(self, device_id, limit=100):
        return [{"op": "probe", "code": ""}]


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setattr(devices_api, "get_store", lambda: _Store([
        {"name": "PC-A", "device_id": "a1b2c3d4e5f6"}]))
    svc = _Svc()
    monkeypatch.setattr(devices_api, "_remote", lambda: svc)
    return svc


def test_status_merges_binding_and_history(env):
    out = devices_api.remote_status("PC-A")
    assert out["deviceId"] == "a1b2c3d4e5f6"
    assert out["binding"]["hostKey"] == "ab" * 32
    assert out["history"] == [{"sid": 3}]


def test_unknown_device_404(env):
    with pytest.raises(HTTPException) as ei:
        devices_api.remote_status("nope")
    assert ei.value.status_code == 404


def test_connect_success(env):
    out = devices_api.remote_connect("PC-A", {"code": "123456"})
    assert out["sid"] == 3


def test_connect_error_mapping(env):
    with pytest.raises(HTTPException) as ei:
        devices_api.remote_connect("PC-A", {"code": "bad"})
    assert ei.value.status_code == 409
    assert ei.value.detail["code"] == "PAIRING_REQUIRED"


def test_disconnect_requires_sid(env):
    with pytest.raises(HTTPException) as ei:
        devices_api.remote_disconnect("PC-A", {})
    assert ei.value.status_code == 400


def test_takeover_and_release(env):
    assert devices_api.remote_takeover("PC-A", {"sid": 3})["role"] == "controller"
    assert devices_api.remote_release("PC-A", {"sid": 3})["ok"] is True


def test_device_ok_and_unknown(env):
    out = devices_api.remote_device("PC-A", {"sid": 3, "op": "probe"})
    assert out["ok"] is True
    resp = devices_api.remote_device("PC-A", {"sid": 3, "op": "job"})
    assert resp.status_code == 202
    assert json.loads(resp.body)["code"] == "RESULT_UNKNOWN"


def test_audit_endpoint(env):
    out = devices_api.remote_audit("PC-A", 50)
    assert out["audit"][0]["op"] == "probe"


def test_config_endpoints(monkeypatch, tmp_path):
    from backend.app.devices.remote_config import RemoteConfig

    cfg = RemoteConfig(tmp_path / "remote_config.json")
    monkeypatch.setattr("backend.app.devices.remote_config.config", cfg)
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY", raising=False)
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY_PIN", raising=False)
    out = devices_api.remote_config_put({"relay": "127.0.0.1:4433",
                                         "relayPin": "AB" * 32})
    assert out["relay"] == "127.0.0.1:4433"
    assert devices_api.remote_config_get()["relayPin"] == "ab" * 32
    with pytest.raises(HTTPException) as ei:
        devices_api.remote_config_put({"relay": "r", "relayPin": "bad"})
    assert ei.value.status_code == 400
