"""下发前预检：引擎可用 → 配置就绪 → 真实连通。

预检在 POST /tasks 内同步完成，任一步失败即不入队，并把自然语言
原因回给前端。

v0.5.1 的关键转变：第二、三步不再比对 a4agent 自己写入的托管配置
（a4a_p* 条目 / llm-deepseek 段），改为读取**用户自己在应用内配置的内容**，
并用一次真实的最小无头调用来验证「能不能真跑」。

这样做的原因：dsh / ZCode / pi / Qoder 都自带完整供应商界面，用户在那边
配的任意组合本工具无从预知（也无需预知）。字段比对只会把「配置得和我
不一样」误判成不可用；而真实调用则不管怎么配都能给出诚实答案。

注意「预检通过 ≡ 任务将以该配置执行」依然不成立：预检跑的是一次独立调用，
正式任务读的是引擎自己的实时配置（用户可能中途改了）。措辞因此只承诺
「已检测引擎可用」。
"""
import json
import os
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from . import config_manager, task_engines
from .openai_proxy import PROXY_PORT_END, PROXY_PORT_START

TIMEOUT_SECONDS = 8
# 预检总预算：三步耗时叠加的硬上限。第三步实测单次就有 90s 上限，OpenCode
# 失败还会按候选模型逐个重试（每次至多 ~4 分钟），没有总预算时最坏可挂
# 20 分钟级——下发请求一直占着线程池线程不返回。
TOTAL_BUDGET_SECONDS = 300
# 本地翻译代理的端口区间（与 openai_proxy 的钉定保持同一来源）
_PROXY_PORTS = range(PROXY_PORT_START, PROXY_PORT_END + 1)

_STEPS = (("engine", "引擎可用"), ("config_sync", "配置就绪"), ("reachability", "真实连通"))


def _base(url: str) -> str:
    return str(url or "").rstrip("/")


def _host_port(url: str) -> tuple:
    from urllib.parse import urlparse

    p = urlparse(str(url or ""))
    return (p.hostname or "").lower(), p.port


def _http(method: str, url: str, headers: dict, body: dict | None = None) -> tuple:
    """返回 (状态码, 响应文本)；网络层异常抛 urllib.error.URLError 由调用方归类。"""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
            return int(resp.status), (resp.read() or b"").decode("utf-8", "replace")[:400]
    except urllib.error.HTTPError as e:
        return int(e.code), (e.read() or b"").decode("utf-8", "replace")[:400]


def check_service(provider, api_key: str, model: str = "") -> dict:
    """服务商连通性：云端最小请求；本地服务与翻译代理只做探活。

    model 必须用生效方案的真实模型名：Anthropic 协议对缺模型名直接回 400，
    写 None/占位值会把「连通」误判成「暂不可达」。
    """
    base = _base(provider.api_base)
    host, port = _host_port(base)
    loopback = host in ("127.0.0.1", "localhost", "::1")

    if loopback and port in _PROXY_PORTS:
        running = _proxy_alive(port)
        return {
            "ok": running,
            "detail": f"本地翻译代理 :{port} " + ("运行中" if running else "未运行，请先切换一次配置方案"),
        }
    if loopback:
        # 本地模型（llama-server）：不要求 Key，探 /v1/models 即可
        try:
            status, _ = _http("GET", f"{base}/models", {"Authorization": f"Bearer {api_key or 'none'}"})
        except (urllib.error.URLError, OSError) as e:
            return {"ok": False, "detail": f"本地推理服务未启动（{base}：{getattr(e, 'reason', e)}）"}
        return {
            "ok": status // 100 == 2,
            "detail": f"本地推理服务 {base} 响应 {status}" + ("" if status // 100 == 2 else "，请确认服务已启动"),
        }

    if provider.api_type == "anthropic":
        url, method, body = (
            f"{base}/v1/messages",
            "POST",
            {"model": model, "max_tokens": 1, "messages": [{"role": "user", "content": "ping"}]},
        )
        headers = {
            "content-type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }
    else:
        url, method, body, headers = f"{base}/models", "GET", None, {"Authorization": f"Bearer {api_key}"}

    try:
        status, text = _http(method, url, headers, body)
    except urllib.error.URLError as e:
        return {"ok": False, "detail": f"服务商暂不可达（{getattr(e, 'reason', e)}）"}
    except OSError as e:
        return {"ok": False, "detail": f"服务商暂不可达（{e}）"}

    if status in (401, 403):
        return {"ok": False, "detail": "密钥无效或已过期，请在「供应商管理」里更新 API Key"}
    if status // 100 != 2 and provider.api_type != "anthropic":
        # 部分 OpenAI 兼容服务不实现 /models：退一次最小 chat 请求再判
        try:
            body = {"model": model, "max_tokens": 1, "messages": [{"role": "user", "content": "ping"}]}
            status, text = _http("POST", f"{base}/chat/completions", headers, body)
        except (urllib.error.URLError, OSError) as e:
            return {"ok": False, "detail": f"服务商暂不可达（{getattr(e, 'reason', e)}）"}
    if status in (401, 403):
        return {"ok": False, "detail": "密钥无效或已过期，请在「供应商管理」里更新 API Key"}
    if status // 100 != 2:
        return {"ok": False, "detail": f"服务商暂不可达（HTTP {status}）"}
    return {"ok": True, "detail": f"{provider.name} 响应正常（HTTP {status}）"}


def _proxy_alive(port: int) -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(1.5)
        return s.connect_ex(("127.0.0.1", int(port))) == 0


def _read_user_config_signal(tool: str) -> tuple[bool, str]:
    """读用户自己配的配置，判断「是否已配好服务商与模型」。

    与 v0.5.1 之前的关键差异：这里读的是**用户自己在应用内配的配置**，
    而不是 a4agent 写入的托管条目（a4a_p* / llm-deepseek 段）。因此本步骤
    只做粗粒度的就绪判断，不比对任何具体服务商或模型名——那是用户自己的
    自由度，本工具无权也不必去评判。

    返回 (是否读到配置, 补充说明)。读不到明文配置时返回 (False, 说明)，
    交由调用方如实告知用户「无法校验」，而不是假装通过。
    """
    from . import task_engines

    hint = task_engines.CONFIG_HINTS.get(tool, "")
    try:
        if tool == "claude":
            settings = config_manager.read_settings()
            env = settings.get("env") if isinstance(settings.get("env"), dict) else {}
            ok = bool(env.get("ANTHROPIC_BASE_URL") and env.get("ANTHROPIC_AUTH_TOKEN"))
            if ok:
                # 指向本地翻译代理（openai 供应商）而代理未运行时，实测必然挂满
                # 90s 超时；这里先自愈一次，堵住「应用重启后忘记再切一次配置」
                # 的坑（启动时也会自动拉起，此处兜底运行中代理被停掉的情形）
                detail = "已在 ~/.claude/settings.json 配置"
                try:
                    host, port = _host_port(str(env.get("ANTHROPIC_BASE_URL") or ""))
                    if (host in ("127.0.0.1", "localhost", "::1") and port in _PROXY_PORTS
                            and not _proxy_alive(port)):
                        from . import proxy_standalone

                        info = proxy_standalone.ensure_proxy_and_sync()
                        if int(info.get("port") or 0) == int(port):
                            detail = f"本地翻译代理 :{port} 未在运行，已自动拉起"
                        else:
                            return False, (
                                f"本地翻译代理未在运行且端口已变化（配置 :{port}，"
                                f"实际 :{info.get('port')}），请到「配置方案」重新切换一次"
                            )
                except Exception as e:  # noqa: BLE001 - 自愈失败按未就绪处理，原因写清
                    return False, f"本地翻译代理未在运行且自动拉起失败（{e}），请到「配置方案」重新切换一次"
                return True, detail
            return False, f"请先在 {hint}"
        if tool == "codex":
            cfg = config_manager.read_codex_settings()
            ok = bool(cfg.get("model_provider") and cfg.get("model"))
            return ok, (f"当前模型 {cfg.get('model')}" if ok else f"请先在 {hint}")
        if tool == "zcode":
            cli = config_manager.read_zcode_cli_config()
            providers = cli.get("provider") if isinstance(cli.get("provider"), dict) else {}
            ok = bool(cli.get("model") and providers)
            return ok, (f"当前模型 {cli.get('model')}" if ok else f"请先在 {hint}")
        if tool == "pi":
            models = config_manager.read_pi_models_config()
            settings = config_manager.read_pi_settings()
            providers = models.get("providers") if isinstance(models.get("providers"), dict) else {}
            pid = str(settings.get("defaultProvider") or "")
            entry = providers.get(pid) if pid else None
            ok = isinstance(entry, dict) and bool(entry.get("baseUrl"))
            return ok, (
                f"当前 {pid or '（未选）'} / {settings.get('defaultModel') or '（未选）'}"
                if ok else f"请先在 {hint}"
            )
        if tool == "dsh":
            # dsh 的供应商/凭据存全局文档，settings.yaml 缺失不代表不可用
            # （实测可能照样能跑）——读不到就不判死，交由实测给出真实原因
            settings = config_manager.read_dsh_settings()
            ns = settings.get("llm-pi-ai") if isinstance(settings, dict) else None
            providers = ns.get("providers") if isinstance(ns, dict) else None
            if isinstance(providers, dict) and providers:
                return True, f"已配 {len(providers)} 个供应商"
            return True, "全局设置未读取到，跳过就绪判断，以实测结果为准"
        if tool == "qoder":
            # Qoder 的模型配置在 ~/.qoder/.models/<uid>/ 下经 WASM 按机器码
            # 加密，本工具读不到内容：不能据此判「未就绪」（那会短路第三步
            # 实测，qoder 任务将永远无法下发），就绪与否交由实测给出真实答案
            return True, "配置经专有加密无法读取，跳过就绪判断，以实测结果为准"
        if tool == "opencode":
            # 服务端有一份权威的模型清单（GET /api/model）。这里不比对用户选了
            # 哪个模型——那是用户的自由度——只确认「至少有一个可用模型」。
            #
            # ⚠️ 实测坑：enabled=true **不等于能用**。本机清单首项 exo-free 已
            # 废弃，服务端仍标 enabled=true，真跑才报 provider.invalid-request。
            # 因此这里只作为「有没有配」的粗判，废弃一类问题交给第三步实测暴露，
            # 不在此处宣称「模型可用」。
            from . import opencode_client

            base, password = opencode_client.resolve_connection()
            data = opencode_client.api("GET", "/api/model", base_url=base, password=password,
                                       timeout=TIMEOUT_SECONDS)
            rows = (data or {}).get("data") if isinstance(data, dict) else None
            if isinstance(rows, list) and rows:
                return True, f"服务端列出 {len(rows)} 个模型（是否真正可用以下一步实测为准）"
            return False, "OpenCode 服务端没有可用模型，请在 OpenCode 里完成模型配置"
    except Exception as e:  # 读配置失败不应让整个预检崩掉
        return False, f"读取 {tool} 配置失败（{e}），请以实测结果为准"
    return False, f"请先在 {hint}"


def smoke_env(tool: str) -> dict:
    """实测子进程的环境：与正式执行共用 task_engines.engine_env 同一份构造。"""
    return task_engines.engine_env(tool)


def _capture_run(argv: list, timeout: int, env: dict) -> tuple:
    """跑子进程并合并捕获输出；超时按进程树杀。返回 (退出码, 合并文本, 是否超时)。

    用临时文件而非管道：Windows 上引擎会派生子进程，超时后只杀直接子进程时，
    孙进程仍持有管道句柄，communicate() 等不到 EOF——下发请求会挂死
    （实测 codex 曾 240s 无响应）。文件句柄没有这个问题。
    """
    stdout_tmp = tempfile.TemporaryFile()
    stderr_tmp = tempfile.TemporaryFile()
    timed_out = False
    proc = subprocess.Popen(
        argv,
        stdout=stdout_tmp,
        stderr=stderr_tmp,
        stdin=subprocess.DEVNULL,
        cwd=str(Path.home()),
        env=env,
        creationflags=_no_window(),
    )
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        from .task_runner import _kill_tree

        _kill_tree(proc)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:  # 极端情况：强杀兜底
            proc.kill()
    if timed_out:
        stdout_tmp.close()
        stderr_tmp.close()
        return -1, "", True

    def _slurp(handle) -> str:
        handle.seek(0)
        return handle.read().decode("utf-8", "replace")

    merged = _slurp(stdout_tmp)
    # stderr 必须一起喂给解析器：引擎的失败原因（401/404/模型不存在等）
    # 通常打在 stderr，只给 stdout 会让用户只看到「退出码 1」而不知原因。
    # task_runner._run_cli 也是把两者合并落盘后再解析，两处保持一致。
    err_text = _slurp(stderr_tmp)
    if err_text.strip():
        merged = f"{merged}\n{err_text}"
    stdout_tmp.close()
    stderr_tmp.close()
    return int(proc.returncode if proc.returncode is not None else -1), merged, False


def smoke_run(tool: str, timeout: int = 90, deadline: float | None = None,
              model_lock: str = "") -> dict:
    """真实跑一次最小无头调用，验证「能不能真用」。

    这是解耦后的核心：不再比对配置字段，而是直接验证引擎能否用用户自己的
    配置完成一次真实往返。配置对不对、密钥有效没、模型名拼写、网络通不通
    ——一次调用全都会暴露出来，比任何字段比对都可靠。

    deadline 是可选的总预算（time.monotonic 时刻）：传入后单次超时会被压到
    剩余预算内，预算耗尽直接放弃实测，避免换模型重试把预检拖成分钟级挂起。

    cwd 固定为用户主目录：留空会继承 a4agent 自己的进程目录（开发时是仓库、
    打包后是安装目录），引擎会在那里读到不该读的项目配置。command 侧不再
    重复传工作目录，与 task_runner._run_cli 保持同一种处理方式。
    """
    from . import task_engines

    if deadline is not None:
        remain = deadline - time.monotonic()
        if remain <= 0:
            return {"ok": False, "detail": "预检总预算已用尽，实测未执行"}
        timeout = max(5, min(timeout, int(remain)))

    if tool in task_engines.HTTP_ENGINES:
        return _smoke_run_http(tool, timeout, deadline=deadline)

    try:
        if model_lock:
            argv = task_engines.build_argv(tool, "回复 ok 两个字即可", model=model_lock)
        else:
            argv = task_engines.build_argv(tool, "回复 ok 两个字即可")
    except ValueError as e:
        return {"ok": False, "detail": str(e)}

    try:
        code, merged, timed_out = _capture_run(argv, timeout, smoke_env(tool))
    except (OSError, subprocess.SubprocessError) as e:
        return {"ok": False, "detail": f"无法启动引擎：{e}"}
    finally:
        task_engines.cleanup_dsh_model_overlay(argv)

    if timed_out:
        return {"ok": False, "detail": f"实测超时（{timeout}s），引擎可能卡在等待输入"}
    parsed = task_engines.parse_output(tool, merged, code)
    if parsed["ok"]:
        return {"ok": True, "detail": "实测通过，引擎可用"}
    return {"ok": False, "detail": f"实测未通过：{parsed['error']}"}


def _smoke_run_http(tool: str, timeout: int, deadline: float | None = None) -> dict:
    """HTTP 引擎（OpenCode）的实测：建会话 → 等空闲 → 读终态 → 删会话。

    与 CLI 实测同口径同承诺（真的跑一次、拿到产出才算通过），只是执行载体换成
    HTTP 会话。会话用完即删，绝不在用户 OpenCode 里堆测试会话。

    deadline：换模型重试前先看剩余预算，用尽就不再发起下一次尝试。

    **实测发现的必要性**：服务端默认模型可能已废弃而清单里仍标 enabled=true，
    所以「有模型」这第二步挡不住这类故障——第三步真的跑一次、并按错误内容换
    候选模型再试，才是唯一可靠的判据。预检若在这里把废弃模型判成可用，
    用户每次下发都会失败一次才看到同样的原因。
    """
    from . import opencode_client
    from .task_runner import _model_rejected

    base, password = opencode_client.resolve_connection()

    def attempt(model) -> tuple[dict, list]:
        """跑一次实测，返回 (parsed, messages)。"""
        sid = ""
        try:
            sid = opencode_client.create_session("回复 ok 两个字即可", model=model,
                                                 base_url=base, password=password)
            idle = opencode_client.wait_idle(sid, base, password, timeout=float(timeout))
            if not idle:
                opencode_client.interrupt(sid, base, password)
                return ({"ok": False, "text": "", "usage": {},
                         "error": f"实测超时（{timeout}s），OpenCode 会话未在时限内结束"}, [])
            session = opencode_client.get_session(sid, base, password)
            messages = opencode_client.list_messages(sid, base, password)
            return (opencode_client.parse_output(messages, session), messages)
        except opencode_client.OpenCodeError as e:
            return ({"ok": False, "text": "", "error": str(e), "usage": {}}, [])
        finally:
            if sid:
                opencode_client.delete_session(sid, base, password)

    parsed, messages = attempt(None)
    if parsed["ok"]:
        return {"ok": True, "detail": "实测通过，引擎可用"}
    if not _model_rejected(parsed, messages):
        return {"ok": False, "detail": f"实测未通过：{parsed['error']}"}
    try:
        candidates = opencode_client.candidate_models(base, password)
    except opencode_client.OpenCodeError:
        candidates = []
    for model in candidates:
        if deadline is not None and time.monotonic() >= deadline:
            break  # 总预算用尽：再试也只是挂更久，如实按最后一次失败返回
        parsed, messages = attempt(model)
        if parsed["ok"]:
            return {"ok": True, "detail": f"实测通过（已避开不可用模型 {model['id']}）"}
        if not _model_rejected(parsed, messages):
            break
    return {"ok": False, "detail": f"实测未通过：{parsed['error']}"}


def _no_window() -> int:
    """桌面应用绝不能弹黑窗（与 task_engines 同一套做法）。"""
    if os.name != "nt":
        return 0
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def run(db, tool: str, provider, api_key: str, model: str,
        model_lock: str = "") -> dict:
    """执行预检，返回 {ok, reason, steps}；steps 明细入库供详情展示。

    v0.5.1 后的三步：引擎可用 → 配置就绪（读用户自己的配置）→ 真实连通
    （跑一次最小无头调用）。第三步是关键：它验证的是「能不能真跑」，而
    不是「配置字段是否等于我们写的值」，因此用户在自己应用里配的任意组合
    都能被支持，也不依赖 a4agent 的托管配置。

    第三步受 TOTAL_BUDGET_SECONDS 总预算约束：本函数在 POST /tasks 内同步
    执行，预算防止换模型重试把下发请求拖成分钟级挂起。
    """
    started = time.time()
    deadline = time.monotonic() + TOTAL_BUDGET_SECONDS
    steps = []

    t0 = time.time()
    info = task_engines.probe(tool)
    steps.append(
        {
            "name": "engine",
            "label": _STEPS[0][1],
            "ok": bool(info["installed"]),
            "detail": (f"{info['label']} {info['version']}".strip() if info["installed"] else info["error"]),
            "ms": int((time.time() - t0) * 1000),
        }
    )

    if info["installed"]:
        t0 = time.time()
        ready, ready_detail = _read_user_config_signal(tool)
        steps.append(
            {"name": "config_sync", "label": _STEPS[1][1], "ok": ready,
             "detail": ready_detail, "ms": int((time.time() - t0) * 1000)}
        )
        # 就绪判断失败时不再实测（配置都没配好，跑必然失败，徒增等待）
        if ready:
            t0 = time.time()
            live = smoke_run(
                tool, timeout=180 if model_lock else 90,
                deadline=deadline, model_lock=model_lock,
            )
            steps.append(
                {"name": "reachability", "label": _STEPS[2][1], "ok": live["ok"],
                 "detail": live["detail"], "ms": int((time.time() - t0) * 1000)}
            )

    failed = next((s for s in steps if not s["ok"]), None)
    return {
        "ok": failed is None,
        "reason": "" if failed is None else failed["detail"],
        "steps": steps,
        "ms": int((time.time() - started) * 1000),
    }
