# a4agent-hook（文件事件发射器）

任务产出文件链接的采集入口：宿主 hook（PostToolUse）调用本程序，把工具调用里
明确出现的文件路径追加到 a4agent 的 spool 目录（默认
`%APPDATA%\a4agent\hooks_spool\<task_id>.jsonl`）。**只落路径元数据，不落任何
文件内容**。

## 构建

```bash
cd backend/app/hook_spool
cargo test
cargo build --release
```

产物：`backend/app/hook_spool/target/release/a4agent-hook.exe`（target 不入库）。

## 运行约定

- 环境变量：
  - `A4AGENT_TASK_ID`：必填；非纯数字或缺省时立即退出 0（交互会话零开销）。
  - `A4AGENT_HOOK_SPOOL`：可选的 spool 目录覆盖（测试/隔离用）。
  - `APPDATA`：未给 spool 覆盖时的默认父目录。
- 参数：可选第一个参数为 agent 标识（`claude` / `codex` / ...），写入事件。
- 输入：stdin 的 hook JSON（Claude/Qoder/WorkBuddy/ZCode/Codex 形态）。
- 退出码恒 0，任何异常都不阻塞宿主。
- 开发态回退：`python backend/app/hooks/spool_emit.py <agent>`（同语义，慢速）。

## 打包

`build.py --installer` 会把 release 产物暂存到 `build/hook_spool/`，安装器装到
`{app}\hook_spool\a4agent-hook.exe`；缺产物时 `--installer` 直接失败
（可用 `A4AGENT_HOOK_EXE` 指定）。注册命令由
`backend/app/hooks/register.py` 的 `default_artifact_hook_command()` 生成。
