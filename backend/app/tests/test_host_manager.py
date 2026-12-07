"""本机被控端（HostManager）生命周期测试：全部打桩，不启动真实进程/网络。"""
import io
import json
import logging
import os
from types import SimpleNamespace

import pytest

from backend.app.devices import remote_config
from backend.app.devices.host import HostError, HostManager


class FakeProc:
    def __init__(self, pid=4321):
        self.pid = pid
        self.returncode = None
        self.stdout = io.BytesIO(b"")
        self.stderr = io.BytesIO(b"")
        self.stdin = None

    def poll(self):
        return self.returncode


def provide_relay(monkeypatch, relay="127.0.0.1:4433", pin=""):
    monkeypatch.setenv("A4AGENT_REMOTE_RELAY", relay)
    monkeypatch.setenv("A4AGENT_REMOTE_RELAY_PIN", pin)


def write_codes(manager: HostManager, **over):
    doc = {
        "controlCode": "123456",
        "pairingCode": "654321",
        "pairingLocked": False,
        "relay": "connected",
        "updatedAt": 1765000000,
    }
    doc.update(over)
    manager.codes_path().parent.mkdir(parents=True, exist_ok=True)
    manager.codes_path().write_text(json.dumps(doc), encoding="utf-8")


@pytest.fixture()
def manager(tmp_path):
    mgr = HostManager(data_dir=tmp_path / "airhand_host")
    # 测试里不真的执行 icacls：默认按成功返回，专项用例自行替换
    mgr.icacls_impl = lambda argv, **kwargs: SimpleNamespace(returncode=0)
    return mgr


def test_status_unconfigured(manager, monkeypatch):
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY", raising=False)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "")
    status = manager.status()
    assert status["state"] == "unconfigured"
    assert status["configured"] is False
    assert status["codes"]["controlCode"] is None


def test_start_without_relay_raises(manager, monkeypatch):
    monkeypatch.delenv("A4AGENT_REMOTE_RELAY", raising=False)
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY", "")
    monkeypatch.setattr(remote_config, "DEFAULT_RELAY_PIN", "")
    with pytest.raises(HostError) as err:
        manager.start()
    assert err.value.code == "RELAY_NOT_CONFIGURED"


def test_start_writes_template_and_reports_running(manager, monkeypatch):
    provide_relay(monkeypatch)

    def spawn(cmd, env):
        assert env["AIRHAND_PORTABLE"] == "1"
        assert env["AIRHAND_DATA_DIR"] == str(manager.data_dir)
        assert env["AIRHAND_SERVER"] == "127.0.0.1:4433"
        write_codes(manager)
        return FakeProc()

    manager.spawn_impl = spawn
    status = manager.start()
    config = (manager.data_dir / "config.toml").read_text(encoding="utf-8")
    assert "lock_on_end = false" in config
    assert "check_updates = false" in config
    assert "autostart = false" in config
    assert manager.pid_path().read_text(encoding="utf-8").strip() == "4321"
    assert status["state"] == "running"
    assert status["codes"]["controlCode"] == "123456"
    assert status["codes"]["pairingCode"] == "654321"


def test_start_immediate_exit_reports_unavailable(manager, monkeypatch):
    provide_relay(monkeypatch)

    def spawn(cmd, env):
        proc = FakeProc()
        proc.returncode = 0
        return proc

    manager.spawn_impl = spawn
    with pytest.raises(HostError) as err:
        manager.start()
    assert err.value.code == "HOST_UNAVAILABLE"
    assert "立即退出" in err.value.message
    assert manager.status()["state"] == "error"


def test_stop_clears_pid_file(manager, monkeypatch):
    provide_relay(monkeypatch)

    def spawn(cmd, env):
        write_codes(manager)
        proc = FakeProc()
        proc.returncode = None
        return proc

    manager.spawn_impl = spawn
    manager.start()
    manager.pid_alive_impl = lambda pid: False
    manager.stop(grace=0.2)
    assert not manager.pid_path().exists()


def test_orphan_adoption(manager, monkeypatch):
    provide_relay(monkeypatch)
    manager.data_dir.mkdir(parents=True, exist_ok=True)
    manager.pid_path().write_text("777", encoding="utf-8")
    write_codes(manager)
    manager.pid_alive_impl = lambda pid: pid == 777
    status = manager.status()
    assert status["pid"] == 777
    assert status["adopted"] is True
    assert status["state"] == "running"
    manager.start()  # 已有遗留实例：不重复拉起
    assert manager.pid_path().read_text(encoding="utf-8").strip() == "777"


def test_codes_bad_json_is_empty(manager):
    manager.data_dir.mkdir(parents=True, exist_ok=True)
    manager.codes_path().write_text("{not json", encoding="utf-8")
    assert manager.codes() == {}


def test_pump_masks_control_code(manager):
    """被控端日志里的控制码在内存环与日志文件里都必须脱敏。"""
    manager.data_dir.mkdir(parents=True, exist_ok=True)
    manager._pump(io.BytesIO(b"paired with code=123456 ok\nrelay connected\n"))
    assert manager.log_tail() == ["paired with code=*** ok", "relay connected"]
    text = manager.log_path().read_text(encoding="utf-8")
    assert "123456" not in text
    assert "code=***" in text
    # 其它行原样保留
    assert "relay connected" in text


@pytest.mark.skipif(os.name != "nt", reason="icacls 只在 Windows 上执行")
def test_codes_acl_argv_list(manager, monkeypatch):
    """就绪判定处执行 icacls：参数用 argv 列表，去掉继承，只授权当前用户与 SYSTEM。"""
    provide_relay(monkeypatch)
    calls = []

    def runner(argv, **kwargs):
        calls.append((argv, kwargs))
        return SimpleNamespace(returncode=0)

    manager.icacls_impl = runner

    def spawn(cmd, env):
        write_codes(manager)
        return FakeProc()

    manager.spawn_impl = spawn
    manager.start()
    assert calls
    for argv, kwargs in calls:
        assert argv == [
            "icacls", str(manager.codes_path()),
            "/inheritance:r",
            "/grant:r", f"{os.environ['USERNAME']}:(R,W,D)",
            "/grant:r", "SYSTEM:(R,W,D)",
        ]
        assert kwargs.get("capture_output") is True
        assert kwargs.get("text") is True
    # updatedAt 没变：后续轮询状态不重复执行 icacls
    before = len(calls)
    manager.status()
    manager.status()
    assert len(calls) == before


@pytest.mark.skipif(os.name != "nt", reason="icacls 只在 Windows 上执行")
def test_codes_acl_failure_does_not_block(manager, monkeypatch, caplog):
    """icacls 失败只记警告（不含码），启动照常完成。"""
    provide_relay(monkeypatch)
    manager.icacls_impl = lambda argv, **kwargs: SimpleNamespace(returncode=5)

    def spawn(cmd, env):
        write_codes(manager)
        return FakeProc()

    manager.spawn_impl = spawn
    with caplog.at_level(logging.WARNING):
        status = manager.start()
    assert status["state"] == "running"
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any("收紧访问控制失败" in message for message in warnings)
    assert all("123456" not in message for message in warnings)


def test_headless_falls_back_to_tray_when_early_exit(manager, monkeypatch):
    """headless 早退且无码文件：自动回退托盘形态一次，状态里能看到 mode=tray。"""
    provide_relay(monkeypatch)
    calls = []

    def spawn(cmd, env):
        calls.append(dict(env))
        if len(calls) == 1:
            proc = FakeProc(pid=1001)
            proc.returncode = 1  # 启动后立即退出
            return proc
        write_codes(manager)
        return FakeProc(pid=1002)

    manager.spawn_impl = spawn
    status = manager.start()
    assert status["state"] == "running"
    assert status["mode"] == "tray"
    assert len(calls) == 2
    assert calls[0].get("AIRHAND_HEADLESS") == "1"
    assert "AIRHAND_HEADLESS" not in calls[1]
    assert any("回退" in line for line in manager.log_tail(10))
