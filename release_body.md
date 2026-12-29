# a4agent v0.8.7（跨网文件传输仅直连与远程桌面光标/输入体验升级 / direct-only cross-network file transfer, remote cursor & input upgrades）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.7.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.7.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.7 更新内容：**

跨网文件传输仅走打洞直连——`fs.read` / `fs.write` / `fs.upload` 以及超过 48 KB 的设备请求与结果、剪贴板内容、光标形状等大块数据，一律只走点对点直连通道，不再回落中继：直连未建立时直接返回 `DIRECT_REQUIRED`，直连用过后断开返回 `DIRECT_LOST`（重新建会话即可续传）；`/remote/status` 新增 `direct` / `bulkReady` / `bulkBroken` 状态供连接前预检。

远程桌面远端光标本机自绘——远端光标改由控制端本地图层按原始像素尺寸绘制（突破浏览器 CSS 光标 32px 上限），零延迟跟随本机指针、不再受视频滞后影响；光标形状按槽位缓存宽高与热点，软件光标与离开窗口时自动收起。

远程桌面输入体验修复——按键/点击前按事件修饰键状态补齐浏览器漏发的 Alt/Ctrl/Shift/Meta 抬起，避免修饰键卡住导致 Alt+A、Ctrl+Alt+A 等串键；IME 组合期间同样转发修饰键抬起；鼠标松开与滚轮事件前补发当前位置，拖动后立即松开或滚轮作用于指针真实所在处。

被控端采集原地恢复——桌面采集短暂中断时在原 D3D 设备上就地重建桌面复制（不重建硬件编码器），避免数秒黑屏/卡顿；`ReleaseFrame` 失败同样纳入恢复/重开判断，设备失效或显示器不在了才回退整路重开。

桌面端启动窗口默认尺寸改为 1200×800。

质量门槛——后端全量 1065 测试通过；前端 TypeScript 类型检查与 vitest（75）通过、i18n 未命中 0（1467 条）；安装包同步更新内置被控端 host。

**What's new in v0.8.7:**

Direct-only cross-network file transfer — `fs.read` / `fs.write` / `fs.upload` as well as device requests/results over 48 KB, clipboard contents and cursor bitmaps now travel exclusively over the peer-to-peer direct channel with no relay fallback: without a direct path they fail with `DIRECT_REQUIRED`, and after a direct path has been used and drops they fail with `DIRECT_LOST` (reconnect a new session to resume). `/remote/status` exposes `direct` / `bulkReady` / `bulkBroken` on each session for preflight.

Locally drawn remote cursor — the remote cursor is now rendered by a local layer on the controller at its native pixel size (breaking the browser's 32px CSS cursor cap), tracking the local pointer with zero latency instead of lagging behind the video; cursor shapes are cached per slot with dimensions and hotspot, and the overlay hides automatically for software cursors or when the pointer leaves the window.

Remote desktop input fixes — before key presses and clicks, the modifier state reported by the event is reconciled against the locally held keys to release Alt/Ctrl/Shift/Meta keyups the browser dropped, preventing stuck modifiers (Alt+A, Ctrl+Alt+A and friends); modifier keyups are also forwarded during IME composition; mouse release and wheel events now carry the current pointer position, so releasing right after a drag or scrolling lands exactly where the pointer is.

In-place capture recovery on the host — when desktop capture is briefly interrupted, the host rebuilds only the desktop duplication on the same D3D device instead of recreating the hardware encoder, avoiding multi-second black frames or stalls; `ReleaseFrame` failures now trigger the same recovery/reopen path, and only a lost device or missing display falls back to a full reopen.

The desktop shell now starts with a 1200×800 window by default.

Quality bar — all 1065 backend tests pass; frontend TypeScript checks and vitest (75) pass with zero i18n misses (1467 entries); the installer ships the updated bundled host.

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/83

## 校验 / Checksum

SHA256：`5FDBCCAA12D4AFE9EAD07D9058CE81F562372F35A6A39C8A67BB825C051AE05D`
