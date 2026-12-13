; a4agent 每用户安装脚本（Inno Setup 6）
; 由 build.py --installer 编译，版本号通过 /DMyAppVersion 注入。
; 改名说明（v0.4.0 起 a4api → a4agent）：
;   - AppId 保持不变：Inno 视其为同一应用的升级，卸载入口只有一份；
;   - UsePreviousAppDir=no：安装目录从 Programs\a4api 迁到 Programs\a4agent，
;     旧目录与旧快捷方式在 ssPostInstall 清理（数据目录 %APPDATA% 由应用首启自动迁移）。
; CrossDevice node 运行时（M4/B23/D29）：build.py 构建时从 CrossDevice 源仓暂存
;   node.py / gen_cert.ps1 / LICENSE 到 build\node_runtime\，经 /DNodeRuntimeDir
;   注入后安装到 {app}\node_runtime\（backend.app.devices.node_proc 的第二探测位，
;   无需额外配置即自动生效）；源仓缺席时本文件照常编译出纯 a4agent 包。
;   运行时文件一律不入 a4agent 仓库，仅以构建暂存产物形式进入安装包。
; python-embed 内嵌解释器（C8 方案 A）：build.py 构建时下载 python-embed 暂存到
;   build\node_runtime\python\，同样经 /DNodeRuntimeDir 安装到 {app}\node_runtime\
;   python\（打包态解释器最优先候选，全新机零依赖）；下载失败时条件编译自动跳过。
;   卸载清理由既有 [UninstallDelete] filesandordirs {app}\node_runtime 递归覆盖。
#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
#ifndef NodeRuntimeDir
  #define NodeRuntimeDir "build\node_runtime"
#endif
; 跨网远控 sidecar（build.py 暂存产物）；未暂存时下方 #if 自动跳过
#ifndef SidecarDir
  #define SidecarDir "build\airhand_sidecar"
#endif
; 跨网被控端（Airhand host，build.py 暂存产物）；未暂存时跳过
#ifndef HostDir
  #define HostDir "build\airhand_host"
#endif
; 文件事件发射器（任务产出文件链接，build.py 暂存产物）；未暂存时跳过
#ifndef HookDir
  #define HookDir "build\hook_spool"
#endif
; WebView2 官方 Evergreen Bootstrapper（build.py 下载/暂存）；未暂存时跳过自动安装
#ifndef WebView2Dir
  #define WebView2Dir "build\webview2"
#endif

#define MyAppName "a4agent"
#define MyAppExeName "a4agent.exe"

[Setup]
AppId={{8A3C5F71-2B4D-4E6F-9A0B-1C2D3E4F5A6B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=a4agent
DefaultDirName={localappdata}\Programs\{#MyAppName}
UsePreviousAppDir=no
; 默认 yes 时升级安装会沿用上一次的开始菜单组名（改名用户会残留 a4api 组），强制用新组名
UsePreviousGroup=no
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=a4agent-setup-{#MyAppVersion}
SetupIconFile=resources\logo.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
; 主程序与后台代理（--proxy）的检测与刹停由 [Code] 的 InitializeSetup/InitializeUninstall
; 完成（AppMutex 只能覆盖持互斥体的主程序，且只能让用户手动关闭，无法一键刹停）
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Languages]
; 安装向导默认英文（Default.isl 随 Inno 自带，保证构建可复现）。
; 如需中文向导，把社区翻译文件 ChineseSimplified.isl 放到 resources\inno\ 下
; （Inno 6 不自带该文件），此条件引用会自动生效。
Name: "english"; MessagesFile: "compiler:Default.isl"
#if FileExists("resources\inno\ChineseSimplified.isl")
Name: "chinesesimplified"; MessagesFile: "resources\inno\ChineseSimplified.isl"
#endif

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务："
; 未装 WebView2 的机器上勾选（默认勾选）；用户取消勾选即跳过，安装完成后给出手动下载指引
Name: "webview2"; Description: "安装 Microsoft Edge WebView2 运行时（桌面窗口依赖）"; GroupDescription: "附加任务："; Flags: checkedonce; Check: WebView2Missing

[Files]
Source: "dist\a4agent\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
; CrossDevice node 运行时三件（源为 build.py 暂存产物，非仓库内容）。
; 未暂存（CrossDevice 源仓缺席）时跳过，安装包退化为纯 a4agent 包，
; 设备页运行时缺失由 UI 如实显示（node_proc 探测不到 node.py 置 failed）。
#if FileExists(NodeRuntimeDir + "\node.py")
Source: "{#NodeRuntimeDir}\node.py"; DestDir: "{app}\node_runtime"; Flags: ignoreversion
Source: "{#NodeRuntimeDir}\gen_cert.ps1"; DestDir: "{app}\node_runtime"; Flags: ignoreversion
Source: "{#NodeRuntimeDir}\LICENSE"; DestDir: "{app}\node_runtime"; Flags: ignoreversion
#endif
; python-embed 内嵌解释器（C8 方案 A）：build.py 构建时下载 Windows embeddable
; 包并暂存到 build\node_runtime\python\，安装到 {app}\node_runtime\python\
; （backend.app.devices.node_proc._default_python 的打包态最优先候选），
; 全新机零依赖拉起 node（SA-3 集成点闭合）。未暂存（下载失败/网络不可达）
; 时跳过本条目，安装包退化为无内嵌解释器（node_proc 回退既有探测链）。
#if DirExists(NodeRuntimeDir + "\python")
Source: "{#NodeRuntimeDir}\python\*"; DestDir: "{app}\node_runtime\python"; Flags: ignoreversion recursesubdirs createallsubdirs
#endif
; 跨网远控 sidecar（契约 DD-5：独立可执行文件随安装包分发，不装系统服务/驱动）。
; 由 backend.app.devices.remote 启动守护并随后端退出回收；未暂存时跳过。
#if FileExists(SidecarDir + "\airhand-sidecar.exe")
Source: "{#SidecarDir}\airhand-sidecar.exe"; DestDir: "{app}\airhand_sidecar"; Flags: ignoreversion
#endif
; 跨网被控端（Airhand host，用户权限、无系统服务/驱动/启动项）。
; 运行期配置/身份/码在 %APPDATA%\a4agent\airhand_host（AIRHAND_DATA_DIR 注入），不在安装目录。
#if FileExists(HostDir + "\airhand-host.exe")
Source: "{#HostDir}\airhand-host.exe"; DestDir: "{app}\airhand_host"; Flags: ignoreversion
#endif
; 文件事件发射器（被宿主 hook 调用，一次性进程；只写路径元数据到 %APPDATA%\a4agent\hooks_spool）。
#if FileExists(HookDir + "\a4agent-hook.exe")
Source: "{#HookDir}\a4agent-hook.exe"; DestDir: "{app}\hook_spool"; Flags: ignoreversion
#endif
; WebView2 Evergreen Bootstrapper：解到临时目录，安装阶段按需静默运行，结束后删除。
#if FileExists(WebView2Dir + "\MicrosoftEdgeWebview2Setup.exe")
Source: "{#WebView2Dir}\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}\a4agent"; Flags: deleteafterinstall
#endif

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "启动 {#MyAppName}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
; 后台翻译代理（--proxy 进程）不持 AppMutex，卸载前必须显式停掉并清理 proxy.json
Filename: "{app}\{#MyAppExeName}"; Parameters: "--proxy-stop"; Flags: runhidden

[UninstallDelete]
; 卸载后移除 node 运行时目录（随 [Files] 已被 Inno 移除，此处兜底清理运行期残留，
; 如空目录或第三方工具在运行时目录内产生的临时文件）
Type: filesandordirs; Name: "{app}\node_runtime"
; 卸载后移除跨网远控 sidecar 目录（运行期身份/TOFU 记忆在用户数据目录，不在安装目录）
Type: filesandordirs; Name: "{app}\airhand_sidecar"
; 跨网被控端：运行期数据在 %APPDATA%\a4agent\airhand_host，安装目录只含 exe，兜底清理
Type: filesandordirs; Name: "{app}\airhand_host"
; 文件事件发射器：安装目录只含 exe，spool 在用户数据目录，兜底清理
Type: filesandordirs; Name: "{app}\hook_spool"
; 卸载后移除 {app} 空目录（unins000.exe 自删除时序可能导致目录移除被跳过）
Type: dirifempty; Name: "{app}"

[Code]
const
  AppImageName = 'a4agent.exe';
  // 改名过渡期：从 v0.3.x 升级时旧可执行文件仍是 a4api.exe，检测/刹停一并覆盖
  LegacyImageName = 'a4api.exe';
  // 同一 AppId：v0.3.x 及更早版本的卸载注册表键，InstallLocation 记录旧安装目录
  LegacyUninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{8A3C5F71-2B4D-4E6F-9A0B-1C2D3E4F5A6B}_is1';
  // CrossDevice node 高权限驻留计划任务默认名（node.py DEFAULT_ELEVATE_TASK，
  // 接口契约 §22；对齐 FR-13「卸载时移除计划任务与自启项」，删除失败容错忽略）
  NodeTaskName = 'CrossDeviceNode';

// 终止 a4agent 拉起的本机 node 子进程（M4/FR-13/C8）。
// node 以 python.exe 运行，不能按镜像名 taskkill（会误伤无关 python 进程），
// 按命令行特征定位：含 node.py 且（来自安装目录 node_runtime 或配置指向
// a4agent 数据目录的 node\node.json）——只清 a4agent 形态的 node，
// 不触碰独立部署的 CrossDevice（配置在 %LOCALAPPDATA%\CrossDevice）。
// 已提权驻留的 node 可能因完整性级别拒绝终止（Access Denied），静默忽略：
// 计划任务已随下方删除，重启后不再自启。
procedure KillNodeProcesses();
var
  Rc: Integer;
begin
  Exec('powershell.exe',
       '-NoProfile -ExecutionPolicy Bypass -Command ' +
       '"Get-CimInstance Win32_Process | Where-Object { ($_.Name -like ''python*'') ' +
       '-and ($_.CommandLine -like ''*node.py*'') ' +
       '-and (($_.CommandLine -like ''*node_runtime*'') ' +
       '-or ($_.CommandLine -like ''*a4agent\node\node.json*'')) } ' +
       '| ForEach-Object { taskkill /PID $($_.ProcessId) /F | Out-Null }"',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
end;

// 删除 node 高权限驻留计划任务（schtasks，任务不存在或无权限删除时静默容错）。
procedure DeleteNodeTask();
var
  Rc: Integer;
begin
  Exec(ExpandConstant('{cmd}'),
       '/C schtasks /delete /tn ' + NodeTaskName + ' /f >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
end;

// 终止随 a4agent 分发的跨网被控端。airhand-host.exe 是重命名后的副本，
// 这里只按这个名字匹配——绝不按 airhand.exe 匹配，避免误杀用户自己安装的 Airhand。
procedure KillHostProcesses();
var
  Rc: Integer;
begin
  Exec(ExpandConstant('{cmd}'),
       '/C taskkill /IM airhand-host.exe /T /F >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
end;

// ---- WebView2 运行时检测/静默安装（官方 Evergreen Bootstrapper） ----
// 检测口径（Microsoft Learn《Distribute your app and the WebView2 Runtime》）：
// per-machine 在 HKLM\SOFTWARE\WOW6432Node\...\EdgeUpdate\Clients\{F3017226-...}\pv，
// per-user 在 HKCU\Software\...\EdgeUpdate\Clients\{F3017226-...}\pv；版本非空且非 0.0.0.0 才算已装。
const
  WebView2KeyMachine64 = 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebView2KeyMachine32 = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebView2KeyUser = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebView2DownloadUrl = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';

function WebView2Installed(): Boolean;
var
  Value: String;
  Ok: Boolean;
begin
  Ok := RegQueryStringValue(HKLM, WebView2KeyMachine64, 'pv', Value);
  if not Ok then
    Ok := RegQueryStringValue(HKLM, WebView2KeyMachine32, 'pv', Value);
  if not Ok then
    Ok := RegQueryStringValue(HKCU, WebView2KeyUser, 'pv', Value);
  Result := Ok and (Trim(Value) <> '') and (CompareText(Trim(Value), '0.0.0.0') <> 0);
end;

// [Tasks] 的 Check 入口：已装的机器上不显示这个任务
function WebView2Missing(): Boolean;
begin
  Result := not WebView2Installed();
end;

function TryInstallWebView2(): Boolean;
var
  Rc: Integer;
  Setup: String;
begin
  Setup := ExpandConstant('{tmp}\a4agent\MicrosoftEdgeWebview2Setup.exe');
  if not FileExists(Setup) then
  begin
    Result := False;
    Exit;
  end;
  Exec(Setup, '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Rc);
  Result := WebView2Installed();
end;

var
  PreviousDir: String;

// 与 {app} 同目录判定：Inno 写入卸载注册表的 InstallLocation 带尾部反斜杠
// （如 '...\Programs\a4agent\'），而 {app} 展开后没有，直接字符串比较永不相等，
// 会把「同目录升级」误判为「改名迁移」，ssPostInstall 的 DelTree 将删光刚装好的
// 新版（v0.4.1 实际事故）。比较前统一去掉尾部反斜杠。
function IsDifferentDir(const A, B: String): Boolean;
begin
  Result := (A <> '') and
    (CompareText(RemoveBackslashUnlessRoot(A), RemoveBackslashUnlessRoot(B)) <> 0);
end;

// 是否有指定镜像名的进程在运行（主程序与后台代理共用同一可执行文件）
function ImageRunning(const Image: String): Boolean;
var
  Rc: Integer;
begin
  Result := False;
  if Exec(ExpandConstant('{cmd}'),
          '/C tasklist /FI "IMAGENAME eq ' + Image + '" 2>NUL | find /I "' + Image + '" >NUL',
          '', SW_HIDE, ewWaitUntilTerminated, Rc) then
    Result := (Rc = 0);
end;

function AppRunning(): Boolean;
begin
  Result := ImageRunning(AppImageName) or ImageRunning(LegacyImageName);
end;

// 刹停全部相关服务：先优雅终止（给 SQLite 落盘留 3 秒），仍存活则强制结束，
// 之后最多再等 10 秒确认退出（优雅关闭可能因应用内未完成的网络请求而拖慢进程退出）。
function StopAllAppProcesses(): Boolean;
var
  Rc: Integer;
  I: Integer;
begin
  Result := True;
  Exec(ExpandConstant('{cmd}'), '/C taskkill /IM ' + AppImageName + ' >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
  Exec(ExpandConstant('{cmd}'), '/C taskkill /IM ' + LegacyImageName + ' >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
  for I := 1 to 6 do
  begin
    if not AppRunning() then Exit;
    Sleep(500);
  end;
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /IM ' + AppImageName + ' >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /IM ' + LegacyImageName + ' >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, Rc);
  for I := 1 to 20 do
  begin
    if not AppRunning() then Exit;
    Sleep(500);
  end;
  Result := False;
end;

// 静默判定：Setup 期用 WizardSilent，Uninstall 期用 UninstallSilent。
// WizardSilent 在 Uninstall 阶段调用即 fatal（Internal error: Cannot call
// "WizardSilent" function during Uninstall，B38 卸载黑盒实测发现）——卸载
// 路径一律经本函数取静默态。阶段旗标由两阶段入口函数各自设置。
var
  PhaseUninstall: Boolean;

function IsSilentInstall(): Boolean;
begin
  if PhaseUninstall then
    Result := UninstallSilent()
  else
    Result := WizardSilent();
end;

// 静默安装/卸载（如应用内更新触发）没有界面可点：AppRunning 时默认确认刹停；
// 交互安装则弹中文确认框，用户选「否」直接中止。
function ConfirmStopAndStop(): Boolean;
begin
  Result := True;
  if IsSilentInstall() then
    Exit;  // 静默：无需确认，交给下方 StopAllAppProcesses
  if MsgBox('检测到 a4agent（或改名前的 a4api）正在运行（主界面或后台代理服务）。' #13#10 #13#10
            '是否关闭全部相关服务并继续？',
            mbConfirmation, MB_YESNO) = IDYES then
    Exit;
  Result := False;  // 用户选择不关闭 → 中止
end;

// 安装阶段收尾：WebView2 缺失时（默认勾选的任务未取消）静默安装；
// 失败/跳过都给出可执行的下载指引（静默安装无法弹窗，交给安装日志记录）。
procedure EnsureWebView2();
begin
  if WebView2Installed() then
  begin
    Log('WebView2: runtime already installed, skipping');
    Exit;
  end;
  Log('WebView2: runtime missing');
  if WizardIsTaskSelected('webview2') then
  begin
    if TryInstallWebView2() then
      Log('WebView2: silent install succeeded')
    else if not IsSilentInstall() then
      MsgBox('Microsoft Edge WebView2 运行时自动安装未成功。' #13#10 #13#10
             '请到以下地址下载安装后重新启动 a4agent：' #13#10 + WebView2DownloadUrl,
             mbInformation, MB_OK);
  end
  else if not IsSilentInstall() then
    MsgBox('未安装 Microsoft Edge WebView2 运行时，a4agent 的桌面窗口将无法启动。' #13#10 #13#10
           '请到以下地址下载安装（或用安装程序重新安装并勾选对应任务）：' #13#10 + WebView2DownloadUrl,
           mbInformation, MB_OK);
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  PhaseUninstall := False;
  // 读取旧版本（同名 AppId）的安装目录，供 ssInstall 停旧代理、ssPostInstall 清理旧目录
  PreviousDir := '';
  RegQueryStringValue(HKCU, LegacyUninstallKey, 'InstallLocation', PreviousDir);
  if AppRunning() then
  begin
    if ConfirmStopAndStop() then
    begin
      if not StopAllAppProcesses() then
      begin
        if not IsSilentInstall() then
          MsgBox('无法结束 a4agent 进程，请手动关闭后重试安装。', mbCriticalError, MB_OK);
        Result := False;
      end;
    end
    else
      Result := False;
  end;
  // 无论主程序是否在跑，先把跨网被控端停掉：否则升级覆盖 airhand-host.exe 会撞文件锁
  if Result then
    KillHostProcesses();
  // 主程序被杀后，a4agent 管理的 node（node_runtime\python.exe 跑 node.py）会成孤儿并占住
  // 目标目录里的 python 文件；静默升级时 RestartManager 关不掉它会让安装直接中止。
  // 这里沿用卸载路径的同款命令行特征清理，只动 a4agent 形态的 node。
  if Result then
    KillNodeProcesses();
end;

function InitializeUninstall(): Boolean;
begin
  Result := True;
  PhaseUninstall := True;
  // 卸载文案标注数据目录策略（与既有卸载策略一致：只清安装目录，保留 %APPDATA% 数据）
  if not IsSilentInstall() then
    MsgBox('卸载将终止本机 node 子进程、删除计划任务 ' + NodeTaskName +
           '，并移除安装目录（含内嵌的 CrossDevice node 运行时）。' #13#10 #13#10
           '配置与数据（含设备 node 配置）保存在 ' +
           RemoveBackslashUnlessRoot(ExpandConstant('{userappdata}')) +
           '\a4agent，卸载不会删除；如需一并清除请卸载后手动删除该目录。',
           mbInformation, MB_OK);
  if AppRunning() then
  begin
    if ConfirmStopAndStop() then
    begin
      if not StopAllAppProcesses() then
      begin
        if not IsSilentInstall() then
          MsgBox('无法结束 a4agent 进程，请手动关闭后重试卸载。', mbCriticalError, MB_OK);
        Result := False;
      end;
    end
    else
      Result := False;
  end;
  if not Result then
    Exit;
  // 卸载清理三件（FR-13/C8）：a4agent 刹停后孤儿化的 node 子进程按命令行特征终止；
  // node 高权限驻留计划任务删除（容错，不存在不报错）；
  // 安装目录 node_runtime/ 由 [Files] 反向删除与 [UninstallDelete] 兜底移除。
  KillNodeProcesses();
  DeleteNodeTask();
  KillHostProcesses();
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ErrorCode: Integer;
  ExePath: String;
begin
  if CurStep = ssInstall then
  begin
    // 升级/覆盖安装：先停旧代理、清掉旧 onedir 残留（_internal 中被删的 DLL 不会自动移除，
    // 且正在运行的代理会锁住 exe/DLL 导致拷贝失败），确保全新文件落盘。
    ExePath := ExpandConstant('{app}\') + AppImageName;
    if FileExists(ExePath) then
    begin
      Exec(ExePath, '--proxy-stop', '', SW_HIDE, ewWaitUntilTerminated, ErrorCode);
      DelTree(ExpandConstant('{app}\_internal'), True, True, True);
    end;
    // 从 v0.3.x 升级：旧目录（Programs\a4api）里的旧 exe 也要优雅停掉后台代理
    if IsDifferentDir(PreviousDir, ExpandConstant('{app}')) then
    begin
      ExePath := PreviousDir + '\' + LegacyImageName;
      if FileExists(ExePath) then
        Exec(ExePath, '--proxy-stop', '', SW_HIDE, ewWaitUntilTerminated, ErrorCode);
    end;
  end;

  if CurStep = ssPostInstall then
  begin
    // 改名迁移收尾：卸载注册表已指向新目录，旧安装目录与旧快捷方式一并清理
    if IsDifferentDir(PreviousDir, ExpandConstant('{app}')) and DirExists(PreviousDir) then
      DelTree(PreviousDir, True, True, True);
    DeleteFile(ExpandConstant('{userprograms}\a4api.lnk'));
    DeleteFile(ExpandConstant('{userdesktop}\a4api.lnk'));
    DeleteFile(ExpandConstant('{commonprograms}\a4api.lnk'));
    DeleteFile(ExpandConstant('{commondesktop}\a4api.lnk'));
    // 旧组文件夹（UsePreviousGroup=yes 时代 0.4.0/0.4.1 把 a4agent.lnk 装进了 a4api 组）
    if DirExists(ExpandConstant('{userprograms}\a4api')) then
      DelTree(ExpandConstant('{userprograms}\a4api'), True, True, True);
    // 安装形态首启自动拉起本机 node（M4/C8）：预写设备运行时设置 auto_start=true，
    // 应用启动时据此拉起 node 守护（证书缺失自动生成）。仅当设置文件不存在时写入，
    // 不覆盖用户既有配置（dev 态无此文件也不写，默认不自动拉起）。
    if not DirExists(ExpandConstant('{userappdata}\a4agent')) then
      ForceDirectories(ExpandConstant('{userappdata}\a4agent'));
    if not FileExists(ExpandConstant('{userappdata}\a4agent\device_runtime.json')) then
      SaveStringToFile(ExpandConstant('{userappdata}\a4agent\device_runtime.json'),
        '{"auto_start": true}', False);
    // WebView2 检测/静默安装（文件已在 [Files] 解到 {tmp}\a4agent）
    EnsureWebView2();
  end;
end;
