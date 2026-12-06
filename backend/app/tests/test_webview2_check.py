"""webview2_check 纯逻辑单测：注入假注册表读取器，不碰真实注册表。

覆盖：HKLM 有值 / HKCU 有值 / 都没有 / pv="0.0.0.0" / 空串与空白 /
单键读取抛异常 / 双键并存时的优先级。
"""
from __future__ import annotations

from backend.app import webview2_check as wv

HKLM_PATH, HKCU_PATH = wv.REGISTRY_PATHS


def _reader(values: dict):
    """values: {path: value}；未列出的键按「不存在」抛 OSError（模拟 winreg）。"""

    def read_value(path, name):
        assert name == "pv"
        if path not in values:
            raise FileNotFoundError(path)
        return values[path]

    return read_value


def test_hklm_value_wins():
    read = _reader({HKLM_PATH: "150.0.4078.48", HKCU_PATH: "120.0.0.0"})
    assert wv.runtime_version(read) == "150.0.4078.48"
    assert wv.is_installed(read) is True
    hint = wv.install_hint(read)
    assert hint["ok"] is True
    assert hint["version"] == "150.0.4078.48"
    assert hint["downloadUrl"] == wv.DOWNLOAD_URL


def test_hkcu_fallback_when_hklm_missing():
    read = _reader({HKCU_PATH: "131.1.2.3"})
    assert wv.runtime_version(read) == "131.1.2.3"
    assert wv.is_installed(read) is True


def test_hkcu_fallback_when_hklm_invalid():
    read = _reader({HKLM_PATH: "0.0.0.0", HKCU_PATH: "131.1.2.3"})
    assert wv.runtime_version(read) == "131.1.2.3"


def test_not_installed_when_both_missing():
    read = _reader({})
    assert wv.runtime_version(read) is None
    assert wv.is_installed(read) is False
    hint = wv.install_hint(read)
    assert hint == {"ok": False, "version": None, "downloadUrl": wv.DOWNLOAD_URL}


def test_zero_version_is_treated_as_missing():
    read = _reader({HKLM_PATH: "0.0.0.0", HKCU_PATH: "0.0.0.0"})
    assert wv.runtime_version(read) is None
    assert wv.is_installed(read) is False


def test_empty_and_blank_values_are_invalid():
    read = _reader({HKLM_PATH: "", HKCU_PATH: "   "})
    assert wv.runtime_version(read) is None
    assert wv.is_installed(read) is False


def test_whitespace_trimmed_and_none_skipped():
    read = _reader({HKLM_PATH: None, HKCU_PATH: " 140.0.1.2 "})
    assert wv.runtime_version(read) == "140.0.1.2"


def test_reader_exception_on_one_key_does_not_block_next():
    def read(path, name):
        if path == HKLM_PATH:
            raise PermissionError("denied")
        return "139.0.0.1"

    assert wv.runtime_version(read) == "139.0.0.1"


def test_non_windows_without_reader_reports_ok(monkeypatch):
    """非 Windows 不检测：直接 ok（开发机不误报）。"""
    monkeypatch.setattr(wv.sys, "platform", "linux")
    assert wv.install_hint() == {"ok": True, "version": None, "downloadUrl": wv.DOWNLOAD_URL}
    assert wv.is_installed() is True


def test_detection_exception_allows_startup(monkeypatch):
    """运行时读取实现整体抛异常：按已安装放行，不拦截启动。"""
    monkeypatch.setattr(wv, "_read_registry_value", _reader({}))
    monkeypatch.setattr(wv, "runtime_version", lambda _read: (_ for _ in ()).throw(RuntimeError("boom")))
    assert wv.is_installed() is True
