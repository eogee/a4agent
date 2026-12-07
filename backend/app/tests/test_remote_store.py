"""devices.json 的 Airhand 绑定字段（契约 V0.1 DD-4）测试。"""
from backend.app.devices.store import DeviceStore, _sanitize, _sanitize_airhand


def _store(tmp_path):
    return DeviceStore(tmp_path / "devices.json")


def _register(store, name="PC-A", device_id="a1b2c3d4e5f6"):
    return store.register(
        name=name, device_id=device_id, ip="192.168.3.10", port=51888,
        identity="a4agent", token="ab" * 32, cert_fingerprint="f" * 64,
        hostname="PC-A")


def test_unbound_by_default(tmp_path):
    store = _store(tmp_path)
    _register(store)
    assert store.airhand_of("PC-A") == {}
    # LAN 字段不因新增 airhand 字段而改变
    entry = store.get("PC-A")
    assert entry["ip"] == "192.168.3.10"
    assert entry["airhand"] == {}


def test_bind_and_persist(tmp_path):
    store = _store(tmp_path)
    _register(store)
    host_key = "ab" * 32
    store.bind_airhand("PC-A", host_key, "relay.example:4433")
    binding = store.airhand_of("PC-A")
    assert binding["hostKey"] == host_key
    assert binding["relayServer"] == "relay.example:4433"
    assert binding["boundAt"] > 0
    # 新实例重新读盘
    again = DeviceStore(tmp_path / "devices.json").airhand_of("PC-A")
    assert again["hostKey"] == host_key


def test_unbind(tmp_path):
    store = _store(tmp_path)
    _register(store)
    store.bind_airhand("PC-A", "cd" * 32, "r:1")
    store.unbind_airhand("PC-A")
    assert store.airhand_of("PC-A") == {}


def test_sanitize_drops_junk():
    assert _sanitize_airhand({"hostKey": "", "boundAt": 1}) == {}
    assert _sanitize_airhand({"hostKey": "AB" * 32, "boundAt": 2, "x": 1}) == {
        "hostKey": "ab" * 32, "boundAt": 2.0, "relayServer": "",
    }
    entry = _sanitize({"name": "n", "airhand": {"hostKey": "zz"}})
    assert entry["airhand"] == {}


def test_repair_keeps_binding(tmp_path):
    store = _store(tmp_path)
    _register(store)
    store.bind_airhand("PC-A", "ef" * 32, "r:1")
    # 重新配对（LAN 凭据更新）不应丢掉已确认的 Airhand 绑定
    _register(store)
    assert store.airhand_of("PC-A")["hostKey"] == "ef" * 32


def test_bind_requires_existing_device(tmp_path):
    store = _store(tmp_path)
    try:
        store.bind_airhand("nope", "ab" * 32, "r:1")
    except KeyError:
        pass
    else:
        raise AssertionError("expected KeyError")


def test_remember_code_kept_across_bind_and_unbind(tmp_path):
    store = _store(tmp_path)
    _register(store)
    store.remember_airhand_code("PC-A", "123 456")
    assert store.airhand_of("PC-A") == {"lastCode": "123456"}
    store.bind_airhand("PC-A", "ab" * 32, "r:1")
    binding = store.airhand_of("PC-A")
    assert binding["hostKey"] == "ab" * 32
    assert binding["lastCode"] == "123456"
    # 撤销信任只清绑定，控制码记忆保留（下次仍可一键连接）
    store.unbind_airhand("PC-A")
    assert store.airhand_of("PC-A") == {"lastCode": "123456"}
    # 新码覆盖旧码；非 6 位数字忽略
    store.remember_airhand_code("PC-A", "654321")
    assert store.airhand_of("PC-A")["lastCode"] == "654321"
    store.remember_airhand_code("PC-A", "12345")
    assert store.airhand_of("PC-A")["lastCode"] == "654321"
    # 落盘后可被新实例读回
    assert DeviceStore(tmp_path / "devices.json").airhand_of("PC-A")["lastCode"] == "654321"
