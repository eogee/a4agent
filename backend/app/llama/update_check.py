"""llama.cpp 引擎版本发现与升级资产解析。

只查 GitHub 官方 latest release（匿名 API），解析 tag 的 b<N> 数字做比较；
24 小时内存缓存，失败一律静默降级（返回可读 error，不抛给请求方）。
升级资产按「当前后端包 + tag 数字」推导文件名后在 release assets 里正则匹配，
匹配不到就标记 unsupported——只提示去发布页，不猜、不自动装。
"""
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.request

from . import catalog

logger = logging.getLogger(__name__)

LATEST_RELEASE_URL = (
    f"https://api.github.com/repos/{catalog.REPO_OWNER}/{catalog.REPO_NAME}/releases/latest"
)
USER_AGENT = "a4agent"
CACHE_TTL = 24 * 3600   # 版本缓存 24 小时；force=True 跳过
_TIMEOUT = 8            # GitHub API 单次请求超时（秒）
_MAX_BYTES = 8 * 1024 * 1024

# 各引擎包对应的官方资产名模板：%s 处填 tag（形如 b12816）。
# cudart 补丁包名里没有 tag 数字，升级时同样要一起下。
PACK_ASSET_TEMPLATES = {
    "cuda135": ("llama-%s-bin-win-cuda-13.5-x64.zip",
                "cudart-llama-bin-win-cuda-13.5-x64.zip"),
    "cuda124": ("llama-%s-bin-win-cuda-12.4-x64.zip",
                "cudart-llama-bin-win-cuda-12.4-x64.zip"),
    "vulkan": ("llama-%s-bin-win-vulkan-x64.zip",),
    "cpu": ("llama-%s-bin-win-cpu-x64.zip",),
}

_TAG_RE = re.compile(r"^b(\d+)$")

_cache_lock = threading.Lock()
_cache: dict | None = None  # {"data": dict, "fetched_at": float}


# ───────────────────────── tag 解析与比较 ─────────────────────────

def parse_tag(tag: str) -> int | None:
    """'b12815' → 12815；非 b<N> 形状返回 None。"""
    m = _TAG_RE.match(str(tag or "").strip())
    return int(m.group(1)) if m else None


def is_newer(latest: str, current: str) -> bool:
    """latest 的 b 号是否大于 current；任一无法解析按「无更新」处理。"""
    a, b = parse_tag(latest), parse_tag(current)
    if a is None or b is None:
        return False
    return a > b


def current_tag() -> str:
    """当前已装版本 = catalog.REPO_TAG（引擎版本的单一事实来源）。"""
    return catalog.REPO_TAG


# ───────────────────────── 网络拉取与缓存 ─────────────────────────

def clear_cache() -> None:
    global _cache
    with _cache_lock:
        _cache = None


def _fetch_release() -> dict:
    """拉取 latest release JSON（urllib 默认读取环境代理由用户自行配置）。"""
    req = urllib.request.Request(
        LATEST_RELEASE_URL,
        headers={"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
        raw = resp.read(_MAX_BYTES)
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("GitHub 返回内容不是 release 对象")
    return data


def latest_release(force: bool = False) -> dict:
    """带 24h 内存缓存的 latest release；失败抛异常，由上层降级。"""
    global _cache
    with _cache_lock:
        cached = _cache
        if not force and cached and time.time() - cached["fetched_at"] < CACHE_TTL:
            return cached["data"]
    data = _fetch_release()
    if not data.get("tag_name"):
        raise ValueError("release 缺少 tag_name")
    with _cache_lock:
        _cache = {"data": data, "fetched_at": time.time()}
    return data


def error_text(e: Exception) -> str:
    """把网络/HTTP 异常翻译成可读中文（含匿名 GitHub API 限流）。"""
    if isinstance(e, urllib.error.HTTPError):
        code = getattr(e, "code", 0)
        if code in (403, 429):
            return "GitHub 接口访问受限（匿名访问可能被限流），请稍后重试"
        if code == 404:
            return "未找到 llama.cpp 的最新发布（GitHub 返回 404）"
        return f"GitHub 返回 HTTP {code}，检查更新失败"
    if isinstance(e, (urllib.error.URLError, TimeoutError, OSError)):
        return "无法连接 GitHub（请检查网络或代理设置）"
    return f"检查更新失败：{e}"


# ───────────────────────── 资产解析 ─────────────────────────

def expected_zips(pack_id: str, tag: str) -> list:
    """某引擎包在指定 tag 下应有的官方资产名列表；未知包返回空列表。"""
    templates = PACK_ASSET_TEMPLATES.get(pack_id)
    if not templates:
        return []
    # cudart 补丁包名里没有 tag 占位符，原样保留
    return [t % tag if "%s" in t else t for t in templates]


def _find_asset(assets: list, name: str) -> dict | None:
    """在 release assets 里按文件名精确匹配（忽略大小写）。"""
    pattern = re.compile("^" + re.escape(name) + "$", re.IGNORECASE)
    for a in assets:
        if not isinstance(a, dict):
            continue
        if pattern.match(str(a.get("name") or "")):
            return a
    return None


def resolve_packs(release: dict, tag: str) -> dict:
    """逐包解析升级资产：{pack_id: {supported, zips:[{name,size}]}}。"""
    assets = release.get("assets") or []
    out: dict = {}
    for pack in catalog.PACKS:
        names = expected_zips(pack.pack_id, tag)
        matched = [_find_asset(assets, n) for n in names]
        if not names or any(m is None for m in matched):
            out[pack.pack_id] = {"supported": False, "zips": []}
            continue
        out[pack.pack_id] = {
            "supported": True,
            "zips": [{"name": m.get("name"), "size": int(m.get("size") or 0)}
                     for m in matched],
        }
    return out


def resolve(pack_id: str, force: bool = False) -> dict:
    """升级所需的可下载资产（含 URL）：{tag, supported, zips:[{name,url,size}]}。

    失败（网络/限流/包不支持）抛 ValueError，消息可直接展示。
    """
    release = latest_release(force=force)
    tag = str(release.get("tag_name") or "")
    if parse_tag(tag) is None:
        raise ValueError(f"无法识别的发布版本号：{tag}")
    names = expected_zips(pack_id, tag)
    if not names:
        raise ValueError(f"未知引擎包：{pack_id}")
    assets = release.get("assets") or []
    zips = []
    for name in names:
        a = _find_asset(assets, name)
        if a is None:
            raise ValueError(
                f"最新版本 {tag} 未提供该后端引擎包匹配的资产，请到发布页查看")
        url = str(a.get("browser_download_url") or a.get("url") or "")
        if not url:
            raise ValueError(f"资产 {name} 缺少下载地址")
        zips.append({"name": a.get("name"), "url": url,
                     "size": int(a.get("size") or 0)})
    return {"tag": tag, "supported": True, "zips": zips}


def check(force: bool = False) -> dict:
    """检查引擎是否有新版本；失败静默降级只带 error，不抛异常。"""
    current = current_tag()
    result = {
        "current": current,
        "latest": "",
        "update_available": False,
        "packs": {},
        "error": "",
    }
    try:
        release = latest_release(force=force)
        tag = str(release.get("tag_name") or "")
        if parse_tag(tag) is None:
            raise ValueError(f"无法识别的发布版本号：{tag}")
    except Exception as e:
        logger.warning("llama 引擎版本检查失败：%s", e)
        result["error"] = error_text(e)
        return result

    result["latest"] = tag
    result["update_available"] = is_newer(tag, current)
    result["packs"] = resolve_packs(release, tag)
    return result
