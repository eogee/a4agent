"""本地模型（Strata）接口：状态/服务控制/组件与更新/模型接管/设置。

契约见 docs/strata-接口冻结.md；响应风格对齐 api/v1/llama.py。
"""
from fastapi import APIRouter, HTTPException

from ...strata import runtime as rt
from ...strata import update as upd
from ...strata import prepare as prep

router = APIRouter(prefix="/strata")


# ───────────────────────── 状态与控制 ─────────────────────────

@router.get("/status")
def status():
    return rt.runtime().status()


@router.get("/conflict")
def conflict():
    return rt.runtime().conflict()


@router.post("/start")
def start():
    if upd.updater().progress()["running"]:
        raise HTTPException(409, "组件更新正在进行中，请等待完成")
    result = rt.runtime().start()
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "启动失败"))
    return result


@router.post("/stop")
def stop():
    return rt.runtime().stop()


@router.get("/logs")
def logs(after_id: int = 0):
    return {"lines": rt.runtime().logs_after(after_id)}


# ───────────────────────── 设置与模型 ─────────────────────────

@router.get("/config")
def get_config():
    return rt.runtime().settings_payload()


@router.post("/config")
def save_config(body: dict):
    result = rt.runtime().save_settings(body)
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "保存失败"))
    return result


@router.post("/model/adopt")
def model_adopt(body: dict):
    path = str(body.get("run_config_path") or "").strip()
    if not path:
        raise HTTPException(400, "缺少 run_config_path")
    result = rt.runtime().adopt_model(path)
    if not result.get("ok"):
        raise HTTPException(409, {
            "error": result.get("error", "模型接管失败"),
            "missing": result.get("missing", []),
        })
    return result


# ───────────────────────── 模型预处理 ─────────────────────────

@router.post("/model/prepare")
def model_prepare(body: dict):
    result = prep.job().start(body)
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "无法开始预处理"))
    return result


@router.get("/model/prepare/progress")
def model_prepare_progress():
    return prep.job().progress()


@router.post("/model/prepare/cancel")
def model_prepare_cancel():
    return prep.job().cancel()


# ───────────────────────── 组件与更新 ─────────────────────────

@router.get("/components")
def components():
    return rt.runtime().components_payload()


@router.get("/update/check")
def update_check(force: bool = False):
    return upd.updater().check(force=force)


@router.post("/update/apply")
def update_apply():
    if rt.runtime().state in ("starting", "running"):
        # 允许自动停止：更新器会先停服务再升级
        pass
    return upd.updater().start_apply()


@router.get("/update/progress")
def update_progress():
    return upd.updater().progress()


@router.post("/update/rollback")
def update_rollback():
    result = upd.updater().start_rollback()
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "无法开始回滚"))
    return result
