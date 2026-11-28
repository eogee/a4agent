"""预置服务商模板初始化（幂等，并按模板定义同步预置行）。

2026-11-28 起预置收敛为 DeepSeek 三套（Messages / Chat 本地代理 / Responses 直连）。
历史预置（智谱、OpenRouter、OpenCodeGo、本地 LLM Studio、旧命名 DeepSeek 行）
下架不删除：老库中的行保留可用（已有配置引用不受影响），但标记 retired，
不再出现在「新建配置」的服务商选择中。
"""
from .database import SessionLocal
from .models import Provider

TEMPLATES = [
    {
        "name": "DeepSeek（Messages）",
        "api_base": "https://api.deepseek.com/anthropic",
        "api_type": "anthropic",
        "native_responses": False,
        "is_custom": False,
    },
    {
        "name": "DeepSeek（Chat）",
        "api_base": "https://api.deepseek.com/",
        "api_type": "openai",
        "native_responses": False,
        "is_custom": False,
    },
    {
        "name": "DeepSeek（Responses）",
        "api_base": "https://api.deepseek.com/",
        "api_type": "openai",
        "native_responses": True,
        "is_custom": False,
    },
]

# 已下架的旧预置名：老库命中即打 retired（行保留，不删除、不改其余字段）
RETIRED_TEMPLATE_NAMES = (
    "DeepSeek-anthropic",
    "DeepSeek-openai",
    "智谱-anthropic",
    "智谱-openai",
    "OpenRouter-openai",
    "OpenCodeGo-openai",
    "本地llmstudio-openai",
)

# 预置行可被应用托管同步的字段（以模板定义为准）
SYNC_FIELDS = ("api_base", "api_type", "native_responses")


def seed_providers() -> None:
    """按名称幂等补种缺失的预置模板，并给历史预置行打「已下架」标记。

    已有的预置行（is_custom=False）若与模板定义不一致会同步更新；
    自定义行（is_custom=True）始终不做任何改动（含不额外打 retired）。
    """
    db = SessionLocal()
    try:
        for t in TEMPLATES:
            exists = db.query(Provider).filter(Provider.name == t["name"]).first()
            if not exists:
                db.add(Provider(**t))
                continue
            if getattr(exists, "is_custom", False):
                continue
            if getattr(exists, "retired", False):
                exists.retired = False
            for field in SYNC_FIELDS:
                if field not in t:
                    continue
                if getattr(exists, field, None) != t[field]:
                    setattr(exists, field, t[field])
        legacy = (
            db.query(Provider)
            .filter(Provider.name.in_(RETIRED_TEMPLATE_NAMES), Provider.is_custom == False)  # noqa: E712
            .all()
        )
        for row in legacy:
            if not getattr(row, "retired", False):
                row.retired = True
        db.commit()
    finally:
        db.close()
