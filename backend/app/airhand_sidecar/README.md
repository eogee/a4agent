# a4agent Airhand sidecar

跨网远控的控制端本地服务（Rust 独立可执行文件）。视频、键鼠与受限设备业务走同一条
Airhand 加密会话（负责人决策 D5）；浏览器经回环 WS 直连本进程取画面与输入（契约 DD-3），
后端只做设备/身份/会话/审计编排。

## 源码锚点（可重建）

- Airhand 实验副本：`C:\ProgramMine\airhand-a4agent`，固定提交 `27b5f4eadb6f611a8c332fb480e6d78cb8ff88dd`（v0.4.1）+ 本地补丁
  `docs/airhand-a4agent-experiment.patch`（工作区 `docs/`，不入库）。
- 协议扩展（补丁内容）：`crates/airhand-proto/src/session.rs` 的开放枚举 `DeviceOp`（probe/info/exec/job/screen/status/fs.*/input）、
  `ControllerMsg::DeviceRequest{id,op,args}`、`HostMsg::DeviceResult{id,ok,code,data}`；载荷 >48 KiB 自动改走大块通道。
- 本 crate 通过相对路径依赖该副本的 `airhand-link` / `airhand-proto`；**构建前**需保证上述路径存在且补丁已应用（`git apply`）。
- 协议版本：`PROTOCOL_VERSION = 1`（与后端握手；不匹配即拒绝，不做静默降级）。

## 构建

```bash
export PATH="$USERPROFILE/.cargo/bin:$PATH"
export CARGO_TARGET_DIR="C:/ProgramMine/a4agent-airhand/docs/tmp-verify/sidecar-target"   # 产物留在被忽略目录，不进仓库
cd backend/app/airhand_sidecar
cargo build --release          # 产出 $CARGO_TARGET_DIR/release/airhand-sidecar.exe
cargo test                     # 单元测试（令牌/租约/确认格式/Origin/输入解析/设置映射/剪贴板清单与过滤）
```

打包：`build.py --installer` 会把可执行文件暂存到 `build/airhand_sidecar/` 并随安装包装到
`{app}\airhand_sidecar\airhand-sidecar.exe`（可用环境变量 `A4AGENT_SIDECAR_EXE` 指定别的产物）。
未暂存时安装包退化为无跨网远控，设备页如实显示不可用。

## 运行

由后端 `backend/app/devices/remote.py` 启动并守护（生命周期随后端：stdin 关闭即退出）：

```
airhand-sidecar.exe --relay <host:port> [--relay-pin <64hex>] \
    --data-dir <目录> --name a4agent
环境变量：A4AGENT_SIDECAR_TOKEN=<控制令牌>（必填）；A4AGENT_UI_ORIGINS=<逗号分隔额外 Origin>（可选）
```

- 启动握手：stdout 一行 `{"event":"ready","port":N,"protocolVersion":1}`；之后 stdout 不再输出。
- 身份（Airhand 静态密钥）持久化在 `<data-dir>/identity.hex`；中转证书 TOFU 记忆在 `<data-dir>/relay-pin.txt`。
- 仅监听 `127.0.0.1` 临时端口；日志走 stderr（warn 级别，可用 RUST_LOG 调整），不含令牌、命令/输入正文。

## 本地接口（回环）

- `/control/*`（`Authorization: Bearer <A4AGENT_SIDECAR_TOKEN>`）：
  `GET status`、`POST connect|disconnect|lease|ui-token|ui-token/revoke|device|clipboard`。
  `GET status` 的 `sessions[]` 带 `direct`（打洞直连已建立）、`bulkReady`（大块通道可发）、`bulkBroken`
  （本会话大块通道已在直连断开后作废，要重连新会话）。
  **大块通道（a4agent 扩展：文件传输等）只走打洞直连**：中继上不再开大块流；直连建立后双方在直连上开大块流；
  直连未建立时发文件传输/大块消息回 `DIRECT_REQUIRED`，直连在发过大块后断开回 `DIRECT_LOST`（不回落中继）。
  业务请求按 `(sid, reqId)` 去重；结果未知返回 202 `RESULT_UNKNOWN`（契约 §1 幂等）。
  - `connect` 体可带 `clipboardSync`（缺省 true）；响应带 `clipboardMode`：`desktop`（本机剪贴板由
    sidecar 同步文本与文件）/ `browser`（剪贴板组件初始化失败的回退态，会话本身不受影响）。
  - `clipboard` 体为 `{"sid":<int>,"enabled":<bool>}`：会话内开关本机剪贴板同步。
- `/ui`（WebSocket，`?token=<会话令牌>`，Origin 仅回环或白名单）：
  服务→界面：`sid u32 LE | 媒体包` 二进制 + `ready/event/inputRejected/lagged` 文本；
  界面→服务：`1u8|sid|seq|第几路` 帧确认 + `input/settings/keyframe/view/display/audio/releaseAll` 命令。
  新观看者接入时补确认、补发缓存关键帧并请求新关键帧；无观看者或 3 秒未确认时 sidecar 代为确认。

## 错误码

契约 §5 全部实现；补充码：`RELAY_NOT_CONFIGURED`(409)、`CODE_NOT_FOUND`(404)、`RATE_LIMITED`(429)、
`HOST_BUSY`(409)、`HOST_OFFLINE`(503)、`SESSION_ENDED`(410)、`DIRECT_REQUIRED`(409，仅直连的文件传输/大块数据在直连未建立时)、
`DIRECT_LOST`(409，直连在用过后断开、本会话大块通道作废)、`BAD_ARGS`(400)、`INTERNAL`(500)、
`ADAPTER_ERROR`（对端适配执行异常）。

## 安全边界

- 不提供任意地址/端口转发；不代理对端 `/v1/pair/*` 控制面；文件写方向仍受对端 node 工作空间白名单约束。
- 帧确认/输入/命令正文不进审计；审计只记元数据（时间/设备/主体/会话/请求号/操作/结果码/字节数）。
- 人接管时 `op=input` 的 agent 来源请求被拒（`INPUT_LEASE_TAKEN`），命令与文件业务继续（契约 DD-2）。
