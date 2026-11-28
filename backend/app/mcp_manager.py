"""MCP 九端（Claude Code / Codex / dsh / zcode / pi / Qoder / OpenCode / WorkBuddy / TRAE）server 发现、迁移、回收站。

与 skill_manager 同构的管理骨架，差异在 MCP 配置是「配置文件内的子结构」
而非独立目录，因此：

- 每端一个 adapter：claude 读写 ~/.claude.json 顶层 mcpServers 与项目
  .mcp.json；codex 读写 config.toml 的 [mcp_servers.*] 子表；dsh 读写
  profiles/<profile>/cordis.patch.yml 中 @deepseek-ai/dsh-mcp-client 插件的
  insert 条目；zcode 读写 ~/.zcode/cli/config.json 与 <repo>/.zcode/config.json
  的嵌套 mcp.servers（官方 schema 严格，只写规范键）；pi 读写
  ~/.pi/agent/mcp.json 与 <repo>/.pi/mcp.json 顶层 mcpServers（与 claude
  同构，额外有 exposure/toolExposure/enabled/timeout/auth 等自有键，需原样
  保留）；Qoder 读写 ~/.qoder/mcp.json 顶层 mcpServers（与 claude 同构，
  额外有 disabled/timeout/authType 等自有键，需原样保留），项目级不托管——
  Qoder 的项目级 MCP 与 Claude Code 共用同一个 <repo>/.mcp.json，由 claude
  端一次写入即两端同时生效；WorkBuddy 读写 ~/.workbuddy/mcp.json 顶层
  mcpServers（与 claude / Qoder 同构，但 http 传输的 type 写作驼峰
  streamableHttp 而非 http，另有 timeout 等自有键需原样保留），只托管全局。
  TRAE 的用户级 MCP 配置保存在加密内部库（ModularData/ai-agent/database.db，
  非标准 SQLite），明文侧只有运行时缓存 ~/.trae-cn/mcps/<工作区>/<agent>/
  <server>/（SERVER_METADATA.json + tools/*.json），因此 trae 端**只读发现**
  server 名称与工具清单，不提供任何写入/迁移目标能力。
- 归一 schema（迁移中枢）：{ name, transport, command, args, env, url,
  headers, cwd, ... }，transport ∈ {stdio, sse, http}。
- 传输能力矩阵：claude 支持 stdio/sse/http；codex 仅 stdio；dsh 支持
  stdio 与 streamable-http（归一 http）；zcode 支持 stdio/sse/http；
  pi 支持 stdio 与 streamable-http，且明确拒绝 sse；
  Qoder 支持 stdio/sse/http（streamable-http 归一为 http）。
  不可转换的组合整对失败并留日志，不静默降级。
- 安全：discover / content 响应中 env / headers 一律脱敏（只回键名）；
  迁移时从源配置文件直读明文写目标文件，API 永不回传明文；回收站快照中
  env / headers 用 DPAPI 加密落盘，恢复时解密。
- 写入前自动备份目标配置文件（滚动保留最近 5 份），dsh cordis.patch.yml
  重写会丢注释，以备份兜底可追溯。
"""
import json
import logging
import os
import shutil
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

import tomli_w
import yaml

from . import config_manager, crypto
from .database import get_data_dir
from .skill_manager import load_project_roots, project_dirs

try:
    import tomllib  # type: ignore[import-not-found]
except ModuleNotFoundError:  # Python 3.10
    import tomli as tomllib

logger = logging.getLogger(__name__)

TOOLS = ("claude", "codex", "dsh", "zcode", "pi", "qoder", "opencode", "workbuddy", "trae")
TOOL_LABELS = {
    "claude": "Claude",
    "codex": "Codex",
    "dsh": "DSH",
    "zcode": "ZCode",
    "pi": "Pi",
    "qoder": "Qoder",
    "opencode": "OpenCode",
    "workbuddy": "WorkBuddy",
    "trae": "TRAE",
}
# 只读端：配置不在可写明文文件中，只做发现，绝不伪造写入能力
READ_ONLY_TOOLS = ("trae",)
TRAE_MCP_READ_ONLY_NOTE = (
    "TRAE 仅支持只读发现（MCP 配置在加密内部库中），安装/迁移请在 TRAE 界面操作"
)
TRASH_DIR_NAME = "mcp_recycle"
TRASH_KEEP_DAYS = 30
BACKUP_KEEP = 5

DSH_MCP_CLIENT_PLUGIN = "@deepseek-ai/dsh-mcp-client"
DSH_MCP_ENTRY_PREFIX = "mcp-"
# pi 的 server 名约束：仅字母数字与 _ -（含中文/点号的名字会被 pi 判为非法条目）
PI_SERVER_NAME_CHARS = set(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
)

# 传输能力矩阵：目标端可接收的 transport 集合
TRANSPORT_CAPABILITY = {
    "claude": {"stdio", "sse", "http"},
    "codex": {"stdio"},
    "dsh": {"stdio", "http"},  # dsh 的 http 写回为 streamable-http
    "zcode": {"stdio", "sse", "http"},  # 官方 schema 明确支持三种传输
    "pi": {"stdio", "http"},  # pi 明确拒绝 legacy SSE，只认 stdio / streamable HTTP
    "qoder": {"stdio", "sse", "http"},  # 与 claude 同构，三种传输都认
    # OpenCode 只有两种传输：type=local 走 stdio，type=remote 走 Streamable HTTP，
    # 配置里**没有 legacy sse 的位置**——迁移到它的 sse 条目整对失败，不静默降级。
    "opencode": {"stdio", "http"},
    # WorkBuddy 支持 stdio / sse / streamable HTTP（配置里写作驼峰
    # streamableHttp），与 Claude / Qoder 同构，三种传输都认。
    "workbuddy": {"stdio", "sse", "http"},
    # TRAE 的 MCP 配置在加密内部库中，明文侧只有运行时缓存（无连接参数），
    # 空集合表示不接收任何传输——写入与迁移在入口处直接拒绝。
    "trae": set(),
}

# OpenCode 的 schema 严格（未知键会被丢弃），归一化时把规范字段收走，
# 其余（codemode / timeout / protocol / oauth / disabled 等）进 extra 无损保留。
OPENCODE_SERVER_OWNED_KEYS = ("type", "command", "cwd", "environment", "url", "headers")

# dsh 项目级不支持（cordis 配置为全局 profile 层）；zcode 项目级支持
# （<repo>/.zcode/config.json → mcp.servers）；pi 项目级支持
# （<repo>/.pi/mcp.json，且仅在该项目被信任时生效）；Qoder 只托管全局
# ~/.qoder/mcp.json —— 它的「项目级」读的就是 Claude Code 的
# <repo>/.mcp.json，同一文件被两端各管一次会互相踩写，故项目级归 claude 端
DASH_SCOPE_CAPABILITY = {
    "claude": ("global", "project"),
    "codex": ("global", "project"),
    "dsh": ("global",),
    "zcode": ("global", "project"),
    "pi": ("global", "project"),
    "qoder": ("global",),
    # OpenCode 全局 ~/.config/opencode/opencode.json(c)、项目 <repo>/opencode.json(c)
    # 或 <repo>/.opencode/opencode.json(c)，两端都是它自己的文件，无跨端复用问题。
    "opencode": ("global", "project"),
    # WorkBuddy 只托管全局 ~/.workbuddy/mcp.json：它的 MCP 只认用户级配置，
    # 没有工作区级 MCP 配置文件，托管项目级只会写出一份它读不到的文件。
    # 注意 skill 不同——WorkBuddy 确有工作区级 <workspace>/.workbuddy/skills，
    # 故 skill 侧项目级照常放行（见 skill_manager.project_skill_roots 的通用公式）。
    "workbuddy": ("global",),
    # TRAE 只有加密内部库，无任何可写明文配置，故全局/项目级都不托管；
    # 发现走运行时缓存（见 read_trae_servers）。
    "trae": (),
}

# ---------------- MCP 简介知识库 ----------------
# 卡片介绍的取数优先级：用户自定义 > 配置自带 description > 内置简介库
# （离线、即时）> npm registry 自动查询（npx 类 server，结果缓存一天）。
# 内置库覆盖常见 MCP server 的规范化名（server 名 / 包名尾段等）。

_NPM_QUERY_TIMEOUT_SECS = 2.5
_NPM_CACHE_FILENAME = "mcp_knowledge.json"
_NPM_CACHE_TTL_DAYS = 1
_PER_DISCOVER_NPM_LIMIT = 3  # 单次 discover 最多联网补查个数，防首次进入卡顿

_BUILTIN_MCP_DESCRIPTIONS = {
    "github": "GitHub 仓库、Issue、Pull Request 与代码审查管理",
    "github-mcp-server": "GitHub 仓库、Issue、Pull Request 与代码审查管理",
    "server-github": "GitHub 仓库、Issue、Pull Request 与代码审查管理",
    "gitlab": "GitLab 项目、Issue、Merge Request 与 CI 流水线管理",
    "git": "本地 Git 仓库操作：提交、分支、状态与日志查询",
    "playwright": "浏览器自动化：网页导航、截图、DOM 交互与断言",
    "puppeteer": "Chrome/Chromium 浏览器自动化：页面控制、截图与抓取",
    "chrome-devtools": "Chrome DevTools 协议：浏览器调试、DOM/网络/性能检查",
    "browser": "浏览器自动化与页面交互工具",
    "open-websearch": "网络搜索集成：访问搜索引擎并返回实时结果",
    "web-search": "网络搜索：查询网页并返回结果",
    "search": "统一搜索：多引擎网页搜索工具",
    "brave-search": "Brave Search API：实时网页搜索",
    "duckduckgo": "DuckDuckGo 搜索与即时答",
    "firecrawl": "网页抓取与爬取：转 Markdown、结构提取、站点地图",
    "fetch": "抓取 URL 内容并转成便于读取的 Markdown",
    "http": "HTTP 请求工具：支持 GET/POST 等并返回结构化结果",
    "context7": "最新库文档检索：为依赖注入上下文",
    "sequential-thinking": "思维链推理：分步推进复杂问题分析",
    "memory": "知识持久化记忆：跨会话保存自定义条目",
    "server-memory": "知识持久化记忆：跨会话保存自定义条目",
    "filesystem": "本地文件系统访问：读、写、移动与搜索文件",
    "server-filesystem": "本地文件系统访问：读、写、移动与搜索文件",
    "postgres": "PostgreSQL 查询：只读 SQL 执行与 schema 浏览",
    "postgresql": "PostgreSQL 查询：只读 SQL 执行与 schema 浏览",
    "sqlite": "SQLite 数据库查询与执行 SQL",
    "mysql": "MySQL 数据库查询与 SQL 执行",
    "mongodb": "MongoDB 数据查询与操作",
    "redis": "Redis 键值操作：读写与命令执行",
    "slack": "Slack 消息收发：读频道、发消息、查用户",
    "notion": "Notion 页面与数据库管理",
    "google-maps": "Google Maps 查询：地点、路线与地理编码",
    "docker": "Docker 容器与镜像管理",
    "kubernetes": "Kubernetes 集群资源管理",
    "vscode": "VS Code 控制：打开文件、执行命令与编辑器交互",
    "desktop-commander": "桌面进程与命令行工具控制",
    "time": "当前时间与日期查询",
    "everything": "本地全盘文件搜索（Everything）",
    "sentinel": "基于 WebSearch/SearXNG 的搜索接口",
}


def _npm_pkg_from(command, args):
    """从 npx 类命令解析包名：command 为 npx/npx.cmd 时取 args 中第一个非选项词。"""
    if str(command or "").strip().lower() not in ("npx", "npx.cmd"):
        return None
    for a in (args or []):
        s = str(a)
        if s.startswith("-"):
            continue
        return s
    return None


def _kb_candidates(name, command, args):
    """生成简介查询候选键集合（server 名 / 命令 / 包名及其去前后缀变体）。"""
    cands: set[str] = set()

    def add(s):
        s = str(s or "").strip().lower()
        if s:
            cands.add(s)

    add(name)
    add(command)
    pkg = _npm_pkg_from(command, args)
    add(pkg)
    if pkg:
        add(pkg.rsplit("/", 1)[-1])
    for base in {str(name or "").strip().lower(), str(command or "").strip().lower(), str(pkg or "").strip().lower()}:
        if not base:
            continue
        for pref in ("mcp-", "mcp-server-", "server-", "mcp_"):
            if base.startswith(pref):
                add(base[len(pref):])
        for suf in ("-server", "_server", "-mcp"):
            if base.endswith(suf):
                add(base[: -len(suf)])
    return cands


def _npm_knowledge_cache() -> dict:
    path = get_data_dir() / _NPM_CACHE_FILENAME
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_npm_knowledge_cache(data: dict) -> None:
    path = get_data_dir() / _NPM_CACHE_FILENAME
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def fetch_npm_description(pkg: str) -> str | None:
    """查询 npm registry 的包简介（缓存一天）；网络失败静默返回 None。"""
    cache = _npm_knowledge_cache()
    entry = cache.get(pkg)
    if isinstance(entry, dict) and entry.get("desc"):
        try:
            ts = datetime.fromisoformat(entry.get("ts", ""))
            if datetime.now() - ts < timedelta(days=_NPM_CACHE_TTL_DAYS):
                return entry["desc"]
        except (ValueError, TypeError):
            pass
    desc = None
    try:
        with urllib.request.urlopen(
            f"https://registry.npmjs.org/{pkg}", timeout=_NPM_QUERY_TIMEOUT_SECS
        ) as resp:
            meta = json.loads(resp.read(65536).decode("utf-8", "replace"))
        desc = str(meta.get("description") or "").strip() or None
    except Exception:
        desc = None
    if desc:
        cache[pkg] = {"desc": desc, "ts": datetime.now().isoformat()}
        _save_npm_knowledge_cache(cache)
    return desc


def auto_description(name, command, args, npm_budget=None) -> tuple:
    """自动获取 server 简介：内置库优先，其次 npm registry。

    返回 (text, source)，source ∈ {"builtin", "npm", ""}。
    npm_budget 为共享配额 dict（{"left": n}），控制单次 discover 联网补查数。
    """
    for cand in _kb_candidates(name, command, args):
        if cand in _BUILTIN_MCP_DESCRIPTIONS:
            return _BUILTIN_MCP_DESCRIPTIONS[cand], "builtin"
    pkg = _npm_pkg_from(command, args)
    if pkg and (npm_budget is None or npm_budget.get("left", 0) > 0):
        if isinstance(npm_budget, dict) and npm_budget.get("left", 0) > 0:
            npm_budget["left"] -= 1
        desc = fetch_npm_description(pkg)
        if desc:
            return desc, "npm"
    return "", ""

MASK = "••••••"


# ---------------- 路径解析 ----------------


def claude_mcp_path() -> Path:
    """Claude Code 用户级 MCP 配置：~/.claude.json 顶层 mcpServers。"""
    override = os.environ.get("A4AGENT_CLAUDE_MCP_PATH")
    if override:
        return Path(override)
    return Path.home() / ".claude.json"


def claude_project_mcp_path(project_root: Path) -> Path:
    """Claude Code 项目级 MCP 配置：<项目>/.mcp.json。"""
    return project_root / ".mcp.json"


def codex_mcp_path() -> Path:
    """Codex 全局配置：~/.codex/config.toml（复用 config_manager 的覆盖变量）。"""
    return config_manager.codex_settings_path()


def codex_project_mcp_path(project_root: Path) -> Path:
    """Codex 项目级配置：<项目>/.codex/config.toml。"""
    return project_root / ".codex" / "config.toml"


def dsh_mcp_profile() -> str:
    return os.environ.get("A4AGENT_DSH_MCP_PROFILE") or "web"


def dsh_mcp_patch_path(profile: str | None = None) -> Path:
    """dsh 的 MCP server 挂在 profile 层 cordis.patch.yml 的 insert 条目里。"""
    override = os.environ.get("A4AGENT_DSH_MCP_PATCH_PATH")
    if override:
        return Path(override)
    return config_manager.dsh_home() / "profiles" / (profile or dsh_mcp_profile()) / "cordis.patch.yml"


def zcode_mcp_path() -> Path:
    """zcode 用户级 MCP 配置：~/.zcode/cli/config.json 的嵌套 mcp.servers。

    复用 config_manager 的 A4AGENT_ZCODE_CLI_CONFIG_PATH 覆盖变量。
    """
    return config_manager.zcode_cli_config_path()


def zcode_project_mcp_path(project_root: Path) -> Path:
    """zcode 项目级 MCP 配置：<项目>/.zcode/config.json 的嵌套 mcp.servers。"""
    return project_root / ".zcode" / "config.json"


def pi_mcp_path() -> Path:
    """pi 用户级 MCP 配置：~/.pi/agent/mcp.json 顶层 mcpServers。

    复用 config_manager 的 A4AGENT_PI_AGENT_DIR / PI_CODING_AGENT_DIR 覆盖，
    另有 A4AGENT_PI_MCP_PATH 可单独指向别处（测试与非标准安装用）。
    """
    override = os.environ.get("A4AGENT_PI_MCP_PATH")
    if override:
        return Path(override)
    return config_manager.pi_agent_dir() / "mcp.json"


def pi_project_mcp_path(project_root: Path) -> Path:
    """pi 项目级 MCP 配置：<项目>/.pi/mcp.json（项目被信任时生效）。"""
    return project_root / ".pi" / "mcp.json"


def qoder_mcp_path() -> Path:
    """Qoder 用户级 MCP 配置：~/.qoder/mcp.json 顶层 mcpServers。

    复用 config_manager 的 A4AGENT_QODER_HOME 目录探测，另有
    A4AGENT_QODER_MCP_PATH 可单独指向别处（测试用）。
    """
    override = os.environ.get("A4AGENT_QODER_MCP_PATH")
    if override:
        return Path(override)
    return config_manager.qoder_home() / "mcp.json"


def workbuddy_mcp_path() -> Path:
    """WorkBuddy 用户级 MCP 配置：~/.workbuddy/mcp.json 顶层 mcpServers。

    另有 A4AGENT_WORKBUDDY_MCP_PATH 可单独指向别处（测试与非标准安装用）。
    """
    override = os.environ.get("A4AGENT_WORKBUDDY_MCP_PATH")
    if override:
        return Path(override)
    return Path.home() / ".workbuddy" / "mcp.json"


def trae_mcp_cache_root() -> Path:
    """TRAE MCP 运行时缓存根：<数据目录>/mcps（本机 ~/.trae-cn/mcps）。

    这不是配置文件，而是 TRAE 跑过 MCP 之后留下的缓存：每个工作区一个
    s_<项目>-<hash> 目录，其下按 agent（solo_agent / search 等）再按 server 分目录，
    只有 SERVER_METADATA.json（server 名）与 tools/*.json（工具清单）。
    连接参数（command/url/env/headers）不在明文侧，因此只能只读发现。
    另设 A4AGENT_TRAE_MCP_CACHE_PATH 便于测试与非标准安装。
    """
    override = os.environ.get("A4AGENT_TRAE_MCP_CACHE_PATH")
    if override:
        return Path(override)
    return config_manager.trae_home() / "mcps"


def read_trae_servers(cache_root: Path | None = None) -> list[dict]:
    """从 TRAE 运行时缓存只读发现 server（名称 + 工具清单），同名的合并。"""
    root = cache_root or trae_mcp_cache_root()
    try:
        if not root.is_dir():
            return []
        workspaces = sorted(root.iterdir(), key=lambda p: p.name.lower())
    except OSError as e:
        logger.warning("无法读取 TRAE MCP 缓存 %s：%s（已跳过）", root, e)
        return []

    found: dict[str, dict] = {}
    order: list[str] = []
    for workspace in workspaces:
        if not workspace.is_dir() or workspace.name.startswith("."):
            continue
        try:
            agents = sorted(workspace.iterdir(), key=lambda p: p.name.lower())
        except OSError:
            continue
        for agent in agents:
            if not agent.is_dir():
                continue
            try:
                server_dirs = sorted(agent.iterdir(), key=lambda p: p.name.lower())
            except OSError:
                continue
            for server_dir in server_dirs:
                if not server_dir.is_dir():
                    continue
                name = server_dir.name
                meta_file = server_dir / "SERVER_METADATA.json"
                if meta_file.is_file():
                    try:
                        meta = json.loads(meta_file.read_text(encoding="utf-8-sig"))
                        name = str(meta.get("server_name") or name).strip() or name
                    except (OSError, ValueError):
                        pass
                tools_dir = server_dir / "tools"
                try:
                    tools = sorted(p.stem for p in tools_dir.glob("*.json")) \
                        if tools_dir.is_dir() else []
                except OSError:
                    tools = []
                key = name.lower()
                if key not in found:
                    found[key] = {
                        "name": name,
                        "transport": "unknown",
                        "command": None,
                        "args": [],
                        "env": {},
                        "url": None,
                        "headers": {},
                        "cwd": None,
                        "description": "",
                        "tool": "trae",
                        "scope": "global",
                        "project": None,
                        "path": str(server_dir),
                        "read_only": True,
                        "extra": {
                            "source": "runtime_cache",
                            "workspaces": [workspace.name],
                            "tools": tools,
                        },
                    }
                    order.append(key)
                    continue
                entry = found[key]
                entry["extra"]["tools"] = sorted(set(entry["extra"]["tools"]) | set(tools))
                if workspace.name not in entry["extra"]["workspaces"]:
                    entry["extra"]["workspaces"].append(workspace.name)
    return [found[k] for k in order]


def opencode_config_dir() -> Path:
    """OpenCode 用户级配置目录 ~/.config/opencode（与 skill 根同处）。"""
    override = os.environ.get("A4AGENT_OPENCODE_CONFIG_DIR")
    if override:
        return Path(override)
    return Path.home() / ".config" / "opencode"


def opencode_mcp_path() -> Path:
    """OpenCode 全局配置：~/.config/opencode/opencode.json(c) 的 mcp.servers。

    OpenCode 同时认 .json 与 .jsonc（后者可带注释与尾逗号），因此写入前先探测
    哪个文件真实存在：已存在的 jsonc 绝不降级写成 json，否则会把用户手写的
    注释一起格式化掉。两个都不存在时按官方首选新建 .jsonc。
    """
    base = opencode_config_dir()
    jsonc = base / "opencode.jsonc"
    if jsonc.is_file():
        return jsonc
    plain = base / "opencode.json"
    if plain.is_file():
        return plain
    return jsonc


def opencode_project_mcp_path(project_root: Path) -> Path:
    """OpenCode 项目级配置路径。

    官方合并规则是「从当前目录逐级向上，先合并直接文件，再合并 .opencode 里的，
    **.opencode 覆盖同名键**」。因此当四个候选同时存在时，真正生效的是
    .opencode 那一份——按低优先级顺序探测会把配置写进被覆盖的文件，
    写完 OpenCode 根本不读，等于静默失效。

    故按生效优先级从高到低探测；都不存在时新建在 .opencode/opencode.jsonc
    （与项目级 skill 的 .opencode 约定同处，也避免日后用户加的根级文件把它盖掉）。
    """
    candidates = [
        project_root / ".opencode" / "opencode.jsonc",
        project_root / ".opencode" / "opencode.json",
        project_root / "opencode.jsonc",
        project_root / "opencode.json",
    ]
    for path in candidates:
        if path.is_file():
            return path
    return candidates[0]


def mcp_config_file(scope: str, tool: str, project: str | None, project_root: str | Path | None = None) -> Path:
    """(scope, tool, project) → 配置文件路径；未知组合抛 ValueError。

    project_root：已解析好的项目根目录。discover 批量场景必须传入，
    否则每次调用都会重扫 project_dirs()（69 项目 × 5 端的平方级开销）。
    """
    if tool in READ_ONLY_TOOLS:
        # TRAE 没有可写的明文 MCP 配置：任何试图拿"配置文件路径"去读写的调用
        # 都必须在这里失败，避免误写一份 TRAE 读不到的文件
        raise ValueError(TRAE_MCP_READ_ONLY_NOTE)
    if scope == "global":
        if tool == "claude":
            return claude_mcp_path()
        if tool == "codex":
            return codex_mcp_path()
        if tool == "dsh":
            return dsh_mcp_patch_path()
        if tool == "zcode":
            return zcode_mcp_path()
        if tool == "pi":
            return pi_mcp_path()
        if tool == "qoder":
            return qoder_mcp_path()
        if tool == "opencode":
            return opencode_mcp_path()
        if tool == "workbuddy":
            return workbuddy_mcp_path()
    if scope == "project":
        if not project:
            raise ValueError("项目级位置缺少项目名")
        root = Path(project_root) if project_root is not None else None
        if root is None:
            for proj in project_dirs():
                if proj["project"] == project:
                    root = proj["root"]
                    break
        if root is None:
            raise ValueError(f"未找到项目：{project}")
        if tool == "claude":
            return claude_project_mcp_path(root)
        if tool == "codex":
            return codex_project_mcp_path(root)
        if tool == "zcode":
            return zcode_project_mcp_path(root)
        if tool == "pi":
            return pi_project_mcp_path(root)
        if tool == "opencode":
            return opencode_project_mcp_path(root)
        raise ValueError(f"{TOOL_LABELS[tool]} 端不支持项目级 MCP 配置")
    raise ValueError(f"未知 scope：{scope}")


def sanitize_name(name: str) -> str:
    """dsh 条目 id / 文件名安全化：仅保留 [A-Za-z0-9_-]，空则兜底。"""
    s = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in name)
    return s.strip("-") or "mcp-server"


# ---------------- 归一化 / 渲染 ----------------

# 每条归一 server：{name, transport, command, args, env, url, headers, cwd,
#                   tool, scope, project, path, extra}


def normalize_claude(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    typ = str(raw.get("type") or "stdio").lower()
    if typ not in ("stdio", "sse", "http"):
        typ = "stdio"
    server = {
        "name": name,
        "transport": typ,
        "command": raw.get("command"),
        "args": list(raw.get("args") or []),
        "env": dict(raw.get("env") or {}),
        "url": raw.get("url"),
        "headers": dict(raw.get("headers") or {}) if isinstance(raw.get("headers"), dict) else {},
        "cwd": None,
        "description": str(raw.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {},
    }
    return server


def normalize_codex(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    extra_keys = ("command", "args", "env")
    server = {
        "name": name,
        "transport": "stdio",
        "command": raw.get("command"),
        "args": list(raw.get("args") or []),
        "env": dict(raw.get("env") or {}),
        "url": None,
        "headers": {},
        "cwd": None,
        "description": str(raw.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {k: v for k, v in raw.items() if k not in extra_keys},
    }
    return server


def normalize_dsh(entry: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    config = entry.get("config") or {}
    if not isinstance(config, dict):
        config = {}
    transport = str(config.get("transport") or "stdio").lower()
    if transport == "streamable-http":
        transport = "http"
    elif transport != "stdio":
        transport = "stdio"
    # 名称：dsh 条目 id 惯例为 mcp-<name>，优先以去掉前缀的 id 命名；
    # serverName 可能是泛化别名（如 id=mcp-open-websearch、serverName=web），
    # 直接用它会在管理界面认不出 server。id 缺失时回退 serverName。
    sid = str(entry.get("id") or "").strip()
    if sid.startswith("mcp-"):
        name = sid[len("mcp-"):]
    elif sid:
        name = sid
    else:
        name = str(config.get("serverName") or "").strip()
    name = name or sanitize_name(sid) or "mcp-server"
    server = {
        "name": name,
        "transport": transport,
        "command": config.get("command"),
        "args": list(config.get("args") or []),
        "env": dict(config.get("env") or {}),
        "url": config.get("url"),
        "headers": dict(config.get("headers") or {}) if isinstance(config.get("headers"), dict) else {},
        "cwd": config.get("cwd"),
        "description": str(config.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {},
    }
    return server


def _portable_command(command):
    """Windows 上把裸 npx/npm 归一带 .cmd，规避 spawn 失败；其它原样。"""
    if os.name != "nt" or not command:
        return command
    lowered = str(command).strip().lower()
    if lowered in ("npx", "npm"):
        return lowered + ".cmd"
    return command


def render_claude(server: dict) -> dict:
    out: dict = {}
    if server["transport"] == "stdio":
        out["type"] = "stdio"
        if server.get("command"):
            out["command"] = _portable_command(server["command"])
        if server.get("args"):
            out["args"] = list(server["args"])
        if server.get("env"):
            out["env"] = dict(server["env"])
    else:  # sse / http
        out["type"] = server["transport"]
        if server.get("url"):
            out["url"] = server["url"]
        if server.get("headers"):
            out["headers"] = dict(server["headers"])
    if server.get("description"):
        out["description"] = server["description"]
    return out


def render_codex(server: dict) -> dict:
    out: dict = {}
    if server.get("command"):
        out["command"] = _portable_command(server["command"])
    if server.get("args"):
        out["args"] = list(server["args"])
    if server.get("env"):
        out["env"] = dict(server["env"])
    if server.get("description"):
        out["description"] = server["description"]
    for k, v in (server.get("extra") or {}).items():
        out[k] = v
    return out


def render_dsh(server: dict) -> dict:
    config: dict = {"serverName": server["name"]}
    if server["transport"] == "http":
        config["transport"] = "streamable-http"
        if server.get("url"):
            config["url"] = server["url"]
        if server.get("headers"):
            config["headers"] = dict(server["headers"])
    else:
        config["transport"] = "stdio"
        if server.get("command"):
            config["command"] = _portable_command(server["command"])
        if server.get("args"):
            config["args"] = list(server["args"])
        if server.get("env"):
            config["env"] = dict(server["env"])
        if server.get("cwd"):
            config["cwd"] = server["cwd"]
    if server.get("description"):
        config["description"] = server["description"]
    return {
        "id": f"{DSH_MCP_ENTRY_PREFIX}{sanitize_name(server['name'])}",
        "name": DSH_MCP_CLIENT_PLUGIN,
        "config": config,
    }


def normalize_zcode(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    """zcode mcp.servers 条目归一。

    zcode 的 type 可省略：有 command 推断 stdio、有 url 推断 http/sse；
    配置 schema 严格（未知键会让 server 被丢弃），额外键只保留
    enabled / timeoutMs（写回时白名单回填，不污染目标配置）。
    description 仅读取用于展示，写回时不输出（zcode 不认该键）。
    """
    typ = str(raw.get("type") or "").lower()
    if typ not in ("stdio", "sse", "http"):
        typ = "http" if raw.get("url") else "stdio"
    server = {
        "name": name,
        "transport": typ,
        "command": raw.get("command"),
        "args": list(raw.get("args") or []),
        "env": dict(raw.get("env") or {}),
        "url": raw.get("url"),
        "headers": dict(raw.get("headers") or {}) if isinstance(raw.get("headers"), dict) else {},
        "cwd": raw.get("cwd"),
        "description": str(raw.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {
            k: v for k, v in raw.items()
            if k in ("enabled", "timeoutMs") and v is not None
        },
    }
    return server


def render_zcode(server: dict) -> dict:
    """输出 zcode 规范字段（严格 schema：只写合法键，enabled/timeoutMs 回填）。"""
    out: dict = {}
    if server["transport"] == "stdio":
        out["type"] = "stdio"
        if server.get("command"):
            out["command"] = _portable_command(server["command"])
        if server.get("args"):
            out["args"] = list(server["args"])
        if server.get("cwd"):
            out["cwd"] = server["cwd"]
        if server.get("env"):
            out["env"] = dict(server["env"])
    else:  # sse / http
        out["type"] = server["transport"]
        if server.get("url"):
            out["url"] = server["url"]
        if server.get("headers"):
            out["headers"] = dict(server["headers"])
    for k, v in (server.get("extra") or {}).items():
        out[k] = v
    return out


# pi 的 mcp.json 与 claude 同构（顶层 mcpServers），额外有 pi 自有的键：
# 这些键决定工具如何暴露给模型，任何一次「装/删/迁移」都会整表重写，
# 因此必须无损读回并原样写回，否则会把用户调好的 exposure 配置抹平。
PI_SERVER_OWNED_KEYS = (
    "type",
    "command",
    "args",
    "env",
    "url",
    "headers",
    "cwd",
    "description",
)


def normalize_pi(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    """pi mcpServers 条目归一：streamable-http 记为 http，其余非规范键进 extra 原样保留。"""
    typ = str(raw.get("type") or "").lower()
    if typ == "streamable-http":
        typ = "http"
    if typ not in ("stdio", "sse", "http"):
        typ = "http" if raw.get("url") else "stdio"
    server = {
        "name": name,
        "transport": typ,
        "command": raw.get("command"),
        "args": list(raw.get("args") or []),
        "env": dict(raw.get("env") or {}),
        "url": raw.get("url"),
        "headers": dict(raw.get("headers") or {}) if isinstance(raw.get("headers"), dict) else {},
        "cwd": raw.get("cwd"),
        "description": str(raw.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {k: v for k, v in raw.items() if k not in PI_SERVER_OWNED_KEYS},
    }
    return server


def render_pi(server: dict) -> dict:
    """输出 pi 的 server 条目：stdio 写 command/args/env/cwd，HTTP 写 url/headers；
    传输靠 command / url 的存在与否被 pi 推断，不写 type（pi 对 streamable HTTP
    认 url 即可）。项目级文件不允许 auth（pi 会拒绝该条目），写项目时剔除。"""
    out: dict = dict(server.get("extra") or {})
    if server["transport"] == "stdio":
        if server.get("command"):
            out["command"] = _portable_command(server["command"])
        if server.get("args"):
            out["args"] = list(server["args"])
        if server.get("env"):
            out["env"] = dict(server["env"])
        if server.get("cwd"):
            out["cwd"] = server["cwd"]
    else:  # http（sse 已被能力矩阵挡在门外）
        if server.get("url"):
            out["url"] = server["url"]
        if server.get("headers"):
            out["headers"] = dict(server["headers"])
    if server.get("description"):
        out["description"] = server["description"]
    if server.get("scope") == "project" and "auth" in out:
        out.pop("auth", None)
        logger.warning("pi 项目级配置不支持 auth，写入「%s」时已剔除该键", server.get("name"))
    return out


def check_pi_server_name(name: str) -> None:
    """pi 只认字母/数字/_/- 的 server 名，其它字符（如中文、点号）会被 pi 判废。"""
    if not set(str(name)) <= PI_SERVER_NAME_CHARS:
        raise ValueError(
            f"pi 端 server 名只允许字母、数字、下划线与连字符，「{name}」无法写入；"
            "请先在源端改名，或在 pi 端手工安装"
        )


# Qoder 的 mcp.json 与 Claude Code 同构（顶层 mcpServers），自有键是
# disabled / timeout / authType / legacySseFallback / environment：
# disabled 是用户在 Qoder 界面里关掉某个 server 的开关，重写整表时必须
# 无损读回并原样写回，否则一迁移就把用户的停用状态清掉了。
QODER_SERVER_OWNED_KEYS = (
    "type",
    "command",
    "args",
    "env",
    "url",
    "headers",
    "cwd",
    "description",
)


def normalize_qoder(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    """Qoder mcpServers 条目归一：streamable-http 记为 http，非规范键进 extra 原样保留。"""
    typ = str(raw.get("type") or "").lower().replace("streamablehttp", "streamable-http")
    if typ == "streamable-http":
        typ = "http"
    if typ not in ("stdio", "sse", "http"):
        typ = "http" if raw.get("url") else "stdio"
    server = {
        "name": name,
        "transport": typ,
        "command": raw.get("command"),
        "args": list(raw.get("args") or []),
        "env": dict(raw.get("env") or {}),
        "url": raw.get("url"),
        "headers": dict(raw.get("headers") or {}) if isinstance(raw.get("headers"), dict) else {},
        "cwd": raw.get("cwd"),
        "description": str(raw.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {k: v for k, v in raw.items() if k not in QODER_SERVER_OWNED_KEYS},
    }
    return server


def render_qoder(server: dict) -> dict:
    """输出 Qoder 的 server 条目：写规范 type（stdio/sse/http）+ 对应字段，
    并保留 normalize_qoder 收进 extra 的 Qoder 自有键。"""
    out: dict = dict(server.get("extra") or {})
    out["type"] = server["transport"]
    if server["transport"] == "stdio":
        if server.get("command"):
            out["command"] = _portable_command(server["command"])
        if server.get("args"):
            out["args"] = list(server["args"])
        if server.get("env"):
            out["env"] = dict(server["env"])
        if server.get("cwd"):
            out["cwd"] = server["cwd"]
    else:  # sse / http
        if server.get("url"):
            out["url"] = server["url"]
        if server.get("headers"):
            out["headers"] = dict(server["headers"])
    if server.get("description"):
        out["description"] = server["description"]
    return out


# WorkBuddy 的 mcp.json 与 Claude Code 同构（顶层 mcpServers），但有两个差异：
# 1) http 传输的 type 写作驼峰 "streamableHttp"（不是 http，也不是 streamable-http），
#    写回时必须还原成这个拼写，否则 WorkBuddy 认不出该条目；
# 2) timeout 是每条目独立生效的自有键（stdio 冷启动慢的 server 常见 330000），
#    重写整表时必须无损读回原样写回——丢掉它会让慢启动的 server 直接超时失败。
WORKBUDDY_SERVER_OWNED_KEYS = (
    "type",
    "command",
    "args",
    "env",
    "url",
    "headers",
    "cwd",
    "description",
)
# 归一 transport → WorkBuddy 配置文件里的 type 字面量
WORKBUDDY_TYPE_LITERAL = {"stdio": "stdio", "sse": "sse", "http": "streamableHttp"}


def normalize_workbuddy(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    """WorkBuddy mcpServers 条目归一：streamableHttp/streamable-http 记为 http，非规范键进 extra。"""
    typ = str(raw.get("type") or "").lower().replace("streamablehttp", "streamable-http")
    if typ == "streamable-http":
        typ = "http"
    if typ not in ("stdio", "sse", "http"):
        typ = "http" if raw.get("url") else "stdio"
    server = {
        "name": name,
        "transport": typ,
        "command": raw.get("command"),
        "args": list(raw.get("args") or []),
        "env": dict(raw.get("env") or {}),
        "url": raw.get("url"),
        "headers": dict(raw.get("headers") or {}) if isinstance(raw.get("headers"), dict) else {},
        "cwd": raw.get("cwd"),
        "description": str(raw.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {k: v for k, v in raw.items() if k not in WORKBUDDY_SERVER_OWNED_KEYS},
    }
    return server


def render_workbuddy(server: dict) -> dict:
    """输出 WorkBuddy 的 server 条目：type 写回该端认的拼写（streamableHttp / sse / stdio）。"""
    out: dict = dict(server.get("extra") or {})
    out["type"] = WORKBUDDY_TYPE_LITERAL.get(server["transport"], "stdio")
    if server["transport"] == "stdio":
        if server.get("command"):
            out["command"] = _portable_command(server["command"])
        if server.get("args"):
            out["args"] = list(server["args"])
        if server.get("env"):
            out["env"] = dict(server["env"])
        if server.get("cwd"):
            out["cwd"] = server["cwd"]
    else:  # sse / http
        if server.get("url"):
            out["url"] = server["url"]
        if server.get("headers"):
            out["headers"] = dict(server["headers"])
    if server.get("description"):
        out["description"] = server["description"]
    return out


def read_workbuddy_servers(path: Path, tool: str = "workbuddy", scope: str = "global", project: str | None = None) -> list[dict]:
    """读取 ~/.workbuddy/mcp.json 顶层 mcpServers（归一走 normalize_workbuddy 以保留 timeout 等自有键）。"""
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    mcp = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(mcp, dict):
        return []
    servers = []
    for name, raw in mcp.items():
        if not isinstance(raw, dict):
            continue
        try:
            servers.append(normalize_workbuddy(str(name), raw, path, tool, scope, project))
        except Exception:
            continue
    return servers


def _write_workbuddy(path: Path, servers: list[dict]) -> None:
    """重写 WorkBuddy 的 mcp.json：只换 mcpServers，其余顶层键原样保留。

    与 Qoder 同款的中止原则：WorkBuddy 自身也在写这个文件，读取失败必须中止，
    不能按空配置重建——那会把用户已挂载的 server 全清掉。
    """
    data: dict = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError) as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
    data["mcpServers"] = {s["name"]: render_workbuddy(s) for s in servers}
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def loads_jsonc(text: str):
    """解析 JSON/JSONC，返回对象；失败返回 None（不抛异常）。

    降级顺序：标准 JSON → 去行/块注释 → 去尾逗号。字符串内的 // 与 /* 会被误伤，
    故逐字符扫描并跟踪引号状态，而不是正则全文替换——配置文件里出现
    "https://…" 这类值是常态，正则做法会把它改坏。
    """
    if text is None:
        return None
    try:
        return json.loads(text)
    except ValueError:
        pass
    try:
        stripped = _strip_jsonc(text)
        try:
            return json.loads(stripped)
        except ValueError:
            return json.loads(_drop_trailing_commas(stripped))
    except ValueError:
        return None


def _strip_jsonc(text: str) -> str:
    """去掉注释，保留字符串字面量原样。"""
    out: list[str] = []
    i, n = 0, len(text)
    in_str = False
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _drop_trailing_commas(text: str) -> str:
    """去掉对象/数组里末尾多余逗号（同样跳过字符串字面量）。"""
    out: list[str] = []
    i, n = 0, len(text)
    in_str = False
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
            continue
        if ch == ",":
            j = i + 1
            while j < n and text[j] in " \t\r\n":
                j += 1
            if j < n and text[j] in "}]":
                i += 1  # 丢弃这个逗号
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def normalize_opencode(name: str, raw: dict, path: Path, tool: str, scope: str, project: str | None) -> dict:
    """OpenCode 的 server 条目 → 归一 schema。

    两处形状差异必须在这里抹平，否则迁移中枢会错位：
    - **命令是一个数组**：官方把可执行与参数合并成 `command: ["npx","-y","pkg"]`，
      归一 schema 是 command + args，故按首个元素拆开；
    - **环境变量键叫 environment**（不是 env）。

    传输只有两种：type=local → stdio，type=remote → http。另有 codemode/timeout/
    protocol/oauth/disabled 等自有键，收进 extra 原样保留，读写一个不动。
    """
    typ = str(raw.get("type") or "local").lower()
    transport = "http" if typ == "remote" else "stdio"
    raw_command = raw.get("command")
    command: str | None = None
    args: list[str] = []
    if isinstance(raw_command, list) and raw_command:
        command = str(raw_command[0])
        args = [str(a) for a in raw_command[1:]]
    elif isinstance(raw_command, str) and raw_command:
        command = raw_command
    server = {
        "name": name,
        "transport": transport,
        "command": command,
        "args": args,
        "env": dict(raw.get("environment") or {}) if isinstance(raw.get("environment"), dict) else {},
        "url": raw.get("url"),
        "headers": dict(raw.get("headers") or {}) if isinstance(raw.get("headers"), dict) else {},
        "cwd": raw.get("cwd"),
        # OpenCode 的 schema 是严格的，写入未知键会被丢弃，因此 description
        # 不能作为字段写回去——它只作为本地卡片介绍，不进配置文件。
        "description": "",
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {k: v for k, v in raw.items()
                  if k not in OPENCODE_SERVER_OWNED_KEYS},
    }
    return server


def render_opencode(server: dict) -> dict:
    """归一 server → OpenCode 条目：command 合并成数组、environment 换名。

    先铺 extra 再写规范字段：extra 里若残留同名字段（理论上不会，
    OWNED_KEYS 已排除）由规范值覆盖，保证写出去的一定是官方 schema 认的形状。
    """
    out: dict = dict(server.get("extra") or {})
    if server["transport"] == "http":
        out["type"] = "remote"
        if server.get("url"):
            out["url"] = server["url"]
        if server.get("headers"):
            out["headers"] = dict(server["headers"])
    else:
        out["type"] = "local"
        parts: list[str] = []
        if server.get("command"):
            # 原样写出，不套 _portable_command 的 .cmd 归一：OpenCode 侧是
            # OpenCode 自己 spawn 这个进程，不是 a4agent；写 npx.cmd 反而
            # 与用户在 OpenCode 界面里配置的写法不一致，也会让配置在非
            # Windows 环境上失效。
            parts.append(str(server["command"]))
        parts.extend(str(a) for a in (server.get("args") or []))
        if parts:
            out["command"] = parts
        if server.get("env"):
            out["environment"] = dict(server["env"])
        if server.get("cwd"):
            out["cwd"] = server["cwd"]
    return out


# ---------------- 读取 ----------------


def read_claude_servers(path: Path, tool: str = "claude", scope: str = "global", project: str | None = None) -> list[dict]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    mcp = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(mcp, dict):
        return []
    servers = []
    for name, raw in mcp.items():
        if not isinstance(raw, dict):
            continue
        try:
            servers.append(normalize_claude(str(name), raw, path, tool, scope, project))
        except Exception:
            continue
    return servers


def read_codex_servers(path: Path, tool: str = "codex", scope: str = "global", project: str | None = None) -> list[dict]:
    if not path.exists():
        return []
    try:
        raw = path.read_bytes()
        if raw.startswith(b"\xef\xbb\xbf"):
            raw = raw[3:]
        data = tomllib.loads(raw.decode("utf-8"))
    except (OSError, ValueError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    mcp = data.get("mcp_servers") if isinstance(data, dict) else None
    if not isinstance(mcp, dict):
        return []
    servers = []
    for name, raw_dict in mcp.items():
        if not isinstance(raw_dict, dict):
            continue
        try:
            servers.append(normalize_codex(str(name), raw_dict, path, tool, scope, project))
        except Exception:
            continue
    return servers


def _read_patch_entries(path: Path) -> list:
    """读取 cordis.patch.yml 顶层列表；空/损坏返回 []。"""
    if not path.exists():
        return []
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    return data if isinstance(data, list) else []


def read_dsh_servers(path: Path, tool: str = "dsh", scope: str = "global", project: str | None = None, profile: str | None = None) -> list[dict]:
    """cordis.patch.yml 中所有 name 为 dsh-mcp-client 的 insert 条目。"""
    # 仅项目级不被支持时使用给定路径，取值一致性由调用方保证
    servers = []
    entries = _read_patch_entries(path)
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        insert = entry.get("insert")
        if not isinstance(insert, list):
            continue
        for item in insert:
            if not isinstance(item, dict) or item.get("name") != DSH_MCP_CLIENT_PLUGIN:
                continue
            try:
                servers.append(normalize_dsh(item, path, tool, scope, project))
            except Exception:
                continue
    return servers


def read_zcode_servers(path: Path, tool: str = "zcode", scope: str = "global", project: str | None = None) -> list[dict]:
    """读取 zcode 配置文件嵌套 mcp.servers 下的 server 列表。"""
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    if not isinstance(data, dict):
        return []
    mcp = data.get("mcp")
    servers_map = mcp.get("servers") if isinstance(mcp, dict) else None
    if not isinstance(servers_map, dict):
        return []
    servers = []
    for name, raw in servers_map.items():
        if not isinstance(raw, dict):
            continue
        try:
            servers.append(normalize_zcode(str(name), raw, path, tool, scope, project))
        except Exception:
            continue
    return servers


def read_pi_servers(path: Path, tool: str = "pi", scope: str = "global", project: str | None = None) -> list[dict]:
    """读取 pi mcp.json 顶层 mcpServers（结构与 claude 一致，归一走 normalize_pi 以保留 pi 自有键）。"""
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    mcp = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(mcp, dict):
        return []
    servers = []
    for name, raw in mcp.items():
        if not isinstance(raw, dict):
            continue
        try:
            servers.append(normalize_pi(str(name), raw, path, tool, scope, project))
        except Exception:
            continue
    return servers


def read_qoder_servers(path: Path, tool: str = "qoder", scope: str = "global", project: str | None = None) -> list[dict]:
    """读取 ~/.qoder/mcp.json 顶层 mcpServers（与 claude 同构，归一走 normalize_qoder 以保留 disabled 等自有键）。"""
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    mcp = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(mcp, dict):
        return []
    servers = []
    for name, raw in mcp.items():
        if not isinstance(raw, dict):
            continue
        try:
            servers.append(normalize_qoder(str(name), raw, path, tool, scope, project))
        except Exception:
            continue
    return servers


def read_opencode_servers(path: Path, tool: str = "opencode", scope: str = "global", project: str | None = None) -> list[dict]:
    """读取 opencode.json(c) 的 mcp.servers。

    JSONC 容错：官方允许注释与尾逗号，普通 json.loads 会直接失败。这里逐级降级
    ——先试标准 JSON，再剥离行注释与块注释、去掉尾逗号后重试；仍失败则如实记日志
    返回空列表，**绝不猜内容**（猜错等于静默改写用户的配置）。写入侧同样只产出
    标准 JSON，因此新建/重写的文件始终是合法 JSONC。
    """
    if not path.exists():
        return []
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as e:
        logger.warning("读取 %s 失败：%s", path, e)
        return []
    data = loads_jsonc(text)
    if data is None:
        logger.warning("解析 %s 失败：不是合法的 JSON/JSONC，已按「无可用 server」处理", path)
        return []
    if not isinstance(data, dict):
        return []
    mcp = data.get("mcp")
    servers_map = mcp.get("servers") if isinstance(mcp, dict) else None
    if not isinstance(servers_map, dict):
        return []
    servers = []
    for name, raw in servers_map.items():
        if not isinstance(raw, dict):
            continue
        try:
            servers.append(normalize_opencode(str(name), raw, path, tool, scope, project))
        except Exception:
            continue
    return servers


def read_servers(scope: str, tool: str, project: str | None = None, project_root: str | Path | None = None) -> list[dict]:
    """从指定位置读取归一 server 列表（文件不存在返回空）。"""
    if tool == "trae":
        # 只读端没有项目级配置；全局走运行时缓存
        return read_trae_servers() if scope == "global" else []
    path = mcp_config_file(scope, tool, project, project_root=project_root)
    if tool == "claude":
        return read_claude_servers(path, tool, scope, project)
    if tool == "codex":
        return read_codex_servers(path, tool, scope, project)
    if tool == "zcode":
        return read_zcode_servers(path, tool, scope, project)
    if tool == "pi":
        return read_pi_servers(path, tool, scope, project)
    if tool == "qoder":
        return read_qoder_servers(path, tool, scope, project)
    if tool == "opencode":
        return read_opencode_servers(path, tool, scope, project)
    if tool == "workbuddy":
        return read_workbuddy_servers(path, tool, scope, project)
    return read_dsh_servers(path, tool, scope, project)


# ---------------- 写入 ----------------


def _backup_config(path: Path) -> Path | None:
    """修改前备份配置文件，滚动保留最近 N 份；文件不存在返回 None。"""
    if not path.exists():
        return None
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    dest = config_manager.backup_dir() / f"mcp.{path.name}.{ts}.bak"
    n = 1
    while dest.exists():  # 秒级时间戳同秒互写会静默覆盖，加后缀去重
        dest = config_manager.backup_dir() / f"mcp.{path.name}.{ts}_{n}.bak"
        n += 1
    shutil.copy2(path, dest)
    backups = sorted(config_manager.backup_dir().glob(f"mcp.{path.name}.*.bak"))
    for old in backups[:-BACKUP_KEEP]:
        try:
            old.unlink()
        except OSError:
            pass
    return dest


def _atomic_write(path: Path, content: str) -> None:
    import tempfile

    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".mcp.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass
        raise


def _write_claude(path: Path, servers: list[dict]) -> None:
    data: dict = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError) as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
    # data 只增不删：除 mcpServers 外其它顶层键原样保留
    data["mcpServers"] = {s["name"]: render_claude(s) for s in servers}
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def _write_codex(path: Path, servers: list[dict]) -> None:
    data: dict = {}
    if path.exists():
        try:
            raw = path.read_bytes()
            if raw.startswith(b"\xef\xbb\xbf"):
                raw = raw[3:]
            loaded = tomllib.loads(raw.decode("utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError) as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
    data["mcp_servers"] = {s["name"]: render_codex(s) for s in servers}
    _atomic_write(path, tomli_w.dumps(data))


def _write_dsh(path: Path, servers: list[dict]) -> None:
    """重写 cordis.patch.yml：保留非 dsh-mcp-client 条目，管理条目按 id 重建。"""
    entries = _read_patch_entries(path)
    kept: list = []
    for entry in entries:
        if not isinstance(entry, dict):
            kept.append(entry)
            continue
        insert = entry.get("insert")
        if not isinstance(insert, list):
            kept.append(entry)
            continue
        if any(isinstance(i, dict) and i.get("name") == DSH_MCP_CLIENT_PLUGIN for i in insert):
            continue  # 丢掉旧的管理条目，下方按当前服务器列表重建
        kept.append(entry)
    managed = [render_dsh(s) for s in servers]
    if managed:
        kept.append({"insert": managed})
    _atomic_write(
        path,
        yaml.safe_dump(kept, allow_unicode=True, sort_keys=False, default_flow_style=False),
    )


def _write_zcode(path: Path, servers: list[dict]) -> None:
    """仅改 mcp.servers，其它顶层键（hooks / provider / model 等）原样保留。"""
    data: dict = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError) as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
    mcp = dict(data.get("mcp") or {})
    mcp["servers"] = {s["name"]: render_zcode(s) for s in servers}
    data["mcp"] = mcp
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def _write_pi(path: Path, servers: list[dict]) -> None:
    """重写 pi 的 mcp.json：只换 mcpServers，autoEnableCodemode 等顶层键原样保留。"""
    data: dict = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError) as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
    data["mcpServers"] = {s["name"]: render_pi(s) for s in servers}
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def _write_qoder(path: Path, servers: list[dict]) -> None:
    """重写 Qoder 的 mcp.json：只换 mcpServers，其余顶层键原样保留。

    Qoder 自身也在写这个文件（界面里的连接器开关会改 disabled），因此读取
    失败时必须中止，不能按空配置重建——那会把用户已启用的 server 全清掉。
    """
    data: dict = {}
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError) as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
    data["mcpServers"] = {s["name"]: render_qoder(s) for s in servers}
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def _write_opencode(path: Path, servers: list[dict]) -> None:
    """重写 opencode.json(c) 的 mcp.servers：只换该子树，其余顶层键原样保留。

    与 Qoder 同款的中止原则：读取失败必须中止，不能按空配置重建——OpenCode 的
    配置里还有 model / agents / permissions 等用户资产，重建等于清空。

    关于注释：写入一律产出标准 JSON（合法 JSONC），因此不会写出语法错误，但用户
    手写的注释会在这一个文件上丢失。取舍理由——a4agent 的写入都是「整子树替换」，
    要保留注释就得实现带注释感知的编辑器（改一个 JSONC 文件而不能动其它字符），
    风险远大于收益。真要保注释的用户，可改用 OpenCode 自己的配置界面，或由
    a4agent 后续接入运行时 API（PUT /api/experimental/mcp/{server}）走官方的
    连接态变更，完全不碰文件。
    """
    data: dict = {}
    if path.exists():
        try:
            text = path.read_text(encoding="utf-8-sig")
        except OSError as e:
            raise ValueError(f"读取 {path} 失败，已中止写入：{e}")
        loaded = loads_jsonc(text)
        if loaded is None:
            raise ValueError(
                f"{path} 不是合法的 JSON/JSONC，已中止写入（避免破坏你的配置）"
            )
        if isinstance(loaded, dict):
            data = loaded
    mcp = data.get("mcp")
    if not isinstance(mcp, dict):
        mcp = {}
    mcp["servers"] = {s["name"]: render_opencode(s) for s in servers}
    data["mcp"] = mcp
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))


def write_servers(scope: str, tool: str, project: str | None, servers: list[dict]) -> Path:
    """把归一 server 列表写回指定位置（先备份），返回配置文件路径。"""
    if tool in READ_ONLY_TOOLS:
        raise ValueError(TRAE_MCP_READ_ONLY_NOTE)
    path = mcp_config_file(scope, tool, project)
    _backup_config(path)
    if tool == "claude":
        _write_claude(path, servers)
    elif tool == "codex":
        _write_codex(path, servers)
    elif tool == "zcode":
        _write_zcode(path, servers)
    elif tool == "pi":
        _write_pi(path, servers)
    elif tool == "qoder":
        _write_qoder(path, servers)
    elif tool == "opencode":
        _write_opencode(path, servers)
    elif tool == "workbuddy":
        _write_workbuddy(path, servers)
    elif tool == "dsh":
        _write_dsh(path, servers)
    else:
        # 未知端过去会静默落到 _write_dsh，把配置写进 dsh 的 patch 文件；
        # 加新端时若忘了接 adapter，必须在这里明确失败。
        raise ValueError(f"未知的 MCP 配置端：{tool}")
    return path


# ---------------- 发现 / 聚合 ----------------


def _mcp_descriptions_file() -> Path:
    """用户自定义 MCP 描述存储（按 server 名，跨端共享）。"""
    return get_data_dir() / "mcp_descriptions.json"


def load_mcp_descriptions() -> dict:
    """读取用户自定义描述表 {server_name: description}；无/损坏返回空。"""
    path = _mcp_descriptions_file()
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_mcp_description(name: str, description: str) -> dict:
    """保存（或清空）单个 server 的自定义描述，返回最新描述表。"""
    invalidate_discover_cache()
    data = load_mcp_descriptions()
    text = (description or "").strip()
    if text:
        data[name] = text
    else:
        data.pop(name, None)
    path = _mcp_descriptions_file()
    _atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2))
    return data


def _aggregate(entries: list[dict], mask: bool = False, descriptions: dict | None = None) -> list[dict]:
    """按 name 聚合并标注端数/重复，与 skill 视图保持一致。

    mask=True 时 copies 中的 env/headers 值一律脱敏（仅回键名），
    用于 discover 响应——明文只在迁移内部从源文件直读，不经 API。

    descriptions：用户自定义描述表；group.description 按优先级取
    「自定义 > 配置自带 > 内置简介库 > npm 注册表」，description_source
    标识来源（custom/config/builtin/npm/empty），custom_description 供前端
    编辑回填，config_description 保留配置文件自带的描述。
    """
    custom = descriptions if isinstance(descriptions, dict) else {}
    npm_budget = {"left": _PER_DISCOVER_NPM_LIMIT}
    groups: dict[str, list[dict]] = {}
    order: list[str] = []
    for entry in entries:
        name = entry["name"]
        if name not in groups:
            groups[name] = []
            order.append(name)
        groups[name].append(entry)
    result = []
    for name in sorted(order, key=str.lower):
        copies = groups[name]
        ends = sorted({c["tool"] for c in copies}, key=TOOLS.index)
        first = copies[0]
        config_desc = str(first.get("description") or "")
        if custom.get(name):
            text, source = custom[name], "custom"
        elif config_desc:
            text, source = config_desc, "config"
        else:
            text, source = auto_description(
                name, first.get("command"), first.get("args"), npm_budget
            )
            source = source or "empty"
        result.append(
            {
                "name": name,
                "transport": first["transport"],
                "end_count": len(ends),
                "duplicate": len(copies) > 1,
                "ends": ends,
                # 全部副本都来自只读端时标出来（目前只有 TRAE），前端据此隐藏写操作
                "read_only": all(c.get("read_only") for c in copies),
                "description": text,
                "description_source": source,
                "custom_description": str(custom.get(name) or ""),
                "config_description": config_desc,
                "copies": [_mask_server(c) for c in copies] if mask else copies,
            }
        )
    return result


def _mask_server(server: dict) -> dict:
    """脱敏副本：env/headers 只回键名，值用掩码替换。"""
    out = dict(server)
    out["env"] = {k: MASK for k in server.get("env") or {}}
    out["headers"] = {k: MASK for k in server.get("headers") or {}}
    out["extra"] = {k: v for k, v in (server.get("extra") or {}).items() if k != "env"}
    return out


_discover_cache: dict = {"ts": 0.0, "data": None}
_DISCOVER_TTL_SECS = 10.0


def invalidate_discover_cache() -> None:
    """任何写操作（迁移/删除/回收站/描述/安装）后失效 discover 结果缓存。"""
    _discover_cache["ts"] = 0.0
    _discover_cache["data"] = None


def discover(force: bool = False) -> dict:
    """全量发现：全局与各项目的 server 聚合结果。

    项目级遍历与 roots 都从 TOOLS / DASH_SCOPE_CAPABILITY 推导，新增端不必
    在这里补一行——漏补的后果是「静默不显示」，比报错更难发现。
    force=True 绕过 10s 结果缓存（「刷新」按钮用）。
    """
    if (
        not force
        and _discover_cache["data"] is not None
        and time.time() - _discover_cache["ts"] < _DISCOVER_TTL_SECS
    ):
        return _discover_cache["data"]
    custom = load_mcp_descriptions()
    global_entries: list[dict] = []
    for tool in TOOLS:
        if tool == "dsh":
            global_entries.extend(read_dsh_servers(dsh_mcp_patch_path(), tool, "global", None))
        else:
            global_entries.extend(read_servers("global", tool))

    projects_out = []
    projects = project_dirs()  # 只解析一次：下面传 project_root 复用，避免平方级重扫
    for proj in projects:
        entries: list[dict] = []
        # 按各端自己声明的项目级能力遍历，不写死端清单：
        # 新增端时忘了改这里，它的项目级配置会整段不显示（静默漏项）。
        for tool in TOOLS:
            if "project" not in DASH_SCOPE_CAPABILITY.get(tool, ()):
                continue
            entries.extend(read_servers("project", tool, proj["project"], project_root=proj["root"]))
        if not entries:
            continue
        projects_out.append(
            {
                "project": proj["project"],
                "root": str(proj["root"]),
                "source": proj.get("source", "root"),
                "sources": proj.get("sources", []),
                "servers": _aggregate(entries, mask=True, descriptions=custom),
            }
        )

    result = {
        "global": _aggregate(global_entries, mask=True, descriptions=custom),
        "projects": projects_out,
        # 同样按 TOOLS 生成，新增端自动带上路径
        "roots": {
            tool: str(trae_mcp_cache_root() if tool == "trae"
                      else dsh_mcp_patch_path() if tool == "dsh"
                      else mcp_config_file("global", tool, None))
            for tool in TOOLS
        },
        "project_roots": load_project_roots(),
        "capability": {tool: sorted(list(transports)) for tool, transports in TRANSPORT_CAPABILITY.items()},
        # 只读端清单与说明：前端在 MCP 视图如实展示「只能看、不能装」
        "read_only": list(READ_ONLY_TOOLS),
        "read_only_note": TRAE_MCP_READ_ONLY_NOTE,
    }
    _discover_cache["data"] = result
    _discover_cache["ts"] = time.time()
    return result


def server_content(scope: str, tool: str, project: str | None, name: str) -> dict:
    """返回单个 server 脱敏后的详情，供前端预览。"""
    lowered = str(name).lower()
    for entry in read_servers(scope, tool, project):
        if entry["name"].lower() == lowered:
            return _mask_server(entry)
    where = "全局" if scope == "global" else f"项目「{project}」"
    raise ValueError(f"在{where}{TOOL_LABELS[tool]}端未找到 MCP server：{name}")


# ---------------- 定位 ----------------


def _find_server(descriptor: dict) -> dict:
    """按 (scope, tool, project, name) 定位 server；找不到抛 ValueError。"""
    scope = descriptor.get("scope")
    tool = descriptor.get("tool")
    project = descriptor.get("project")
    name = str(descriptor.get("name") or "").strip()
    if not name:
        raise ValueError("缺少 MCP server 名称")
    lowered = name.lower()
    for entry in read_servers(scope, tool, project):
        if entry["name"].lower() == lowered:
            return entry
    where = "全局" if scope == "global" else f"项目「{project}」"
    raise ValueError(f"在{where}{TOOL_LABELS.get(tool, tool)}端未找到 MCP server：{name}")


# ---------------- 回收站 ----------------


def trash_dir() -> Path:
    d = get_data_dir() / TRASH_DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def purge_expired(db) -> int:
    """惰性清理超过 30 天的回收站条目。"""
    invalidate_discover_cache()
    from . import models

    deadline = datetime.now() - timedelta(days=TRASH_KEEP_DAYS)
    expired = db.query(models.McpTrash).filter(models.McpTrash.trash_time <= deadline).all()
    purged = 0
    for item in expired:
        p = Path(item.trash_path)
        if p.exists():
            try:
                p.unlink()
            except OSError as e:
                logger.warning("清理回收站快照失败 %s：%s", p, e)
                continue
        db.delete(item)
        purged += 1
    if purged:
        db.commit()
        logger.info("MCP 回收站清理了 %s 条过期条目", purged)
    return purged


def _snapshot_payload(server: dict) -> dict:
    """env/headers 用 DPAPI 加密后落盘（恢复时解密）。"""
    return {
        "name": server["name"],
        "transport": server["transport"],
        "command": server.get("command"),
        "args": list(server.get("args") or []),
        "url": server.get("url"),
        "cwd": server.get("cwd"),
        "description": server.get("description") or "",
        "tool": server["tool"],
        "scope": server["scope"],
        "project": server.get("project"),
        "original_path": server.get("path"),
        "env_encrypted": {k: crypto.encrypt_text(str(v)) for k, v in (server.get("env") or {}).items()},
        "headers_encrypted": {k: crypto.encrypt_text(str(v)) for k, v in (server.get("headers") or {}).items()},
    }


def _decrypt_snapshot(payload: dict) -> dict:
    server = {
        "name": payload["name"],
        "transport": payload.get("transport", "stdio"),
        "command": payload.get("command"),
        "args": list(payload.get("args") or []),
        "env": {},
        "url": payload.get("url"),
        "headers": {},
        "cwd": payload.get("cwd"),
        "description": payload.get("description") or "",
        "tool": payload.get("tool", ""),
        "scope": payload.get("scope", "global"),
        "project": payload.get("project"),
        "path": payload.get("original_path", ""),
        "extra": {},
    }
    try:
        for k, v in (payload.get("env_encrypted") or {}).items():
            server["env"][k] = crypto.decrypt_text_strict(str(v))
        for k, v in (payload.get("headers_encrypted") or {}).items():
            server["headers"][k] = crypto.decrypt_text_strict(str(v))
    except crypto.DecryptError as e:
        # 换机/重装系统后 DPAPI 解不开原设备加密的凭证：按静默空串写回等于把
        # 用户凭证清空且不可逆，必须中止恢复（快照与回收站条目原样保留）
        raise ValueError(
            "回收站快照解密失败（凭证由原设备的 Windows 凭据保护，"
            "换机或重装后无法解密），已中止恢复以避免写入空凭证"
        ) from e
    return server


def _write_snapshot(payload: dict) -> Path:
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    dest = trash_dir() / f"{sanitize_name(payload['name'])}.{ts}.json"
    n = 1
    while dest.exists():
        dest = trash_dir() / f"{sanitize_name(payload['name'])}.{ts}_{n}.json"
        n += 1
    dest.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return dest


def delete_to_trash(db, descriptor: dict) -> dict:
    """删除某端某个 server（移除配置片段 → 快照进回收站）。"""
    invalidate_discover_cache()
    from . import models

    if descriptor.get("tool") in READ_ONLY_TOOLS:
        raise ValueError(TRAE_MCP_READ_ONLY_NOTE)
    server = _find_server(descriptor)
    scope, tool, project = server["scope"], server["tool"], server["project"]
    purged = purge_expired(db)
    remaining = [s for s in read_servers(scope, tool, project) if s["name"].lower() != server["name"].lower()]
    # 先落快照再改配置：反过来时快照一旦写失败，server 已从配置消失且无任何留档
    payload = _snapshot_payload(server)
    dest = _write_snapshot(payload)
    try:
        write_servers(scope, tool, project, remaining)
    except Exception:
        dest.unlink(missing_ok=True)
        raise
    db.add(
        models.McpTrash(
            server_name=server["name"],
            tool=tool,
            scope=scope,
            project=project,
            original_path=str(payload["original_path"]),
            trash_path=str(dest),
            trash_time=datetime.now(),
        )
    )
    db.commit()
    logger.info("MCP server「%s」已移入回收站（原位置 %s）", server["name"], payload["original_path"])
    return {"deleted": True, "name": server["name"], "purged_expired": purged}


def list_trash(db) -> dict:
    from . import models

    purged = purge_expired(db)
    rows = db.query(models.McpTrash).order_by(models.McpTrash.trash_time.desc()).all()
    items = []
    for item in rows:
        days_left = max(0, TRASH_KEEP_DAYS - (datetime.now() - item.trash_time).days)
        items.append(
            {
                "id": item.id,
                "name": item.server_name,
                "tool": item.tool,
                "scope": item.scope,
                "project": item.project,
                "original_path": item.original_path,
                "trash_time": item.trash_time.isoformat(sep=" ", timespec="seconds"),
                "days_left": days_left,
            }
        )
    return {"items": items, "purged_expired": purged}


def restore_from_trash(db, trash_id: int) -> dict:
    """从快照恢复：env 解密后写回原配置文件；原位置被占用时报错。"""
    invalidate_discover_cache()
    from . import models

    item = db.query(models.McpTrash).filter(models.McpTrash.id == trash_id).first()
    if not item:
        raise ValueError("回收站中不存在该条目")
    src = Path(item.trash_path)
    if not src.exists():
        db.delete(item)
        db.commit()
        raise ValueError("回收站快照已丢失，条目已被移除")
    try:
        payload = json.loads(src.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise ValueError(f"回收站快照损坏：{e}")

    server = _decrypt_snapshot(payload)
    name = server["name"]
    scope, tool = server["scope"], server["tool"]
    project = server.get("project")
    existing = read_servers(scope, tool, project)
    if any(s["name"].lower() == name.lower() for s in existing):
        raise ValueError(f"原位置已存在同名 server：{name}，无法恢复")
    existing.append(server)
    write_servers(scope, tool, project, existing)
    db.delete(item)
    db.commit()
    logger.info("MCP server「%s」已恢复到 %s", name, server.get("path"))
    return {"restored": True, "name": name, "path": server.get("path", "")}


def delete_permanent(db, trash_id: int) -> dict:
    invalidate_discover_cache()
    from . import models

    item = db.query(models.McpTrash).filter(models.McpTrash.id == trash_id).first()
    if not item:
        raise ValueError("回收站中不存在该条目")
    src = Path(item.trash_path)
    if src.exists():
        try:
            src.unlink()
        except OSError as e:
            raise ValueError(f"彻底删除失败：{e}")
    db.delete(item)
    db.commit()
    return {"deleted_permanently": True, "name": item.server_name}


# ---------------- 安装（新建 server） ----------------


def parse_mcp_json(text: str) -> list[dict]:
    """解析用户粘贴的 MCP server 配置片段（兼容多种来源）。

    兼容输入：
    - 顶层 mcpServers：`{"mcpServers": {"name": {...}}}`（直接复制 claude.json）
    - 顶层 server 字典：`{"amap-maps": {"command": "npx", ...}}`
    - 单 server 对象：无 name 时以键名兜底（各条目需是对象）
    transport 按 type 显式值或 command→stdio / url→http 推断。
    每条返回 create_server 可直接消费的字段 dict。
    """
    try:
        data = json.loads(text)
    except ValueError as e:
        raise ValueError(f"JSON 解析失败：{e}")
    if not isinstance(data, dict):
        raise ValueError("配置片段必须是 JSON 对象")
    if isinstance(data.get("mcpServers"), dict):
        data = data["mcpServers"]
    servers = []
    for key, raw in data.items():
        if not isinstance(raw, dict):
            continue  # 非对象条目（如说明字段）跳过
        typ = str(raw.get("type") or "").lower()
        if typ not in ("stdio", "sse", "http"):
            typ = "http" if raw.get("url") else "stdio"
        servers.append(
            {
                "name": str(key).strip(),
                "transport": typ,
                "command": str(raw.get("command") or "").strip() or None,
                "args": [str(a) for a in (raw.get("args") or []) if str(a).strip()],
                "env": {str(k): str(v) for k, v in (raw.get("env") or {}).items() if str(k).strip()},
                "url": str(raw.get("url") or "").strip() or None,
                "headers": {str(k): str(v) for k, v in (raw.get("headers") or {}).items() if str(k).strip()},
                "cwd": str(raw.get("cwd") or "").strip() or None,
                "description": str(raw.get("description") or "").strip(),
            }
        )
    if not servers:
        raise ValueError("未解析到任何 MCP server，请检查配置片段")
    return servers


def import_servers(scope: str, tool: str, project: str | None, parsed: list[dict]) -> dict:
    """批量安装（JSON 导入）多个 server：逐条独立安装，单条失败不中断。"""
    invalidate_discover_cache()
    installed: list[dict] = []
    failed: list[dict] = []
    for s in parsed:
        name = s["name"]
        try:
            created = create_server(scope, tool, project, s)
            installed.append({"name": name, "transport": created["transport"]})
        except ValueError as e:
            failed.append({"name": name, "error": str(e)})
    return {"installed": installed, "failed": failed, "total": len(parsed)}

def create_server(scope: str, tool: str, project: str | None, fields: dict) -> dict:
    """向指定端新建（安装）一个 MCP server；同名已存在时报错。

    fields 为已校验的提交字段（name / transport / command / args / env /
    url / headers / cwd / description）。安装沿用各端 render 与原子写：
    先备份目标配置文件，只增不删既有 server，敏感字段写入配置（无可避免，
    与迁移一致），返回脱敏后的 server 详情。
    """
    invalidate_discover_cache()
    if tool not in TOOLS:
        raise ValueError(f"未知工具：{tool}")
    if scope not in ("global", "project"):
        raise ValueError(f"未知 scope：{scope}")
    if scope == "project" and "project" not in DASH_SCOPE_CAPABILITY[tool]:
        raise ValueError(f"{TOOL_LABELS[tool]} 端不支持项目级 MCP 配置")
    path = mcp_config_file(scope, tool, project)  # 位置合法性由该函数兜底

    name = str(fields.get("name") or "").strip()
    if not name:
        raise ValueError("缺少 MCP server 名称")
    if tool == "pi":
        check_pi_server_name(name)
    transport = str(fields.get("transport") or "stdio").lower()
    if transport not in TRANSPORT_CAPABILITY[tool]:
        raise ValueError(f"{TOOL_LABELS[tool]} 端不支持 {transport} 传输")
    if transport == "stdio":
        if not str(fields.get("command") or "").strip():
            raise ValueError("stdio 传输需要填写启动命令（command）")
    else:  # http / sse
        if not str(fields.get("url") or "").strip():
            raise ValueError(f"{transport} 传输需要填写服务地址（url）")

    existing = read_servers(scope, tool, project)
    if any(s["name"].lower() == name.lower() for s in existing):
        raise ValueError(f"目标端已存在同名 server：{name}（可直接迁移，或先删除旧条目）")

    server = {
        "name": name,
        "transport": transport,
        "command": str(fields.get("command") or "").strip() or None,
        "args": [str(a) for a in (fields.get("args") or []) if str(a).strip()],
        "env": {str(k): str(v) for k, v in (fields.get("env") or {}).items() if str(k).strip()},
        "url": str(fields.get("url") or "").strip() or None,
        "headers": {str(k): str(v) for k, v in (fields.get("headers") or {}).items() if str(k).strip()},
        "cwd": str(fields.get("cwd") or "").strip() or None,
        "description": str(fields.get("description") or "").strip(),
        "tool": tool,
        "scope": scope,
        "project": project,
        "path": str(path),
        "extra": {},
    }
    existing.append(server)
    write_servers(scope, tool, project, existing)
    logger.info("已安装 MCP server「%s」到 %s · %s（%s）", name, TOOL_LABELS[tool], scope, transport)
    return _mask_server(server)


# ---------------- 迁移 ----------------


def migrate(db, sources: list[dict], targets: list[dict]) -> dict:
    """一键迁移：sources × targets 逐对写入目标配置文件（源端保留）。

    与 skill 的目录复制不同，这里是「配置片段写入」：目标端已有同名 server
    先快照进回收站再写入；传输能力不匹配的组合（如 sse → dsh）整对失败并
    留日志，不静默降级。
    """
    invalidate_discover_cache()
    from . import models

    if not sources:
        raise ValueError("请选择要迁移的 MCP server")
    if not targets:
        raise ValueError("请选择迁移目标")

    resolved = []
    for s in sources:
        try:
            resolved.append((_find_server(s), s))
        except ValueError as e:
            raise ValueError(str(e))

    # 目标合法性预校验
    for t in targets:
        if t.get("tool") in READ_ONLY_TOOLS:
            raise ValueError(TRAE_MCP_READ_ONLY_NOTE)
        mcp_config_file(t.get("scope"), t.get("tool"), t.get("project"))

    results = []
    migrated = skipped = conflicts = failed = 0
    seen_pairs: set[tuple[str, str]] = set()

    for s_idx, (server, s_desc) in enumerate(resolved):
        s_name = server["name"]
        for t in targets:
            t_scope = t.get("scope")
            t_tool = t.get("tool")
            t_project = t.get("project")
            if t_tool not in TOOLS:
                raise ValueError(f"未知工具：{t_tool}")
            if t_scope not in ("global", "project"):
                raise ValueError(f"未知 scope：{t_scope}")
            if t_scope == "project" and "project" not in DASH_SCOPE_CAPABILITY.get(t_tool, ()):
                raise ValueError(f"{TOOL_LABELS[t_tool]} 端不支持项目级 MCP 配置")
            dest_key = ("global", t_tool, "") if t_scope == "global" else ("project", t_tool, t_project or "")
            target_label = (
                f"全局 · {TOOL_LABELS[t_tool]}"
                if t_scope == "global"
                else f"项目「{t_project}」· {TOOL_LABELS[t_tool]}"
            )

            pair_key = (s_name, server["path"], "|".join(dest_key))
            if pair_key in seen_pairs:
                continue
            seen_pairs.add(pair_key)

            # 源与目标完全一致时跳过
            if (
                (s_desc.get("scope") == t_scope)
                and (s_desc.get("tool") == t_tool)
                and ((s_desc.get("project") or "") == dest_key[2])
            ):
                skipped += 1
                results.append(
                    {
                        "source": s_name,
                        "target": target_label,
                        "status": "skipped",
                        "detail": "源与目标相同",
                    }
                )
                continue

            base = {
                "server_name": s_name,
                "transport": server["transport"],
                "source_tool": s_desc.get("tool"),
                "source_scope": s_desc.get("scope"),
                "source_project": s_desc.get("project"),
                "source_path": server["path"],
                "target_tool": t_tool,
                "target_scope": t_scope,
                "target_project": t_project,
            }
            try:
                if server["transport"] not in TRANSPORT_CAPABILITY[t_tool]:
                    raise ValueError(
                        f"{TOOL_LABELS[t_tool]} 端不支持 {server['transport']} 传输"
                        + (
                            "（dsh 仅支持 stdio / streamable-http）"
                            if t_tool == "dsh" and server["transport"] == "sse"
                            else "（pi 仅支持 stdio / streamable-http，不认 legacy SSE）"
                            if t_tool == "pi" and server["transport"] == "sse"
                            else ""
                        )
                    )
                if t_tool == "pi":
                    check_pi_server_name(s_name)
                # 目标端同名 server 先快照进回收站
                target_servers = read_servers(t_scope, t_tool, t_project)
                conflicts_in = [
                    s for s in target_servers if s["name"].lower() == s_name.lower()
                ]
                remaining = [
                    s for s in target_servers if s["name"].lower() != s_name.lower()
                ]
                # 快照文件先落盘、回收站条目等目标写入成功后再登记：
                # 提前登记的话，write_servers 一失败就会留下「已入回收站」的假记录
                trashed_rows = []
                for old in conflicts_in:
                    payload = _snapshot_payload(old)
                    dest = _write_snapshot(payload)
                    trashed_rows.append(
                        models.McpTrash(
                            server_name=old["name"],
                            tool=t_tool,
                            scope=t_scope,
                            project=t_project,
                            original_path=str(old["path"]),
                            trash_path=str(dest),
                            trash_time=datetime.now(),
                        )
                    )
                remaining.append(server)
                try:
                    path = write_servers(t_scope, t_tool, t_project, remaining)
                except Exception:
                    for row in trashed_rows:
                        Path(row.trash_path).unlink(missing_ok=True)
                    raise
                for row in trashed_rows:
                    db.add(row)
                conflicts += len(conflicts_in)
                migrated += 1
                detail = f"已写入 {path}"
                if conflicts_in:
                    detail += f"；目标端旧版 {len(conflicts_in)} 份已移入回收站"
                db.add(models.McpMigration(**base, status="success", detail=detail))
                results.append(
                    {
                        "source": s_name,
                        "target": target_label,
                        "status": "success",
                        "detail": detail,
                    }
                )
                logger.info("MCP server「%s」迁移成功：%s", s_name, detail)
            except Exception as e:
                failed += 1
                db.add(models.McpMigration(**base, status="failed", detail=str(e)))
                results.append(
                    {
                        "source": s_name,
                        "target": target_label,
                        "status": "failed",
                        "detail": str(e),
                    }
                )
                logger.exception("MCP server「%s」迁移失败", s_name)

    db.commit()
    return {
        "migrated": migrated,
        "skipped": skipped,
        "conflicts_trashed": conflicts,
        "failed": failed,
        "results": results,
    }


def list_migrations(db, limit: int = 200) -> list[dict]:
    from . import models

    rows = (
        db.query(models.McpMigration)
        .order_by(models.McpMigration.migrate_time.desc(), models.McpMigration.id.desc())
        .limit(max(1, min(limit, 500)))
        .all()
    )

    def fmt(row) -> dict:
        def place(scope, project):
            if scope == "global":
                return "全局"
            return f"项目「{project or '?'}」"

        return {
            "id": row.id,
            "server_name": row.server_name,
            "transport": row.transport,
            "source": f"{place(row.source_scope, row.source_project)} · {TOOL_LABELS.get(row.source_tool, row.source_tool)}",
            "target": f"{place(row.target_scope, row.target_project)} · {TOOL_LABELS.get(row.target_tool, row.target_tool)}",
            "status": row.status,
            "detail": row.detail,
            "migrate_time": row.migrate_time.isoformat(sep=" ", timespec="seconds"),
        }

    return [fmt(r) for r in rows]