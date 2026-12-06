# a4agent v0.8.3（Strata 模型预处理 + 托管推理参数 / model preparation + managed inference settings）

**下载对应平台的安装包 / Download for your platform：**

Windows：a4agent-setup-0.8.3.exe——多端 AI 编程工具管理台 + 本地大模型推理控制台，双击安装（per-user 免管理员；SmartScreen 提示时选「更多信息 → 仍要运行」）

Windows: a4agent-setup-0.8.3.exe — the multi-tool AI coding console with a local LLM inference panel. Double-click to install (per-user, no admin; if SmartScreen prompts, choose "More info → Run anyway").

**v0.8.3 更新内容：**

Strata 模型预处理——本地模型 → Strata 视图新增「模型预处理」卡：选择源 GGUF（可选 MTP 草稿模型与视觉投影器），一键完成裁主干、打私有包、生成专家画像、转换 MTP，并自动生成运行配置；实测全流程 69 秒（NVMe，主干 21.9 GB）。六阶段进度实时可见、可取消，失败或取消只清理本次自建产物；磁盘不足会在开始前拦截并提示。转换工具来自官方 Control 组件随装自带（另内置上游 MIT 许可的专家画像工具并附许可证）。

托管推理参数——Strata 推理设置改为 llama.cpp 式可编辑参数：模型目录、主模型 GGUF、视觉投影器、模型名、MTP / 视觉开关，以及上下文上限、KV 精度（fp16 / int8）、投机解码步数、预填充长度、显存预留、并行请求数与专家缓存；运行配置由 a4agent 按参数生成并托管，不再需要手选 JSON 文件。已有运行配置可一键导入为可编辑参数；旧配置自动迁移，自定义配置文件作为高级模式保留。

质量门槛——后端全量 **1016** 测试通过；前端 TypeScript 类型检查与 vitest 通过、i18n 未命中 0（1402 条）；真机链路实测：预处理 69 秒 → 导入 → 上下文改为 262144 → 启动生效 → 文本与视觉（四象限识别）均通过。

**What's new in v0.8.3:**

Strata model preparation — the Strata view now has a Model Preparation card: pick a source GGUF (optionally the MTP drafter and the vision projector) and one run splits the trunk, builds the private pack, generates the expert profile, converts MTP and writes the run config; measured end to end in 69 seconds (NVMe, 21.9 GB trunk). Six stages show live progress with cancel, failures clean up only what the job created, and insufficient disk is refused up front. Conversion tools ship inside the official Control component (an upstream MIT-licensed expert-profile tool is bundled with its license).

Managed inference settings — the Strata settings panel now works like the llama.cpp one: model folder, main GGUF, vision projector, model name, MTP / vision switches, plus max context, KV precision (fp16 / int8), speculative steps, prefill, VRAM reserve, parallel requests and expert cache. a4agent generates and owns the run config from those values — no JSON picking. Existing run configs import into the editable fields with one click; old configs migrate automatically, and the custom-config-file mode stays as an advanced option.

Quality — full backend suite of **1016** tests green; frontend TypeScript check and vitest pass with zero i18n misses (1402 entries); real-machine chain verified: 69 s preparation → import → context changed to 262144 → service started with it → text and vision (four-quadrant) checks passed.

**源码与说明 / Source and docs：** https://github.com/eogee/a4agent ｜ https://eogee.com/article/94

## 校验 / Checksum

SHA256：`983445AD7FC7ACD5B38CCDFEF5ECD31FD12F36AFA86D568D8C3E7DE739608452`

---
