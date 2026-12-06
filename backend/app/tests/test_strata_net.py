from backend.app.strata import net

_ENV_KEYS = ("http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY",
             "no_proxy", "NO_PROXY")


def _clear_env(monkeypatch):
    for key in _ENV_KEYS:
        monkeypatch.delenv(key, raising=False)


def test_explicit_proxy_wins(monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://env:1")
    got = net.resolve_proxies("http://explicit:7897")
    assert got == {"http": "http://explicit:7897",
                   "https": "http://explicit:7897"}


def test_env_proxy_used(monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setenv("HTTPS_PROXY", "http://env:7897")
    assert net.resolve_proxies("")["https"] == "http://env:7897"


def test_no_proxy_only_env_keeps_system_proxy(monkeypatch):
    """现场复现：只设 NO_PROXY 时，系统代理仍必须生效（旧实现会丢弃）。"""
    _clear_env(monkeypatch)
    monkeypatch.setenv("NO_PROXY", "localhost,127.0.0.1")
    monkeypatch.setattr(net, "_windows_system_proxies",
                        lambda: {"http": "s:1", "https": "s:1"})
    assert net.resolve_proxies("") == {"http": "s:1", "https": "s:1"}


def test_no_env_falls_back_to_system(monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setattr(net, "_windows_system_proxies",
                        lambda: {"http": "s:2", "https": "s:2"})
    assert net.resolve_proxies("")["http"] == "s:2"


def test_bypass_matches(monkeypatch):
    _clear_env(monkeypatch)
    monkeypatch.setenv("NO_PROXY", "localhost, .internal.example")
    assert net._bypass("localhost")
    assert net._bypass("a.internal.example")
    assert not net._bypass("github.com")
