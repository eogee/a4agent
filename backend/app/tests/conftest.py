"""全局测试夹具。

项目发现会读「历史线索」（~/.claude.json、编辑器最近工作区等）——那是**开发机**
的真实数据，开着会让 discover 的结果里混进开发者自己的项目，把「发现结果应当
只有这些」这类断言全部打歪。所以测试默认关闭线索发现；要验证线索逻辑的用例
自己 monkeypatch 对应提取器。
"""
import ipaddress
import urllib.error
import urllib.parse
import urllib.request

import pytest


@pytest.fixture(autouse=True)
def _disable_project_hints(monkeypatch):
    monkeypatch.setenv("A4AGENT_PROJECT_HINTS", "0")


@pytest.fixture(autouse=True)
def _disable_status_report(monkeypatch):
    """默认关闭 hook 状态落盘，避免测试污染数据目录；状态测试显式打开。"""
    monkeypatch.setenv("A4AGENT_STATUS_REPORT", "0")


@pytest.fixture(autouse=True)
def _isolate_external_lookups(monkeypatch):
    from backend.app.llama import lan

    urlopen = urllib.request.urlopen

    def loopback_urlopen(url, *args, **kwargs):
        address = url.full_url if isinstance(url, urllib.request.Request) else str(url)
        host = urllib.parse.urlsplit(address).hostname or ""
        try:
            allowed = host.lower() == "localhost" or ipaddress.ip_address(host).is_loopback
        except ValueError:
            allowed = False
        if not allowed:
            raise urllib.error.URLError("External lookups are disabled in unit tests")
        return urlopen(url, *args, **kwargs)

    monkeypatch.setattr(urllib.request, "urlopen", loopback_urlopen)
    monkeypatch.setattr(lan, "_default_route_ip", lambda: None)
    monkeypatch.setattr(lan, "_all_local_ipv4", lambda: ["192.0.2.10"])
