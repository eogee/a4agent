"""本地模型（llama.cpp）接口：状态/服务控制/引擎获取/模型库/向导/设置/接入。"""
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ... import config_manager, crud
from ...crypto import decrypt_text, encrypt_text
from ...database import get_db
from ...llama import catalog
from ...llama import downloader as llama_downloader
from ...llama import gpu as llama_gpu
from ...llama import runtime as rt
from ...llama import update_check
from ...models import Configuration, Provider

router = APIRouter(prefix="/llama")


# ───────────────────────── 状态与控制 ─────────────────────────

@router.get("/status")
def status():
    return rt.runtime().status()


@router.post("/start")
def start():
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


# ───────────────────────── 引擎获取 ─────────────────────────

@router.get("/engine/packs")
def engine_packs():
    r = rt.runtime()
    rec = catalog.recommend(llama_gpu.best())
    return {
        "repo_tag": catalog.REPO_TAG,
        "packs": [p.to_dict() for p in catalog.PACKS],
        "recommended_pack_id": rec.pack_id,
        "installed_backends": r.installed_backends(),
        "engine_present": r.engine_present(),
        "progress": r.downloader.progress(),
    }


@router.post("/engine/download")
def engine_download(body: dict):
    pack = catalog.find(body.get("pack_id"))
    if not pack:
        raise HTTPException(404, f"未知引擎包: {body.get('pack_id')}")
    result = rt.runtime().download_engine(pack)
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "无法开始下载"))
    return {"ok": True, "engine_dir": str(rt.runtime().engine_dir_for(pack))}


@router.post("/engine/offline")
def engine_offline(body: dict):
    result = rt.runtime().wizard_engine_offline(body.get("dir", ""))
    if not result.get("ok"):
        raise HTTPException(400, result.get("error", "离线安装失败"))
    return result


@router.post("/engine/cancel")
def engine_cancel():
    return rt.runtime().downloader.cancel()


@router.get("/engine/progress")
def engine_progress():
    return rt.runtime().downloader.progress()


@router.post("/engine/switch")
def engine_switch(body: dict):
    """设置页切换引擎后端（auto / cuda / vulkan / cpu），下次启动服务生效。"""
    result = rt.runtime().switch_backend(str(body.get("backend", "")))
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "切换失败"))
    return result


# ───────────────────────── 引擎版本发现与升级 ─────────────────────────

@router.get("/engine/update-check")
def engine_update_check(force: bool = False):
    """查 GitHub latest release：当前/最新版本 + 各后端包可升级资产。

    无网/限流时静默降级（error 非空、其余字段保持默认），不抛异常。
    """
    return update_check.check(force=force)


def _upgrade_target(pack) -> Path:
    """升级作用目录：当前引擎后端与该包一致时原地升级，否则用该包的标准目录。"""
    r = rt.runtime()
    current = r.locate_engine()
    if current and catalog.detect_backend(current) == catalog.pack_backend(pack):
        return Path(current)
    return r.engine_dir_for(pack)


def _update_done_logger(tag: str, target: Path):
    """升级/回滚结束回调（后台线程内）：只写日志面板，不改配置指针。"""
    r = rt.runtime()

    def callback(error: str) -> None:
        if error:
            r.logs.append(f"[升级] 未切换：{error}（现有引擎保持不变）")
        else:
            r.logs.append(f"[升级] 引擎已升级到 {tag}: {target}")
    return callback


@router.post("/engine/upgrade")
def engine_upgrade(body: dict):
    """确认升级到最新版本：运行中先停服务，再后台下载→试运行→保留上一代换入。"""
    pack = catalog.find(body.get("pack_id"))
    if not pack:
        raise HTTPException(409, f"未知引擎包: {body.get('pack_id')}")
    try:
        info = update_check.resolve(pack.pack_id)
    except ValueError as e:
        raise HTTPException(409, str(e))
    except Exception as e:
        raise HTTPException(409, update_check.error_text(e))

    r = rt.runtime()
    if r.downloader.progress()["running"]:
        raise HTTPException(409, "已有引擎下载/升级任务在进行中")
    target = _upgrade_target(pack)
    if not llama_downloader.is_engine_present(target):
        raise HTTPException(409, "当前后端尚未安装引擎，请先在向导中下载引擎包")
    if r.engine.state == "running":
        r.engine.stop()
    tag = info["tag"]
    result = r.downloader.install_update(
        pack, info["zips"], target, tag,
        on_done=_update_done_logger(tag, target))
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "无法开始升级"))
    return {"ok": True, "tag": tag, "engine_dir": str(target)}


@router.post("/engine/rollback")
def engine_rollback():
    """回滚到上一代引擎：运行中先停服务，备份换回并试运行通过才算成功。"""
    r = rt.runtime()
    if r.downloader.progress()["running"]:
        raise HTTPException(409, "已有引擎下载/升级任务在进行中")
    found = r.locate_engine()
    target = Path(found) if found else r.engine_dir()
    if not llama_downloader.has_backup(target):
        raise HTTPException(409, "没有可回滚的上一代引擎备份")
    if r.engine.state == "running":
        r.engine.stop()
    result = r.downloader.start_rollback(
        target, on_done=_rollback_done_logger(target))
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "无法开始回滚"))
    return {"ok": True, "engine_dir": str(target)}


def _rollback_done_logger(target: Path):
    r = rt.runtime()

    def callback(error: str) -> None:
        if error:
            r.logs.append(f"[回滚] 失败：{error}（现有引擎保持不变）")
        else:
            r.logs.append(f"[回滚] 已切回上一代引擎: {target}")
    return callback


# ───────────────────────── 硬件检测 ─────────────────────────

@router.get("/hardware")
def hardware():
    """显卡列表 + 推荐推理预设（向导与设置页共用）。"""
    r = rt.runtime()
    return r.wizard_packs()


# ───────────────────────── 模型库 ─────────────────────────

@router.get("/models")
def models():
    return rt.runtime().models_payload()


@router.post("/models/scan")
def models_scan():
    return rt.runtime().scan_models(force=True) and rt.runtime().models_payload()


@router.post("/models/dirs")
def add_model_dir(body: dict):
    path = (body.get("path") or "").strip()
    if not path or not Path(path).is_dir():
        raise HTTPException(400, "目录不存在")
    return rt.runtime().add_model_dir(path)


@router.post("/models/dirs/remove")
def remove_model_dir(body: dict):
    return rt.runtime().remove_model_dir(body.get("path", ""))


@router.post("/models/default")
def set_default_model(body: dict):
    result = rt.runtime().set_default_model(body.get("path", ""))
    if not result.get("ok"):
        raise HTTPException(400, result.get("error", "设置失败"))
    return result


class RiskBody(BaseModel):
    path: str
    context_tokens: int | None = None
    kv_level: str | None = None


@router.post("/models/risk")
def model_risk(body: RiskBody):
    if not Path(body.path).is_file():
        raise HTTPException(404, "模型文件不存在")
    return rt.runtime().model_risk(body.path, body.context_tokens, body.kv_level)


# ───────────────────────── 向导 ─────────────────────────

@router.post("/wizard/offline")
def wizard_offline(body: dict):
    return engine_offline(body)


@router.post("/wizard/finish")
def wizard_finish(body: dict):
    result = rt.runtime().wizard_finish(
        port=int(body.get("port", 8080)),
        default_model_path=body.get("default_model_path", ""),
        preset=body.get("preset"),
    )
    if not result.get("ok"):
        raise HTTPException(400, result.get("error", "向导保存失败"))
    return result


# ───────────────────────── 设置 ─────────────────────────

@router.get("/settings")
def settings():
    return rt.runtime().settings_payload()


@router.post("/settings")
def save_settings(body: dict):
    result = rt.runtime().save_settings(body)
    if not result.get("ok"):
        raise HTTPException(409, result.get("error", "保存失败"))
    return result


# ───────────────────────── 接入 ─────────────────────────

@router.get("/connect")
def connect():
    return rt.runtime().connect()


class IntegrateBody(BaseModel):
    targets: str = "claude"       # claude / codex（v0.5.1 起不再代管其余端，读入时丢弃）
    activate: bool = False        # 创建后是否立即切换


@router.post("/integrate")
def integrate(body: IntegrateBody, db: Session = Depends(get_db)):
    """把本地 llama-server 一键接入配置方案：创建/复用「本地 llama-server」
    供应商（is_custom，端口跟随当前配置）并创建配置方案。"""
    r = rt.runtime()
    if not r.cfg.default_model_path:
        raise HTTPException(409, "请先在模型库中设置默认模型")
    if not r.engine_present():
        raise HTTPException(409, "尚未安装推理引擎")

    api_base = f"http://127.0.0.1:{r.cfg.port}/v1"
    model = Path(r.cfg.default_model_path).stem
    # 鉴权开启时沿用服务的 --api-key；未开启时写占位值。空 Key 会让切换在
    # 「API Key 解密失败」处直接失败（本地方案根本切不动），且 pi 的
    # models.json 要求 apiKey 非空，"none" 正是本机服务的通行写法。
    api_key = r.cfg.infer.api_key.strip() or "none"

    provider = db.query(Provider).filter(
        Provider.name == "本地 llama-server").first()
    if provider is None:
        provider = crud.create_provider(db, {
            "name": "本地 llama-server",
            "api_base": api_base,
            "api_type": "openai",
            "is_custom": True,
        })
    elif provider.api_base != api_base:
        provider.api_base = api_base  # type: ignore[assignment]
        db.commit()

    # 勾选的目标先规范化：未知端名丢弃、空选择回落 claude（本方案由接入功能托管，
    # 新建与重复接入都按这份规范化结果写入）
    wanted = ",".join(config_manager.target_list(body.targets))

    existing = db.query(Configuration).filter(
        Configuration.provider_id == provider.id).first()
    if existing:
        if existing.model != model:
            existing.model = model  # type: ignore[assignment]
            db.commit()
        if decrypt_text(existing.api_key_encrypted) != api_key:
            # 本地方案的 Key 就是服务自身的鉴权值（未开鉴权时为占位 none）：
            # 跟随当前服务刷新，同时补上早期版本留下的空 Key
            existing.api_key_encrypted = encrypt_text(api_key)
            db.commit()
        if existing.targets != wanted:
            existing.targets = wanted  # type: ignore[assignment]
            db.commit()
        config_id = existing.id
        created = False
    else:
        data = {
            "name": f"本地模型 · {model}",
            "provider_id": provider.id,
            "api_key_encrypted": encrypt_text(api_key),
            "model": model,
            "targets": wanted,
            "max_tokens": None,
        }
        config = crud.create_config(db, data)
        config_id = config.id
        created = True

    activated = False
    if body.activate:
        cfg_obj = db.query(Configuration).filter(
            Configuration.id == config_id).first()
        if cfg_obj is not None:
            crud.set_active(db, cfg_obj)
            activated = True

    return {"ok": True, "config_id": config_id, "created": created,
            "provider_id": provider.id, "api_base": api_base,
            "model": model, "activated": activated}
