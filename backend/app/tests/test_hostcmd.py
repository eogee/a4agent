"""被控端管理命令通道（hostcmd）测试：ack 往返、超时、未运行、ACL 失败降级、API 审计。

host 侧轮询由伪 host 线程模拟（真实实现见实验副本 hostcmd.rs）；不启动真实进程。
"""
import json
import threading
import time

import pytest
from fastapi import HTTPException

from backend.app.api.v1 import devices as devices_api
from backend.app.devices import hostcmd
from backend.app.devices.hostcmd import HostCmdError

CODES = {"controlCode": "123456", "pairingCode": "654321",
         "pairingLocked": False, "relay": "connected", "updatedAt": 1}


class FakeManager:
    def __init__(self, data_dir, running=True):
        self.data_dir = data_dir
        self._running = running

    def running_pid(self):
        return 999 if self._running else None

    def status(self):
        return {"state": "running", "codes": dict(CODES)}


def _fake_host(data_dir, seconds=3.0):
    """模拟 host：轮询命令文件 → 校验 → 写 ack → 删除命令文件。"""
    def loop():
        deadline = time.time() + seconds
        cmd = data_dir / hostcmd.COMMAND_FILE
        while time.time() < deadline:
            if cmd.is_file():
                doc = json.loads(cmd.read_text(encoding="utf-8"))
                ack = {"ts": doc["ts"], "nonce": doc["nonce"], "op": doc["op"],
                       "ok": True}
                (data_dir / hostcmd.ACK_FILE).write_text(
                    json.dumps(ack), encoding="utf-8")
                cmd.unlink()
                return
            time.sleep(0.05)
    thread = threading.Thread(target=loop, daemon=True)
    thread.start()
    return thread


def test_send_success(tmp_path):
    manager = FakeManager(tmp_path)
    host = _fake_host(tmp_path)
    ack = hostcmd.send(manager, "pairing.reset", timeout=3.0)
    host.join(timeout=3.0)
    assert ack["ok"] is True
    assert ack["op"] == "pairing.reset"
    assert not (tmp_path / hostcmd.COMMAND_FILE).exists()
    assert (tmp_path / hostcmd.ACK_FILE).is_file()


def test_send_not_running(tmp_path):
    manager = FakeManager(tmp_path, running=False)
    with pytest.raises(HostCmdError) as err:
        hostcmd.send(manager, "pairing.reset")
    assert err.value.code == "HOST_NOT_RUNNING"
    assert err.value.status == 409


def test_send_timeout(tmp_path):
    manager = FakeManager(tmp_path)
    with pytest.raises(HostCmdError) as err:
        hostcmd.send(manager, "pairing.reset", timeout=0.4)
    assert err.value.code == "HOST_CMD_TIMEOUT"
    assert err.value.status == 504


def test_acl_failure_degrades(tmp_path, monkeypatch):
    def boom(*args, **kwargs):
        raise OSError("icacls missing")

    monkeypatch.setattr(hostcmd.subprocess, "run", boom)
    path = tmp_path / "x.json"
    hostcmd._write_json(path, {"ts": 1, "nonce": "n", "op": "pairing.reset"})
    assert json.loads(path.read_text(encoding="utf-8"))["op"] == "pairing.reset"


def test_api_reset_success(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(devices_api, "_host", lambda: FakeManager(tmp_path))
    monkeypatch.setattr(hostcmd, "send", lambda m, op, timeout=6.0: {"ok": True, "op": op})
    monkeypatch.setattr(hostcmd, "audit_host", lambda op, code="", device_id="local-host": calls.append((op, code)))
    out = devices_api.host_pairing_reset()
    assert out["ok"] is True
    assert out["codes"]["pairingCode"] == "654321"
    assert calls == [("pairing.reset", "")]


def test_api_reset_host_not_running(tmp_path, monkeypatch):
    calls = []

    def fail(m, op, timeout=6.0):
        raise HostCmdError("HOST_NOT_RUNNING", "被控端未在运行", 409)

    monkeypatch.setattr(devices_api, "_host", lambda: FakeManager(tmp_path))
    monkeypatch.setattr(hostcmd, "send", fail)
    monkeypatch.setattr(hostcmd, "audit_host", lambda op, code="", device_id="local-host": calls.append((op, code)))
    with pytest.raises(HTTPException) as err:
        devices_api.host_pairing_forget()
    assert err.value.status_code == 409
    assert err.value.detail["code"] == "HOST_NOT_RUNNING"
    assert calls == [("pairing.forget", "HOST_NOT_RUNNING")]


def test_api_failed_ack(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(devices_api, "_host", lambda: FakeManager(tmp_path))
    monkeypatch.setattr(hostcmd, "send",
                        lambda m, op, timeout=6.0: {"ok": False, "error": "过期命令"})
    monkeypatch.setattr(hostcmd, "audit_host", lambda op, code="", device_id="local-host": calls.append((op, code)))
    with pytest.raises(HTTPException) as err:
        devices_api.host_pairing_reset()
    assert err.value.status_code == 502
    assert err.value.detail["code"] == "HOST_CMD_FAILED"
    assert calls == [("pairing.reset", "HOST_CMD_FAILED")]
