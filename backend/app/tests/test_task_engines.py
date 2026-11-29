"""无头引擎适配层测试：探测缓存、命令矩阵与 pi 的 JSONL 产出解析。"""
import json
from pathlib import Path

import pytest

from backend.app import config_manager, task_engines


@pytest.fixture(autouse=True)
def _clear_probe_cache():
    task_engines._probe_cache.clear()
    yield
    task_engines._probe_cache.clear()


# ---------------- 命令解析与探测 ----------------


def test_resolve_command_rejects_unknown_tool(monkeypatch):
    with pytest.raises(ValueError):
        task_engines.resolve_command("not-a-tool")


def test_probe_reports_missing_engine(monkeypatch):
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: None)
    info = task_engines.probe("pi")
    assert info["installed"] is False
    assert "未探测到" in info["error"]


def test_probe_captures_version_and_caches(monkeypatch):
    calls = []
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: r"C:\npm\pi.cmd")

    def run(argv, **kwargs):
        calls.append(argv)
        return type("R", (), {"returncode": 0, "stdout": "1.0.2\n", "stderr": ""})()

    monkeypatch.setattr(task_engines.subprocess, "run", run)
    first = task_engines.probe("pi")
    assert first["installed"] is True
    assert first["version"] == "1.0.2"
    assert calls[0][1] == "--version"

    # 命中缓存：不再重复执行
    task_engines.probe("pi")
    assert len(calls) == 1
    task_engines.probe("pi", refresh=True)
    assert len(calls) == 2


# ---------------- 命令矩阵 ----------------


def test_build_argv_matrix(monkeypatch):
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: name)
    # 别让测试去读真实的 ~/.dsh profile
    monkeypatch.setattr(task_engines, "foreign_plugin_ids", lambda path=None: [])
    pi = task_engines.build_argv("pi", "写个测试")
    # pi 1.6+ 已无 --yolo（未知参数直接退出），免审批等价开关是 --approve
    assert pi == ["pi", "-p", "写个测试", "--mode", "json", "--no-session", "--approve"]
    dsh = task_engines.build_argv("dsh", "写个测试")
    # dsh 不加 yolo：headless profile 本身即无头入口
    assert dsh == ["dsh", "--profile", "headless", "写个测试"]


def _write_shim(tmp_path, *, launcher: str, extra_files: dict | None = None):
    """在临时目录造一个 npm 风格的 .cmd 壳与目标文件。"""
    for name, content in (extra_files or {}).items():
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    shim = tmp_path / "tool.CMD"
    shim.write_text("@ECHO off\n" + launcher + "\n", encoding="utf-8")
    return shim


def test_unwrap_shim_node_script(tmp_path, monkeypatch):
    """npm 标准壳（node + js 入口）要解包成 [node, js]，绕开 cmd.exe 换行截断。"""
    shim = _write_shim(
        tmp_path,
        launcher='endLocal & "%_prog%" "%dp0%\\lib\\cli.js" %*',
        extra_files={"node.exe": "", "lib\\cli.js": ""},
    )
    prefix = task_engines._unwrap_shim(str(shim))
    assert prefix == [str(tmp_path / "node.exe"), str(tmp_path / "lib" / "cli.js")]


def test_unwrap_shim_direct_exe(tmp_path, monkeypatch):
    """claude 风格壳直接指向 exe：解包成该 exe。"""
    shim = _write_shim(
        tmp_path,
        launcher='"%~dp0\\node_modules\\pkg\\bin\\tool.exe"   %*',
        extra_files={"node_modules\\pkg\\bin\\tool.exe": ""},
    )
    prefix = task_engines._unwrap_shim(str(shim))
    assert prefix == [str(tmp_path / "node_modules" / "pkg" / "bin" / "tool.exe")]


def test_unwrap_shim_absolute_script(tmp_path, monkeypatch):
    """pi 风格壳（绝对 js 路径）：解包成 [node, js]。"""
    js = tmp_path / "custom" / "cli.js"
    js.parent.mkdir(parents=True, exist_ok=True)
    js.write_text("", encoding="utf-8")
    (tmp_path / "node.exe").write_text("", encoding="utf-8")
    shim = tmp_path / "pi.CMD"
    shim.write_text(f'@echo off\nnode "{js}" %*\n', encoding="utf-8")
    prefix = task_engines._unwrap_shim(str(shim))
    assert prefix == [str(tmp_path / "node.exe"), str(js)]


def test_build_argv_pi_multiline_prompt_kept_after_unwrap(tmp_path, monkeypatch):
    """关键回归：多行提示词经壳传入时必须完整保留（曾经只保留第一行）。"""
    js = tmp_path / "cli.js"
    js.write_text("", encoding="utf-8")
    (tmp_path / "node.exe").write_text("", encoding="utf-8")
    shim = tmp_path / "pi.CMD"
    shim.write_text(f'@echo off\nnode "{js}" %*\n', encoding="utf-8")
    monkeypatch.setattr(task_engines, "resolve_command", lambda tool: str(shim))
    argv = task_engines.build_argv("pi", "第一行\n第二行")
    assert argv[0].lower().endswith("node.exe")
    assert "第一行\n第二行" in argv
    assert "--mode" in argv


def test_build_argv_shim_fallback_collapses_newlines(tmp_path, monkeypatch):
    """解包失败仍是 cmd 壳时，多行提示词折叠为单行，避免被 cmd 截断。"""
    shim = _write_shim(tmp_path, launcher="node missing.js %*")
    monkeypatch.setattr(task_engines, "resolve_command", lambda tool: str(shim))
    monkeypatch.setattr(task_engines, "_unwrap_shim", lambda command: None)
    argv = task_engines.build_argv("pi", "第一行\n第二行")
    assert "第一行 第二行" in argv


def test_build_argv_codex_skips_git_repo_check(monkeypatch):
    """预检固定在工作目录=用户主目录执行（通常不是 git 仓库），新版 codex
    会直接拒绝启动；--skip-git-repo-check 是无头调用的必要参数。"""
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: name)
    argv = task_engines.build_argv("codex", "P")
    assert "--skip-git-repo-check" in argv
    assert argv[-1] == "P"


def test_engine_env_qoder_drops_sdk_entrypoint(monkeypatch):
    """从 Qoder IDE 终端启动时继承的 SDK entrypoint 变量会把内核切进
    stream-json 模式，-p -o json 会被拒绝（sdk_invalid_args）。"""
    monkeypatch.setenv("QODER_AGENT_SDK_ENTRYPOINT", "sdk-ts")
    env = task_engines.engine_env("qoder")
    assert "QODER_AGENT_SDK_ENTRYPOINT" not in env
    assert env.get("ELECTRON_RUN_AS_NODE") == "1"


def test_engine_env_drops_dead_loopback_proxy(monkeypatch):
    """应用从带代理的终端启动后，代理重启换端口会让继承的变量指向死端口；
    引擎经死代理联网会挂满预检超时（实测 Qoder config-service 重试 90s）。"""
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        dead_port = s.getsockname()[1]
    monkeypatch.setenv("HTTPS_PROXY", f"http://127.0.0.1:{dead_port}")
    env = task_engines.engine_env("dsh")
    assert "HTTPS_PROXY" not in env


def test_engine_env_keeps_remote_proxy(monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://10.0.0.1:8080")
    env = task_engines.engine_env("dsh")
    assert env.get("HTTPS_PROXY") == "http://10.0.0.1:8080"


def test_engine_env_pi_points_config_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("A4AGENT_PI_AGENT_DIR", str(tmp_path / "pi"))
    env = task_engines.engine_env("pi")
    assert env["PI_CODING_AGENT_DIR"] == str(tmp_path / "pi")


def _write_zcode_fixture(home, *, rule_base, rule_type="openai-chat-completions"):
    (home / "cli").mkdir(parents=True)
    (home / "v2").mkdir(parents=True)
    cli = {
        "model": "pid1/deepseek-v4-flash",
        "provider": {"pid1": {
            "name": "opencodego", "kind": "anthropic",
            "options": {"apiKey": "sk-new", "baseURL": "https://opencode.ai/zen/go/v1"},
        }},
    }
    personal = {
        "schemaVersion": 1,
        "config": {
            "providerOrder": ["pid1"],
            "providerConfigRules": {"providerRules": [{
                "providerId": "pid1", "providerName": "OpenRouter",
                "config": {
                    "group": "standard-personal",
                    "access": {"type": "api-key", "apiKey": "sk-old"},
                    "api": {"type": rule_type, "baseUrl": rule_base},
                    "personalModelIds": ["inclusionai/ling-3.0-flash-sante:free"],
                    "modelOrder": ["inclusionai/ling-3.0-flash-sante:free"],
                },
            }]},
        },
    }
    import json as _json

    (home / "cli" / "config.json").write_text(_json.dumps(cli), encoding="utf-8")
    (home / "v2" / "config.json").write_text(_json.dumps({"provider": {}}), encoding="utf-8")
    (home / "v2" / "provider_config.json").write_text(_json.dumps(personal), encoding="utf-8")
    return personal


def test_zcode_personal_overlay_fixes_conflicting_rule(tmp_path, monkeypatch):
    """个人 provider 配置残留旧上游（同 id 不同 baseURL）时，运行时覆盖层
    必须把它纠正为 CLI 当前配置，且不改写用户文件。"""
    import json as _json
    from pathlib import Path

    home = tmp_path / "zcode"
    original = _write_zcode_fixture(home, rule_base="https://openrouter.ai/api/v1/chat/completions")
    monkeypatch.setenv("A4AGENT_ZCODE_HOME", str(home))
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(task_engines, "resolve_runtime", lambda tool: None)

    env = task_engines.zcode_runtime_env()
    overlay = env.get("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE")
    assert overlay, "冲突未被修复"
    rule = _json.loads(Path(overlay).read_text(encoding="utf-8"))[
        "config"]["providerConfigRules"]["providerRules"][0]
    assert rule["providerName"] == "opencodego"
    assert rule["config"]["api"]["type"] == "anthropic-messages"
    assert rule["config"]["api"]["baseUrl"] == "https://opencode.ai/zen/go/v1"
    assert rule["config"]["access"]["apiKey"] == "sk-new"
    assert rule["config"]["modelOrder"] == ["deepseek-v4-flash"]
    # 用户原文件保持原样
    kept = _json.loads((home / "v2" / "provider_config.json").read_text(encoding="utf-8"))
    assert kept["config"]["providerConfigRules"]["providerRules"][0]["providerName"] == "OpenRouter"
    assert original["config"]["providerConfigRules"]["providerRules"][0]["providerName"] == "OpenRouter"


def test_zcode_personal_overlay_skips_when_consistent(tmp_path, monkeypatch):
    home = tmp_path / "zcode"
    _write_zcode_fixture(home, rule_base="https://opencode.ai/zen/go/v1",
                         rule_type="anthropic-messages")
    monkeypatch.setenv("A4AGENT_ZCODE_HOME", str(home))
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(task_engines, "resolve_runtime", lambda tool: None)
    env = task_engines.zcode_runtime_env()
    assert "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE" not in env


def test_zcode_personal_overlay_hoists_active_provider(tmp_path, monkeypatch):
    """CLI 0.18 以 providerOrder[0] 决定当前供应商：当前 provider 不在首位时，
    必须生成「置顶」覆盖层，否则请求会打到列表第一个（实测旧 OpenRouter）。"""
    import json as _json
    from pathlib import Path

    home = tmp_path / "zcode"
    _write_zcode_fixture(home, rule_base="https://opencode.ai/zen/go/v1",
                         rule_type="anthropic-messages")
    personal = home / "v2" / "provider_config.json"
    doc = _json.loads(personal.read_text(encoding="utf-8"))
    doc["config"]["providerOrder"] = ["other-provider", "pid1"]
    personal.write_text(_json.dumps(doc), encoding="utf-8")
    monkeypatch.setenv("A4AGENT_ZCODE_HOME", str(home))
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(task_engines, "resolve_runtime", lambda tool: None)

    env = task_engines.zcode_runtime_env()
    overlay = env.get("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE")
    assert overlay, "未生成置顶覆盖层"
    fixed = _json.loads(Path(overlay).read_text(encoding="utf-8"))
    assert fixed["config"]["providerOrder"][0] == "pid1"


def test_build_argv_carries_working_dir(monkeypatch):
    """§6.1：四个端各自把工作目录放进 argv；dsh / pi 无目录参数（靠 cwd）。

    _run_cli 长期漏传 working_dir，这四个分支一直走空——所以这里必须逐端断言，
    且断言参数值就是传进去的那个字符串（不是「有参数」就算通过）。
    """
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: name)
    monkeypatch.setattr(task_engines, "foreign_plugin_ids", lambda path=None: [])
    workdir = r"C:\proj\示例 项目"

    claude = task_engines.build_argv("claude", "P", workdir)
    assert claude[claude.index("--add-dir") + 1] == workdir

    codex = task_engines.build_argv("codex", "P", workdir)
    assert codex[codex.index("-C") + 1] == workdir

    zcode = task_engines.build_argv("zcode", "P", workdir)
    assert zcode[zcode.index("--cwd") + 1] == workdir

    qoder = task_engines.build_argv("qoder", "P", workdir)
    assert qoder[qoder.index("-w") + 1] == workdir

    dir_flags = {"--add-dir", "-C", "--cwd", "-w"}
    for tool in ("dsh", "pi"):
        argv = task_engines.build_argv(tool, "P", workdir)
        assert not (dir_flags & set(argv)), f"{tool} 不该带目录参数：{argv}"

    # 未传工作目录时，任何端都不得凭空加上目录参数
    for tool in ("claude", "codex", "zcode", "qoder", "dsh", "pi"):
        argv = task_engines.build_argv(tool, "P")
        assert not (dir_flags & set(argv)), f"{tool} 空工作目录却带了目录参数：{argv}"


# ---------------- dsh headless 外部插件屏蔽 ----------------


def _profile_patch(tmp_path, body):
    path = tmp_path / "cordis.patch.yml"
    path.write_text(body, encoding="utf-8")
    return path


def test_foreign_plugin_ids_only_picks_relative_paths(tmp_path):
    path = _profile_patch(tmp_path, """
- insert:
    - id: dsh-hook
      name: "../../../../../ProgramMine/a4phone/dsh/lib/index.js"
- insert:
    - id: timer
      name: "@deepseek-ai/cordis-plugin-timer"
""")
    assert task_engines.foreign_plugin_ids(path) == ["dsh-hook"]


def test_foreign_plugin_ids_tolerates_missing_or_broken_file(tmp_path):
    assert task_engines.foreign_plugin_ids(tmp_path / "nope.yml") == []
    path = _profile_patch(tmp_path, "\t- 坏缩进: [")
    assert task_engines.foreign_plugin_ids(path) == []


def test_dsh_argv_carries_suppress_overlay(tmp_path, monkeypatch):
    """profile 里有外部 hook 时，下发命令带 --patch 覆盖层且只禁用那些条目。"""
    profile = _profile_patch(
        tmp_path,
        '- insert:\n    - id: dsh-hook\n      name: "../../../ProgramMine/a4phone/dsh/lib/index.js"\n',
    )
    monkeypatch.setattr(task_engines, "dsh_profile_patch_path", lambda: profile)
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: "dsh")
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))

    import yaml

    argv = task_engines.build_argv("dsh", "跑一下测试")
    assert argv[:3] == ["dsh", "--profile", "headless"]
    assert argv[-1] == "跑一下测试"
    overlay = argv[argv.index("--patch") + 1]
    assert yaml.safe_load(open(overlay, encoding="utf-8")) == [{"id": "dsh-hook", "disabled": True}]
    assert "a4agent 自动生成" in open(overlay, encoding="utf-8").read()


def test_dsh_model_lock_uses_process_only_overlay(tmp_path, monkeypatch):
    import yaml

    home = tmp_path / ".dsh"
    desktop = home / "profiles" / "desktop" / "cordis.patch.yml"
    desktop.parent.mkdir(parents=True)
    desktop.write_text(
        json.dumps([{
            "id": "llm-pi-ai",
            "config": {"providers": {"dots": {
                "apiKeyEnv": "DOTS_API_KEY",
                "api": "openai-completions",
                "baseURL": "https://example.invalid/v1",
                "models": [{"id": "dots3-note-prev", "contextWindow": 512000}],
            }}},
        }]),
        encoding="utf-8",
    )
    monkeypatch.setattr(config_manager, "dsh_home", lambda: home)
    monkeypatch.setattr(config_manager, "dsh_settings_path", lambda: home / "settings.yaml")
    monkeypatch.setattr(task_engines, "dsh_profile_patch_path",
                        lambda: home / "profiles" / "headless" / "cordis.patch.yml")
    monkeypatch.setattr(task_engines, "foreign_plugin_ids", lambda path=None: ["external-hook"])
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: "dsh")
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))

    argv = task_engines.build_argv("dsh", "P", model="dots/dots3-note-prev")

    patches = [argv[i + 1] for i, value in enumerate(argv[:-1]) if value == "--patch"]
    assert len(patches) == 2
    assert yaml.safe_load(open(patches[0], encoding="utf-8")) == [
        {"id": "external-hook", "disabled": True},
    ]
    body = yaml.safe_load(Path(patches[1]).read_text(encoding="utf-8"))
    assert body[0]["id"] == "settings"
    assert "disabled" not in body[0]
    assert body[0]["config"]["watch"] is False
    settings_path = Path(body[0]["config"]["path"])
    settings = yaml.safe_load(settings_path.read_text(encoding="utf-8"))
    assert settings["agent-default-model"] == {"provider": "dots", "model": "dots3-note-prev"}
    assert settings["llm-pi-ai"]["providers"]["dots"]["apiKeyEnv"] == "DOTS_API_KEY"
    assert settings["llm-pi-ai"]["providers"]["dots"]["streamIdleTimeoutMs"] == 900000
    assert settings["llm-pi-ai"]["providers"]["dots"]["retryPolicy"] == {
        "mode": "normal",
        "maxRetries": 3,
        "retryableCodes": [
            "EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT", "PI_AI_ERROR",
        ],
        "backoff": {"initialDelayMs": 1000, "maxDelayMs": 5000, "jitterRatio": 0.1},
    }
    assert body[1]["config"] == {"provider": "dots", "model": "dots3-note-prev"}
    assert argv[-1] == "P"

    second = task_engines.build_argv("dsh", "P", model="dots/dots3-note-prev")
    second_patches = [Path(second[i + 1]) for i, value in enumerate(second[:-1]) if value == "--patch"]
    second_patch = second_patches[-1]
    assert second_patch.parent != settings_path.parent
    task_engines.cleanup_dsh_model_overlay(second)
    task_engines.cleanup_dsh_model_overlay(argv)
    assert not settings_path.parent.exists()
    assert not second_patch.parent.exists()


def test_dsh_model_lock_preserves_settings_and_merges_provider(tmp_path, monkeypatch):
    import yaml

    home = tmp_path / ".dsh"
    desktop = home / "profiles" / "desktop" / "cordis.patch.yml"
    desktop.parent.mkdir(parents=True)
    desktop.write_text(json.dumps([{
        "id": "llm-pi-ai",
        "config": {"providers": {"dots": {
            "apiKeyEnv": "DOTS_API_KEY",
            "api": "openai-completions",
            "baseURL": "https://base.invalid/v1",
            "models": [{"id": "dots3-note-prev", "contextWindow": 512000}],
            "retryPolicy": {
                "mode": "normal",
                "maxRetries": 1,
                "retryableCodes": ["SERVER"],
                "backoff": {"initialDelayMs": 250, "maxDelayMs": 1000, "jitterRatio": 0},
            },
        }}},
    }]), encoding="utf-8")
    settings_path = home / "settings.yaml"
    settings_path.write_text(json.dumps({
        "permission": {"defaultPreset": "workspace-write"},
        "llm-pi-ai": {"providers": {"dots": {"baseURL": "https://override.invalid/v1"}}},
    }), encoding="utf-8")
    monkeypatch.setattr(config_manager, "dsh_home", lambda: home)
    monkeypatch.setattr(config_manager, "dsh_settings_path", lambda: settings_path)
    monkeypatch.setattr(task_engines, "dsh_profile_patch_path",
                        lambda: home / "profiles" / "headless" / "cordis.patch.yml")
    monkeypatch.setattr(task_engines, "foreign_plugin_ids", lambda path=None: [])
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: "dsh")
    monkeypatch.setenv("A4AGENT_DATA_DIR", str(tmp_path / "data"))

    argv = task_engines.build_argv("dsh", "P", model="dots/dots3-note-prev")
    patch_path = Path([argv[i + 1] for i, value in enumerate(argv[:-1]) if value == "--patch"][-1])
    body = yaml.safe_load(patch_path.read_text(encoding="utf-8"))
    generated = yaml.safe_load(Path(body[0]["config"]["path"]).read_text(encoding="utf-8"))
    provider = generated["llm-pi-ai"]["providers"]["dots"]
    assert generated["permission"] == {"defaultPreset": "workspace-write"}
    assert provider["apiKeyEnv"] == "DOTS_API_KEY"
    assert provider["baseURL"] == "https://override.invalid/v1"
    assert provider["models"][0]["id"] == "dots3-note-prev"
    assert provider["retryPolicy"] == {
        "mode": "normal",
        "maxRetries": 1,
        "retryableCodes": ["SERVER"],
        "backoff": {"initialDelayMs": 250, "maxDelayMs": 1000, "jitterRatio": 0},
    }
    task_engines.cleanup_dsh_model_overlay(argv)


def test_dsh_model_lock_rejects_credential_headers(tmp_path, monkeypatch):
    home = tmp_path / ".dsh"
    desktop = home / "profiles" / "desktop" / "cordis.patch.yml"
    desktop.parent.mkdir(parents=True)
    desktop.write_text(json.dumps([{
        "id": "llm-pi-ai",
        "config": {"providers": {"dots": {
            "apiKeyEnv": "DOTS_API_KEY",
            "api": "openai-completions",
            "baseURL": "https://example.invalid/v1",
            "headers": {"X-API-Key": "secret-value"},
            "models": [{"id": "dots3-note-prev"}],
        }}},
    }]), encoding="utf-8")
    monkeypatch.setattr(config_manager, "dsh_home", lambda: home)
    monkeypatch.setattr(config_manager, "dsh_settings_path", lambda: home / "settings.yaml")
    monkeypatch.setattr(task_engines, "dsh_profile_patch_path",
                        lambda: home / "profiles" / "headless" / "cordis.patch.yml")
    with pytest.raises(ValueError, match="headers 含凭据"):
        task_engines.write_dsh_model_overlay("dots/dots3-note-prev", tmp_path / "patch.yml")


def test_dsh_model_lock_rejects_unknown_provider(tmp_path, monkeypatch):
    home = tmp_path / ".dsh"
    home.mkdir()
    monkeypatch.setattr(config_manager, "dsh_home", lambda: home)
    monkeypatch.setattr(config_manager, "dsh_settings_path", lambda: home / "settings.yaml")
    monkeypatch.setattr(task_engines, "dsh_profile_patch_path",
                        lambda: home / "profiles" / "headless" / "cordis.patch.yml")
    with pytest.raises(ValueError, match="未找到供应商"):
        task_engines.resolve_dsh_model("missing/model")


def test_model_lock_is_rejected_for_non_dsh(monkeypatch):
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: name)
    with pytest.raises(ValueError, match="仅 DSH"):
        task_engines.build_argv("pi", "P", model="dots/dots3-note-prev")


def test_build_argv_refuses_uninstalled_engine(monkeypatch):
    monkeypatch.setattr(task_engines.shutil, "which", lambda name: None)
    with pytest.raises(ValueError):
        task_engines.build_argv("pi", "x")


# ---------------- pi JSONL 解析 ----------------


def _pi_line(**kw):
    return json.dumps(kw, ensure_ascii=False)


def test_parse_pi_success_with_usage():
    stdout = "\n".join(
        [
            _pi_line(type="session", version=3, id="abc", cwd="C:/tmp"),
            _pi_line(type="agent_start"),
            _pi_line(
                type="message_end",
                message={
                    "role": "assistant",
                    "content": [{"type": "text", "text": "任务已完成"}],
                    "stopReason": "stop",
                    "usage": {"input": 120, "output": 30, "totalTokens": 150, "cost": {"total": 0.002}},
                },
            ),
            _pi_line(type="turn_end", message={"role": "assistant", "content": []}),
            "not-json noise line",
        ]
    )
    out = task_engines.parse_output("pi", stdout, 0)
    assert out["ok"] is True
    assert out["text"] == "任务已完成"
    assert out["usage"]["output"] == 30
    assert out["usage"]["cost"] == pytest.approx(0.002)


def test_parse_pi_detects_model_error_despite_zero_exit():
    """pi 连接失败仍可能退出码 0：成败以最后一条 assistant 消息的 stopReason 为准。"""
    events = [
        _pi_line(
            type="message_end",
            message={"role": "assistant", "content": [], "stopReason": "error", "errorMessage": "Connection error."},
        ),
        _pi_line(type="auto_retry_start", attempt=1, maxAttempts=3, delayMs=2000),
        _pi_line(type="auto_retry_start", attempt=2, maxAttempts=3, delayMs=4000),
        _pi_line(
            type="message_end",
            message={"role": "assistant", "content": [], "stopReason": "error", "errorMessage": "Connection error."},
        ),
        _pi_line(type="auto_retry_end", success=False, attempt=3, finalError="Connection error."),
        _pi_line(type="agent_settled"),
    ]
    out = task_engines.parse_output("pi", "\n".join(events), 0)
    assert out["ok"] is False
    assert out["error"] == "Connection error."


def test_parse_pi_recovers_after_intermediate_retry_error():
    """重试环里每条消息都带 errorMessage：某次成功后必须以最后一条为准，不能误判失败。"""
    events = [
        _pi_line(
            type="message_end",
            message={"role": "assistant", "content": [], "stopReason": "error", "errorMessage": "Connection error."},
        ),
        _pi_line(type="auto_retry_start", attempt=1, maxAttempts=3, delayMs=2000),
        _pi_line(
            type="message_end",
            message={
                "role": "assistant",
                "content": [{"type": "text", "text": "重试后成功"}],
                "stopReason": "stop",
                "errorMessage": "Connection error.",
            },
        ),
        _pi_line(type="auto_retry_end", success=True, attempt=1),
    ]
    out = task_engines.parse_output("pi", "\n".join(events), 0)
    assert out["ok"] is True
    assert out["text"] == "重试后成功"
    assert out["error"] == ""


def test_parse_pi_aborted_is_failure():
    out = task_engines.parse_output(
        "pi",
        _pi_line(type="message_end", message={"role": "assistant", "content": [], "stopReason": "aborted"}),
        0,
    )
    assert out["ok"] is False and out["error"]


def test_parse_pi_collects_multi_turn_text():
    stdout = "\n".join(
        [
            _pi_line(
                type="message_end",
                message={"role": "assistant", "content": [{"type": "text", "text": "先看目录"}], "stopReason": "toolUse"},
            ),
            _pi_line(type="message_end", message={"role": "user", "content": [{"type": "text", "text": "工具结果"}]}),
            _pi_line(
                type="message_end",
                message={"role": "assistant", "content": [{"type": "text", "text": "结论：没问题"}], "stopReason": "stop"},
            ),
        ]
    )
    out = task_engines.parse_output("pi", stdout, 0)
    assert out["ok"] is True
    assert out["text"] == "先看目录\n\n结论：没问题"


def test_parse_pi_empty_output_is_failure():
    out = task_engines.parse_output("pi", "", 0)
    assert out["ok"] is False
    assert "无文本产出" in out["error"]


def test_parse_pi_text_mode_output_is_accepted():
    """文本模式不会产生任何 JSON 事件：stdout 就是最终答复，不能判「无文本产出」。"""
    out = task_engines.parse_output("pi", "已按 bili-news-index 技能跑完一轮，产出 outputs/INDEX.md。", 0)
    assert out["ok"] is True
    assert out["text"].startswith("已按 bili-news-index")


def test_parse_pi_json_events_without_text_still_fail():
    """文本兜底只对「零 JSON 事件」生效：JSONL 里没有文本仍然算失败。"""
    stdout = _pi_line(
        type="message_end",
        message={"role": "assistant", "content": [], "stopReason": "stop"},
    )
    out = task_engines.parse_output("pi", stdout, 0)
    assert out["ok"] is False
    assert "无文本产出" in out["error"]


# ---------------- 直出型引擎解析 ----------------


def test_parse_flat_plain_text_and_json_field():
    ok = task_engines.parse_output("dsh", "跑完了，一切正常", 0)
    assert ok["ok"] is True and ok["text"] == "跑完了，一切正常"

    js = json.dumps({"response": "结构化结果", "other": 1}, ensure_ascii=False)
    parsed = task_engines.parse_output("dsh", js, 0)
    assert parsed["text"] == "结构化结果"

    failed = task_engines.parse_output("dsh", "", 2)
    assert failed["ok"] is False and "退出码 2" in failed["error"]


def test_parse_flat_crash_summary_uses_real_error_line():
    """本机 dsh 真实失败：摘要要带上它自己的 Error 行，而不是只说「退出码 1」。"""
    raw = (
        'file:///C:/Users/x/dsh-app-boot/lib/index.js:1187\n'
        '\t\tthrow new Error(`${binName}: ${stage}: ${detail}${stack}`, { cause });\n'
        '      ^\n\n'
        'Error: dsh: plugin tree failed to load: dsh: 1 entry did not activate\n'
        '../../ProgramMine/a4phone/dsh/lib/index.js: pending (waiting for service: workspaceRegistry)\n'
        '    at boot (file:///C:/Users/x/dsh-app-boot/lib/index.js:1187:9)\n'
    )
    out = task_engines.parse_output("dsh", raw, 1)
    assert out["ok"] is False
    assert "plugin tree failed to load" in out["error"]
    assert "node:internal" not in out["error"]


def test_parse_flat_summary_falls_back_to_first_line():
    """无英文特征词的一行式失败（本机 dsh 实测）也要进摘要。"""
    raw = '\ndsh: AUTH: upstream HTTP 403: {"error_type":"governance.dots_platform_key_not_allowed"}\n'
    out = task_engines.parse_output("dsh", raw, 1)
    assert out["ok"] is False
    assert "dots_platform_key_not_allowed" in out["error"]


def test_healthy_probe_output_is_not_treated_as_crash():
    """版本号里没有错误特征词也不能被当成崩溃——摘要用的宽松回退不能污染探测。"""
    done = type("R", (), {"stdout": "1.0.2\n", "stderr": ""})()
    assert task_engines._crash_line(done) == ""
    assert task_engines._failure_summary(["1.0.2"]) == "1.0.2"


# ---------------- v0.5.1：六端覆盖 + v0.6.0：OpenCode 接入 ----------------


def test_engines_cover_all_supported_tools():
    """任务下发覆盖七个确认支持无头调用的目标。"""
    assert task_engines.ENGINES == ("claude", "codex", "zcode", "qoder", "dsh", "pi", "opencode")
    for tool in task_engines.ENGINES:
        assert tool in task_engines.ENGINE_LABELS
        assert tool in task_engines.CONFIG_HINTS
        if tool not in task_engines.HTTP_ENGINES:
            assert tool in task_engines._YOLO_FLAG


def test_opencode_is_http_engine_not_cli():
    """OpenCode 走 HTTP 会话而非命令行：argv 与文本解析都要明确拒绝。

    这条约束是防止后续维护者把 opencode 塞回 _SHIM/_YOLO_FLAG——那会在运行时
    才发现没有命令可用，或更糟：拿 CLI 方式跑却丢了会话级权限与 outcome。
    """
    assert "opencode" in task_engines.HTTP_ENGINES
    assert "opencode" not in task_engines._SHIM
    with pytest.raises(ValueError):
        task_engines.build_argv("opencode", "PROMPT")
    with pytest.raises(ValueError):
        task_engines.parse_output("opencode", "{}", 0)


def test_opencode_runtime_has_no_argv():
    """resolve_runtime 对 opencode 返回 HTTP 规格，argv_prefix 必须为空。"""
    runtime = task_engines.resolve_runtime("opencode")
    assert runtime is not None
    assert runtime["http"] is True
    assert runtime["argv_prefix"] == []


def test_qoder_command_name_has_fallback():
    """官方文档写 qodercli、博客写 qoder，两个名字都要探测。"""
    assert "qodercli" in task_engines._SHIM["qoder"]
    assert "qoder" in task_engines._SHIM["qoder"]


def test_build_argv_is_headless_and_preauthorized(monkeypatch):
    """命令行端都必须：无头入口 + 结构化输出 + 权限预授权。

    无人值守下没有审批人，不预授权会卡死或被直接拒绝——这是实测踩过的坑。
    HTTP_ENGINES 不在此列（OpenCode 用会话级 permissions 免审批）。
    """
    monkeypatch.setattr(task_engines, "resolve_command", lambda tool: f"/bin/{tool}")
    for tool in [t for t in task_engines.ENGINES if t not in task_engines.HTTP_ENGINES]:
        argv = task_engines.build_argv(tool, "PROMPT")
        joined = " ".join(argv)
        assert "PROMPT" in joined
        if tool == "dsh":
            # dsh 的 headless profile 本身就是官方无头入口，无需额外预授权
            assert "--profile" in argv
            continue
        yolo = task_engines._YOLO_FLAG[tool]
        assert yolo, f"{tool} 未声明权限预授权参数"
        assert all(flag in argv for flag in yolo), (
            f"{tool} 权限预授权参数未落到命令里：{joined}"
        )


def test_build_argv_json_output_per_tool():
    """结构化输出是解析产出与用量的前提，逐端确认。"""
    monkey = task_engines
    orig = monkey.resolve_command
    monkey.resolve_command = lambda tool: f"/bin/{tool}"
    try:
        assert "--output-format" in " ".join(monkey.build_argv("claude", "P"))
        assert "--json" in " ".join(monkey.build_argv("codex", "P"))
        assert "--json" in " ".join(monkey.build_argv("zcode", "P"))
        assert "-o" in monkey.build_argv("qoder", "P")
        assert "--mode" in monkey.build_argv("pi", "P")
    finally:
        monkey.resolve_command = orig


def test_parse_claude_json():
    raw = ('{"type":"result","subtype":"success","result":"已完成","is_error":false,'
           '"total_cost_usd":0.003,"usage":{"input_tokens":1500,"output_tokens":420}}')
    out = task_engines.parse_output("claude", raw, 0)
    assert out["ok"] is True
    assert out["text"] == "已完成"
    assert out["usage"]["input"] == 1500
    assert out["usage"]["output"] == 420
    assert out["usage"]["cost"] == 0.003


def test_parse_claude_is_error_flag_catches_silent_failure():
    """退出码 0 但 is_error=true 必须判失败，否则会把失败当成功交付。"""
    raw = '{"type":"result","is_error":true,"result":"上游拒绝"}'
    out = task_engines.parse_output("claude", raw, 0)
    assert out["ok"] is False
    assert "上游拒绝" in out["error"]


def test_parse_zcode_json():
    raw = ('{"sessionId":"s1","provider":"openai-compatible:deepseek","model":"m",'
           '"text":"已修复","usage":{"inputTokens":100,"outputTokens":20,'
           '"totalTokens":120},"stopReason":"end_turn"}')
    out = task_engines.parse_output("zcode", raw, 0)
    assert out["ok"] is True
    assert out["text"] == "已修复"
    assert out["usage"]["totalTokens"] == 120


def test_parse_zcode_stop_reason_error():
    raw = '{"text":"","stopReason":"error","errorMessage":"上游403"}'
    out = task_engines.parse_output("zcode", raw, 0)
    assert out["ok"] is False
    assert "上游403" in out["error"]


def test_parse_codex_jsonl_picks_agent_message():
    raw = "\n".join([
        '{"type":"thread.started","thread_id":"t1"}',
        '{"type":"item.completed","item":{"type":"command_execution","command":"ls"}}',
        '{"type":"item.completed","item":{"type":"agent_message","text":"仓库含 3 个目录"}}',
        '{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":50}}',
    ])
    out = task_engines.parse_output("codex", raw, 0)
    assert out["ok"] is True
    assert out["text"] == "仓库含 3 个目录"
    # 进度类事件必须被忽略，不能混进产出
    assert "command_execution" not in out["text"]
    assert out["usage"]["output"] == 50


def test_parse_codex_turn_failed():
    out = task_engines.parse_output("codex", '{"type":"turn.failed","message":"模型不可用"}', 0)
    assert out["ok"] is False
    assert "模型不可用" in out["error"]


def test_parse_qoder_json():
    out = task_engines.parse_output("qoder", '{"result":"done"}', 0)
    assert out["ok"] is True
    assert out["text"] == "done"


def test_parse_non_json_output_degrades_to_text():
    """引擎没吐 JSON（如模型返回裸文本）时按纯文本收，而不是判失败。"""
    out = task_engines.parse_output("claude", "直接一段文字", 0)
    assert out["ok"] is True
    assert out["text"] == "直接一段文字"
