# a4agent v0.8.5（跨网远控开箱即用：官方默认中继与远程桌面体验升级 / out-of-the-box cross-network remote desktop）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.5.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.5.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.5 更新内容：**

跨网远控开箱即用——内置官方默认中继，新装用户无需自建服务器即可连接到互联网另一端的设备；设置里保留「官方默认 / 自定义中继」切换与一键恢复官方默认。

官方中继只承载信令——会话建立后数据面优先点对点直连（NAT 打洞），15 秒内仍未直连（对称 NAT / CGNAT 的典型场景）会中止会话并提示改用自定义中继；既不占用官方带宽，也避免停留在明显劣化的画面上。

远程桌面改为独立窗口——不再以弹窗呈现，连接对端后自动最大化打开；支持真全屏（隐藏自有工具栏，顶部只留半透明退出胶囊，Esc 可退），整体改用全站浅色语义配色。

连接即控制，一键重连——连接成功自动接管鼠标键盘（接管失败自动降级为只读）；控制码自动记忆并带入下次连接，配对完成后只需控制码。

画质与带宽扩展——默认 1080p · 60 fps · 14 Mbps；帧率可选 30/60/90/144，码率 4/8/14/30 Mbps 或自定义 1–50 Mbps；分辨率支持 1080p 与原画（原画不缩放，按物理像素出图）。

质量门槛——后端全量 **1034** 测试通过；前端 TypeScript 类型检查与 vitest（**28**）通过、i18n 未命中 0（1417 条）；安装包核验跨网远控 sidecar 与被控端 host 均随包——构建脚本对缺失组件改为硬性失败，不再静默产出无远控组件的安装包。

**What's new in v0.8.5:**

Cross-network remote desktop works out of the box — a built-in official relay lets fresh installs reach machines on the other side of the internet with no server of your own; Settings keeps the "official default / custom relay" switch and one-click restore.

The official relay carries signaling only — once the session is set up, the encrypted data plane prefers a direct peer-to-peer path (NAT hole punching); if no direct path appears within 15 seconds (typical behind symmetric NAT / CGNAT), the session stops with a hint to use a custom relay — protecting the official bandwidth and keeping you off a clearly degraded picture.

The remote desktop moved to its own window — no longer a modal: it opens maximized, supports true fullscreen (own toolbars hidden, a translucent exit pill at the top, Esc works), and follows the app-wide light theme tokens.

Connect and control, one-click reconnect — the session takes over mouse and keyboard automatically (falls back to view-only if takeover fails); the last control code is remembered and pre-filled, so after pairing the code alone is enough.

Video presets expanded — defaults 1080p · 60 fps · 14 Mbps; fps 30/60/90/144, bitrate 4/8/14/30 Mbps or custom 1–50 Mbps; resolution 1080p or original (no downscaling, native pixels).

Quality — full backend suite of **1034** tests green; frontend TypeScript check and vitest (**28**) pass with zero i18n misses (1417 entries); the installer is verified to carry both the remote-desktop sidecar and the controlled-side host — the build now fails hard when either component is missing instead of silently shipping an installer without remote-control support.

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/94

## 校验 / Checksum

SHA256：`8A7FA00E2FDC88B70D7C916C9E8F509106287D0DFD821FF454D04BB450CB11A7`

---
