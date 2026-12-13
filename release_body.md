# a4agent v0.8.6（任务产出文件链接与桌面壳体验升级 / per-run output file links & desktop shell upgrades）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.6.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.6.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.6 更新内容：**

任务产出文件链接——无头任务跑完后，任务详情会列出本次运行产出的文件（只记录路径、严格校验位于任务工作目录内、单任务最多 100 条），每条可直接打开或在文件夹中显示；数据来自宿主 hook 的文件事件（安装包内置 a4agent-hook 发射器），并对 pi / codex / zcode / opencode 的引擎输出做兜底适配，OpenCode 没有外部 hook 时从其消息流提取。

桌面壳新增自绘标题栏——窗口最顶部一条横栏取代原生标题条：左侧「后退 / 前进」（Alt+←/→ 同效），右侧最小化 / 最大化 / 关闭；拖动、双击最大化与四边四角缩放仍交给系统原生处理，关闭按钮与原来一致转为后台常驻。

侧栏合作推广轮播——菜单正下方新增一条与菜单同宽的广告位，轮播「EOGEE × Qoder 大使邀请礼」「腾讯云新用户上云福利」「知枢」三张；5 秒自动切换、悬停暂停、圆点可点，并按界面语言自动切换中 / 英两套创意图。

质量门槛——后端全量 1065 测试通过；前端 TypeScript 类型检查与 vitest（66）通过、i18n 未命中 0；安装包内置文件事件发射器 a4agent-hook.exe 随包分发。

**What's new in v0.8.6:**

Per-run output file links — after a headless task finishes, the task detail lists the files produced during that run (paths only, strictly validated to stay inside the task working directory, up to 100 per run), each with open / show-in-folder actions. Events come from the host-hook file emitter shipped in the installer, with fallback adapters for pi / codex / zcode / opencode engine output — OpenCode has no external hook, so its message stream is mined instead.

A self-drawn title bar for the desktop shell — a single strip at the very top of the window replaces the native caption: back/forward on the left (Alt+←/→ works too) and minimize/maximize/close on the right. Dragging, double-click maximize and edge/corner resizing are handed to the OS, and the close button still hides the app to tray.

Sidebar promo carousel — an ad slot right below the menu, the same width as menu items, rotating "EOGEE × Qoder Ambassador Gift", "Tencent Cloud new-user benefits" and "ZhiShu": 5-second auto-rotation, pause on hover, clickable dots, and Chinese/English creatives that follow the UI language.

Quality bar — all 1065 backend tests pass; frontend TypeScript checks and vitest (66) pass, i18n misses 0; the installer bundles the file-event emitter a4agent-hook.exe.

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/83

## 校验 / Checksum

SHA256：`15453E345E5CEBF2569607BFC18B43E5431AD7F8F1099F2266875CF962B1765F`

---
