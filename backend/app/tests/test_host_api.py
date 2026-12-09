"""本机被控端 API 测试：状态/启停/码接口与错误映射（manager 打桩）。"""
import pytest
from fastapi import HTTPException

from backend.app.api.v1 import devices as devices_api
from backend.app.devices.host import HostError

STATUS = {
    "state": "running", "pid": 999, "relay": "127.0.0.1:4433",
    "configured": True, "adopted": False, "uptimeSeconds": 1.0,
    "codes": {"controlCode": "123456", "pairingCode": "654321",
              "pairingLocked": False, "relay": "connected", "updatedAt": 1},
    "lastError": None, "logTail": [],
}


class FakeManager:
    def __init__(self):
        self.stopped = 0

    def status(self):
        return dict(STATUS)

    def start(self):
        return dict(STATUS)

    def stop(self):
        self.stopped += 1
        return {"stopped": True, "pid": 999}


def test_host_status(monkeypatch):
    monkeypatch.setattr(devices_api, "_host", lambda: FakeManager())
    out = devices_api.host_status()
    assert out["state"] == "running"
    assert out["codes"]["controlCode"] == "123456"


def test_host_start_stop(monkeypatch):
    manager = FakeManager()
    monkeypatch.setattr(devices_api, "_host", lambda: manager)
    persisted = []
    monkeypatch.setattr(devices_api, "_persist_host_auto_start", persisted.append)
    assert devices_api.host_start()["state"] == "running"
    out = devices_api.host_stop()
    assert out["stopped"] is True
    assert manager.stopped == 1
    # 开关状态随启停落盘：应用重启后据此自动拉起被控端
    assert persisted == [True, False]


def test_host_codes(monkeypatch):
    monkeypatch.setattr(devices_api, "_host", lambda: FakeManager())
    out = devices_api.host_codes()
    assert out["codes"]["pairingCode"] == "654321"


def test_host_error_mapping(monkeypatch):
    class Boom:
        def start(self):
            raise HostError("RELAY_NOT_CONFIGURED", "尚未配置 Airhand 中转服务器", 409)

    monkeypatch.setattr(devices_api, "_host", lambda: Boom())
    persisted = []
    monkeypatch.setattr(devices_api, "_persist_host_auto_start", persisted.append)
    with pytest.raises(HTTPException) as err:
        devices_api.host_start()
    assert err.value.status_code == 409
    assert err.value.detail["code"] == "RELAY_NOT_CONFIGURED"
    # 启动失败不改记忆状态
    assert persisted == []
