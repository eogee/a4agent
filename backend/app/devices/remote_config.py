"""跨网远控的本地配置：Airhand 中转地址与证书指纹（契约 V0.1 DD-6）。

本轮只允许本机回环中转做实验；正式中继位置与证书待负责人指定后再写入这里。
环境变量 A4AGENT_REMOTE_RELAY / A4AGENT_REMOTE_RELAY_PIN 可覆盖（测试与临时实验用）。
"""
import os
from pathlib import Path

from ..config_io import atomic_write_doc, read_doc

FILE_NAME = "remote_config.json"


class RemoteConfig:
    def __init__(self, path: Path | None = None):
        self.path = path or (get_data_dir() / FILE_NAME)

    def load(self) -> dict:
        doc = read_doc(self.path, "json")
        relay = str(doc.get("relay") or "").strip() \
            or os.environ.get("A4AGENT_REMOTE_RELAY", "").strip()
        pin = str(doc.get("relay_pin") or "").strip() \
            or os.environ.get("A4AGENT_REMOTE_RELAY_PIN", "").strip()
        return {"relay": relay, "relayPin": pin.lower()}

    def save(self, relay: str, relay_pin: str = "") -> dict:
        relay = (relay or "").strip()
        pin = (relay_pin or "").strip().lower()
        if pin and len(pin) != 64:
            raise ValueError("证书指纹必须是 64 位十六进制")
        atomic_write_doc(self.path, {"relay": relay, "relay_pin": pin}, "json")
        return self.load()


def get_data_dir() -> Path:
    from ..database import get_data_dir as _dir

    return _dir()


config = None


def get_config() -> RemoteConfig:
    global config
    if config is None:
        config = RemoteConfig()
    return config
