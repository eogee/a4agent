# a4agent v0.8.2（内置 Strata 推理控制台 + 跨网被控端可用性收口 / built-in Strata console + remote-host hardening）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.2.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.2.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.2 更新内容：**

内置 Strata 推理控制台——本地模型页新增 llama.cpp / Strata 双引擎切换，捆绑官方 Strata Control：模型启停与状态、健康检查、按官方签名更新源（Ed25519 验签）查新与「确认升级 / 回滚 / 试运行」，升级保留上一代 `engine.bak-<tag>`；双引擎共用 8080 端口并双向互斥，不会同时占用。全站八处分段切换统一为白底卡片式控件。

跨网被控端（Airhand）可用性收口——被控端默认以无托盘形态（headless）由应用托管运行，启动失败自动回退托盘一次；设备页新增「更换配对码」「忘记已配对设备」（带二次确认），被控端生命周期审计可查（只记操作与结果，不含码）；`codes.json` 权限收紧为仅当前用户与 SYSTEM（去继承），被控端日志中的控制码统一脱敏。远程输入边界修复：Ctrl/Cmd+V 不再双路粘贴、指针取消或离开画布自动释放按键、焦点回落与切页兜底释放、多屏切换坐标单测覆盖。性能实测：本机 1080p 动画 30.3 fps / 862 kbps；跨网直连 1080p 动画 30.1 fps、RTT p50 ≈ 5 ms、冷启动首帧 0.4–0.8 s；「仅中转」路径实测阻断期直连 0%、恢复后自动切回直连。安装器同步修复 sidecar / 被控端组件的条件打包与暂存兜底。

质量门槛——后端全量 **1007** 测试通过；前端 TypeScript 类型检查与 vitest 通过、i18n 未命中 0；客户端 Rust **123** 测试通过；安装→冒烟→静默卸载→回滚旧版演练全部通过（被控端无托盘启动、换码、审计、WebView2 跳过分支均实测）。

**What's new in v0.8.2:**

Built-in Strata inference console — the Local Models page now switches between llama.cpp and Strata engines, bundling the official Strata Control: model start/stop and status, health checks, update discovery over the official signed feed (Ed25519), and "confirm upgrade / rollback / dry-run" — upgrades keep the previous `engine.bak-<tag>`. Both engines share port 8080 with mutual exclusion. All eight segmented switches across the UI now use the white-card control.

Remote-host (Airhand) hardening — the host now runs headless (no tray, no window) under a4agent management by default, falling back to tray mode once if it exits early; the Devices page gained "Change pairing code" and "Forget paired devices" (both with confirmation), and host lifecycle is audited (operations and outcomes only, never codes). `codes.json` permissions are tightened to the current user and SYSTEM only (inheritance removed), and control codes in host logs are redacted. Input edge cases fixed: Ctrl/Cmd+V no longer double-pastes, pointer-cancel/pointer-leave releases buttons, focus loss and page switches release everything, and multi-display coordinate mapping is unit-tested. Measured: 1080p animation at 30.3 fps / 862 kbps locally; cross-network direct 1080p animation 30.1 fps, RTT p50 ≈ 5 ms, cold first frame 0.4–0.8 s; the relay-only path was verified (0% direct while blocked, automatic switch-back after restore). The installer also fixes conditional packaging and staging fallbacks for the sidecar and host components.

Quality — full backend suite of **1007** tests green; frontend TypeScript check and vitest pass with zero i18n misses; client Rust **123** tests pass; install → smoke → silent uninstall → rollback rehearsed end to end (headless host start, code rotation, audit rows, and the WebView2 skip branch all verified).

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/94

## 校验 / Checksum

SHA256：`8B49262ABFF5609211C8F5897DC5A5A77F741B83601087365DFC51AC61168DF3`

---
