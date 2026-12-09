"""跨网远控的本地配置：Airhand 中转地址与证书指纹（契约 V0.1 DD-6）。

官方默认中继：运营部署后把地址与证书指纹填进 DEFAULT_RELAY / DEFAULT_RELAY_PIN，
未显式配置（文件与环境下均为空）的用户即可开箱使用；此处留空时行为与旧版一致。
优先级：配置文件 > 环境变量（A4AGENT_REMOTE_RELAY / A4AGENT_REMOTE_RELAY_PIN，测试与临时实验用）
> 官方默认。
"""
import os
from pathlib import Path

from ..config_io import atomic_write_doc, read_doc

FILE_NAME = "remote_config.json"

# 官方默认中继（host:port）与证书 SHA-256（64 位十六进制）。
# 已部署为常驻服务（eogee ECS，systemd `airhand-relay`，UDP 4433，证书在部署目录持久化）。
# 定位：信令为主 + 打洞失败时的兜底数据面；服务器出口有限，重负载场景请引导用户自建中继。
DEFAULT_RELAY = "118.195.139.208:4433"
DEFAULT_RELAY_PIN = "5459a608ce30b29835423a9b9266540db32dd2f2d77d4be37861f231e063767c"


class RemoteConfig:
    def __init__(self, path: Path | None = None):
        self.path = path or (get_data_dir() / FILE_NAME)

    def load(self) -> dict:
        doc = read_doc(self.path, "json")
        default_relay = (DEFAULT_RELAY or "").strip()
        default_pin = (DEFAULT_RELAY_PIN or "").strip().lower()
        relay = str(doc.get("relay") or "").strip() \
            or os.environ.get("A4AGENT_REMOTE_RELAY", "").strip() \
            or default_relay
        pin = str(doc.get("relay_pin") or "").strip() \
            or os.environ.get("A4AGENT_REMOTE_RELAY_PIN", "").strip()
        official = bool(default_relay) and relay == default_relay
        if not pin and official:
            pin = default_pin
        return {
            "relay": relay,
            "relayPin": pin.lower(),
            "official": official,
            "hasDefault": bool(default_relay),
            "defaultRelay": default_relay,
            "defaultPin": default_pin,
            # 「允许远程控制」记得住：应用启动时据此自动拉起本机被控端
            "hostAutoStart": bool(doc.get("host_auto_start")),
        }

    def save(self, relay: str, relay_pin: str = "") -> dict:
        relay = (relay or "").strip()
        pin = (relay_pin or "").strip().lower()
        if pin and len(pin) != 64:
            raise ValueError("证书指纹必须是 64 位十六进制")
        # 合并写：保留 host_auto_start 等本类不直接管理的键
        doc = read_doc(self.path, "json")
        doc.update({"relay": relay, "relay_pin": pin})
        atomic_write_doc(self.path, doc, "json")
        return self.load()

    def set_host_auto_start(self, on: bool) -> dict:
        """记住「允许远程控制」的开关状态（应用启动时据此自动拉起被控端）。"""
        doc = read_doc(self.path, "json")
        doc["host_auto_start"] = bool(on)
        atomic_write_doc(self.path, doc, "json")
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
