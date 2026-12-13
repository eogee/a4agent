"""桌面入口：pywebview 加载 FastAPI 服务。

用法：
    python desktop.py
"""
import logging
import os
import socket
import sys
import threading
import time

# 允许从项目根目录导入 backend 包（pyinstaller 打包时也依赖此路径策略）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if "--proxy-stop" in sys.argv:
    # 卸载/升级时停止后台翻译代理。必须在此处短路，
    # 避免拉入 backend.app.main 触发 FastAPI 初始化（建库、seed 等副作用）。
    from backend.app.proxy_standalone import stop_proxy

    stop_proxy()
    sys.exit(0)

if "--proxy" in sys.argv:
    # 后台翻译代理进程。必须同样短路在 import webview / backend.app.main 之前：
    # 否则冻结版的 --proxy 子进程会先完整启动应用（调度器、设备守护、启动自启
    # 代理线程全跑一遍），自启线程又会再拉起新的 --proxy，形成递归竞争——
    # 实测表现为代理写了状态文件随即退出、重启后自启形同虚设。
    from backend.app.proxy_standalone import main as proxy_main

    proxy_main()
    sys.exit(0)

if "--apply-update" in sys.argv:
    # 自更新应用阶段（由 updater.apply 以 DETACHED_PROCESS 独立拉起）：
    # 等待主实例退出并释放 AppMutex，然后启动安装器并立即退出。
    # 必须短路在 import webview / FastAPI / acquire() 之前，仅用 stdlib。
    import ctypes
    import subprocess
    import time
    from ctypes import wintypes

    _MUTEX = "Local\\A4AgentDesktopApp"
    _ERROR_ALREADY_EXISTS = 183

    def _wait_mutex_released(timeout_s: float = 20) -> bool:
        """轮询等待主实例释放 AppMutex；拿到所有权立即释放给安装器。

        与 singleton.acquire 同一道安全通道：use_last_error=True +
        ctypes.get_last_error()，误读 LastError 会把「主实例还在」判成
        「已退出」，提前拉起安装器撞正在被占用的 _internal。
        """
        if sys.platform != "win32":
            time.sleep(2)  # 非 Windows 开发兜底
            return True
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            handle = kernel32.CreateMutexW(None, False, _MUTEX)
            if not handle:  # 创建失败（如权限）→ 重试，不当作已就绪
                time.sleep(0.2)
                continue
            if ctypes.get_last_error() != _ERROR_ALREADY_EXISTS:
                kernel32.CloseHandle(handle)  # 立即释放，让安装器能创建互斥体
                return True
            kernel32.CloseHandle(handle)
            time.sleep(0.2)
        return False

    idx = sys.argv.index("--apply-update")
    installer = sys.argv[idx + 1] if idx + 1 < len(sys.argv) else ""
    if not installer:
        sys.exit(2)
    # 主实例未在超时内释放 AppMutex（如异常卡死）→ 放弃应用，避免 Inno 覆盖失败/残留
    if not _wait_mutex_released():
        sys.exit(3)
    # 用 Popen 启动可见安装向导后立即退出：不 run 等待，否则本进程会一直占用
    # _internal 的 DLL 句柄，Inno 升级时 DelTree(_internal) 将残留旧文件。
    subprocess.Popen([installer], close_fds=True)
    time.sleep(1)
    os._exit(0)

if "--toast-wake" in sys.argv:
    # 原生 toast 点击唤醒：横幅 activationType="protocol" + launch="a4agent://wake"，
    # 协议处理器（见 win_toast_native.ensure_aumid 注册）指向本命令，系统在用户
    # 点击横幅时拉起新进程。必须短路在重型 import 之前；唤醒常驻实例主窗口，
    # 失败静默退出（通知点击不能报错打扰）。
    import json as _json
    import pathlib as _pathlib
    import urllib.request as _urllib

    try:
        override = os.environ.get("A4AGENT_DATA_DIR") or os.environ.get("A4API_DATA_DIR")
        if override:
            base = _pathlib.Path(override)
        elif getattr(sys, "frozen", False):
            base = _pathlib.Path(os.environ.get("APPDATA", str(_pathlib.Path.home()))) / "a4agent"
        else:
            base = _pathlib.Path(__file__).resolve().parent / "backend" / "database"
        port = int(_json.loads((base / "desktop.json").read_text(encoding="utf-8"))["port"])
        req = _urllib.Request(
            f"http://127.0.0.1:{port}/api/v1/desktop/wake", method="POST",
            data=b"{}", headers={"Content-Type": "application/json"})
        _urllib.urlopen(req, timeout=3).read()
    except Exception:  # noqa: BLE001 - 唤醒失败静默
        pass
    sys.exit(0)

if len(sys.argv) >= 2 and sys.argv[1] == "hook":
    # Hook 子命令：终端宿主（Claude Code / ZCode 等）以管道重定向调用本进程，
    # 读 stdin 载荷、stdout 回写决策。必须短路在重型 import 之前——hook 是
    # AI 每次事件都调用的热路径，启动延迟直接挂在用户每次工具调用上。
    from backend.app.hooks.dispatch import run_hook_cli

    sys.exit(run_hook_cli(sys.argv[2:]))

import webview  # noqa: E402

from backend.app.main import app  # noqa: E402
from backend.app.singleton import acquire  # noqa: E402
from backend.app.desktop_recovery import (  # noqa: E402
    clear_instance,
    recover_or_restart,
    wake_running_instance,
    write_instance,
)


_WINDOW = None
# pywebview 的 Window 没有 visible 属性，可见性由关窗/唤回事件自己记；
# fullscreen 是壳内镜像（pywebview 的 Window.fullscreen 只在构造时赋值，
# toggle_fullscreen 不会回写，直接读它会在第二次 set_fullscreen 时拿旧值）
_STATE = {"quitting": False, "visible": True, "tray": None, "fullscreen": False}

# 自绘标题栏借用原生 NC 命中测试：HTCAPTION 拖动，HT* 边缘缩放，手感与原生一致
_WM_NCLBUTTONDOWN = 0x00A1
_HTCAPTION = 0x0002
_RESIZE_HITS = {
    "left": 10,
    "right": 11,
    "top": 12,
    "topleft": 13,
    "topright": 14,
    "bottom": 15,
    "bottomleft": 16,
    "bottomright": 17,
}

# 桌面壳收尾日志走 backend.app 命名空间，与后端同一条 a4agent.log 通道
_exit_logger = logging.getLogger("backend.app")


def _window_fullscreen(target=None) -> dict:
    """切换/设置原生全屏，返回 {"ok": bool, "fullscreen": bool}。

    target=None 表示切换；否则只在当前状态与目标不同时才切换（幂等）。
    状态以壳内镜像 _STATE["fullscreen"] 为准：pywebview 的 Window.fullscreen
    不随 toggle_fullscreen 更新（只反映构造值），照它判断会让 set_fullscreen
    在第二次调用时误判为 no-op。
    """
    import webview as _webview

    windows = getattr(_webview, "windows", None) or []
    win = windows[0] if windows else None
    if win is None:
        return {"ok": False}
    current = bool(_STATE.get("fullscreen", False))
    try:
        if target is None or current != bool(target):
            win.toggle_fullscreen()
            current = not current
        _STATE["fullscreen"] = current
        return {"ok": True, "fullscreen": current}
    except Exception:  # noqa: BLE001 - 原生层不可用时前端自行回退浏览器行为
        return {"ok": False}


class RemoteWindowApi:
    """远程桌面独立窗口的原生桥：全屏与关闭只作用于该窗口自身。"""

    def __init__(self):
        self._win = None
        self._fullscreen = False

    def _bind(self, win) -> None:
        self._win = win

    def _apply_fullscreen(self, target=None) -> dict:
        win = self._win
        if win is None:
            return {"ok": False}
        try:
            if target is None or bool(target) != self._fullscreen:
                win.toggle_fullscreen()
                self._fullscreen = not self._fullscreen
            return {"ok": True, "fullscreen": self._fullscreen}
        except Exception:  # noqa: BLE001 - 原生层不可用时前端自行回退浏览器行为
            return {"ok": False}

    def toggle_fullscreen(self):
        return self._apply_fullscreen()

    def set_fullscreen(self, on: bool):
        return self._apply_fullscreen(bool(on))

    def close_window(self):
        win = self._win
        if win is not None:
            try:
                win.destroy()
            except Exception:  # noqa: BLE001 - 兜底：销毁失败则关闭
                try:
                    win.close()
                except Exception:
                    pass
        return {"ok": True}


class DesktopApi:
    """暴露给前端 JS 的原生对话框能力（window.pywebview.api.*）。

    仅在 pywebview 桌面环境存在；纯浏览器打开时前端自动退回手动输入路径。
    """

    def select_folder(self):
        """弹出系统文件夹选择对话框，返回所选路径；取消返回 None。"""
        import webview as _webview

        win = _webview.windows[0] if _webview.windows else None
        if win is None:
            return None
        result = win.create_file_dialog(_webview.FileDialog.FOLDER)
        return result[0] if result else None

    def select_file(self):
        """弹出系统文件选择对话框（单选），返回所选路径；取消返回 None。"""
        import webview as _webview

        win = _webview.windows[0] if _webview.windows else None
        if win is None:
            return None
        try:
            result = win.create_file_dialog(
                _webview.FileDialog.OPEN, allow_multiple=False,
                file_types=("所有文件 (*.*)", "所有文件 (*.*)"),
            )
        except Exception:
            result = win.create_file_dialog(_webview.FileDialog.OPEN)
        return result[0] if result else None

    def _main_window(self):
        import webview as _webview

        return _webview.windows[0] if _webview.windows else None

    def _invoke_ui(self, action):
        """在 WinForms UI 线程执行原生窗口操作并返回其结果；不可用时返回 None。

        js_api 调用跑在工作线程，跨线程改 WindowState / 发窗口消息必须回 UI 线程。
        """
        win = self._main_window()
        native = getattr(win, "native", None) if win is not None else None
        if native is None or sys.platform != "win32":
            return None
        try:
            from System import Action

            if native.InvokeRequired:
                box = {}

                def wrapped():
                    try:
                        box["value"] = action(native)
                    except Exception:  # noqa: BLE001 - 单次操作失败不拖垮调用方
                        box["value"] = None

                native.Invoke(Action(wrapped))
                return box.get("value")
            return action(native)
        except Exception:  # noqa: BLE001 - 桥接不可用时前端按失败处理
            return None

    def _system_hit(self, hit: int):
        """把一次鼠标按下交给系统 NC 命中测试：拖动/缩放由 DWM 原生完成。"""
        win = self._main_window()
        hwnd = _hwnd_of(win) if win is not None else 0
        if not hwnd or sys.platform != "win32":
            return {"ok": False}

        def action(_native):
            import ctypes
            from ctypes import wintypes

            user32 = ctypes.windll.user32
            user32.ReleaseCapture()
            user32.SendMessageW(
                wintypes.HWND(hwnd),
                _WM_NCLBUTTONDOWN,
                wintypes.WPARAM(hit),
                wintypes.LPARAM(0),
            )
            return True

        return {"ok": bool(self._invoke_ui(action))}

    def start_window_drag(self):
        """自绘标题栏拖动（双击已由前端转为最大化切换，不走这里）。"""
        return self._system_hit(_HTCAPTION)

    def start_window_resize(self, edge: str):
        """边缘缩放热区：edge ∈ left/right/top/bottom 与四个角。"""
        hit = _RESIZE_HITS.get(str(edge or "").strip().lower())
        if hit is None:
            return {"ok": False}
        return self._system_hit(hit)

    def window_state(self):
        def action(native):
            from System.Windows.Forms import FormWindowState

            return native.WindowState == FormWindowState.Maximized

        maximized = self._invoke_ui(action)
        return {"ok": maximized is not None, "maximized": bool(maximized)}

    def window_minimize(self):
        def action(native):
            from System.Windows.Forms import FormWindowState

            native.WindowState = FormWindowState.Minimized
            return True

        return {"ok": bool(self._invoke_ui(action))}

    def window_toggle_maximize(self):
        def action(native):
            from System.Windows.Forms import FormWindowState, Screen

            try:
                # 无边框窗口最大化默认会盖住任务栏，先收紧到当前屏幕工作区
                native.MaximizedBounds = Screen.FromControl(native).WorkingArea
            except Exception:  # noqa: BLE001 - 收紧失败仍可最大化
                pass
            if native.WindowState == FormWindowState.Maximized:
                native.WindowState = FormWindowState.Normal
                return False
            native.WindowState = FormWindowState.Maximized
            return True

        maximized = self._invoke_ui(action)
        if maximized is None:
            return {"ok": False}
        return {"ok": True, "maximized": bool(maximized)}

    def window_close(self):
        """自绘标题栏关闭按钮：与原生 X 等价——WM_CLOSE 交给关窗策略转后台。"""
        win = self._main_window()
        hwnd = _hwnd_of(win) if win is not None else 0
        if not hwnd or sys.platform != "win32":
            return {"ok": False}
        import ctypes

        ctypes.windll.user32.PostMessageW(hwnd, 0x0010, 0, 0)  # WM_CLOSE
        return {"ok": True}

    def running_tasks(self):
        """当前在跑/排队的无头任务数：前端据此决定关窗确认与退出按钮是否可用。"""
        from backend.app import task_runner

        return {"running": task_runner.outstanding_count()}

    def open_url(self, url: str):
        """用系统默认浏览器打开外部链接（pywebview 会吞掉 target=_blank，前端改走此 API）。"""
        import webbrowser

        target = str(url or "").strip()
        if not target.lower().startswith(("http://", "https://")):
            return {"ok": False}
        try:
            webbrowser.open(target)
            return {"ok": True}
        except Exception:  # noqa: BLE001 - 打开失败不影响应用
            return {"ok": False}

    def open_remote_window(self, url: str = ""):
        """打开独立的远程桌面窗口（同源页面 ?remote=<设备名>）。

        默认最大化：画面尽量接近 1:1 像素显示，避免缩放发虚。
        """
        import webview as _webview

        target = str(url or "").strip()
        if not target.lower().startswith(("http://127.0.0.1", "http://localhost")):
            return {"ok": False}
        try:
            api = RemoteWindowApi()
            win = _webview.create_window(
                "远程桌面",
                target,
                width=1280,
                height=800,
                min_size=(720, 480),
                maximized=True,
                js_api=api,
                background_color="#000000",
            )
            if win is None:
                return {"ok": False}
            api._bind(win)
            try:
                win.events.loaded += lambda *_: _blank_window_icon(win)
            except Exception:  # noqa: BLE001 - 图标清理失败不影响窗口使用
                pass
            return {"ok": True}
        except Exception:  # noqa: BLE001 - 新窗口不可用时由界面提示
            return {"ok": False}

    def quit_app(self):
        """应用内「退出」：放行关窗策略并关闭所有窗口（含远程桌面子窗口），由 main() 统一回收后台资源。"""
        _STATE["quitting"] = True
        import webview as _webview

        for win in list(getattr(_webview, "windows", None) or []):
            try:
                win.destroy()
            except Exception:  # noqa: BLE001 - 兜底：销毁失败则关闭
                try:
                    win.close()
                except Exception:
                    pass
        return {"ok": True}

    def toggle_fullscreen(self):
        """原生全屏切换（WinForms 直接改窗口样式，不是 requestFullscreen）。"""
        return _window_fullscreen()

    def set_fullscreen(self, on: bool):
        """把原生全屏设到目标状态；已在目标状态时不动作（幂等）。"""
        return _window_fullscreen(bool(on))


def find_free_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def start_server(port: int) -> None:
    import uvicorn

    # 不用 uvicorn 默认日志配置：它对 uvicorn.error 设 propagate=False，
    # 窗口化打包下 stderr 丢弃，接口 500 的堆栈会完全不可见。
    # log_config=None 让错误沿 root logger 落到 ~/.a4agent/logs/a4agent.log。
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning", log_config=None)


def _hwnd_of(win) -> int:
    """尽力取得原生窗口句柄（任务栏闪烁用），拿不到返回 0。

    pywebview 6 在 Windows 上把 WinForms 窗体挂在 Window.native，句柄是
    .NET IntPtr（.Handle.ToInt64()）；Window 本身没有 hwnd/handle 属性可拿。
    """
    native = getattr(win, "native", None)
    if native is not None:
        try:
            return int(native.Handle.ToInt64())
        except (AttributeError, TypeError, ValueError):
            pass
    for attr in ("hwnd", "handle"):
        try:
            value = getattr(win, attr, None)
            if value:
                return int(value)
        except (TypeError, ValueError):
            continue
    return 0


def _bring_to_front(win) -> None:
    """把窗口交给系统置前；句柄探测不到时保持已显示的状态即可。"""
    hwnd = _hwnd_of(win)
    if not hwnd or sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.user32.SetForegroundWindow(hwnd)
    except (OSError, AttributeError):
        pass


def _apply_closing_policy(win, state) -> None:
    """关窗不等于退出：拦截关闭并隐藏窗口，真正退出走应用内「退出」按钮。

    pywebview 的 closing 事件只在「handler 返回值严格为 False」时取消关闭，
    且触发时按 Event.set 的调用约定给的是零参调用（winforms 不传任何参数）——
    handler 必须是零参并显式 return False，否则窗口会照常销毁、任务全被带走。
    不在 closing 回调里弹原生对话框——该回调运行在窗口消息线程上，
    阻塞式原生对话框有死锁风险。
    """

    def on_closing():
        if state["quitting"]:
            return None  # 应用内「退出」：放行，走正常回收流程
        state["visible"] = False
        try:
            win.hide()
        except Exception:  # noqa: BLE001 - 隐藏失败也不能让窗口把任务带下去
            pass
        return False  # 取消关闭：窗口转后台，任务继续跑

    win.events.closing += on_closing  # Event 没有 listen 方法，订阅只能用 +=


def _apply_working_area(win) -> None:
    """无边框窗口的最大化边界限制在当前屏幕工作区，避免最大化后盖住任务栏。"""
    native = getattr(win, "native", None)
    if native is None or sys.platform != "win32":
        return
    try:
        from System.Windows.Forms import Screen

        native.MaximizedBounds = Screen.FromControl(native).WorkingArea
    except Exception:  # noqa: BLE001 - 拿不到屏幕信息时保持默认边界
        pass


WEBVIEW2_MISSING_TEXT = (
    "未检测到 Microsoft Edge WebView2 运行时，a4agent 桌面窗口无法启动。\n\n"
    "点击“确定”用浏览器打开下载页，安装后重新启动 a4agent；点击“取消”退出。"
)


def _message_box(text: str, title: str, flags: int) -> int:
    """原生 MessageBoxW；返回按钮 ID（IDOK=1 / IDCANCEL=2）。"""
    import ctypes

    return int(ctypes.windll.user32.MessageBoxW(None, text, title, flags))


def _ensure_webview2_runtime() -> None:
    """启动期确认 WebView2 运行时；缺失时给出原生安装引导并以退出码 2 收场。

    检测异常/非 Windows 一律放行——桌面壳绝不因检测本身被拦在启动线外；
    缺失时也不能黑屏闪退或弹 traceback，必须是一次明确的「确定/取消」对话框。
    """
    try:
        from backend.app import webview2_check

        hint = webview2_check.install_hint()
    except Exception:  # noqa: BLE001 - 检测失败不阻塞启动
        return
    if hint.get("ok"):
        _exit_logger.debug("WebView2 运行时已安装：%s", hint.get("version"))
        return
    MB_OKCANCEL = 0x1
    MB_ICONWARNING = 0x30
    IDOK = 1
    try:
        choice = _message_box(WEBVIEW2_MISSING_TEXT, "a4agent", MB_OKCANCEL | MB_ICONWARNING)
    except Exception:  # noqa: BLE001 - 弹窗不可用按取消处理，干净退出
        choice = 0
    if choice == IDOK:
        try:
            import webbrowser

            url = str(hint.get("downloadUrl") or webview2_check.DOWNLOAD_URL)
            webbrowser.open(url)
        except Exception:  # noqa: BLE001 - 打开失败也要退出，不弹 traceback
            pass
    clear_instance()  # 本次未写实例记录，顺手清掉可能残留的死记录
    sys.exit(2)


def _run_step(label: str, fn, timeout: float) -> bool:
    """在 daemon 线程里执行一个有界的收尾步骤；超时/异常只记录、不中断后续。

    收尾每一步都可能踩第三方阻塞（子进程枚举、socket、DLL 卸载），任何一步
    真卡死都不能把进程带走——超时跳过，由看门狗保证进程必然收场。
    """
    result: dict = {}

    def _target() -> None:
        try:
            fn()
            result["ok"] = True
        except BaseException as exc:  # noqa: BLE001 - 收尾异常一律吞掉
            result["error"] = exc

    thread = threading.Thread(target=_target, daemon=True, name=f"exit-{label}")
    started = time.monotonic()
    thread.start()
    thread.join(timeout)
    elapsed = time.monotonic() - started
    if thread.is_alive():
        _exit_logger.warning("退出收尾 %s 超时（>%.1fs），跳过继续", label, timeout)
        return False
    error = result.get("error")
    if error is not None:
        _exit_logger.warning("退出收尾 %s 失败：%r（%.2fs）", label, error, elapsed)
        return False
    _exit_logger.info("退出收尾 %s 完成（%.2fs）", label, elapsed)
    return True


def _stop_tray() -> None:
    tray = _STATE.get("tray")
    if tray is not None:
        tray.stop()


def _stop_task_runner() -> None:
    from backend.app import task_runner

    task_runner.shutdown_all("应用退出")


def _stop_opencode_listen() -> None:
    from backend.app import opencode_listen

    opencode_listen.stop()


def _stop_llama() -> None:
    from backend.app.llama import runtime as llama_runtime

    llama_runtime.shutdown()


def _stop_node_guardian() -> None:
    # 设备运行时守护：与 main.py 的 atexit 语义一致，桌面态 os._exit
    # 不触发 atexit，需在此显式停止（未启用设备功能时不创建实例）
    from backend.app.devices import node_proc

    if node_proc.guardian is not None:
        node_proc.guardian.stop()


def _stop_remote_sidecar() -> None:
    # 跨网远控 sidecar：随后端退出回收（未使用时为惰性单例，无需停止）
    from backend.app.devices import remote as remote_service

    if remote_service.service is not None:
        remote_service.service.shutdown()


def _stop_host_module() -> None:
    """跨设备主机侧回收（HostManager 由另一路实现；缺失/未启用时静默跳过）。"""
    from backend.app.devices import host as host_module

    host_module.stop_for_exit()


def main() -> None:
    global _WINDOW

    if "--proxy" in sys.argv:
        from backend.app.proxy_standalone import main as proxy_main

        proxy_main()
        return

    if not acquire():
        # 已有实例可能是「关窗后隐藏常驻」的状态：先尝试唤回它的窗口，
        # 唤不到再走兜底（清障重启），绝不只弹一个提示把用户晾死
        if wake_running_instance():
            return
        if "--recover" in sys.argv:
            # 已经是兜底重启出来的实例仍抢不到锁：不再互拉，给出可操作指引
            import ctypes
            ctypes.windll.user32.MessageBoxW(
                None,
                "a4agent 已在运行中，但窗口无法唤回。\n"
                "请在任务管理器中结束 a4agent 进程后重新启动。",
                "提示", 0x40,
            )
            return
        if recover_or_restart():
            return
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, "a4agent 已在运行中。", "提示", 0x40)
        return

    # 互斥体到手后、建窗前检查 WebView2：缺失时引导下载并干净退出
    _ensure_webview2_runtime()

    port = find_free_port()
    t = threading.Thread(target=start_server, args=(port,), daemon=True)
    t.start()
    write_instance(port)

    win = webview.create_window(
        "",  # 标题置空：品牌只在侧栏出现一次，避免原生标题栏与页内重复
        f"http://127.0.0.1:{port}",
        width=1000,
        height=720,
        min_size=(800, 560),
        js_api=DesktopApi(),
        # 关窗策略由 events.closing 接管（隐藏常驻），不用后端自带的确认框
        confirm_close=False,
        # 无边框 + 自绘标题栏：前进/后退与窗口按钮画在窗口最顶条，
        # 拖动与边缘缩放走原生 NC 命中测试（见 DesktopApi.start_window_*）。
        # easy_drag 会把全页面变成拖动源，必须显式关闭。
        frameless=True,
        easy_drag=False,
    )
    _WINDOW = win
    _apply_closing_policy(win, _STATE)
    _register_desktop_hooks(win)
    _subscribe_task_notifications(win)
    _start_tray(win)
    try:
        win.events.shown += lambda *_: _apply_working_area(win)
    except Exception:  # noqa: BLE001 - 钩子订阅失败不影响窗口使用
        pass

    webview.start()
    # 收尾开始即启看门狗：任何一步真卡死（第三方 join、DLL 卸载）也保证
    # 3 s 内进程收场；正常路径在 os._exit(0) 前 cancel。
    watchdog = threading.Timer(2.8, os._exit, args=(0,))
    watchdog.daemon = True
    watchdog.start()
    started = time.monotonic()
    _exit_logger.info("开始退出收尾（看门狗 2.8s）")
    # 每步独立有界：托盘先停，其余按原顺序回收；host 由主会话实现，缺失即跳过
    _run_step("tray.stop", _stop_tray, 0.5)
    _run_step("task_runner.shutdown_all", _stop_task_runner, 1.0)
    _run_step("opencode_listen.stop", _stop_opencode_listen, 0.3)
    _run_step("llama.shutdown", _stop_llama, 0.8)
    _run_step("node_guardian.stop", _stop_node_guardian, 0.8)
    _run_step("remote.shutdown", _stop_remote_sidecar, 1.2)
    _run_step("host.stop_for_exit", _stop_host_module, 1.2)
    clear_instance()
    _exit_logger.info("退出收尾结束（%.2fs）", time.monotonic() - started)
    watchdog.cancel()
    os._exit(0)


def _wake(win) -> None:
    """显示并置前主窗口；唤回接口与系统通知横幅点击共用。"""
    try:
        win.show()
    except Exception:  # noqa: BLE001 - show 不可用时退回 restore
        pass
    try:
        win.restore()
    except Exception:
        pass
    _STATE["visible"] = True
    _bring_to_front(win)


def _register_desktop_hooks(win) -> None:
    """把「唤回窗口」交给 /api/v1/desktop/wake（二次启动时调用）。"""
    from backend.app.api.v1 import desktop as desktop_api

    desktop_api.set_wake_hook(lambda: _wake(win))
    try:
        win.events.loaded += lambda *_: _blank_window_icon(win)
    except Exception:  # noqa: BLE001 - 图标清理失败不影响启动
        pass


def _blank_window_icon(win) -> None:
    """把原生窗口标题栏/任务栏的应用图标置为透明（品牌只保留在页内侧栏）。

    exe 文件图标（安装包、快捷方式、资源管理器）不受影响；仅改窗口级
    ICON_SMALL/ICON_BIG。HICON 用 1×1 全透明位图创建（AND 掩码全 1、XOR 全 0）。
    """
    import ctypes
    from ctypes import wintypes

    hwnd = _hwnd_of(win)
    if not hwnd:
        return
    user32 = ctypes.windll.user32
    create_icon = user32.CreateIcon
    create_icon.argtypes = [
        wintypes.HINSTANCE,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_ubyte,
        ctypes.c_ubyte,
        ctypes.c_void_p,
        ctypes.c_void_p,
    ]
    create_icon.restype = wintypes.HICON
    and_mask = (ctypes.c_ubyte * 4)(0xFF, 0x00, 0x00, 0x00)
    xor_mask = (ctypes.c_ubyte * 4)(0x00, 0x00, 0x00, 0x00)
    hicon = create_icon(None, 1, 1, 1, 1, and_mask, xor_mask)
    if not hicon:
        return
    send = user32.SendMessageW
    send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    WM_SETICON = 0x0080
    for kind in (0, 1):  # ICON_SMALL / ICON_BIG
        send(hwnd, WM_SETICON, kind, hicon)


def _subscribe_task_notifications(win) -> None:
    """任务到终态时：窗口隐藏则闪任务栏 + 弹系统通知横幅（点击唤回窗口），
    窗口可见时不弹系统横幅——页面自己有应用内提示，避免双重打扰。"""
    from backend.app import task_notify, win_toast
    from backend.app.phone.notifier import compose

    def on_event(event: dict) -> None:
        visible = _STATE["visible"]
        # 下发任务窗口可见时不弹（页面自己有应用内提示，避免双重打扰）；
        # OpenCode 会话终局发生在应用之外、页面内没有任何提示，与六端同权总要弹
        if visible and not event.get("session_id"):
            return
        if not visible:
            task_notify.flash_taskbar(_hwnd_of(win))
        title, message = compose(event)
        win_toast.show(title, message, on_click=lambda: _wake(win))

    task_notify.subscribe(on_event)


def _logo_path() -> "str | None":
    """托盘图标素材：打包后取 _MEIPASS/resources，开发态取仓库 resources。"""
    from pathlib import Path

    if getattr(sys, "frozen", False):
        base = Path(getattr(sys, "_MEIPASS", "."))
    else:
        base = Path(__file__).resolve().parent
    for name in ("logo.png", "logo.ico"):
        candidate = base / "resources" / name
        if candidate.exists():
            return str(candidate)
    return None


def _quit_from_tray(win) -> None:
    """托盘「退出」：放行关窗策略后投递 WM_CLOSE，走 UI 线程消息泵正常收尾。

    不直接 destroy()——WinForms 控件操作跨线程无保证，PostMessage 让关闭
    在窗口自己的消息循环里发生，与点标题栏 X 等价（quitting 已放行）。
    """
    _STATE["quitting"] = True
    hwnd = _hwnd_of(win)
    if hwnd and sys.platform == "win32":
        import ctypes

        ctypes.windll.user32.PostMessageW(hwnd, 0x0010, 0, 0)  # WM_CLOSE
        return
    try:
        win.destroy()
    except Exception:  # noqa: BLE001 - 兜底：销毁失败则关闭
        try:
            win.close()
        except Exception:
            pass


def _start_tray(win) -> None:
    """常驻托盘图标：单击/双击唤回主窗口，右键菜单可显式退出。

    「关窗即隐藏」的设计里，托盘是隐藏实例唯一常驻的可视入口——唤醒链路
    （desktop.json）断裂时用户仍能从托盘把窗口找回来。回调跑在托盘线程：
    show/restore 跨线程调用已由 wake 接口实证可行；退出走 PostMessage。
    """
    try:
        import pystray
    except ImportError:
        return  # 依赖缺失不阻塞主流程（老环境兼容）
    from PIL import Image

    icon_path = _logo_path()
    if not icon_path:
        return
    try:
        with Image.open(icon_path) as im:
            image = im.convert("RGBA")
    except Exception:  # noqa: BLE001 - 图标加载失败仅损失托盘，不挡主窗口
        return
    menu = pystray.Menu(
        pystray.MenuItem("显示主窗口", lambda icon, item: _wake(win), default=True),
        pystray.MenuItem("退出", lambda icon, item: _quit_from_tray(win)),
    )
    icon = pystray.Icon("a4agent", image, "a4agent", menu)
    threading.Thread(target=icon.run, daemon=True).start()
    _STATE["tray"] = icon


if __name__ == "__main__":
    main()
