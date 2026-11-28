# a4agent v0.8.0（前端整站重写 + 任务下发七端全打通 / Full frontend rewrite + task dispatch across all seven engines）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.0.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.0.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.0 更新内容：**

前端整站重写（核心）——界面从原生 JS + layui 整体重写为 **React 单页应用**（Vite + TypeScript + Tailwind），八个功能页全部重建并对齐原有能力：配置方案、供应商管理、技能管理、MCP 管理、本地模型、任务下发、通知提醒、设备互联。统一设计体系：32px 控件族与深墨主色、28×16 Switch、56px 顶带、窗口标题栏与图标去除（品牌只保留在侧栏）、侧栏可收起、应用内确认弹窗替代系统原生对话框；任务下发页集成循环计划、任务队列、技能选择器、目录选择与模型锁。中英双语 i18n 全量覆盖（1102 条含中文文案，校验零未命中），前端静态资源随安装包内置，升级即生效无缓存残留。

任务下发全链路修复——修复一个影响所有 npm 壳引擎的关键缺陷：经 `.CMD` 壳转发时 cmd.exe 按行解析，**多行提示词在第一个换行处被截断**、壳后的 `--mode json` 等参数全部丢失（带技能的任务连用户正文都送不到模型）。现在 pi / dsh / claude / codex 一律解包为 node 或目标 exe 直连启动，彻底绕开 cmd.exe（同时消除 `<` `%` 等元字符隐患），解包失败时自动折叠换行为单行兜底。随后七端逐一打通并实测：① 应用启动时按生效配置自动拉起本地翻译代理，并把代理 token 同步到 Claude/Codex 配置（此前重启后需手动再切一次配置，否则预检 90s 超时或 401）；② 引擎环境剔除指向已死本机端口的 HTTP(S)_PROXY（死代理会把 CLI 联网重试拖死）；③ Codex 补 `--skip-git-repo-check`（主目录非 git 仓库时新版 Codex 拒启）；④ Pi 免审批参数由已移除的 `--yolo` 改为 `--approve`；⑤ Qoder 子进程剔除继承自 Qoder IDE 的 SDK entrypoint 环境变量；⑥ ZCode 补内置 provider 模板定位，并对个人 provider 配置的「同 id 旧规则冲突」与「当前供应商排序」生成运行时覆盖层（不改用户文件）；⑦ 手工下发支持 DSH 锁定模型（provider/model，与循环任务同口径）；⑧ 预检改为文件捕获 + 超时杀进程树，修复引擎超时后下发请求挂死。

本地模型——llama.cpp 引擎升级 **b12815**（2026-11-27 nightly；CUDA 包升到 13.5，体积以设置页下载表为准）；移除强制 `--reasoning off --reasoning-budget 0`，思考链恢复模型/模板默认（需要关闭时用「高级参数」追加）；切换引擎后端不会覆盖其它后端已装的引擎。

技能 / MCP——工具列表顺序调整为 Qoder 优先（后端与前端一致），配置方案页的目标端徽章统一样式；侧栏活动位更换。

质量门槛——后端全量 **855** 测试通过；i18n 检查未命中 0；本机七端（Claude / Codex / DSH / Pi / ZCode / Qoder / OpenCode）任务下发实测全部成功，含技能挂载注入/回收、取消与模型锁路径。

**What's new in v0.8.0:**

Full frontend rewrite (headline) — the UI is now a **React single-page app** (Vite + TypeScript + Tailwind) rebuilt from the ground up, covering all eight pages in lockstep with their previous capabilities: API profiles, providers, skills, MCP, local models, task dispatch, notifications and device networking. One design system throughout: 32px control family with deep-ink accents, 28×16 switches, a 56px top strip, no native window title/icon (branding lives in the sidebar only), collapsible sidebar, and in-app confirmation dialogs replacing native ones; the dispatch page now combines scheduled loops, the task queue, a skill picker, a directory picker and model locking. Full bilingual i18n (1,102 Chinese-bearing strings, zero misses); static assets ship inside the installer and upgrade cleanly with no cache leftovers.

Task dispatch, end to end — fixed a critical defect affecting every npm-shim engine: when a prompt passes through a `.CMD` shim, cmd.exe parses line by line, so **multi-line prompts were truncated at the first newline** and flags after the shim (`--mode json`, etc.) were lost (skill tasks never delivered their user text to the model). pi / dsh / claude / codex are now unwrapped and launched directly as node or the target exe, bypassing cmd.exe entirely (also removing `<` / `%` metacharacter hazards), with a newline-collapsing fallback. All seven engines were then fixed and verified: (1) the local translation proxy auto-starts at launch and its token is synced into the Claude/Codex configs; (2) engine env drops dead loopback HTTP(S)_PROXY entries; (3) Codex gains `--skip-git-repo-check`; (4) Pi's approval flag moves to `--approve`; (5) the Qoder child drops the inherited SDK-entrypoint env var; (6) ZCode locates its built-in provider template and generates per-run overlays for conflicting personal provider rules and provider ordering (user files untouched); (7) manual dispatch can lock the DSH model; (8) precheck captures output via temp files and kills the process tree on timeout.

Local models — llama.cpp engine upgraded to **b12815** (2026-11-27 nightly; CUDA pack moved to 13.5); the forced `--reasoning off` is gone, restoring the model/template default thinking behavior; per-backend engines still never overwrite each other.

Skills / MCP — tool ordering puts Qoder first (backend and frontend in lockstep), unified target badges on the Configs page, refreshed sidebar activity slot.

Quality — full backend suite of **855** tests green; i18n check with zero misses; all seven engines verified end to end on a real machine, including skill mount/unmount, cancel, and model-lock paths.

---

# a4agent v0.7.4（任务下发全引擎修复 / Task dispatch engine fixes）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.7.4.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.7.4.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.7.4 更新内容：**

任务下发修复——本版打通各引擎的真实可用性：① 应用启动时按生效配置自动拉起本地翻译代理，并同步代理 token 到 Claude/Codex 配置（此前重启后必须手动再切一次配置，否则预检 90s 超时或 401）；② Codex 补 `--skip-git-repo-check`（无头任务在主目录执行时新版 codex 直接拒启）；③ Pi 免审批参数从已移除的 `--yolo` 改为 `--approve`；④ Qoder 子进程剔除继承自 Qoder IDE 的 SDK entrypoint 环境变量（避免被切进 stream-json 模式拒绝 `-p`）；⑤ ZCode 补内置 provider 模板定位，并对个人 provider 配置的「同 id 旧规则冲突」生成运行时覆盖层（不改用户文件）；⑥ 手工下发支持 DSH 锁定模型（provider/model，与循环任务同口径，表单新增输入框）；⑦ 预检改为文件捕获 + 超时杀进程树，修复个别引擎超时后请求挂死的问题

**What's new in v0.7.4:**

Task-dispatch fixes — (1) the local translation proxy now auto-starts at app launch and its token is synced into the Claude/Codex configs (previously you had to re-switch a config after every restart, otherwise precheck timed out at 90s or returned 401); (2) Codex gains `--skip-git-repo-check` (new codex refuses to start in a non-git home directory); (3) Pi's approval flag moves from the removed `--yolo` to `--approve`; (4) the Qoder child process drops the inherited SDK-entrypoint env var; (5) ZCode locates its built-in provider template and generates a per-run overlay for conflicting personal provider rules (user files untouched); (6) manual dispatch can lock the DSH model (`provider/model`, same semantics as scheduled tasks); (7) precheck now captures output via temp files and kills the process tree on timeout.

---

# a4agent v0.7.2（设备运行时 node 0.5.1 + 多端支持 + 配对 toast 与多实例 / Runtime node 0.5.1, multi-tool support, pairing toast & multi-instance）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.7.2.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.7.2.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.7.2 更新内容：**

内嵌设备运行时升级 node 0.5.1（CrossDevice v0.5.1 随版）——安装器 `node_runtime\` 随构建取 CrossDevice 同版本源码：① put 白名单可发现性（B42）：默认暂存目录（node 数据目录下 `tmp`）恒可写，`SANDBOX_DENIED` 报错 message 携带当前允许根列表、error 对象新增 `allowed_roots`/`staging_root`，并新增 `GET /api/v1/devices/{name}/workspaces` 白名单查询端点；② exec 命令引号逐字透传（B43）：cmd 形态逐字直达 `COMSPEC /c`（带引号参数不再失效）、powershell 改 `-EncodedCommand`、none 形态按 Windows argv 语义切分；③ 内置 crossdevice 技能副本同步更新（新增「大 payload / 长脚本投递」节与「宏（xd macro rec/run）」能力节；宏为 CrossDevice 控制端 CLI 本地能力，不经 a4agent HTTP 接口）

配对系统 toast（B39）——backend 常驻 pair_watcher 监听本机 node 配对会话，有设备发起配对时直发系统 toast「有设备请求配对，请在设备页确认」，approve 成功再发回执 toast（不含配对码/IP/令牌）；toast 不可用或异常时静默降级，绝不阻断配对流程

本机被控端多实例（B40）——运行时设置可维护实例名清单，守护进程按实例逐个拉起独立 node 子进程（`--instance`，独立配置/审计/任务库，共享 TLS 证书）；`GET /api/v1/devices/runtime` 返回 `instances` 数组并新增实例 start/stop 端点；设备页按实例渲染多卡片（启停/移除/添加入口）；默认无实例时单实例行为零变化（spawn 参数逐字节回归断言），配对协议零变更

多端支持（TRAE）——技能管理全量接入 TRAE（全局根 `~/.trae-cn/skills`、项目级 `<repo>/.trae/skills`；内置技能目录随 TRAE 更新整体重写，不写入不托管）+ MCP 只读发现（明文缓存读取，写入/删除/迁移闸门全部拒绝并如实标注只读）；设备页「安装控制技能」全局档覆盖多端

发现池回环帧过滤（B45）——本机回环来源的发现广播帧直接丢弃，修复设备页「发现的设备」幽灵条目；自动化测试/门槛运行不再要求退出本机 a4agent

卸载器修复（B38 卸载黑盒实测发现，v0.7.1 同源缺陷）——修复卸载链路两处缺陷：① 卸载阶段误用 WizardSilent 触发 Inno fatal（Internal error: Cannot call "WizardSilent" function during Uninstall），静默与交互式卸载均必然中止；② KillNodeProcesses 守护清理的 PowerShell 过滤器误用裸 `and`/`or`（应为 `-and`/`-or`）导致 node 子进程从不被终止，安装目录因文件锁残留。修复后实测：卸载完整执行、安装目录全清（含内嵌 node_runtime）、数据目录按设计保留、node 子进程零残留

稳定性与 i18n——deskqueue 毫秒级文件名碰撞治理（测试侧注入受控时钟，产品代码零改动、断言零削弱）；设备页标签 EN 模式漏译修复；i18n-check 纳入 HTML 文本节点收集

质量门槛——后端全量 793 通过（连跑 3 次 0 failed）；i18n 413 条未命中 0；CrossDevice 侧六道发布门槛全绿（8/8、10/10 发布档 --full 2048MB 实测、10/10、14/14、5/5、5/5）；随版双机实测完成：升级路径（push-node 0.5.1 → 分块投递安装包 → 静默覆盖安装 0.7.2，注册表/可执行文件/UI 页脚三处版本留证，期间远端断链约 30 秒自动恢复）、配对 toast 链路（watcher 边沿触发与发送实证；横幅视觉在测试机因系统全局通知关闭被压制，详见验收记录）、多实例真机（第二实例与默认实例共存、配对连通、移除清理）、卸载黑盒（核查清单逐项通过：安装目录全清/数据目录保留/任务·服务·自启·防火墙零残留）；CrossDevice tag v0.5.1 已随独立包发布

---

**What's new in v0.7.2:**

Embedded device runtime upgraded to node 0.5.1 (shipped with CrossDevice v0.5.1) — the installer's `node_runtime\` is staged from the same-version CrossDevice sources at build time: (1) put-sandbox discoverability (B42): the default staging directory (`tmp` under the node data directory) is always writable, `SANDBOX_DENIED` messages now carry the current allowed-roots list, the error object gains `allowed_roots`/`staging_root`, and a new `GET /api/v1/devices/{name}/workspaces` query endpoint is available; (2) verbatim exec quoting (B43): the cmd form passes the command line straight to `COMSPEC /c` (quoted arguments no longer break), powershell switches to `-EncodedCommand`, and the none form splits arguments by Windows argv semantics; (3) the bundled crossdevice skill copy is updated (new "large payload / long script delivery" section and an "xd macro rec/run" capability section — macros are a CrossDevice control-side CLI capability, not an a4agent HTTP API)

Pairing system toast (B39) — a resident pair_watcher thread watches the local node's pairing sessions and fires a system toast ("a device is requesting pairing, please confirm on the Devices page") on the pending edge, with a second acknowledgment toast after approval (no pairing code / IP / tokens included); silent fallback when toasts are unavailable — pairing is never blocked

Multi-instance local node (B40) — runtime settings can maintain an instance-name list; the guardian spawns one independent node subprocess per instance (`--instance`, separate config/audit/task storage, shared TLS certificate); `GET /api/v1/devices/runtime` returns an `instances` array plus instance start/stop endpoints; the Devices page renders one card per instance (start/stop/remove/add); with no instances configured, single-instance behavior is byte-for-byte unchanged, and the pairing protocol is untouched

Multi-tool support (TRAE) — full skill-management integration for TRAE (global root `~/.trae-cn/skills`, project level `<repo>/.trae/skills`; TRAE's built-in skill directory is rewritten wholesale on TRAE updates and is never written or managed) plus read-only MCP discovery (plaintext caches are read; write/delete/move gates all refuse and are labeled read-only); the Devices page "Install control skill" global scope now covers all supported tools

Discovery-pool loopback filtering (B45) — discovery broadcast frames sourced from loopback are dropped, fixing ghost entries in the Devices page "Discovered Devices" list; automated tests/gates no longer require quitting the local a4agent

Uninstaller fixes (found by the B38 uninstall black-box test; the same defects shipped in v0.7.1) — two uninstall-path defects repaired: (1) the uninstall phase called WizardSilent, which raises an Inno fatal ("Cannot call WizardSilent function during Uninstall") so every uninstall, silent or interactive, aborted immediately; (2) the KillNodeProcesses PowerShell filter used bare `and`/`or` (should be `-and`/`-or`) so the node subprocess was never terminated and locked files left the install directory behind. Verified after the fix: the uninstall completes, the install directory (including the embedded node_runtime) is fully removed, the data directory is kept as documented, and no node subprocess survives

Stability & i18n — deskqueue millisecond filename-collision hardening (controlled-clock injection in tests; zero product-code changes, zero assertion weakening); fixed a Devices-page label missing its EN translation; i18n-check now collects HTML text nodes

Quality gates — 793 backend tests passing (3 consecutive runs, 0 failures); i18n 413 strings, 0 misses; all six CrossDevice release gates green (8/8, 10/10 with the release-mode --full 2048 MB run, 10/10, 14/14, 5/5, 5/5); dual-machine release testing completed: the upgrade path (push-node to 0.5.1, chunked delivery of the installer, silent in-place upgrade to 0.7.2 with version evidence in the registry, executable and UI footer, ~30 s channel gap that auto-recovered), the pairing-toast chain (watcher edge-trigger and delivery verified in logs; the banner visual was suppressed by the test machine's system-wide notifications setting — see the acceptance record), multi-instance on real hardware (a second instance coexisting with the default, paired and reachable, then removed and cleaned), and the uninstall black-box (checklist fully passed: install directory fully removed / data directory kept / tasks, services, autoruns and firewall rules with zero residue); CrossDevice tag v0.5.1 shipped as a standalone package

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/94

## 校验 / Checksum

```
7D640A74D650737C883C841A453995BC70BF125C956F17A928BA138617535A5D
```
