"""WebView2 运行时检测与安装引导（桌面壳启动期使用，纯逻辑优先）。

检测依据：EdgeUpdate 在 HKLM（WOW6432Node）或 HKCU 的 Clients 键下写入
`pv` 版本值。任一值存在且非空、非 "0.0.0.0" 即视为已安装。读取器以
`read_value(path, name)` 注入，便于无注册表环境（CI/非 Windows）单测。

任何检测异常都按「已安装」放行：检测只是启动前的提示，不能反过来
把应用挡在启动线之外。
"""
from __future__ import annotations

import logging
import sys
from typing import Callable, Optional

logger = logging.getLogger(__name__)

# WebView2 Evergreen Runtime 的固定 Client GUID（微软官方文档同值）
CLIENT_ID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

# 官方 Evergreen Bootstrapper 引导页（安装包侧由 installer.iss 自行下载）
DOWNLOAD_URL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"

_EDGE_UPDATE = "Microsoft\\EdgeUpdate\\Clients\\" + CLIENT_ID

# 先系统级（机器安装）、后用户级（单用户安装）。64 位系统上明确写
# WOW6432Node 路径，按默认 32 位视图读取即可命中（本机实测 HKLM 已装）。
REGISTRY_PATHS = (
    "HKLM\\SOFTWARE\\WOW6432Node\\" + _EDGE_UPDATE,
    "HKCU\\Software\\" + _EDGE_UPDATE,
)

_HIVES = {"HKLM": "HKEY_LOCAL_MACHINE", "HKCU": "HKEY_CURRENT_USER"}


def _clean_version(raw: object) -> Optional[str]:
    """把 pv 原始值规范成版本串；无效（空/0.0.0.0）返回 None。"""
    if raw is None:
        return None
    text = str(raw).strip()
    if not text or text == "0.0.0.0":
        return None
    return text


def runtime_version(read_value: Callable[[str, str], Optional[str]]) -> Optional[str]:
    """逐个键读取 pv，返回首个有效版本；都无效返回 None。

    read_value(path, name) 返回字符串或 None；单键读取失败不影响后续键。
    """
    for path in REGISTRY_PATHS:
        try:
            raw = read_value(path, "pv")
        except Exception:  # noqa: BLE001 - 单个键不可读（权限/不存在）继续下一个
            continue
        version = _clean_version(raw)
        if version is not None:
            return version
    return None


def _read_registry_value(path: str, name: str) -> Optional[str]:
    """winreg 读取实现：path 首段是 HKLM/HKCU，其余为子键；缺失返回 None。"""
    import winreg

    hive_name, _, subkey = path.partition("\\")
    hive = getattr(winreg, _HIVES.get(hive_name, ""), None)
    if hive is None or not subkey:
        return None
    try:
        with winreg.OpenKey(hive, subkey) as key:
            value, _type = winreg.QueryValueEx(key, name)
        return value
    except OSError:
        return None


def install_hint(read_value: Optional[Callable[[str, str], Optional[str]]] = None) -> dict:
    """桌面壳启动前的一次性判断：{"ok", "version", "downloadUrl"}。

    ok=True 表示可继续启动（已安装 / 非 Windows / 检测异常）。
    """
    if read_value is None:
        if sys.platform != "win32":
            # 非 Windows 不检测，避免开发机误报拦截启动
            return {"ok": True, "version": None, "downloadUrl": DOWNLOAD_URL}
        read_value = _read_registry_value
    try:
        version = runtime_version(read_value)
    except Exception:  # noqa: BLE001 - 检测链路异常一律放行
        logger.warning("WebView2 运行时检测异常，按已安装继续启动", exc_info=True)
        return {"ok": True, "version": None, "downloadUrl": DOWNLOAD_URL}
    return {"ok": version is not None, "version": version, "downloadUrl": DOWNLOAD_URL}


def is_installed(read_value: Optional[Callable[[str, str], Optional[str]]] = None) -> bool:
    """WebView2 运行时是否可用；显式注入 read_value 时按其结果判断。"""
    return bool(install_hint(read_value)["ok"])
