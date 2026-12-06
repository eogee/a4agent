"""desktop.py 壳层纯逻辑单测：不建真窗口、不弹真对话框、不读注册表。

desktop.py 模块级会 import webview 与 backend.app.main（后者建库/seed），
因此加载前用空模块顶替这两个重依赖，只验证壳层自己的纯函数/方法：
有界收尾步骤、WebView2 缺失引导、原生全屏桥。
"""
from __future__ import annotations

import importlib.util
import sys
import threading
import time
import types
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="module")
def desktop():
    """按文件路径加载 desktop.py，重依赖用空壳模块顶替。"""
    stub_webview = types.ModuleType("webview")
    stub_webview.windows = []
    stub_main = types.ModuleType("backend.app.main")
    stub_main.app = object()
    original = {name: sys.modules.get(name) for name in ("webview", "backend.app.main")}
    sys.modules["webview"] = stub_webview
    sys.modules["backend.app.main"] = stub_main
    try:
        spec = importlib.util.spec_from_file_location("desktop_shell_under_test", REPO / "desktop.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        for name, value in original.items():
            if value is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = value
    return module


# ---------------------------------------------------------------- 有界收尾步骤


def test_run_step_completes(desktop):
    marks = []
    assert desktop._run_step("ok-step", lambda: marks.append(1), 1.0) is True
    assert marks == [1]


def test_run_step_swallows_exception(desktop):
    def boom():
        raise RuntimeError("boom")

    assert desktop._run_step("boom-step", boom, 1.0) is False


def test_run_step_timeout_is_bounded(desktop):
    release = threading.Event()

    def hang():
        release.wait(10)

    started = time.monotonic()
    try:
        assert desktop._run_step("hang-step", hang, 0.2) is False
        elapsed = time.monotonic() - started
    finally:
        release.set()
    # 卡死步骤最多占用 timeout 附近的时间，返回后主流程继续
    assert elapsed < 1.0


def test_stop_helpers_are_importable(desktop):
    """各回收入口都是零参函数（main 的收尾链依赖它们按步执行）。"""
    for name in (
        "_stop_tray",
        "_stop_task_runner",
        "_stop_opencode_listen",
        "_stop_llama",
        "_stop_node_guardian",
        "_stop_remote_sidecar",
        "_stop_host_module",
    ):
        assert callable(getattr(desktop, name))


# ------------------------------------------------------------- WebView2 引导


def _hint(ok: bool, version=None):
    from backend.app import webview2_check

    return {"ok": ok, "version": version, "downloadUrl": webview2_check.DOWNLOAD_URL}


def test_webview2_installed_continues(desktop, monkeypatch):
    from backend.app import webview2_check

    monkeypatch.setattr(webview2_check, "install_hint", lambda: _hint(True, "150.0.4078.48"))
    popped = []
    monkeypatch.setattr(desktop, "_message_box", lambda *a: popped.append(a))
    desktop._ensure_webview2_runtime()  # 不抛 SystemExit
    assert popped == []


def test_webview2_missing_cancel_exits_2(desktop, monkeypatch):
    from backend.app import webview2_check

    monkeypatch.setattr(webview2_check, "install_hint", lambda: _hint(False))
    monkeypatch.setattr(desktop, "_message_box", lambda text, title, flags: 2)  # IDCANCEL
    cleared = []
    monkeypatch.setattr(desktop, "clear_instance", lambda: cleared.append(1))
    import webbrowser

    opened = []
    monkeypatch.setattr(webbrowser, "open", lambda url: opened.append(url))
    with pytest.raises(SystemExit) as exc:
        desktop._ensure_webview2_runtime()
    assert exc.value.code == 2
    assert opened == []  # 取消不打开下载页
    assert cleared == [1]


def test_webview2_missing_ok_opens_download(desktop, monkeypatch):
    from backend.app import webview2_check

    monkeypatch.setattr(webview2_check, "install_hint", lambda: _hint(False))
    monkeypatch.setattr(desktop, "_message_box", lambda text, title, flags: 1)  # IDOK
    monkeypatch.setattr(desktop, "clear_instance", lambda: None)
    import webbrowser

    opened = []
    monkeypatch.setattr(webbrowser, "open", lambda url: opened.append(url))
    with pytest.raises(SystemExit) as exc:
        desktop._ensure_webview2_runtime()
    assert exc.value.code == 2
    assert opened == [webview2_check.DOWNLOAD_URL]


def test_webview2_message_text_mentions_runtime(desktop):
    text = desktop.WEBVIEW2_MISSING_TEXT
    assert "WebView2" in text and "确定" in text and "取消" in text


def test_webview2_detection_exception_continues(desktop, monkeypatch):
    from backend.app import webview2_check

    def boom():
        raise RuntimeError("detect failed")

    monkeypatch.setattr(webview2_check, "install_hint", boom)
    desktop._ensure_webview2_runtime()  # 不抛 SystemExit


# ------------------------------------------------------------- 原生全屏桥


class _FakeWin:
    def __init__(self):
        self.toggles = 0

    def toggle_fullscreen(self):
        self.toggles += 1


@pytest.fixture()
def fake_window(desktop, monkeypatch):
    win = _FakeWin()
    stub = types.ModuleType("webview")
    stub.windows = [win]
    monkeypatch.setitem(sys.modules, "webview", stub)
    desktop._STATE["fullscreen"] = False
    return win


def test_toggle_fullscreen_flips_state(desktop, fake_window):
    api = desktop.DesktopApi()
    assert api.toggle_fullscreen() == {"ok": True, "fullscreen": True}
    assert api.toggle_fullscreen() == {"ok": True, "fullscreen": False}
    assert fake_window.toggles == 2


def test_set_fullscreen_is_idempotent(desktop, fake_window):
    api = desktop.DesktopApi()
    assert api.set_fullscreen(True) == {"ok": True, "fullscreen": True}
    assert api.set_fullscreen(True) == {"ok": True, "fullscreen": True}  # 不重复切换
    assert fake_window.toggles == 1
    assert api.set_fullscreen(False) == {"ok": True, "fullscreen": False}
    assert fake_window.toggles == 2


def test_fullscreen_without_window_is_not_ok(desktop, monkeypatch):
    stub = types.ModuleType("webview")
    stub.windows = []
    monkeypatch.setitem(sys.modules, "webview", stub)
    assert desktop.DesktopApi().toggle_fullscreen() == {"ok": False}


def test_fullscreen_failure_is_reported(desktop, fake_window, monkeypatch):
    def boom():
        raise RuntimeError("native failed")

    monkeypatch.setattr(fake_window, "toggle_fullscreen", boom)
    desktop._STATE["fullscreen"] = False
    assert desktop.DesktopApi().toggle_fullscreen() == {"ok": False}
    assert desktop._STATE["fullscreen"] is False  # 失败不改镜像状态
