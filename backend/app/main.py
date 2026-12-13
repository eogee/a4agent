"""FastAPI 应用入口（含静态文件托管）。"""
import logging
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from . import models  # noqa: F401  # 注册模型建表
from .api.v1 import (configs, desktop, devices, feedback, fs, llama, loops,
                     mcp, phone, providers, removal, skills, strata, switch,
                     tasks, update)
from .database import Base, engine, ensure_schema
from .logging_config import setup_logging
from .phone import notifier
from .seed import seed_providers
from .version import current_version

setup_logging()
logger = logging.getLogger(__name__)


def _frontend_dir() -> Path:
    """定位前端目录：打包后用 _MEIPASS（内含 Vite 产物），开发时用 frontend/dist。"""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", ".")) / "frontend"
    return Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"


class _FrontendStatic(StaticFiles):
    """前端资源每次回源校验：缺 Cache-Control 时浏览器按 Last-Modified 启发式长期缓存，
    升级后会继续显示旧界面；no-cache 配合 ETag 命中 304，开销可忽略。"""

    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def create_app() -> FastAPI:
    app = FastAPI(title="a4agent", version=current_version())

    # 本地工具只允许本机页面访问 API，避免任意网站读取/操作配置
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?",
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "x-api-key"],
    )

    Base.metadata.create_all(bind=engine)
    ensure_schema()
    seed_providers()

    app.include_router(providers.router, prefix="/api/v1", tags=["providers"])
    app.include_router(configs.router, prefix="/api/v1", tags=["configs"])
    app.include_router(switch.router, prefix="/api/v1", tags=["switch"])
    app.include_router(skills.router, prefix="/api/v1", tags=["skills"])
    app.include_router(mcp.router, prefix="/api/v1", tags=["mcp"])
    app.include_router(update.router, prefix="/api/v1", tags=["update"])
    app.include_router(feedback.router, prefix="/api/v1", tags=["feedback"])
    app.include_router(llama.router, prefix="/api/v1", tags=["llama"])
    app.include_router(strata.router, prefix="/api/v1", tags=["strata"])
    app.include_router(tasks.router, prefix="/api/v1", tags=["tasks"])
    app.include_router(loops.router, prefix="/api/v1", tags=["loops"])
    app.include_router(removal.router, prefix="/api/v1", tags=["removal"])
    app.include_router(fs.router, prefix="/api/v1", tags=["fs"])
    app.include_router(desktop.router, prefix="/api/v1", tags=["desktop"])
    app.include_router(phone.router, prefix="/api/v1", tags=["phone"])
    app.include_router(devices.router, prefix="/api/v1", tags=["devices"])

    # 设备发现广播监听（UDP 51889，只进"发现池"，绝不自动信任，D38）
    from .devices.pool import discovery, start_listener
    start_listener()

    # 配对请求系统 toast 监听（B39）：常驻线程轮询本机 node /v1/pair/session，
    # 设备页不开也有系统提醒；拉起失败只记日志，不影响应用启动
    try:
        from .devices import pair_watcher
        pair_watcher.start()
    except Exception:  # noqa: BLE001 - 监听拉起失败不影响应用启动
        logger.exception("配对请求 toast 监听启动失败")

    # 跨设备状态拉取（B 写、A 拉）：每 15 秒读已配对设备的暂存状态目录，
    # 不新增监听端口；拉起失败只记日志，不影响应用启动
    try:
        from .devices import status_watcher
        status_watcher.start()
    except Exception:  # noqa: BLE001 - 监听拉起失败不影响应用启动
        logger.exception("设备状态拉取监听启动失败")

    # 安装形态首启自动拉起本机 node（M4/C8）：device_runtime.json 的 auto_start
    # 为 true 时启动守护（安装器在安装完成时预写该设置；dev 态无此文件默认关闭）。
    # 放后台线程：ensure_certs 可能同步跑数秒（PowerShell 生成证书），不阻塞应用启动；
    # 拉起失败仅记守护日志，不影响应用。
    def _auto_start_device_runtime() -> None:
        try:
            from .database import get_data_dir
            from .devices import node_proc

            if node_proc.resolve_settings(get_data_dir())["auto_start"]:
                node_proc.get_guardian().start()
        except Exception:  # noqa: BLE001 - 自动拉起失败不影响应用启动
            pass

    import threading

    threading.Thread(target=_auto_start_device_runtime, daemon=True,
                     name="device-runtime-autostart").start()

    # 跨网远控被控端：remote_config.json 的 host_auto_start 为 true 时应用启动即拉起
    # （设备页「允许远程控制」点过一次就长期生效；停止开关会同时落盘为 false）。
    # 放后台线程：启动含 relay 上线等待（最长 15 秒），不阻塞应用启动。
    def _auto_start_remote_host() -> None:
        try:
            from .devices import remote_config

            cfg = remote_config.get_config().load()
            if cfg.get("hostAutoStart") and cfg.get("relay"):
                from .devices.host import get_manager

                get_manager().start()
        except Exception:  # noqa: BLE001 - 自动拉起失败不影响应用启动
            pass

    threading.Thread(target=_auto_start_remote_host, daemon=True,
                     name="remote-host-autostart").start()

    # 退出收尾：停发现监听与 node 守护（dev/浏览器运行态；桌面壳退出路径
    # 另有 os._exit，需在 desktop.py 回收序列加一行 node_proc 守护 stop）
    import atexit

    def _stop_device_runtime() -> None:
        try:
            discovery.stop()
        except Exception:  # noqa: BLE001 - 退出收尾失败不影响退出
            pass
        try:
            from .devices import node_proc

            node_proc.get_guardian().stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            from .devices import pair_watcher

            pair_watcher.get_watcher().stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            from .devices import status_watcher

            status_watcher.stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            # 跨网远控 sidecar（惰性单例；未使用时为 None）
            from .devices import remote as remote_service

            if remote_service.service is not None:
                remote_service.service.shutdown()
        except Exception:  # noqa: BLE001
            pass
        try:
            # 本机被控端（跨网远控 host；惰性单例，未启用时零成本）
            from .devices import host as host_module

            host_module.stop_for_exit()
        except Exception:  # noqa: BLE001
            pass

    atexit.register(_stop_device_runtime)

    # 任务终态 → 手机推送（enabled 关闭时监听器内部直接跳过）
    notifier.register()
    _start_notify_queue_consumer()
    _start_artifact_ingest()

    # OpenCode 服务事件监听（会话交互表注册后生效，内部自愈）
    from . import opencode_listen
    opencode_listen.start()

    # WorkBuddy 会话雷达：该端的提问面板不触发 hook（作答后才调），改读会话记录
    from . import workbuddy_listen
    workbuddy_listen.start()

    # 上一次运行（崩溃/强杀/升级重启）遗留的排队/执行中任务行：新进程的线程池
    # 是空的，它们永远不会被收尾。必须在循环调度启动之前清扫——_active_run 会把
    # 僵尸 running 行当成「上一轮未结束」，导致该循环永久 skip。
    from . import task_runner
    try:
        swept_tasks = task_runner.sweep_orphans()
        if swept_tasks:
            logger.info("残留任务清扫：%s 条非终态任务行已落为失败", swept_tasks)
    except Exception:  # noqa: BLE001 - 清扫异常不得阻断启动
        logger.exception("残留任务清扫失败（已忽略）")

    # 循环任务调度：到点拉起目标 CLI 的无头模式（仅应用运行时调度，关窗即停）
    from . import loop_scheduler
    loop_scheduler.start()

    # 本地翻译代理随应用启动自愈：代理此前只在「切换配置」时拉起，应用重启后
    # 一直未运行，而 CLI 的配置仍指向 127.0.0.1:17890 —— 表现为预检 90s 超时
    # 或交互使用 401/连接被拒。放后台线程：ensure 内部要等状态文件，不能卡启动。
    def _auto_start_proxy() -> None:
        try:
            from . import proxy_standalone

            if not proxy_standalone.needs_proxy():
                return
            # ensure 在代理已运行时立即返回（并顺带同步可能漂移的 CLI token）
            info = proxy_standalone.ensure_proxy_and_sync()
            logger.info("本地翻译代理已就绪：:%s", info.get("port"))
        except Exception:  # noqa: BLE001 - 自动拉起失败不影响应用启动
            logger.exception("本地翻译代理自动启动失败（可在「配置方案」重新切换一次）")

    threading.Thread(target=_auto_start_proxy, daemon=True,
                     name="proxy-autostart").start()

    # 任务级 skill 的启动清扫（方案 §7.4）：兜住崩溃/强杀留下的链接残留。
    # 同步跑一次即可（任务表通常几十到几百行），失败只记日志——清扫失败不能让
    # 应用起不来，残留下次启动还会被再扫一遍。
    from . import task_skills
    try:
        swept = task_skills.sweep()
        logger.info(
            "任务级 skill 清扫：清理 %s 条，失败 %s 条", swept.get("cleaned", 0), swept.get("failed", 0)
        )
    except Exception:  # noqa: BLE001 - 清扫异常不得阻断启动
        logger.exception("任务级 skill 清扫失败（已忽略）")

    # 前端静态资源：开发/桌面运行时由后端统一托管
    frontend_dir = _frontend_dir()
    if frontend_dir.exists():
        app.mount("/", _FrontendStatic(directory=str(frontend_dir), html=True), name="frontend")

    return app


def _start_artifact_ingest() -> None:
    """任务产出文件事件摄取：轮询 hooks_spool，把路径元数据写入任务库。

    发射器（宿主 hook 调用的 a4agent-hook.exe）只追加 spool 文件，本线程
    负责规范化、去重与入库；空目录时开销可忽略。
    """
    import threading

    from . import task_artifacts

    task_artifacts.ensure_spool_dir()
    threading.Thread(target=task_artifacts.ingest_loop, daemon=True,
                     name="a4agent-artifact-ingest").start()
    # 老版本只注册过通知 hook：把已注册端的条目收敛到当前版本（新增文件事件），
    # 不碰用户没注册过的端；幂等，内容一致时不写文件。
    threading.Thread(target=_upgrade_registered_hooks, daemon=True,
                     name="a4agent-hooks-upgrade").start()


def _upgrade_registered_hooks() -> None:
    # 只对打包安装态自动收敛：开发态会把全局 hook 改成仓内路径，容易把用户
    # 机器上的已安装环境弄混——开发态需要时在通知页手动点「注册」即可。
    import sys

    if not getattr(sys, "frozen", False):
        return
    try:
        from .hooks import register as hooks_register

        hooks_register.upgrade_registered()
    except Exception:  # noqa: BLE001 - 升级失败不影响应用启动
        import logging

        logging.getLogger(__name__).exception("hook 注册收敛失败")


def _start_notify_queue_consumer() -> None:
    """桌面弹窗请求队列消费：会话 hook 只写请求文件（ZCode 会在 hook 退出时
    杀进程树，hook 内弹窗来不及渲染），由本常驻进程周期代发。

    轮询 0.4s：空目录 iterdir 开销可忽略，但这是提醒链路的固定延迟之一，
    原先 2s 会把「信号产生 → 横幅出现」硬拖两秒以上（提问类提醒尤其明显）。
    """
    import logging
    import threading
    import time

    from .hooks import deskqueue
    from .win_toast import show as toast_show

    def _loop() -> None:
        while True:
            try:
                deskqueue.process_queue(toast_show)
            except Exception:  # noqa: BLE001 - 队列消费失败不影响主服务
                logging.getLogger(__name__).exception("桌面通知队列消费异常")
            time.sleep(0.4)

    threading.Thread(target=_loop, daemon=True, name="a4agent-notify-queue").start()


app = create_app()
