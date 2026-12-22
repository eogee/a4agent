---
name: crossdevice
description: 控制已配对的 Windows 设备（局域网直连，或经 a4agent 官方中继的跨网会话）：远程命令、截屏、文件上传下载（跨网文件传输仅走打洞直连）、任务历史，并查询对端设备上各宿主会话的进度状态（hook 自动上报）。当任务需要在另一台机器上执行命令、取文件、看屏幕、跑长命令，或需要了解/跟进另一台设备上正在运行的会话进度时使用。经本机 a4agent 本地 API 调用，仅限已配对设备。
---

# CrossDevice 设备控制（经 a4agent）

本机 a4agent 内嵌 CrossDevice 设备运行时：**已配对**的 Windows 设备可以被你远程操作——执行命令、截屏、上传/下载文件、查询任务历史。设备在同一局域网时走设备运行时直连（快）；不在局域网时走 a4agent 远程会话通道（经 Airhand 中继建连 + 两端打洞直连，需要设备持有者提供的控制码，见下方「跨网设备」节）。**跨网下文件传输与大块数据仅走打洞直连（无直连即失败，不回落中继）**。连接与凭据由 a4agent 托管，你只需要调本机 HTTP 接口。

## 第一步：找到 a4agent 本地接口地址

backend 只监听本机回环，端口记录在实例文件中（JSON）：

```
%APPDATA%\a4agent\desktop.json   →   {"port": <整数>, "pid": <整数>}
```

读出 `port` 后，接口基址为 `http://127.0.0.1:<port>`。文件不存在或读不出来 = a4agent 未运行，请提示用户先启动 a4agent（不要猜测端口）。

## 第二步：动态获取设备全景（每次会话先调一次）

```
GET {base}/api/v1/devices/overview
```

返回：`devices`（已配对设备清单：name / ip / port / hostname / device_id / identity）、`endpoints`（操作接口速查）、`notes`（使用边界）。**设备清单以本次返回为准**——设备会增减、上下线，不要依赖历史记忆。

## 第三步：按设备名调用操作接口（局域网直连，设备可达时优先）

| 操作 | 调用 | 说明 |
|---|---|---|
| 设备全景 | `GET /api/v1/devices/overview` | 每次会话首调 |
| 已配对设备列表 | `GET /api/v1/devices` | `{"devices": [...]}` |
| 探活 | `POST /api/v1/devices/{name}/ping` | 返回 node 版本与存活状态 |
| 执行命令 | `POST /api/v1/devices/{name}/exec`，体 `{"cmd": "echo hello", "shell": "cmd", "timeout": 60, "cwd": "可选"}` | 异步任务，返回 `{"job_id": "..."}`（backend 已解包 node 信封；响应不含设备凭据）。**命令引号逐字生效**（node v0.5.1+）：参数含空格直接写引号，如 `tasklist /FI "IMAGENAME eq x.exe"`、`python -c "..."` |
| 取命令结果 | `GET /api/v1/devices/{name}/job/{job_id}?wait=30` | `wait` 长轮询秒数（≤120）；status ∈ running/done/timeout/failed，stdout/stderr 在 data 里 |
| 截屏 | `GET /api/v1/devices/{name}/screen` | 返回 PNG 二进制（原始分辨率） |
| 截屏并保存 | `POST /api/v1/devices/{name}/screen/save`，体 `{"save_dir": "本地目录"}` | 返回 `{"saved_path": "..."}` |
| 上传文件 | `POST /api/v1/devices/{name}/put`，multipart 字段 `file` + 表单 `remote_path`（远端绝对路径） | 4MB 分块 + 断点续传 + MD5 校验。**受被控端工作空间白名单约束**（见下方"上传被拒排查"） |
| 下载文件 | `GET /api/v1/devices/{name}/get?path=<远端绝对路径>&save_dir=<本地目录>` | 流式下载，返回 `{"saved_path": "..."}` |
| 查询可写目录 | `GET /api/v1/devices/{name}/workspaces` | 返回被控端 `workspace_roots`（允许根列表）与 `workspace_staging`（默认暂存目录）；只读，改白名单需在被控端本地配置 |
| 任务历史 | `GET /api/v1/devices/{name}/tasks?status=&limit=50&offset=0` | 按 a4agent 身份过滤 |
| 任务详情 | `GET /api/v1/devices/{name}/tasks/{task_id}` | 含 stdout/stderr |
| 会话状态汇报 | `GET /api/v1/devices/{name}/status` | 被控端宿主会话经 hook **自动上报**的最新进度（见下方「跨设备状态汇报」节）；全部设备一次拉取用 `GET /api/v1/devices/status` |

调用示例（读端口并执行命令）：

```bash
PORT=$(python -c "import json,os;print(json.load(open(os.path.expandvars(r'%APPDATA%\a4agent\desktop.json')))['port'])")
BASE=http://127.0.0.1:$PORT
curl -s "$BASE/api/v1/devices/overview"
curl -s -X POST "$BASE/api/v1/devices/pc-a/exec" \
     -H "Content-Type: application/json" -d '{"cmd":"echo hello","shell":"cmd"}'
curl -s "$BASE/api/v1/devices/pc-a/job/<job_id>?wait=30"
```

## 跨网设备（不在同一局域网）：经远程会话的设备业务

局域网接口超时/不通、但设备仍在线时，改用远程会话通道（Airhand 中继 + 两端打洞直连）。它和被控端「远程桌面」是同一条端到端加密连接，设备业务（exec、文件、截屏等）经这条会话转发，语义与局域网接口一致。**跨网文件传输（`fs.read`/`fs.write`/`fs.upload`）与大块数据（>48KiB 的请求/结果，如 `screen` PNG、大段 stdout）只走打洞直连、仅支持这种方式**：中继只承载信令与小控制业务，文件数据不再回落中继。前提：被控端 a4agent 设备页「本机被控端（跨网）」卡片的「允许远程控制」已打开；控制码/配对码由设备持有者提供。

```http
# 1) 预检（首次调用按需拉起本机 sidecar，约 1–3 秒；轮询到 sidecar.relay.connected=true 再连）
GET /api/v1/devices/{name}/remote/status
→ {config:{relay, configured, official, defaultRelay, ...}, sidecar:{state:"ready|starting|failed", relay:{connected, state, lastError}, sessions:[{sid, deviceId, path, state, direct, bulkReady, bulkBroken}]}, binding:{hostKey?, lastCode?}, history:[...]}

# 2) 连接（code=被控端卡片上的 6 位「控制码」；优先复用 remote/status 里 binding.lastCode=
#    上次成功连接的控制码，没有或失效再向持有者要当前控制码；首次连接/对端重装后还要 pairing「配对码」）
POST /api/v1/devices/{name}/remote/connect
{"code": "123456", "pairing": "首次可选", "clipboardSync": false}
→ 200 {"sid": 1, "hostKey": "...", "path": "relay", "bindingRequired": false, "bound": true, "clipboardMode": "...", "officialRelay": true, ...}
# 注意：connect 成功 ≠ 可以传文件；path 恒为 "relay"（不含直连信息）。

# 2.5) 等打洞直连（文件传输/大块数据的前提）：轮询 remote/status，在 sidecar.sessions 里找刚才的 sid，
#      等 direct=true 且 bulkReady=true 再发 fs.read/fs.write/fs.upload（打洞首轮约 5–10 秒；
#      失败约按 10s/30s 重试；一直不成功=对端对称 NAT/CGNAT/防火墙阻断，文件传输不可用）

# 3) 设备业务（op/args 语义同局域网）
POST /api/v1/devices/{name}/remote/device
{"sid": 1, "op": "exec", "args": {"cmd": "hostname", "shell": "powershell"},
 "actor": "agent", "sessionId": "可选", "timeoutMs": 120000}

# 4) 断开
POST /api/v1/devices/{name}/remote/disconnect  {"sid": 1}  → {"disconnected": true}
```

- **文件传输只走直连（无中继兜底）**：`fs.read`/`fs.write`/`fs.upload` 无论大小都在直连大块通道上传；`screen` 结果、大 stdout 等 >48KiB 的结果同样只走直连。直连未建立时这些请求直接失败 `DIRECT_REQUIRED`；直连在用过之后断开回 `DIRECT_LOST`（本会话大块通道已作废，`resumeOffset` 也救不了——重新 `connect` 建新会话等直连再次就绪后，再按 `resumeOffset` 续传）。小控制业务（probe/info/exec 发起/job 小结果/status/input/fs.workspaces/fs.delete/fs.mkdir/fs.move/fs.checksum）走中继控制面，无需直连。

- **响应形态**：成功 200 `{"reqId": N, "ok": true, "code": "", "data": {...}, "bytes": B}`（业务数据在 `data`）；`timeoutMs` 默认 30000、截断到 1–130 秒，超时回 **202** `{"reqId": N, "ok": false, "code": "RESULT_UNKNOWN", ...}`——带上**同一 `reqId`** 重发同一请求即可（sidecar 按 `(sid, reqId)` 幂等去重：不重复执行，会等/取回同一结果）。失败为 4xx/5xx，错误码看 `detail.code`。
- **actor 必须如实填 `"agent"`**（省略即默认），不要填 `"human"`：审计按 actor 记账；`input` 在人工接管期间对 agent 回 `INPUT_LEASE_TAKEN`，填 `"human"` 还需匹配人工接管租约否则同样被拒并记错身份。
- **单条 args 上限 2 MiB**（sidecar 请求体）；`fs.read`/`fs.write` 单块 ≤1 MiB，`fs.upload` 见下。
- **首次信任绑定（DD-4）**：connect 返回 `bindingRequired: true` 时须设备所有者明确确认——由所有者在 a4agent「远程桌面」连接对话框点确认，或经其授权后 `POST /api/v1/devices/{name}/remote/bind {"hostKey": "<connect 返回值>", "confirm": true}`；不要擅自绑定。`HOST_KEY_CHANGED` = 对端身份变了，需所有者 `POST /api/v1/devices/{name}/remote/trust/reset` 后重连。
- **同一设备只留一个会话**：对同一设备再次 connect 会先断掉本机遗留的旧会话（旧 sid 随即失效 → `SESSION_NOT_FOUND`）。会话绑在被控端 Airhand host 进程上：对端退出/重启/被安装器停掉，会话立即断（重连即可）。
- **会话进度**：跨网设备的宿主会话进度用 `op=status`（经会话读被控端 status 文件）；A 侧 `/devices/{name}/status` 依赖局域网轮询，跨网时通常为空或带 `last_error`。

op 速查（args 与返回 `data`；标「需直连」的 op 只走打洞直连，无直连回 `DIRECT_REQUIRED`）：

| op | args | 返回 data |
|---|---|---|
| probe | 无 | `{"reachable": true}` |
| info | 无 | `{hostname, os, nodeVersion, displays, workspaceRoots, workspaceStaging}` |
| exec | `{"cmd", "shell": "cmd\|powershell", "cwd?", "timeoutSec?"}` | `{"jobId"}` |
| job | `{"jobId", "waitSec"}`（waitSec ≤120，默认 0） | `{status, exitCode, stdout, stderr, durationSec}`（stdout/stderr 大时结果落大块→需直连，否则 `DIRECT_REQUIRED`） |
| status | 无 | `{sessions: [{sessionId, event, state, agent, workspace, summary, ts, ageSeconds, stale}]}`（被控端暂存 status 文件，最新 20 个） |
| screen | `{"monitor": -1, "maxWidth": 0}`（均可选） | `{pngBase64, width, height}`；PNG 超 48KiB 落大块→需直连；超 1MiB 回 `PAYLOAD_TOO_LARGE`（调小 maxWidth） |
| fs.workspaces | 无 | `{roots, staging}` |
| fs.read（需直连） | `{"path", "offset", "length"}`（length 必须显式传，不传=0 直接回 eof；≤1MiB） | `{dataBase64, eof, size}` |
| fs.write（需直连） | `{"path", "dataBase64"(≤1MiB), "append"}` | `{written, md5}` |
| fs.upload（需直连） | `{"phase": "begin\|chunk\|commit\|abort", ...}`：begin `{path, size, md5}` → chunk `{uploadId, offset, dataBase64}` → commit `{uploadId}` | begin `{uploadId, resumeOffset, chunkSize}`；chunk `{received}`；commit `{path, size, md5}`（校验用） |
| fs.delete / fs.mkdir | `{"path"}` | `{deleted: true}` / `{created: true}` |
| fs.move | `{"src", "dst"}` | `{moved: true}` |
| fs.checksum | `{"path"}` | `{md5, size}` |
| input | `{"actions": [...]}` | `{sent, interactive, locked, lease}`（受输入租约约束） |

跨网要点（实测踩过的坑）：

1. **fs.upload 分块 ≤1MiB 原始字节**：node 建议 chunkSize 4MiB，但本机 sidecar 单条请求体上限约 2MB，4MiB 块（base64 后约 5.6MB）会得到 `HTTP 413`——按 1MiB（base64 约 1.4MB）逐块发，commit 校验 md5。
2. **connect 失败分开处理**：`RELAY_UNREACHABLE` = 本机 sidecar 尚未连上中继（先按 `/remote/status` 等 `sidecar.relay.connected=true`）；`RELAY_NOT_CONFIGURED` = 本机未配中继（「远程桌面」对话框或 `PUT /api/v1/devices/remote/config {"relay":"host:port","relayPin":"64位hex"}`，空串=恢复官方默认）；`CODE_NOT_FOUND` / `HOST_OFFLINE` = 对端离线或控制码已变（请持有者核对）；`PAIRING_REQUIRED` = 需配对码（填 `pairing` 重试）；`PAIRING_FAILED` = 配对码错或配对已暂停；`HOST_BUSY` = 对端会话已满；`RATE_LIMITED(429)` = 重试过密（指数退避）。别连续猛点。
3. **直连错误（文件传输/大块数据专用）**：`DIRECT_REQUIRED` = 打洞直连尚未建立（轮询 `remote/status` 的 `sessions[].direct` / `bulkReady`；首轮 5–10 秒，失败按约 10s/30s 重试——等待数轮仍不通即对端对称 NAT/CGNAT/防火墙阻断，文件传输不可用：改用对端自行下载/同局域网或 VPN/自建能直连的网络，如实告知用户，不要猛重试）；`DIRECT_LOST` = 直连在用过之后断开、本会话大块通道作废（重新 `connect` 新会话、等 `direct=true` 且 `bulkReady=true` 后重试；`fs.upload` 用 begin 返回的 `resumeOffset` 续传）。不要用 `exec` 长输出或控制面小包 base64 夹带文件内容绕过（违反仅直连口径，且大结果同样落大块→仍需直连）。
4. **会话绑在被控端应用上**：被控端 a4agent 退出/重启/被安装器停掉，会话立即断。装包这类会停掉应用的操作用 WMI 分离进程：exec 里 `Invoke-CimMethod Win32_Process Create` 拉起一个脚本 → 脚本静默安装、写 marker、拉起应用 → 稍后重新 connect（等直连再次就绪）读 marker/版本验证。
5. **文件写路径受对端工作区白名单约束**（`info.workspaceRoots`/`workspaceStaging`）；要写系统目录就让对端自己的 exec 去下载/写入，而不是经会话硬传。
6. 跨网装包/改配置前先 `info` 摸清对端环境；操作完成后删除临时脚本与安装包，保持工作区干净。
7. **审计**：跨网 `remote/device` 与桌面远控都记 A 侧审计元数据（`GET /api/v1/devices/{name}/remote/audit?limit=100` → `{audit:[{ts, actor, sessionId, reqId, op, code, bytes}]}`，不含正文）。
8. 其余跨网端点一般不用 agent 调：`POST /{name}/remote/clipboard {"sid", "enabled"}` 开关本机剪贴板同步；`/remote/takeover`、`/remote/release`、`/remote/ui-token` 供桌面远控窗口取控制权/界面令牌。

## 使用边界（务必遵守）

1. **只能操作 overview 列出的已配对设备**。配对（建立新信任）是设备所有者在 a4agent 设备页人工确认的动作——**你没有发起配对的能力，也不要尝试**。跨网首次信任绑定（`bindingRequired`）同样由所有者确认，不要擅自 `remote/bind`。
2. **不要索要凭据**。设备令牌与证书指纹由 a4agent 加密托管，不会出现在任何接口响应中。跨网会话的控制码/配对码是「允许被控制」的授权动作，必须由设备持有者提供/确认，不要绕开。
3. **命令会被审计记录**。远程命令与被控端设备业务（含跨网会话）都有完整审计（谁、何时、执行了什么），只执行任务所需范围内的命令；`shell=powershell` 时同样如此。
4. 设备可能离线：调用失败时先重新拉 overview 或对该设备 `ping`，不要盲目重试；跨网调用先看 `/remote/status` 的 `sidecar.relay.connected`（建会话）与 `sessions[].direct` / `bulkReady`（传文件），失败按跨网节区分错误码。
5. 大文件传输（put/get）自带分块与校验，无需你手写分块逻辑（仅同局域网直连可用）；跨网会话的 `fs.upload` 例外：仅打洞直连可用，需按 1MiB 分块（见跨网节）。
6. **写方向操作受被控端工作空间白名单约束**（put、写/删/建目录/移动）：默认仅 **node 暂存目录**可写。上传的脚本/临时产物先 put 到暂存目录再 exec 执行；需要写入其他位置时，把期望路径告知设备所有者在其被控端 `node.json` 的 `workspace` 键中添加（a4agent 无法也不应远程修改白名单）。跨网会话的可写根用 `info` 的 `workspaceRoots`/`workspaceStaging` 查看。
7. **不要绕过跨网文件传输的仅直连约束**：不要用 `exec` 长输出、控制面小包 base64 分片等方式把文件字节夹带过中继；直连打不通时按跨网节建议（对端自行下载、同局域网/VPN、自建可直连网络）并如实告知用户。

## 上传被拒排查（403 SANDBOX_DENIED）

- `put`/写接口返回 403 `SANDBOX_DENIED` = 目标路径不在被控端白名单内，**不是 bug**。
- 报错 `message` 会列出当前允许的根，`detail.allowed_roots`（node v0.5.1+）为机读数组；也可主动调 `GET /api/v1/devices/{name}/workspaces` 查询。
- 默认白名单 = 仅暂存目录（被控端 node 数据目录下 `tmp`，如 `%APPDATA%\a4agent\node\tmp`）；`workspace_staging` 字段给出确切路径。
- 扩大范围：设备所有者编辑被控端 `%APPDATA%\a4agent\node\node.json`，加 `"workspace": ["C:\\某目录"]` 后重启 node（或以 `--workspace "C:\\某目录"` 启动参数）。

## 大 payload / 长脚本投递

- **不要把长脚本或大段内容塞进 `cmd`**：cmd 单条命令行上限 8191 字符，多层引号转义也易出错。长内容一律走文件通道。
- 推荐两步组合：
  1. **写入暂存目录**：`POST /api/v1/devices/{name}/put`（multipart 上传，分块且无大小上限），`remote_path` 填暂存目录下的绝对路径——先调 `GET /api/v1/devices/{name}/workspaces` 拿 `workspace_staging` 的确切路径。
  2. **exec 执行该文件**：如 `{"cmd": "python C:\\...\\tmp\\task.py", "shell": "cmd"}`（命令引号逐字生效，见上表）；长输出用 `job_id` 轮询取回，不要反复重新发起。
- PowerShell 长脚本同理：上传后 `{"cmd": "powershell -File C:\\...\\tmp\\task.ps1", "shell": "cmd"}`；`shell=powershell` 走 `-EncodedCommand` 语义，内嵌引号同样可靠。
- 大数据文件（非脚本）同样先 put 上传、再在 exec 命令里引用该路径处理，产物用 `get` 下载回来。
- 暂存目录恒可写（被控端 node 数据目录下 `tmp`），是这套组合的默认落点；产物清理可在 exec 里执行 `del <路径>`，或交由被控端自行管理。
- **文件在控制端生成，不在 `cmd` 里手工拼**：脚本/JSON/任务书用编辑工具落在控制端本地（如控制端仓库的 tmp/），再 put 上传——在 `cmd` 字符串里手工内联长 JSON 或中文必翻车（GBK 控制台双重转义；实证：cmd 批处理含中文两轮解析断裂、手工内联 JSON 三次 escape 失败）。含中文的 JSON 一律由脚本文件读写（显式 UTF-8）。
- **put 的文件名一律 ASCII**：multipart 文件名经 GBK 控制台传输会把中文写成乱码（内容字节不受影响）——用 `B52-taskbook-volB.md` 这类名字，中文标题写进文件内容。
- **派发长任务书的可靠组合**：put 任务书（ASCII 文件名）→ `shell=powershell` 发短派发词（EncodedCommand 语义保证中文完好）→ 宿主读文件执行；派发后用**一次**截屏确认宿主已进入工作，随后只看 status 通道，不要把截屏当轮询器。

## 宏（xd macro rec/run）——控制端 CLI 能力（非 a4agent HTTP 接口）

`xd macro rec/run` 是 CrossDevice **控制端 CLI（xd.py）** 的本地子命令（契约 V1.7 新增，纯控制端本地功能，协议零变更）：把本机（控制端）录下的一段键鼠操作存成宏文件，再按原节奏回放到任意已注册设备。它须在**装有 CrossDevice 控制端的机器上本地执行**（如在本机 shell 直接运行 `py xd.py macro ...`）；a4agent 本地 HTTP 接口**不提供调宏端点**（上表没有，也不存在），不要尝试经 a4agent HTTP API 调宏。

- **宏 = 白名单动作类型序列**——**不允许任意脚本**（D30 红线：不支持循环、条件、变量、表达式、外部命令）；宏文件只在控制端本地解析与严格校验，不进入被控端执行面，加载校验失败即整体拒绝、不执行任何动作。
- **回放**（`xd macro run <设备> <宏文件> [--speed <倍率 0.01–100，默认 1.0>]`）：按宏内延迟**分段**经既有 `/v1/input` 发送，**全程持输入租约**；他人持有时返回 `INPUT_LEASE_TAKEN` 且不执行；**Ctrl+C 或异常中断会立即 best-effort 释放输入租约**（FR-06"中断即释放"），正常回放结束也会自动释放（不等 60 秒过期）。
- **录制**（`xd macro rec <输出宏文件> [--seconds <N> 默认 10，Ctrl+C 提前结束]`）：经 Windows 低级键鼠钩子（WH_MOUSE_LL/WH_KEYBOARD_LL，纯标准库 ctypes）捕获**控制端本机**键鼠；忽略注入事件（回放不会被自录进去）；钩子安装失败会明确报错。录制完成后**不自动回放**。

宏文件格式、去抖/聚合阈值与示例见 CrossDevice README"宏（macro rec/run）"节与接口契约 §11。

## 派发前宿主冒烟与会话级交互边界（B52 实战补充，2026-11-21）

- **派正式任务书前先做宿主冒烟**：向宿主发一个 30 秒级小任务，确认它能完整跑通一轮再派真活。连通性探测（ping/node/npm/gitee/数据库）看不出**宿主自身**的阻塞项——实证：`dsh headless` 三次拉起即死于缺 LLM 供应商凭据（`MISSING_CREDENTIAL`），而连通检查全绿。冒烟失败先换宿主（如由设备所有者打开桌面端 ZCode）再派发，不要在错误宿主上反复重试。
- **对端宿主会话没有跨设备会话 API**：控制端的会话级工具对对端宿主会话不可达（实测 `proto.sessionNotFound`）——A↔B 的会话级指令传递走「文件通道（put）＋hook 状态回读」；对 GUI 宿主的紧急注入只剩剪贴板＋键注入（脆弱，需设备所有者配合把输入框聚焦），不要把它当常规通道。
- **两机同批先立派发锁**：B 侧开工先在暂存目录写 `driver.lock`（会话标识＋时间戳），A 派发前核对；设备所有者手动开的会话同样登记——双驱动并发做同一自举会重复装环境、并把明文凭据等草稿写进共享工作区（实证）。协议细节见 longtask-prompt skill 的「跨设备双机批」节。
- **远程新建会话先核对工作区选择器（B58 实证，2026-11-21）**：桌面端宿主的「新建任务」页**默认记住上一次的项目**，不会自动指向你要派发的仓库。固定流程：新建任务→点开项目/工作区下拉→**显式选中目标项目**→截屏核验选择器字段（项目＋分支）→再注入派发词。两次会话开在别的项目里、做了一部分工作才被发现，停止＋复原的代价远大于先核验的十秒。

## 跨设备状态汇报（B→A hook 自动上报）——查对端会话进度

被控端（B 侧）上的宿主会话在**关键节点自动向控制端（A 侧）上报状态**，无需任务提示词写任何上报逻辑：a4agent 的 hook 注册器已在宿主配置中挂好 hook（ZCode＝`~/.zcode/cli/config.json` 的 `hooks.events.{Stop, PreToolUse:AskUserQuestion, PermissionRequest}` → `a4agent.exe hook zcode`；覆盖七端，幂等注册，详见 a4agent `backend/app/hooks/register.py`）。hook 触发时把一条状态原子写入被控端 `node/tmp/status/<session_id>.json`（不含令牌/证书/对话正文，workspace 只留目录名），A 侧 backend **每 15 秒轮询拉取**入库。

- **查询**：`GET /api/v1/devices/{name}/status`（单台）或 `GET /api/v1/devices/status`（全部设备一次拉）。响应 `{device, hostname, last_error, sessions: [...]}`；`sessions` 每会话只留最新一条、按时间倒序，字段：`session_id`／`event`／`state`／`agent`／`workspace`／`summary`（≤200 字人读摘要）／`ts`／`age_seconds`／`stale`（>45 秒未更新）及中文标签。
- **关键事件**（会触发 A 侧人读提醒：桌面弹窗/手机推送）：`hook.stop`＝回合完成、`hook.permission`＝权限申请、`hook.question`＝提问等待；其余事件只入库不打扰人。状态按会话保留 7 天、每设备上限 1000 行。

**Agent 使用纪律**：

1. 在对端发起长程任务（如粘贴长任务提示词、启动长会话）后，**不要在任务提示词里写轮询/汇报要求**——宿主级 hook 对该端所有会话自动生效；你要做的是事后用 status 端点查进度，而不是设计上报机制。
2. 经 `/exec`、`/screen` 做的自动化操作**不产生 hook 事件**（它们走 a4agent 通道，不是宿主会话）——查会话进度用 status 端点，不要反复截屏当轮询器。
3. `sessions` 为空 ≠ 设备离线或链路故障：目标会话可能还在长回合中（Stop 尚未触发）。判定顺序：先 `ping` 设备 → 再看响应里 `last_error` → 再下结论。
4. status 只覆盖**会话级**节点（回合完成/提问/权限申请）；批次级里程碑进度不在本通道，仍在项目自身的文档与 git 里——两层互补，不要期待 status 携带任务内容。
5. 若发现某宿主未注册 hook（宿主配置无对应段），提示用户在 a4agent 中执行 hook 注册（幂等、覆盖七端），**不要手写宿主 hook 配置**。
6. **验证/调试 hook 链路时**：向 `a4agent.exe hook <agent>` 喂测试载荷须用 `Start-Process -RedirectStandardInput <载荷文件> -Wait -PassThru`（GUI 子系统 exe 经 PowerShell/cmd 管道直喂会丢 stdin 且进程树挂住直到超时——表现为载荷为空不写状态、`$LASTEXITCODE` 为空，**极易误判"链路不通"**）；exe 冷启动数十秒属正常；合成测试用独立标注的 session_id（如 `a4hook-chain-test-<日期>`），验证后 B/A 两侧痕迹保留 7 天自动清理，无需手删。

### 远程批办（**规划中，未实现——勿调用不存在端点**）

「A 侧替用户处置对端提问/提权」已立项（见 a4agent 仓 `docs/需求识别-远程批办.md`，2026-11-19 拍板）：拟新增 B 侧 pending 队列＋hook 双通道等待（本地注入与 ntfy 先到先得）＋A 侧 `GET /devices/{name}/pending` 与 `POST /devices/{name}/pending/{id}/respond` 两端点＋设备页批办卡；三红线＝**默认关闭（B 侧所有者显式开启 assist 档）／工具白名单（危险类永不远程批）／逐条审计＋身份标注（agent 代答与用户点按区分并写回 B 侧会话）**。**实现入库前，本节所述端点不存在，不要尝试调用**；现状请依本节上文「跨设备状态汇报」的可见性通道，处置仍由 B 侧本机 UI 或手机（out 档）完成。

## 错误形态

业务失败返回 HTTP 4xx/5xx，`{"detail": {"code": "<错误码>", "message": "<中文描述>"}}`；常见码：`NOT_FOUND`（设备名不存在）、`BAD_REQUEST`（参数错误）、`SANDBOX_DENIED`（写路径越白名单，见上节）、`PAIR_*`（配对相关——你不应触发）。跨网补充码：连接阶段 `RELAY_UNREACHABLE` / `RELAY_NOT_CONFIGURED` / `CODE_NOT_FOUND` / `HOST_OFFLINE` / `RATE_LIMITED` / `PAIRING_REQUIRED` / `PAIRING_FAILED` / `HOST_KEY_CHANGED` / `PROTOCOL_MISMATCH` / `HOST_BUSY`；会话与业务 `SESSION_NOT_FOUND` / `SESSION_ENDED`（会话不存在或已结束，重连即可）、`INPUT_LEASE_TAKEN`（输入租约不在本主体）、`PAYLOAD_TOO_LARGE`（单条 args 超 2MiB 或块超 1MiB）、`OP_NOT_ALLOWED`、`ADAPTER_ERROR`、`SIDECAR_UNAVAILABLE`（本机 sidecar 异常）；**文件传输/大块数据直连专用** `DIRECT_REQUIRED`（直连未建立/未打通，仅直连不支持中继兜底）、`DIRECT_LOST`（直连在用过后断开，本会话大块通道作废，重连新会话续传）。`remote/device` 的 `detail.message` 可能是兜底文案，判断以 `detail.code` 为准。长命令记得用 `job_id` 轮询而不是反复发起（跨网是 `op=exec` → `op=job`）。
