"""更新源与组件下载的网络请求：显式代理解析。

urllib 默认用 getproxies()；在只设置了 NO_PROXY（未设 HTTP(S)_PROXY）的环境里，
getproxies() 会返回 {'no': …} 这种"真值但无代理"的字典，从而丢弃 Windows 系统代理
（0.8.3 现场问题：国内网络下拉 feed 超时）。这里改为：
环境变量 http(s)_proxy → Windows 系统代理（IE 设置）→ 直连；
NO_PROXY 只作为"绕过代理"的匹配列表；也支持调用方显式指定代理（设置页）。
"""
import os
import urllib.parse
import urllib.request


def _env_proxies() -> dict:
    proxies = {}
    for scheme in ("http", "https"):
        for key in (f"{scheme}_proxy", f"{scheme.upper()}_PROXY"):
            value = os.environ.get(key)
            if value and value.strip():
                proxies[scheme] = value.strip()
                break
    return proxies


def _windows_system_proxies() -> dict:
    if os.name != "nt":
        return {}
    try:
        import winreg
        path = (r"Software\Microsoft\Windows\CurrentVersion"
                r"\Internet Settings")
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path) as key:
            enable, _ = winreg.QueryValueEx(key, "ProxyEnable")
            if not enable:
                return {}
            server, _ = winreg.QueryValueEx(key, "ProxyServer")
    except OSError:
        return {}
    server = str(server or "").strip()
    if not server:
        return {}
    if "=" in server:
        proxies = {}
        for part in server.split(";"):
            if "=" in part:
                scheme, value = part.split("=", 1)
                scheme = scheme.strip().lower()
                if scheme in ("http", "https") and value.strip():
                    proxies[scheme] = value.strip()
        return proxies
    return {"http": server, "https": server}


def resolve_proxies(explicit: str = "") -> dict:
    """显式代理 > 环境变量 > Windows 系统代理；空字典=直连。"""
    explicit = (explicit or "").strip()
    if explicit:
        return {"http": explicit, "https": explicit}
    return _env_proxies() or _windows_system_proxies()


def _bypass(host: str) -> bool:
    raw = os.environ.get("no_proxy") or os.environ.get("NO_PROXY") or ""
    host = (host or "").lower()
    for item in (x.strip().lower() for x in raw.split(",")):
        if not item:
            continue
        if item == "*":
            return True
        item = item.lstrip(".")
        if host == item or host.endswith("." + item):
            return True
    return False


def open_url(url: str, timeout: float, proxy: str = "",
             headers: dict | None = None):
    host = urllib.parse.urlsplit(url).hostname or ""
    proxies = {} if _bypass(host) else resolve_proxies(proxy)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler(proxies))
    req = urllib.request.Request(url, headers=headers or {})
    return opener.open(req, timeout=timeout)
