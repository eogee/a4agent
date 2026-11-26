"""无头引擎适配层：探测、命令矩阵与产出解析。

覆盖七个支持无头调用的目标（v0.5.1 起从P0 的 pi/dsh 扩展到全量）：

| 端| 命令 | 产出契约 |
|---|---|---|
| claude | `-p --output-format json` | JSON 单对象，产出在 `result` |
| codex  | `exec --json --ephemeral` | JSONL，取 `item.completed` 里 `type: agent_message` |
| zcode  | `-p --json --mode yolo` | JSON 单对象，产出在 `text` |
| qoder  | `qodercli -p -o json` | JSON 单对象 |
| dsh    | `--profile headless` | 纯文本一行 |
| pi     | `-p --mode json --no-session` | JSONL，取 `message_end` |
| opencode | **不走 CLI**，走 HTTP 会话 API（见 opencode_client） | 消息流，取 assistant 文本 |

OpenCode 是唯一的非子进程引擎：它本就常驻一个后台服务，接 HTTP 比每次新起
CLI 更贴近真实形态，且换来会话级免审批（不改用户全局配置）、结构化 outcome/
cost/tokens 与可中断三项能力。因此本模块对它的参与只有两处——ENGINES 清单与
产出解析入口，执行逻辑在 opencode_client + task_runner 的 HTTP 分支。

**配置来源一律为用户自己在应用内配好的配置**，本工具不再写入这些应用
的API 配置（dsh / ZCode / pi 自带完整供应商界面，外部代管反而易错）。
因此预检只做「能不能真跑」的真实连通验证，不比对任何托管条目。

每个引擎的可用性完全由用户自己的配置决定：本工具只负责把「能不能用」
这件事测出来并说清楚，不负责替用户配置。
"""
import copy
import json
import logging
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from . import opencode_client

logger = logging.getLogger(__name__)

ENGINES = ("claude", "codex", "zcode", "qoder", "dsh", "pi", "opencode")

ENGINE_LABELS = {
    "claude": "Claude Code",
    "codex": "Codex",
    "zcode": "ZCode",
    "qoder": "Qoder",
    "dsh": "DSH",
    "pi": "Pi",
    "opencode": "OpenCode",
}

# 非子进程引擎：执行与解析都走 HTTP 会话，不能喂 build_argv / 跑进程树。
HTTP_ENGINES = ("opencode",)

# 各端去界面的配置位置，预检第二步据此判断「用户是否已配好」。
# 只收录明文可读的配置文件；读不到的（如 Qoder 的加密模型目录）返回 None，
# 由预检如实说明「无法校验具体服务商」，而不是假装通过。
CONFIG_HINTS = {
    "claude": "设置 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN",
    "codex": "在 ~/.codex/config.toml 配置 model_provider",
    "zcode": "设置 → 模型供应商 → 添加供应商",
    "qoder": "设置 → 模型 → 添加模型（需登录或 PAT）",
    "dsh": "Settings → Models → Add a custom provider",
    "pi": "在 ~/.pi/agent/models.json 配置 provider",
    "opencode": "在 OpenCode 里配置好模型（opencode.json 的 model 或界面选择）",
}

# npm 全局壳在 Windows 上是 .cmd，argv 直接给命令名会FileNotFoundError，
# 因此一律先 shutil.which() 解析绝对路径（解析不到即视为未安装）。
# Qoder 的命令名官方文档写 qodercli、博客写 qoder，两者都探测。
_SHIM = {
    "claude": ("claude",),
    "codex": ("codex",),
    "zcode": ("zcode",),
    "qoder": ("qodercli", "qoder"),
    "dsh": ("dsh",),
    "pi": ("pi",),
}
_VERSION_ARGS = {"claude": ("--version",), "codex": ("--version",),
                 "zcode": ("--version",), "qoder": ("--version",),
                 "dsh": ("-V",), "pi": ("--version",)}
# pi 的 stopReason 到人话的映射：这两类都算任务失败
_PI_STOP_MESSAGES = {
    "error": "引擎执行出错（见产出）",
    "aborted": "任务被中断（见产出）",
}
# 无头模式下无人值守，必须预授权工具，否则引擎会卡在审批或直接拒绝。
# 这三个都有官方文档承诺的 yolo / bypass 开关。
_YOLO_FLAG = {
    "claude": ["--permission-mode", "bypassPermissions"],
    "codex": ["--sandbox", "danger-full-access"],
    "zcode": ["--mode", "yolo"],
    "qoder": ["--yolo"],
    "dsh": [],
    "pi": ["--yolo"],
}

_PROBE_CACHE_SECONDS = 300


def resolve_command(tool: str) -> str | None:
    """引擎可执行文件的绝对路径；未安装返回 None。"""
    names = _SHIM.get(tool)
    if names is None:
        raise ValueError(f"未知的无头引擎：{tool}")
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    return None


def runtime_extra_env(tool: str) -> dict:
    """引擎子进程需要注入的附加环境变量；大多数端为空。

    qoder 复用桌面端内置内核时，Qoder.exe 要以 ELECTRON_RUN_AS_NODE=1
    跑才是纯 node（否则会拉起整个 IDE）。
    """
    if tool == "qoder":
        return {"ELECTRON_RUN_AS_NODE": "1"}
    return {}


def _localappdata() -> Path | None:
    raw = os.environ.get("LOCALAPPDATA", "").strip()
    return Path(raw) if raw else None


def _zcode_ide_runtime() -> dict | None:
    """ZCode 桌面端自带的无头内核：resources/glm/zcode.cjs（随 IDE 更新）。"""
    base = _localappdata()
    node = shutil.which("node")
    if base is None or node is None:
        return None
    cjs = base / "Programs" / "ZCode" / "resources" / "glm" / "zcode.cjs"
    if not cjs.is_file():
        return None
    return {"display": str(cjs), "argv_prefix": [node, str(cjs)], "env": {}}


def _qoder_ide_runtime() -> dict | None:
    """Qoder 桌面端自带的 agent 内核（与官方 qodercli 同源，随 IDE 更新）。

    调用形态来自 IDE 自身运行日志：Qoder.exe <worker.mjs> <参数>，
    必须带 ELECTRON_RUN_AS_NODE=1，否则拉起的是整个 IDE。
    """
    base = _localappdata()
    if base is None:
        return None
    ide = base / "Programs" / "Qoder" / "Qoder.exe"
    worker = (base / "Programs" / "Qoder" / "resources" / "app.asar.unpacked" /
              "node_modules" / "@qoder-ai" / "qoder-agent-sdk" / "dist" /
              "_worker" / "qoder-worker-runtime.obf.mjs")
    if not (ide.is_file() and worker.is_file()):
        return None
    return {
        "display": str(worker),
        "argv_prefix": [str(ide), str(worker)],
        "env": runtime_extra_env("qoder"),
    }


def resolve_runtime(tool: str) -> dict | None:
    """引擎运行时规格：{display, argv_prefix, env}；确认不可用返回 None。

    PATH 上有命令就沿用它（claude/codex/dsh/pi 与历史行为一致）；
    zcode / qoder 追加桌面端内置内核回退——官方 CLI 不要求单独安装，
    装了 IDE 即具备无头能力（内核随 IDE 更新，登录态共享）。
    qoder 的优先级单独处理：官方 qodercli > 桌面端内置内核 > entry 分发器
    （分发器只是转发壳，背后没有 qodercli 时只会报「CLI 未安装」）。

    opencode 不走这里：它没有 argv，运行时是 HTTP 服务（见 resolve_connection）。
    """
    if tool in HTTP_ENGINES:
        base, password = opencode_client.resolve_connection()
        return {"display": base, "argv_prefix": [], "env": {},
                "http": True, "password": password}
    command = resolve_command(tool)  # 未知的 tool 在这里抛 ValueError
    if tool == "qoder":
        cli = shutil.which("qodercli")
        if cli:
            return {"display": cli, "argv_prefix": [cli], "env": {}}
        ide = _qoder_ide_runtime()
        if ide:
            return ide
        if command:
            return {"display": command, "argv_prefix": [command], "env": {}}
        return None
    if command:
        return {"display": command, "argv_prefix": [command], "env": {}}
    if tool == "zcode":
        return _zcode_ide_runtime()
    return None


_probe_cache: dict = {}


def _pick_error_line(lines: list) -> str:
    """严格挑选「明确是错误」的一行，用于判定崩溃与否。

    优先取 `Cannot find module` / `Error:` 这类说明性行——`node:internal/...` 只是
    栈头，对用户没有信息量。没有特征词就返回空串（不能拿首行凑数：探测健康的
    引擎时，首行是版本号）。
    """
    for marker in ("Cannot find module", "Error:", "error:"):
        for text in lines:
            if marker in text:
                return text[:200]
    for text in lines:
        if text.startswith("node:") or text.startswith("throw "):
            return text[:200]
    return ""


def _looks_like_error_line(text: str) -> bool:
    """裸错误行识别：常见于引擎把HTTP 错误直接打进stderr 的情形。

    只认这些强信号（HTTP 状态码 / 认证失败 / 模型不存在），不做泛化关键词匹配——
    否则「0 errors」「no error」这类正常产出会被误当成失败原因。
    """
    lowered = text.lower()
    if any(sig in lowered for sig in (
        "unauthorized", "forbidden", "not found", "invalid",
        "timeout", "timed out", "rate limit", "quota",
        "api key", "authentication", "permission denied",
    )):
        return True
    # HTTP xxx / status=xxx / 401 这类形式
    digits = text.split()
    return any(t.isdigit() and 400 <= int(t) < 600 for t in digits)


def _failure_summary(lines: list) -> str:
    """失败摘要用：先找明确错误行，找不到就回退首行非空文本。

    dsh 的失败是一行 `dsh: AUTH: upstream HTTP 403: …`，没有任何英文特征词，
    只报「退出码 1」等于没说原因。
    """
    return _pick_error_line(lines) or next(
        (t for t in lines if _looks_like_error_line(t)), ""
    ) or (lines[0][:200] if lines else "")


def _crash_line(done) -> str:
    """认出 node 崩溃横幅：npm 壳指向不存在的文件时常以退出码 0 + 这类输出收场。"""
    lines = [
        text.strip()
        for stream in (done.stderr, done.stdout)
        for text in (stream or "").strip().splitlines()
        if text.strip()
    ]
    return _pick_error_line(lines)


def probe(tool: str, refresh: bool = False) -> dict:
    """探测单个引擎：安装状态、路径与版本（结果缓存 5 分钟）。"""
    if tool in HTTP_ENGINES:
        return opencode_client.probe(refresh=refresh)  # 内部自带 5 分钟缓存

    now = time.time()
    cached = _probe_cache.get(tool)
    if cached and not refresh and now - cached[0] < _PROBE_CACHE_SECONDS:
        return cached[1]

    runtime = resolve_runtime(tool)
    info = {
        "tool": tool,
        "label": ENGINE_LABELS[tool],
        "installed": runtime is not None,
        "command": runtime["display"] if runtime else None,
        "version": "",
        "error": "",
    }
    if runtime is None:
        if tool in ("zcode", "qoder"):
            info["error"] = (
                f"未探测到 {ENGINE_LABELS[tool]} 无头内核（PATH 命令与"
                "桌面端自带内核均未找到，确认桌面端已安装或单独安装其 CLI）"
            )
        else:
            info["error"] = f"未探测到 {ENGINE_LABELS[tool]} 命令，请确认已安装并在 PATH 中"
    else:
        env = None
        extra = runtime.get("env") or {}
        if extra:
            env = dict(os.environ)
            env.update(extra)
        try:
            done = subprocess.run(
                [*runtime["argv_prefix"], *_VERSION_ARGS[tool]],
                capture_output=True,
                text=True,
                timeout=20,
                encoding="utf-8",
                errors="replace",
                env=env,
                creationflags=_no_window_flags(),
            )
            lines = (done.stdout or "").strip().splitlines()
            info["version"] = lines[0].strip()[:80] if lines else ""
            crash = _crash_line(done)
            if done.returncode != 0 or crash:
                info["installed"] = False
                # npm 壳可能指向不存在的文件而仍以 0 退出并打印 node 崩溃栈
                # （本机 pi.cmd 就是这种坏状态），只报退出码会让人无从下手；
                # stderr 首行也要兜底——qoder 的 dispatcher 把「CLI 未安装，
                # 请到官网安装」写在 stderr，丢了就只剩退出码 127
                err_lines = [t.strip() for t in (done.stderr or "").splitlines() if t.strip()]
                detail = (
                    crash
                    or (lines[0].strip() if lines else "")
                    or (err_lines[0] if err_lines else "")
                    or f"退出码 {done.returncode}"
                )
                info["error"] = f"{ENGINE_LABELS[tool]} 无法执行：{detail[:160]}"
        except (OSError, subprocess.SubprocessError) as e:
            info["installed"] = False
            info["error"] = f"{ENGINE_LABELS[tool]} 无法执行：{e}"

    _probe_cache[tool] = (now, info)
    return info


def probe_all(refresh: bool = False) -> list:
    """全部 P0 引擎的探测结果，供前端下拉与预检复用。"""
    return [probe(tool, refresh=refresh) for tool in ENGINES]


DSH_HEADLESS_PROFILE = "headless"


def dsh_profile_patch_path() -> Path:
    """headless profile 自己的补丁层文件（外部工具会往这里插 hook）。"""
    from . import config_manager

    return config_manager.dsh_home() / "profiles" / DSH_HEADLESS_PROFILE / "cordis.patch.yml"


def foreign_plugin_ids(profile_patch_path: Path | None = None) -> list:
    """profile 里以相对路径插入的外部插件 id 列表。

    dsh 自带插件按包名解析，只有外部工具（如 a4phone 的 dsh-hook）才会写成
    `../../...`。这类 hook 常依赖 host 侧服务（`workspaceRegistry` 等），而
    headless profile 不提供，dsh 会在启动阶段直接判定
    「plugin tree failed to load / entry did not activate」并退出 1。
    """
    import yaml

    path = profile_patch_path or dsh_profile_patch_path()
    if not path.exists():
        return []
    try:
        entries = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, yaml.YAMLError):
        return []
    ids = []
    for entry in entries or []:
        if not isinstance(entry, dict):
            continue
        for item in entry.get("insert") or []:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "")
            if name.startswith("./") or name.startswith("../") or "/../" in name or "..\\" in name:
                pid = str(item.get("id") or "").strip()
                if pid:
                    ids.append(pid)
    return ids


def write_plugin_suppress_overlay(ids: list, dest: Path) -> Path:
    """生成 `--patch` 覆盖层：只禁用上面那批外部插件，不碰 profile 文件本身。"""
    import yaml

    dest.parent.mkdir(parents=True, exist_ok=True)
    body = yaml.safe_dump(
        [{"id": pid, "disabled": True} for pid in ids],
        allow_unicode=True, sort_keys=False, default_flow_style=False,
    )
    header = (
        "# a4agent 自动生成：无头任务下发 dsh 时屏蔽外部插件 hook\n"
        "# （headless profile 缺少它们依赖的 host 服务，不屏蔽则 dsh 启动即失败）\n"
        "# 手改无效：每次下发前会重新生成。要恢复请在 profile 的 cordis.patch.yml 里调整。\n"
    )
    dest.write_text(header + body, encoding="utf-8")
    return dest


def _dsh_headless_overlay() -> Path | None:
    """有需要屏蔽的外部插件时返回覆盖层路径，否则 None。"""
    ids = foreign_plugin_ids()
    if not ids:
        return None
    from .database import get_data_dir

    logger.warning("dsh headless：屏蔽 profile 中的外部插件 %s（缺 host 服务会导致启动失败）", ids)
    return write_plugin_suppress_overlay(ids, get_data_dir() / "task_runtime" / "dsh-headless-suppress.yml")


def normalize_dsh_model(model: str) -> tuple[str, str]:
    raw = str(model or "").strip()
    provider, sep, model_id = raw.partition("/")
    if (not sep or not provider or not model_id or provider != provider.strip()
            or model_id != model_id.strip() or any(ch in raw for ch in "\r\n\t")):
        raise ValueError("dsh 模型格式应为 provider/model")
    if len(raw) > 200:
        raise ValueError("dsh 模型标识过长")
    return provider, model_id


def _read_yaml(path: Path):
    import yaml

    try:
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, yaml.YAMLError):
        return None


def _deep_merge(base, override):
    if isinstance(base, dict) and isinstance(override, dict):
        merged = copy.deepcopy(base)
        for key, value in override.items():
            merged[key] = _deep_merge(merged.get(key), value)
        return merged
    return copy.deepcopy(override)


def _patch_providers(path: Path):
    doc = _read_yaml(path)
    if not isinstance(doc, list):
        return None
    for entry in doc:
        if not isinstance(entry, dict) or entry.get("id") != "llm-pi-ai":
            continue
        cfg = entry.get("config")
        providers = cfg.get("providers") if isinstance(cfg, dict) else None
        return providers if isinstance(providers, dict) else {}
    return None


def _dsh_provider_configs() -> dict:
    from . import config_manager

    home = config_manager.dsh_home()
    providers = None
    for path in (home / "cordis.patch.yml", dsh_profile_patch_path()):
        layer = _patch_providers(path)
        if layer is not None:
            providers = layer
    if providers is None:
        providers = _patch_providers(home / "profiles" / "desktop" / "cordis.patch.yml") or {}
    providers = copy.deepcopy(providers)

    settings = _read_yaml(config_manager.dsh_settings_path())
    ns = settings.get("llm-pi-ai") if isinstance(settings, dict) else None
    user_providers = ns.get("providers") if isinstance(ns, dict) else None
    if isinstance(user_providers, dict):
        for name, cfg in user_providers.items():
            if isinstance(cfg, dict):
                providers[str(name)] = _deep_merge(providers.get(str(name)), cfg)
    return providers


def resolve_dsh_model(model: str) -> tuple[str, str, dict]:
    provider, model_id = normalize_dsh_model(model)
    cfg = _dsh_provider_configs().get(provider)
    if not isinstance(cfg, dict):
        raise ValueError(f"dsh 中未找到供应商：{provider}")
    models = cfg.get("models")
    overrides = cfg.get("modelOverrides")
    if models is not None:
        found = isinstance(models, list) and any(
            isinstance(item, dict) and str(item.get("id") or "") == model_id for item in models)
    elif overrides is not None:
        found = isinstance(overrides, dict) and model_id in overrides
    else:
        found = True
    if not found:
        raise ValueError(f"dsh 供应商 {provider} 下未找到模型：{model_id}")
    return provider, model_id, cfg


_PROVIDER_FIELDS = {
    "apiKeyEnv", "displayName", "api", "baseURL", "models", "modelOverrides", "compat",
    "defaultContextWindow", "defaultMaxTokens", "defaultInput", "headers", "reasoning",
    "thinkingBudgets", "cacheRetention", "transport", "timeoutMs", "websocketConnectTimeoutMs",
    "streamIdleTimeoutMs", "maxRequestImageBytes", "requestImagePixelBudget", "requestImageMaxBytes",
    "retryPolicy",
}
_MODEL_FIELDS = {"id", "name", "contextWindow", "maxTokens", "input", "reasoningEfforts", "compat"}


def _safe_base_url(value: str) -> str:
    parsed = urlsplit(value)
    if parsed.username or parsed.password:
        raise ValueError("dsh 供应商 baseURL 含内联凭据，无法安全生成单次模型覆盖")
    for key, _ in parse_qsl(parsed.query, keep_blank_values=True):
        lowered = key.lower()
        if any(word in lowered for word in ("key", "token", "auth", "secret", "signature")):
            raise ValueError("dsh 供应商 baseURL 含凭据参数，无法安全生成单次模型覆盖")
    return value


def _public_provider_config(cfg: dict) -> dict:
    out = {}
    for key, value in cfg.items():
        if key not in _PROVIDER_FIELDS:
            raise ValueError(f"dsh 供应商配置含不支持的字段：{key}")
        if key == "baseURL":
            out[key] = _safe_base_url(str(value))
        elif key == "headers":
            headers = {}
            for name, header_value in (value or {}).items():
                lowered = str(name).lower()
                if any(word in lowered for word in ("key", "token", "auth", "secret", "cookie", "signature")):
                    raise ValueError("dsh 供应商 headers 含凭据，无法安全生成单次模型覆盖")
                headers[str(name)] = str(header_value)
            out[key] = headers
        elif key == "models":
            out[key] = [
                {field: copy.deepcopy(item[field]) for field in _MODEL_FIELDS if field in item}
                for item in (value or []) if isinstance(item, dict)
            ]
        elif key == "modelOverrides":
            out[key] = {
                str(name): {field: copy.deepcopy(item[field]) for field in _MODEL_FIELDS - {"id"} if field in item}
                for name, item in (value or {}).items() if isinstance(item, dict)
            }
        else:
            out[key] = copy.deepcopy(value)
    out.setdefault("streamIdleTimeoutMs", 900000)
    return out


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=path.parent, suffix=".tmp", delete=False) as fh:
            tmp = Path(fh.name)
            fh.write(text)
        os.replace(tmp, path)
    finally:
        if tmp is not None and tmp.exists():
            tmp.unlink(missing_ok=True)


def write_dsh_model_overlay(model: str, dest: Path) -> Path:
    import yaml
    from . import config_manager

    provider, model_id, cfg = resolve_dsh_model(model)
    settings = _read_yaml(config_manager.dsh_settings_path())
    settings = copy.deepcopy(settings) if isinstance(settings, dict) else {}
    settings["agent-default-model"] = {"provider": provider, "model": model_id}
    settings["llm-pi-ai"] = {"providers": {provider: _public_provider_config(cfg)}}
    settings_path = dest.with_name("settings.yaml")
    _atomic_write_text(
        settings_path,
        yaml.safe_dump(settings, allow_unicode=True, sort_keys=False, default_flow_style=False),
    )
    body = [
        {"id": "settings", "config": {
            "path": str(settings_path),
            "dshHome": str(config_manager.dsh_home()),
            "watch": False,
        }},
        {"id": "agent-default-model", "config": {"provider": provider, "model": model_id}},
    ]
    _atomic_write_text(
        dest,
        yaml.safe_dump(body, allow_unicode=True, sort_keys=False, default_flow_style=False),
    )
    return dest


def _dsh_model_overlay(model: str) -> Path:
    from .database import get_data_dir

    runtime = get_data_dir() / "task_runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="dsh-model-", dir=runtime))
    try:
        return write_dsh_model_overlay(model, directory / "patch.yml")
    except Exception:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def cleanup_dsh_model_overlay(argv: list) -> None:
    for index, value in enumerate(argv[:-1]):
        if value != "--patch":
            continue
        path = Path(argv[index + 1])
        if path.parent.name.startswith("dsh-model-"):
            shutil.rmtree(path.parent, ignore_errors=True)


def build_argv(tool: str, prompt: str, working_dir: str | None = None,
               model: str = "") -> list:
    """无头执行命令矩阵。

    每条命令都满足三个硬性要求：结构化输出（便于解析产出）、一次性会话
    （不留状态）、权限预授权（无人在场审批，不预授权会卡死或被拒）。

    HTTP_ENGINES 不适用：它们没有 argv，执行走 opencode_client 的会话 API。
    """
    if model and tool != "dsh":
        raise ValueError("当前仅 DSH 支持锁定模型")
    if tool in HTTP_ENGINES:
        raise ValueError(
            f"{ENGINE_LABELS.get(tool, tool)} 不通过命令行执行（它对接的是运行中的 HTTP 服务）"
        )
    runtime = resolve_runtime(tool)
    if runtime is None:
        names = "/".join(_SHIM.get(tool, (tool,)))
        raise ValueError(
            f"未探测到 {ENGINE_LABELS.get(tool, tool)} 命令（试过 {names}），"
            "请确认已安装并在 PATH 中"
        )
    argv = [*runtime["argv_prefix"]]

    if tool == "claude":
        # --output-format json 返回单个 JSON 对象，产出在 result 字段；
        # --permission-mode bypassPermissions 让工具调用免审批（无人值守前提）
        argv += ["-p", prompt, "--output-format", "json"]
    elif tool == "codex":
        # exec 是官方非交互入口：进度走 stderr，只有最终消息进 stdout；
        # --json 给 JSONL 事件流；--ephemeral 不落盘会话
        argv += ["exec", "--json", "--ephemeral"]
        if working_dir:
            argv += ["-C", working_dir]
        argv += list(_YOLO_FLAG[tool])
        argv.append(prompt)
        return argv
    elif tool == "zcode":
        # -p 一次性调用，--json 给结构化输出（text / toolCalls / usage / stopReason）；
        # --mode yolo 免审批（无头模式下的默认要求）；--cwd 指定工作目录
        argv += ["-p", prompt, "--json"]
        if working_dir:
            argv += ["--cwd", working_dir]
    elif tool == "qoder":
        # qodercli -p 打印即退出，-o json 给结构化输出
        argv += ["-p", prompt, "-o", "json"]
        if working_dir:
            argv += ["-w", working_dir]
    elif tool == "dsh":
        # headless profile：答完一个任务打印结果即退出（dsh --help 官方示例）
        argv += ["--profile", DSH_HEADLESS_PROFILE]
        overlay = _dsh_headless_overlay()
        if overlay is not None:
            argv += ["--patch", str(overlay)]
        if model:
            argv += ["--patch", str(_dsh_model_overlay(model))]
        argv.append(prompt)
        return argv
    elif tool == "pi":
        # --no-session：一次性任务不落会话；JSONL 事件流便于进度与用量解析
        argv += ["-p", prompt, "--mode", "json", "--no-session"]

    argv += list(_YOLO_FLAG[tool])
    if working_dir and tool == "claude":
        # claude 没有 -C，用 --add-dir 授权工作目录（bypassPermissions 下的必要条件）
        argv += ["--add-dir", working_dir]
    return argv


def parse_output(tool: str, stdout: str, exit_code: int) -> dict:
    """把引擎产出归一为 {ok, text, error, usage}。

    HTTP_ENGINES 的产出不是 stdout 文本：调用方（task_runner 的 HTTP 分支）
    直接把消息流与 Session.Info 交给 opencode_client.parse_output。
    """
    if tool in HTTP_ENGINES:
        raise ValueError(
            f"{ENGINE_LABELS.get(tool, tool)} 的产出需要会话消息流解析，不能按 stdout 文本解析"
        )
    if tool == "claude":
        return _parse_json_object(stdout, exit_code, ("result", "text"),
                                  usage_from=_usage_claude)
    if tool == "qoder":
        return _parse_json_object(stdout, exit_code, ("result", "response", "text", "output"))
    if tool == "zcode":
        return _parse_json_object(stdout, exit_code, ("text", "response", "result"),
                                  usage_from=_usage_zcode, stop_key="stopReason")
    if tool == "codex":
        return _parse_codex_jsonl(stdout, exit_code)
    if tool == "pi":
        return _parse_pi(stdout, exit_code)
    if tool == "dsh":
        return _parse_flat(stdout, exit_code)
    raise ValueError(f"未知的无头引擎：{tool}")


def _no_window_flags() -> int:
    """桌面应用绝不能弹黑窗（与 proxy_standalone 同一套做法）。"""
    if os.name != "nt":
        return 0
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _empty_usage() -> dict:
    return {"input": 0, "output": 0, "totalTokens": 0, "cost": 0.0}


def _parse_json_object(
    stdout: str,
    exit_code: int,
    text_keys: tuple[str, ...],
    usage_from=None,
    stop_key: str | None = None,
) -> dict:
    """解析「单个 JSON 对象」型产出（claude / zcode / qoder）。

    三端的产出都是 stdout 上的一个 JSON 对象，只是文本字段名不同
    （claude 用 result，zcode 用 text，qoder 用 result/response）。统一按
    text_keys 顺序取第一个非空字符串，并把 is_error / stopReason 视为失败信号
    ——退出码为 0 但引擎自报失败的情况必须能识别出来。
    """
    raw = (stdout or "").strip()
    usage = _empty_usage()
    error = ""
    text = ""

    parsed = _load_json_safe(raw)
    if isinstance(parsed, dict):
        for key in text_keys:
            value = parsed.get(key)
            if isinstance(value, str) and value.strip():
                text = value.strip()
                break
        if usage_from is not None:
            usage = usage_from(parsed)
        if parsed.get("is_error") is True:
            error = str(parsed.get("result") or parsed.get("error") or "引擎自报执行失败")
        elif stop_key and str(parsed.get(stop_key) or "") in ("error", "aborted"):
            error = str(parsed.get("errorMessage") or "引擎执行出错（见产出）")
    else:
        # 输出不是 JSON（如模型返回了裸文本或 CLI 打了别的日志）：按纯文本收
        text = raw

    if not error:
        if exit_code != 0:
            detail = _failure_summary([t.strip() for t in raw.splitlines() if t.strip()])
            error = f"引擎退出码 {exit_code}" + (f"：{detail}" if detail else "")
        elif not text:
            error = "引擎无文本产出"
    return {"ok": not error, "text": text, "error": error, "usage": usage}


def _load_json_safe(raw: str):
    try:
        return json.loads(raw)
    except ValueError:
        return None


def _usage_claude(parsed: dict) -> dict:
    u = parsed.get("usage") if isinstance(parsed.get("usage"), dict) else {}
    usage = _empty_usage()
    usage["input"] = int(u.get("input_tokens") or 0)
    usage["output"] = int(u.get("output_tokens") or 0)
    usage["totalTokens"] = usage["input"] + usage["output"]
    try:
        usage["cost"] = float(parsed.get("total_cost_usd") or 0.0)
    except (TypeError, ValueError):
        usage["cost"] = 0.0
    return usage


def _usage_zcode(parsed: dict) -> dict:
    u = parsed.get("usage") if isinstance(parsed.get("usage"), dict) else {}
    usage = _empty_usage()
    usage["input"] = int(u.get("inputTokens") or 0)
    usage["output"] = int(u.get("outputTokens") or 0)
    usage["totalTokens"] = int(u.get("totalTokens") or (usage["input"] + usage["output"]))
    return usage


def _parse_codex_jsonl(stdout: str, exit_code: int) -> dict:
    """解析 codex exec --json 的 JSONL 事件流。

    产出在 `{"type":"item.completed","item":{"type":"agent_message","text":...}}`
    事件里；进度类事件（thread.started / turn.started / command_execution）
    一律忽略。用量取最后一条 turn.completed 的 usage。
    """
    texts: list = []
    usage = _empty_usage()
    failed = ""

    for line in (stdout or "").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        event = _load_json_safe(line)
        if not isinstance(event, dict):
            continue
        etype = str(event.get("type") or "")
        if etype == "item.completed":
            item = event.get("item") or {}
            if isinstance(item, dict) and item.get("type") == "agent_message":
                text = str(item.get("text") or "").strip()
                if text:
                    texts.append(text)
        elif etype == "turn.completed":
            u = event.get("usage") or {}
            if isinstance(u, dict):
                usage["input"] = int(u.get("input_tokens") or 0)
                usage["output"] = int(u.get("output_tokens") or 0)
                usage["totalTokens"] = usage["input"] + usage["output"]
        elif etype in ("turn.failed", "error"):
            failed = failed or str(event.get("message") or event.get("error") or "引擎执行失败")

    text = "\n\n".join(texts).strip()
    error = failed
    if not error:
        if exit_code != 0:
            detail = _failure_summary([t.strip() for t in (stdout or "").splitlines() if t.strip()])
            error = f"引擎退出码 {exit_code}" + (f"：{detail}" if detail else "")
        elif not text:
            error = "引擎无文本产出"
    return {"ok": not error, "text": text, "error": error, "usage": usage}


def _parse_pi(stdout: str, exit_code: int) -> dict:
    """pi 的 JSONL：取 assistant 文本为产出，成败以「最后一条 assistant 消息」为准。

    对齐 pi 自己的判定（print-mode.ts：stopReason ∈ error/aborted 即失败并 exit 1）。
    两条坑：
    - pi 自带 auto_retry（实测 3 次、退避递增），失败信号只出现在事件流末尾，
      json 模式下进程退出码可能仍是 0，所以不能只看 exit_code；
    - 重试环里每条消息都带 errorMessage，某次成功后不会再清空——只有最后一条
      assistant 消息的错误才算数，否则成功的任务会被误判为失败。
    """
    texts: list = []
    last: dict = {}
    usage = {"input": 0, "output": 0, "totalTokens": 0, "cost": 0.0}

    for line in (stdout or "").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") != "message_end":
            continue
        message = event.get("message") or {}
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        for part in message.get("content") or []:
            if isinstance(part, dict) and part.get("type") == "text":
                text = str(part.get("text") or "").strip()
                if text:
                    texts.append(text)
        u = message.get("usage") or {}
        usage["input"] += int(u.get("input") or 0)
        usage["output"] += int(u.get("output") or 0)
        usage["totalTokens"] += int(u.get("totalTokens") or 0)
        cost = u.get("cost") or {}
        usage["cost"] += float(cost.get("total") or 0.0)
        last = message

    text = "\n\n".join(texts).strip()
    stop = str(last.get("stopReason") or "")
    error = ""
    if stop in ("error", "aborted") and last:
        friendly = _PI_STOP_MESSAGES.get(stop, "引擎执行出错（见产出）")
        error = str(last.get("errorMessage") or friendly)
    elif text:
        pass  # 有产出且无错误信号，交给下面按退出码兜底
    elif exit_code != 0:
        # 退出码非 0 但没解析到结构化事件（引擎崩在启动阶段、或错误只打在
        # stderr）：从原始输出捞最能说明问题的一行，否则用户只看到「退出码 1」
        detail = _failure_summary([t.strip() for t in (stdout or "").splitlines() if t.strip()])
        error = f"引擎退出码 {exit_code}" + (f"：{detail}" if detail else "")
    elif not last:
        error = "引擎无文本产出"
    elif not text:
        error = "引擎无文本产出"
    if exit_code != 0 and not error:
        detail = _failure_summary([t.strip() for t in (stdout or "").splitlines() if t.strip()])
        error = f"引擎退出码 {exit_code}" + (f"：{detail}" if detail else "")

    return {"ok": not error, "text": text, "error": error, "usage": usage}


def _parse_flat(stdout: str, exit_code: int) -> dict:
    """DSH 等直出型引擎：整体 JSON 则抽字段，否则按纯文本收。"""
    raw = (stdout or "").strip()
    text = raw
    try:
        parsed = json.loads(raw)
    except ValueError:
        parsed = None
    if isinstance(parsed, dict):
        for key in ("response", "result", "text", "content", "output"):
            value = parsed.get(key)
            if isinstance(value, str) and value.strip():
                text = value.strip()
                break
    ok = exit_code == 0 and bool(text)
    error = ""
    if not ok:
        if exit_code == 0:
            error = "引擎无产出"
        else:
            # 只报「退出码 1」等于什么都没说：崩溃原因就在同一次输出里
            # （stderr 已合并进产出文件），取其中最能说明问题的一行进摘要
            detail = _failure_summary([t.strip() for t in raw.splitlines() if t.strip()])
            error = f"引擎退出码 {exit_code}" + (f"：{detail}" if detail else "")
    return {"ok": ok, "text": text, "error": error, "usage": {}}
