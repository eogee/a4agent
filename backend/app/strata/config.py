"""Strata 控制台配置与 JSON 持久化（对齐 llama/config.py 的风格）。

存储于 get_data_dir() / strata_config.json。control_dir / engine_dir 为空表示使用
组件仓库中的当前激活版本。
"""
import json
import logging
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path

from ..database import get_data_dir

logger = logging.getLogger(__name__)

CONFIG_NAME = "strata_config.json"
COMPONENT_ROOT_NAME = "a4agent-strata"
DEFAULT_FEED_URL = (
    "https://github.com/Niko1221/Strata/releases/latest/download/strata-feed.json")
DEFAULT_RUN_CONFIG = "C:/models/Qwen4-35B-A3B-run/strata-qwen4-official.json"

_lock = threading.Lock()


@dataclass
class UpdateSettings:
    feed_url: str = DEFAULT_FEED_URL
    proxy: str = ""  # 空 = 自动（环境变量或 Windows 系统代理）
    last_check_at: str = ""
    last_sequence: int = 0
    latest: dict | None = None  # 最近一次 check 的选中包（control/engine 条目）


@dataclass
class RunSettings:
    auto_restart_on_crash: bool = False


DEFAULT_MANAGED: dict = {
    "model_dir": "",
    "ple_gguf": "",
    "mmproj": "",
    "model_name": "qwen4-35b-a3b-q4km",
    "max_context": 409600,
    "kv": "int8",
    "spec": 2,
    "prefill": 4096,
    "mtp": True,
    "vram_reserve_mib": 512,
    "parallel": 1,
    "expert_cache": "auto",
    "vision": True,
}


@dataclass
class StrataConfig:
    port: int = 8080
    host: str = "127.0.0.1"
    # managed = 托管参数（默认，llama 式可编辑设置）；file = 高级：直接选运行配置文件
    mode: str = "managed"
    managed: dict = field(default_factory=lambda: dict(DEFAULT_MANAGED))
    run_config_path: str = ""
    control_dir: str = ""
    engine_dir: str = ""
    prev_control_dir: str = ""
    prev_engine_dir: str = ""
    component_root: str = ""
    update: UpdateSettings = field(default_factory=UpdateSettings)
    run: RunSettings = field(default_factory=RunSettings)

    def effective_root(self) -> Path:
        if self.component_root.strip():
            return Path(self.component_root)
        return Path.home() / "AppData" / "Local" / "Programs" / COMPONENT_ROOT_NAME


def _config_path() -> Path:
    return Path(get_data_dir()) / CONFIG_NAME


def load_config() -> StrataConfig:
    path = _config_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        cfg = StrataConfig()
        if Path(DEFAULT_RUN_CONFIG).is_file():
            cfg.run_config_path = DEFAULT_RUN_CONFIG
        return cfg
    except (OSError, ValueError) as e:
        logger.warning("strata 配置读取失败，使用默认值：%s", e)
        return StrataConfig()
    cfg = StrataConfig()
    for key in ("port", "host", "run_config_path", "control_dir", "engine_dir",
                "prev_control_dir", "prev_engine_dir", "component_root"):
        if key in data and data[key] is not None:
            setattr(cfg, key, data[key])
    if "mode" in data and data["mode"] in ("managed", "file"):
        cfg.mode = data["mode"]
    elif data.get("run_config_path"):
        cfg.mode = "file"  # 旧配置（只有 run_config_path）保持原行为
    if isinstance(data.get("managed"), dict):
        cfg.managed = {**DEFAULT_MANAGED, **data["managed"]}
    upd = data.get("update") or {}
    for key in ("feed_url", "proxy", "last_check_at", "last_sequence",
                "latest"):
        if key in upd and upd[key] is not None:
            setattr(cfg.update, key, upd[key])
    run = data.get("run") or {}
    if "auto_restart_on_crash" in run:
        cfg.run.auto_restart_on_crash = bool(run["auto_restart_on_crash"])
    return cfg


def save_config(cfg: StrataConfig) -> None:
    with _lock:
        path = _config_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = asdict(cfg)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                       encoding="utf-8")
        tmp.replace(path)
