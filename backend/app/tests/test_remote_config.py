"""跨网远控配置（中转地址与证书指纹）测试。"""
import json

import pytest

from backend.app.devices import remote_config
from backend.app.devices.remote_config import RemoteConfig
from backend.app.devices.store import DeviceStore


def _clear_env(monkeypatch):
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY", raising=False)
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY_PIN", raising=False)


def test_default_empty(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "")
    cfg = RemoteConfig(tmp_path / "remote_config.json").load()
    assert cfg["relay"] == "" and cfg["relayPin"] == ""
    assert cfg["official"] is False and cfg["hasDefault"] is False


def test_save_and_load(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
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
    assert cfg["relay"] == "relay.test:4433"
    assert cfg["relayPin"] == "cd" * 32


def test_pin_validation(tmp_path):
    cfg = RemoteConfig(tmp_path / "remote_config.json")
    with pytest.raises(ValueError):
        cfg.save("r:1", "not-a-fingerprint")


def test_host_auto_start_persists_and_survives_relay_save(tmp_path, monkeypatch):
    """「允许远程控制」记忆：写入后跨实例可读，改中继不丢，关闭可清除。"""
    _clear_env(monkeypatch)
    path = tmp_path / "remote_config.json"
    cfg = RemoteConfig(path)
    assert cfg.load()["hostAutoStart"] is False
    cfg.set_host_auto_start(True)
    assert RemoteConfig(path).load()["hostAutoStart"] is True
    cfg.save("127.0.0.1:4433", "AB" * 32)
    assert RemoteConfig(path).load()["hostAutoStart"] is True
    cfg.set_host_auto_start(False)
    assert RemoteConfig(path).load()["hostAutoStart"] is False


def test_official_default_applies_when_unconfigured(tmp_path, monkeypatch):
    """官方默认中继：文件与环境都为空时自动使用，并带上默认证书指纹。"""
    _clear_env(monkeypatch)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "relay.example.com:4433")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "EF" * 32)
    cfg = RemoteConfig(tmp_path / "remote_config.json").load()
    assert cfg["relay"] == "relay.example.com:4433"
    assert cfg["relayPin"] == "ef" * 32
    assert cfg["official"] is True
    assert cfg["hasDefault"] is True


def test_custom_relay_overrides_default(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "relay.example.com:4433")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "ef" * 32)
    path = tmp_path / "remote_config.json"
    RemoteConfig(path).save("self.hosted:4433", "")
    cfg = RemoteConfig(path).load()
    assert cfg["relay"] == "self.hosted:4433"
    assert cfg["relayPin"] == ""          # 自定义中继留空指纹 = 首次信任，不套默认值
    assert cfg["official"] is False
    assert cfg["hasDefault"] is True


def test_official_relay_without_pin_uses_default_pin(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "relay.example.com:4433")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "ef" * 32)
    path = tmp_path / "remote_config.json"
    RemoteConfig(path).save("relay.example.com:4433", "")
    cfg = RemoteConfig(path).load()
    assert cfg["official"] is True
    assert cfg["relayPin"] == "ef" * 32


def test_save_empty_restores_default(tmp_path, monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "relay.example.com:4433")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "ef" * 32)
    path = tmp_path / "remote_config.json"
    RemoteConfig(path).save("self.hosted:4433", "")
    cfg = RemoteConfig(path).save("", "")
    assert cfg["relay"] == "relay.example.com:4433"
    assert cfg["official"] is True


def test_env_relay_beats_default(tmp_path, monkeypatch):
    monkeypatch.setenv("A4AGENT_REMOTE_RELAY", "relay.test:4433")
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY_PIN", raising=False)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "relay.example.com:4433")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "ef" * 32)
    cfg = RemoteConfig(tmp_path / "missing.json").load()
    assert cfg["relay"] == "relay.test:4433"
    assert cfg["official"] is False
    assert cfg["hasDefault"] is True


def test_store_module_import_is_clean():
    # 远端模块与设备存储互不干扰（airhand 绑定字段不影响既有查询）
    assert DeviceStore is not None

def test_shipped_official_constants_shape():
    """发行常量成对出现：填了地址就必须填 64 位指纹（避免默认中继不可校验）。"""
    relay = remote_config.DEFAULT_RELAY.strip()
    pin = remote_config.DEFAULT_RELAY_PIN.strip()
    assert bool(relay) == bool(pin)
    if relay:
        assert ":" in relay
        assert len(pin) == 64 and all(c in "0123456789abcdef" for c in pin.lower())

