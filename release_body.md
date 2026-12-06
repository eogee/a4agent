# a4agent v0.8.4（Strata 修复版：打包 / 代理 / 试启动门 / fixes for packaging, proxy and the trial start）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.4.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.4.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.4 更新内容：**

修复安装包缺少 Strata 预处理内置工具——0.8.3 现场发现 `make_profile.py` 未被 PyInstaller 打进包，模型预处理第三步直接报「退出码 2」。打包脚本现补齐该运行时资源，并把文件缺失处理为构建期硬性失败（不再静默），上游 MIT 许可证随包分发。

修复更新源的代理解析——在只设置 `NO_PROXY`（未设 HTTP(S)_PROXY）的环境里，前端网络层会丢弃 Windows 系统代理，导致签名更新源查新与组件下载超时。现改为「显式代理 > 环境变量 > Windows 系统代理」的显式解析，`NO_PROXY` 只作绕过列表；设置页新增「网络代理（更新/下载）」，留空即自动。

修复升级的试启动门对运行配置的硬依赖——尚未配置模型或制品不完整时，升级曾直接失败。现在按托管参数生成试启动配置；无法生成时跳过试启动并在进度详情中说明原因，升级照常完成并保留回滚（回滚同理）。

改进 Strata 推理设置——「KV 精度」改为与 llama.cpp 设置一致的下拉选择，与相邻输入框同高对齐。

质量门槛——后端全量 **1024** 测试通过；前端 TypeScript 类型检查与 vitest 通过、i18n 未命中 0（1404 条）；文件夹版构建核验 `_internal/backend/app/strata/assets/make_profile.py` 已随包。

**What's new in v0.8.4:**

Fixed the installer missing Strata's bundled preparation tool — in the field, v0.8.3 shipped without `make_profile.py` inside PyInstaller's output, so the third preparation step failed with "exit code 2". The build now stages that runtime asset and fails hard when it is missing (no more silent skip); the upstream MIT license ships alongside.

Fixed proxy resolution for the update source — with only `NO_PROXY` set (no HTTP(S)_PROXY), the network layer dropped the Windows system proxy, so feed checks and component downloads timed out. Proxy handling is now explicit: configured proxy > environment variables > Windows system proxy, with `NO_PROXY` used only as the bypass list. A "Network proxy (updates/downloads)" field was added to settings; leave it empty to auto-detect.

Fixed the upgrade trial start depending on an existing run config — upgrades used to fail when no model was configured or artifacts were incomplete. The trial config is now built from the managed parameters; when that is impossible the trial start is skipped with the reason shown in progress, and the upgrade completes normally with rollback preserved (same for rollback).

Improved the Strata settings panel — "KV precision" is now a dropdown consistent with the llama.cpp panel, aligned with the neighbouring inputs.

Quality — full backend suite of **1024** tests green; frontend TypeScript check and vitest pass with zero i18n misses (1404 entries); the folder build confirms `_internal/backend/app/strata/assets/make_profile.py` is bundled.

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/94

## 校验 / Checksum

SHA256：`6E6C04C104A75FA4C322298A209D85EA65C34A4C67103E2B143423E8F4B06017`

---
