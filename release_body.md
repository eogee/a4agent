# a4agent v0.8.1（任务下发判定修复 + 产出只显示终稿 / pi verdict fix + final-answer-only output）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.1.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.1.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.1 更新内容：**

任务下发判定修复——修复 Pi 任务「实际执行成功却被判失败」的缺陷：Pi 收尾的 `agent_end` 事件是一整行内嵌全量会话的 JSON（实测单行 400KB~600KB），判定此前只解析产出文件末尾 200KB，终稿消息被整行挤出窗口，误报「引擎无文本产出」。现在改为全文解析，并兼容 Pi 文本模式的纯文本产出；真实环境里被误判的三次循环任务（#19–#21）已按新逻辑重判为成功。

产出展示——任务详情「产出」块改为只显示解析后的最终答复，不再直接贴原始 stdout：Pi 的 JSONL 事件流与图片 base64 噪声不再出现在界面上，长行强制折行后横向滚动条也一并去除；终稿随任务结束落库，历史任务打开详情时自动回读补解析。原始日志仍完整保留在 `task_outputs` 文件里，供排查取用。

界面细节——输入控件焦点态改为绿色描边加 2px 柔和外发光；侧栏推广横幅与广告卡片边距对齐。

质量门槛——后端全量 **858** 测试通过；i18n 检查未命中 0；前端 TypeScript 类型检查与构建通过；真实 Pi 任务产出（#19–#21）在界面逐条核对，判定、状态与终稿展示均一致。

**What's new in v0.8.1:**

Pi verdict fix — fixed successful Pi tasks being marked failed. Pi's closing `agent_end` event is a single JSON line embedding the whole session (measured 400–600KB per line); the task judge only parsed the last 200KB of the output file, pushing the final message out of the window and reporting "engine produced no text". The judge now parses the full file and also accepts Pi's plain-text mode; three real loop runs (#19–#21) misjudged earlier have been re-judged as successful.

Output display — the task detail panel now shows only the parsed final answer instead of the raw stdout tail: Pi's JSONL event stream and image-base64 noise no longer appear in the UI, and long-line wrapping removes the horizontal scrollbar. The final answer is stored when a task finishes, and legacy tasks are re-parsed on demand. Raw logs remain intact in the `task_outputs` files for troubleshooting.

UI details — input focus now uses a green outline with a soft 2px glow; sidebar promo banner and ad-card paddings are aligned.

Quality — full backend suite of **858** tests green; i18n check with zero misses; frontend TypeScript check and build pass; real Pi outputs (#19–#21) verified in the UI end to end.

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/94

## 校验 / Checksum

SHA256：`8E1875127690ADDF5EF797475D2DC252376F707111BAC5996F0AA0AC2C17A4BA`

---

