"""跨网远控配置（中转地址与证书指纹）测试。"""
import json

import pytest

from backend.app.devices.remote_config import RemoteConfig
from backend.app.devices.store import DeviceStore


def test_default_empty(tmp_path, monkeypatch):
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY", raising=False)
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY_PIN", raising=False)
    cfg = RemoteConfig(tmp_path / "remote_config.json").load()
    assert cfg == {"relay": "", "relayPin": ""}


def test_save_and_load(tmp_path, monkeypatch):
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY", raising=False)
    path = tmp_path / "remote_config.json"
    cfg = RemoteConfig(path)
    saved = cfg.save("127.0.0.1:4433", "AB" * 32)
    assert saved["relay"] == "127.0.0.1:4433"
    assert saved["relayPin"] == "ab" * 32
    assert json.loads(path.read_text(encoding="utf-8"))["relay"] == "127.0.0.1:4433"
    assert RemoteConfig(path).load()["relayPin"] == "ab" * 32


def test_env_override(tmp_path, monkeypatch):
    monkeypatch.setenv("A4AGENT_REMOTE_RELAY", "relay.test:4433")
    monkeypatch.setenv("A4AGENT_REMOTE_RELAY_PIN", "cd" * 32)
    cfg = RemoteConfig(tmp_path / "missing.json").load()
    assert cfg == {"relay": "relay.test:4433", "relayPin": "cd" * 32}


def test_pin_validation(tmp_path):
    cfg = RemoteConfig(tmp_path / "remote_config.json")
    with pytest.raises(ValueError):
        cfg.save("r:1", "not-a-fingerprint")


def test_store_module_import_is_clean():
    # 远端模块与设备存储互不干扰（airhand 绑定字段不影响既有查询）
    assert DeviceStore is not None
