//! 对端复制的文件放进本机剪贴板：**粘贴时才传**。
//!
//! Windows 用「虚拟文件」（`CFSTR_FILEDESCRIPTORW` + `CFSTR_FILECONTENTS`，和远程桌面一样）：
//! 资源管理器粘贴时才要每个文件的内容，读多少取多少，进度和取消都是资源管理器自己的。
//! 不提供 `CF_HDROP`：本机的剪贴板同步也就不会把它当成本机复制了文件、又公告回去。
//! 另放一个本进程私有的格式，用来认出剪贴板里是自己放进去的（[`is_ours`] 回环过滤）。
//!
//! 移植自上游 `client/src-tauri/src/clipfiles/{mod,windows}.rs`，裁剪掉 Linux（FUSE）/macOS
//! （菜单栏）/SYSTEM 服务 + 托盘的分支，只保留控制端在登录用户会话里的路径。
//! 对端给的名字在本机不一定合法（Linux 上可以有 `:`、`?`，Windows 不区分大小写）：
//! 放进剪贴板之前按本机的规矩改（[`local_name`]），改不了的（路径太长）跳过；
//! 路径里有 `..`、盘符、分隔符这类不合规矩的段一律跳过。

use std::collections::HashSet;
use std::mem::ManuallyDrop;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};

use airhand_link::files::{RemoteFile, RemoteOffer};
use airhand_proto::files::{FileEntry, FileError, FileKind};
use windows::core::{BOOL, HRESULT, PWSTR, Ref, Result, implement, w};
use windows::Win32::Foundation::{
    DV_E_FORMATETC, DV_E_LINDEX, E_FAIL, E_INVALIDARG, E_NOTIMPL, FILETIME, HGLOBAL, LPARAM,
    OLE_E_ADVISENOTSUPPORTED, S_FALSE, S_OK, STG_E_INVALIDFUNCTION, WPARAM,
};
use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL};
use windows::Win32::System::Com::{
    CoTaskMemAlloc, DATADIR_GET, DVASPECT_CONTENT, FORMATETC, IAdviseSink, IDataObject,
    IDataObject_Impl, IEnumFORMATETC, IEnumSTATDATA, ISequentialStream_Impl, IStream, IStream_Impl,
    LOCKTYPE, STATFLAG, STATFLAG_NONAME, STATSTG, STGC, STGMEDIUM, STGMEDIUM_0, STGTY_STREAM,
    STREAM_SEEK, STREAM_SEEK_CUR, STREAM_SEEK_END, STREAM_SEEK_SET, TYMED_HGLOBAL, TYMED_ISTREAM,
};
use windows::Win32::System::DataExchange::{
    GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
};
use windows::Win32::System::Memory::{
    GMEM_MOVEABLE, GMEM_ZEROINIT, GlobalAlloc, GlobalLock, GlobalUnlock,
};
use windows::Win32::System::Ole::{DROPEFFECT_COPY, OleInitialize, OleSetClipboard, ReleaseStgMedium};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Shell::{
    CFSTR_FILECONTENTS, CFSTR_FILEDESCRIPTORW, CFSTR_PREFERREDDROPEFFECT, FD_ATTRIBUTES,
    FD_FILESIZE, FD_PROGRESSUI, FD_UNICODE, FD_WRITESTIME, FILEDESCRIPTORW, FILEGROUPDESCRIPTORW,
    SHCreateStdEnumFmtEtc,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, MSG, PM_NOREMOVE, PeekMessageW, PostThreadMessageW,
    TranslateMessage, WM_APP, WM_USER,
};

/// 文件描述里的名字最多这么多个字符（`cFileName` 是 `WCHAR[260]`，留一个给结尾的 0）
const MAX_PATH_CHARS: usize = 259;

/// 对方复制的文件从哪里取：一般就是会话里的 [`RemoteOffer`]。方法都是阻塞的
pub trait Source: Send + Sync + 'static {
    /// 用户在对方那里选中的那几项
    fn items(&self) -> Vec<FileEntry>;
    /// 列出目录（见 [`RemoteOffer::list_blocking`]）
    fn list(&self, path: &[String], recursive: bool) -> std::result::Result<Vec<FileEntry>, FileError>;
    /// 打开文件（读的时候才去取）
    fn open(&self, path: Vec<String>, size: u64, mtime: Option<u64>) -> Box<dyn SourceFile>;
    /// 放进剪贴板了（放不了也要说）
    fn ready(&self);
    /// 同一个公告（拿掉时认它）
    fn key(&self) -> u64;
}

/// 对方的一个文件（见 [`RemoteFile`]）。方法都是阻塞的
pub trait SourceFile: Send {
    fn read(&mut self, buf: &mut [u8]) -> std::result::Result<usize, FileError>;
    fn seek(&mut self, pos: u64);
    fn position(&self) -> u64;
    fn size(&self) -> u64;
    fn name(&self) -> String;
}

/// 会话里的公告：直接向对方取
impl Source for RemoteOffer {
    fn items(&self) -> Vec<FileEntry> {
        RemoteOffer::items(self).to_vec()
    }

    fn list(&self, path: &[String], recursive: bool) -> std::result::Result<Vec<FileEntry>, FileError> {
        self.list_blocking(path, recursive)
    }

    fn open(&self, path: Vec<String>, size: u64, mtime: Option<u64>) -> Box<dyn SourceFile> {
        Box::new(self.open(path, size, mtime))
    }

    fn ready(&self) {
        RemoteOffer::ready(self);
    }

    fn key(&self) -> u64 {
        RemoteOffer::key(self)
    }
}

impl SourceFile for RemoteFile {
    fn read(&mut self, buf: &mut [u8]) -> std::result::Result<usize, FileError> {
        self.read_blocking(buf)
    }

    fn seek(&mut self, pos: u64) {
        RemoteFile::seek(self, pos);
    }

    fn position(&self) -> u64 {
        RemoteFile::position(self)
    }

    fn size(&self) -> u64 {
        RemoteFile::size(self)
    }

    fn name(&self) -> String {
        RemoteFile::name(self).to_string()
    }
}

// ---------------------------------------------------------------------------
// 名字按本机的规矩改 + 公告清单渲染（纯计算，可单测）
// ---------------------------------------------------------------------------

/// 放进本机剪贴板的一项：对方那里的路径，本机的名字（几段，按本机的规矩改过）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Local {
    pub remote: Vec<String>,
    pub local: Vec<String>,
    pub kind: FileKind,
    pub size: u64,
    pub mtime: Option<u64>,
}

/// 名字在本机的样子（Windows 的规矩：不能有 `<>:"/\|?*` 和控制字符，结尾不能是点和空格，
/// 不能是 CON、NUL、COM1 这些设备名）
pub fn local_name(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| {
            if c < ' ' || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    if s.ends_with(['.', ' ']) {
        while s.ends_with(['.', ' ']) {
            s.pop();
        }
        s.push('_');
    }
    if s.is_empty() {
        s.push('_');
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        s.insert(0, '_');
    }
    s
}

/// 对方给的路径段是不是普通的：不许是 `..`、`.`、空段，也不许带分隔符或 NUL（防越界）。
/// 冒号这类在本机非法的字符不在这里拒绝——[`local_name`] 会把它改成 `_`，跳过的应该是爬不出去但也放不了的东西
fn safe_component(s: &str) -> bool {
    !s.is_empty() && s != "." && s != ".." && !s.contains(['/', '\\', '\0'])
}

/// 对方给的相对路径（列目录得到的）必须是普通的几段
fn safe_rel(path: &[String]) -> bool {
    !path.is_empty() && path.iter().all(|s| safe_component(s))
}

/// 公告里的一项（和它下面的整棵树，`tree` 是对方列出来的，路径相对这一项）在本机的样子：
/// 先目录后里面的东西，名字按本机的规矩改过，同一个目录里只差大小写的改名（`a (2).txt`）。
/// 链接、路径太长（`max_path` 个字符以上）的、路径段不合规矩的跳过，返回跳过了几项
pub fn local_names(
    item: &FileEntry,
    tree: &[FileEntry],
    taken: &mut HashSet<String>,
    max_path: usize,
    out: &mut Vec<Local>,
) -> usize {
    let mut skipped = 0;
    // 对方路径（相对这一项）→ 本机路径
    let mut dirs: std::collections::HashMap<Vec<String>, Vec<String>> = Default::default();
    let mut push = |remote_rel: &[String], parent: Vec<String>, e: &FileEntry, out: &mut Vec<Local>| {
        let name = unique(&parent, &local_name(e.name()), taken);
        let mut local = parent;
        local.push(name);
        if local.iter().map(|s| s.chars().count() + 1).sum::<usize>() > max_path {
            return None;
        }
        let mut remote = item.path.clone();
        remote.extend(remote_rel.iter().cloned());
        out.push(Local {
            remote,
            local: local.clone(),
            kind: e.kind,
            size: e.size,
            mtime: e.mtime,
        });
        Some(local)
    };
    if !safe_rel(&item.path) {
        // 公告本身的一项就不合规矩：整项连同它下面的一起跳过
        return 1 + tree.len();
    }
    match item.kind {
        FileKind::File | FileKind::Dir => {
            let Some(root) = push(&[], Vec::new(), item, out) else {
                return 1 + tree.len();
            };
            if item.kind == FileKind::Dir {
                dirs.insert(Vec::new(), root);
                for e in tree {
                    // 对方列出来的相对路径：不许 `..`、盘符、分隔符（防越界）
                    if !safe_rel(&e.path) {
                        skipped += 1;
                        continue;
                    }
                    let (parent_rel, _) = e.path.split_at(e.path.len().saturating_sub(1));
                    let Some(parent) = dirs.get(parent_rel).cloned() else {
                        // 上一层跳过了
                        skipped += 1;
                        continue;
                    };
                    match e.kind {
                        FileKind::Dir | FileKind::File => match push(&e.path, parent, e, out) {
                            Some(local) if e.kind == FileKind::Dir => {
                                dirs.insert(e.path.clone(), local);
                            }
                            Some(_) => {}
                            None => skipped += 1,
                        },
                        // 本机表示不了的链接、不认识的
                        _ => skipped += 1,
                    }
                }
            }
        }
        _ => skipped += 1,
    }
    skipped
}

/// 同一个目录里不区分大小写地不重名：重了就加 ` (2)`、` (3)`……（加在扩展名前面）
fn unique(parent: &[String], name: &str, taken: &mut HashSet<String>) -> String {
    let key = |n: &str| {
        let mut k = parent.join("\\");
        k.push('\\');
        k.push_str(&n.to_lowercase());
        k
    };
    if taken.insert(key(name)) {
        return name.to_string();
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    for n in 2.. {
        let candidate = format!("{stem} ({n}){ext}");
        if taken.insert(key(&candidate)) {
            return candidate;
        }
    }
    unreachable!()
}

// ---------------------------------------------------------------------------
// 剪贴板上的虚拟文件（一个 STA 线程拥有 OLE 剪贴板上的数据对象）
// ---------------------------------------------------------------------------

/// 剪贴板格式
struct Formats {
    descriptor: u16,
    contents: u16,
    effect: u16,
    /// 本进程私有：剪贴板里的是自己放的
    marker: u16,
}

fn formats() -> &'static Formats {
    static F: OnceLock<Formats> = OnceLock::new();
    F.get_or_init(|| unsafe {
        Formats {
            descriptor: RegisterClipboardFormatW(CFSTR_FILEDESCRIPTORW) as u16,
            contents: RegisterClipboardFormatW(CFSTR_FILECONTENTS) as u16,
            effect: RegisterClipboardFormatW(CFSTR_PREFERREDDROPEFFECT) as u16,
            marker: RegisterClipboardFormatW(w!("Airhand Remote Files")) as u16,
        }
    })
}

enum Cmd {
    Apply(Arc<dyn Source>),
    /// 按 [Source::key]
    Withdraw(u64),
}

/// 拥有剪贴板上的数据对象的 STA 线程
struct Sta {
    tx: Mutex<mpsc::Sender<Cmd>>,
    thread: u32,
}

fn sta() -> std::result::Result<&'static Sta, String> {
    static STA: OnceLock<std::result::Result<Sta, String>> = OnceLock::new();
    match STA.get_or_init(start) {
        Ok(s) => Ok(s),
        Err(e) => Err(e.clone()),
    }
}

fn start() -> std::result::Result<Sta, String> {
    let (tx, rx) = mpsc::channel();
    let (ready_tx, ready_rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("a4agent-clipfiles".into())
        .spawn(move || run(rx, ready_tx))
        .map_err(|e| format!("无法启动剪贴板文件线程：{e}"))?;
    match ready_rx.recv() {
        Ok(Ok(id)) => Ok(Sta {
            tx: Mutex::new(tx),
            thread: id,
        }),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("剪贴板文件线程启动前就退出了".into()),
    }
}

/// 组件可用性探测（不碰剪贴板内容）：STA 线程起来、OLE 初始化成功才算可用。
/// 失败时 connect 回退 `Frontend::Browser`（会话本身不受影响）
pub fn probe() -> std::result::Result<(), String> {
    sta().map(|_| ())
}

fn send(cmd: Cmd) {
    let s = match sta() {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(error = %e, "剪贴板文件组件不可用");
            if let Cmd::Apply(source) = cmd {
                source.ready();
            }
            return;
        }
    };
    let sent = s.tx.lock().unwrap().send(cmd);
    if let Err(mpsc::SendError(Cmd::Apply(source))) = sent {
        source.ready();
        return;
    }
    unsafe {
        let _ = PostThreadMessageW(s.thread, WM_APP, WPARAM(0), LPARAM(0));
    }
}

/// 对方复制了文件：放进本机剪贴板（之前放的随之作废）。放好了（放不了也一样）告诉对方
pub fn apply(offer: RemoteOffer) {
    let source: Arc<dyn Source> = Arc::new(offer);
    send(Cmd::Apply(source));
}

/// 会话结束了：本机剪贴板里还是它的文件的话拿掉（之后再粘贴也取不到了）
pub fn withdraw(offer: &RemoteOffer) {
    send(Cmd::Withdraw(offer.key()));
}

/// 本机剪贴板里是不是对方刚放进去的文件（自己放的）：是的话不当成本机复制了东西（不然又公告回去）
pub fn is_ours() -> bool {
    unsafe { IsClipboardFormatAvailable(formats().marker as u32).is_ok() }
}

/// 剪贴板上现在是哪个公告（放上去之后剪贴板的序号没变才还是它）
struct Current {
    key: u64,
    sequence: u32,
}

fn run(rx: mpsc::Receiver<Cmd>, ready: mpsc::Sender<std::result::Result<u32, String>>) {
    unsafe {
        if let Err(e) = OleInitialize(None) {
            let _ = ready.send(Err(format!("OleInitialize 失败：{e}")));
            return;
        }
        let mut msg = MSG::default();
        // 先建好消息队列，别的线程才能往这里 PostThreadMessage
        let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
        let _ = ready.send(Ok(GetCurrentThreadId()));
        let mut current: Option<Current> = None;
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if msg.message == WM_APP && msg.hwnd.is_invalid() {
                while let Ok(cmd) = rx.try_recv() {
                    handle(cmd, &mut current);
                }
                continue;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

fn handle(cmd: Cmd, current: &mut Option<Current>) {
    match cmd {
        Cmd::Apply(source) => {
            let key = source.key();
            let obj: IDataObject = DataObject::new(source.clone()).into();
            // 别的程序正开着剪贴板：等一下再试
            let mut placed = false;
            for _ in 0..10 {
                if unsafe { OleSetClipboard(&obj) }.is_ok() {
                    placed = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            source.ready();
            if placed {
                tracing::debug!(key, "put the peer's files on the clipboard");
                *current = Some(Current {
                    key,
                    sequence: unsafe { GetClipboardSequenceNumber() },
                });
            } else {
                tracing::warn!("can't put the peer's files on the clipboard: it stayed busy");
            }
        }
        Cmd::Withdraw(key) => {
            let ours = current.as_ref().is_some_and(|c| {
                c.key == key && unsafe { GetClipboardSequenceNumber() } == c.sequence
            });
            if ours {
                unsafe {
                    let _ = OleSetClipboard(None);
                }
            }
            if current.as_ref().is_some_and(|c| c.key == key) {
                *current = None;
            }
        }
    }
}

/// 剪贴板上的数据对象（见模块说明）
#[implement(IDataObject)]
struct DataObject {
    source: Arc<dyn Source>,
    /// 整棵树：第一次要文件描述时才向对方列（之后的 `FileContents` 按序号找）
    tree: Mutex<Option<std::result::Result<Vec<Local>, FileError>>>,
}

impl DataObject {
    fn new(source: Arc<dyn Source>) -> Self {
        Self {
            source,
            tree: Mutex::new(None),
        }
    }

    /// 整棵树在本机的样子（阻塞：要等对方列目录）
    fn tree(&self) -> std::result::Result<Vec<Local>, FileError> {
        let mut t = self.tree.lock().unwrap();
        if let Some(r) = &*t {
            return r.clone();
        }
        let r = (|| {
            let mut out = Vec::new();
            let mut taken = HashSet::new();
            let mut skipped = 0;
            for item in self.source.items() {
                let tree = match item.kind {
                    FileKind::Dir => self.source.list(&item.path, true)?,
                    _ => Vec::new(),
                };
                skipped += local_names(&item, &tree, &mut taken, MAX_PATH_CHARS, &mut out);
            }
            if skipped > 0 {
                tracing::info!(
                    skipped,
                    "some of the peer's files can't be pasted here (links, paths too long)"
                );
            }
            Ok(out)
        })();
        *t = Some(r.clone());
        r
    }

    /// `FileGroupDescriptorW`
    fn descriptor(&self) -> Result<STGMEDIUM> {
        let tree = self.tree().map_err(|e| {
            tracing::debug!(?e, "can't list the peer's files");
            windows::core::Error::from(E_FAIL)
        })?;
        let header = std::mem::offset_of!(FILEGROUPDESCRIPTORW, fgd);
        let size = header + tree.len().max(1) * size_of::<FILEDESCRIPTORW>();
        let flags = (FD_ATTRIBUTES.0 | FD_FILESIZE.0 | FD_WRITESTIME.0 | FD_PROGRESSUI.0) as u32
            | FD_UNICODE.0 as u32;
        let descriptors = tree.iter().map(|l| {
            // FILEDESCRIPTORW 是紧凑排列的（字段不对齐）：名字先放好，整个赋值
            let mut file_name = [0u16; 260];
            let name: Vec<u16> = l.local.join("\\").encode_utf16().collect();
            let n = name.len().min(file_name.len() - 1);
            file_name[..n].copy_from_slice(&name[..n]);
            FILEDESCRIPTORW {
                dwFlags: flags,
                dwFileAttributes: if l.kind == FileKind::Dir {
                    FILE_ATTRIBUTE_DIRECTORY.0
                } else {
                    FILE_ATTRIBUTE_NORMAL.0
                },
                nFileSizeHigh: (l.size >> 32) as u32,
                nFileSizeLow: l.size as u32,
                ftLastWriteTime: filetime(l.mtime),
                cFileName: file_name,
                ..Default::default()
            }
        });
        let mut bytes = vec![0u8; size];
        bytes[..4].copy_from_slice(&(tree.len() as u32).to_le_bytes());
        for (i, d) in descriptors.enumerate() {
            let at = header + i * size_of::<FILEDESCRIPTORW>();
            // SAFETY: FILEDESCRIPTORW 是普通的 C 结构体，按字节拷贝
            let raw = unsafe {
                std::slice::from_raw_parts(
                    (&d as *const FILEDESCRIPTORW).cast::<u8>(),
                    size_of::<FILEDESCRIPTORW>(),
                )
            };
            bytes[at..at + raw.len()].copy_from_slice(raw);
        }
        hglobal(&bytes)
    }

    /// `FileContents` 的第 `index` 项
    fn contents(&self, index: i32) -> Result<STGMEDIUM> {
        let tree = self.tree().map_err(|_| windows::core::Error::from(E_FAIL))?;
        let l = usize::try_from(index)
            .ok()
            .and_then(|i| tree.get(i))
            .filter(|l| l.kind == FileKind::File)
            .ok_or(windows::core::Error::from(DV_E_LINDEX))?;
        let file = self.source.open(l.remote.clone(), l.size, l.mtime);
        let stream: IStream = RemoteStream {
            file: Mutex::new(file),
            mtime: l.mtime,
        }
        .into();
        Ok(STGMEDIUM {
            tymed: TYMED_ISTREAM.0 as u32,
            u: STGMEDIUM_0 {
                pstm: ManuallyDrop::new(Some(stream)),
            },
            pUnkForRelease: ManuallyDrop::new(None),
        })
    }

    fn supports(f: &FORMATETC) -> bool {
        let cf = formats();
        let hglobal = f.tymed & TYMED_HGLOBAL.0 as u32 != 0;
        (f.cfFormat == cf.descriptor && hglobal)
            || (f.cfFormat == cf.contents && f.tymed & TYMED_ISTREAM.0 as u32 != 0)
            || (f.cfFormat == cf.effect && hglobal)
            || (f.cfFormat == cf.marker && hglobal)
    }
}

/// 一块全局内存（`STGMEDIUM`，`TYMED_HGLOBAL`），装着 `bytes`
fn hglobal(bytes: &[u8]) -> Result<STGMEDIUM> {
    unsafe {
        let h: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len().max(1))?;
        let p = GlobalLock(h);
        if p.is_null() {
            return Err(E_FAIL.into());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), p.cast::<u8>(), bytes.len());
        let _ = GlobalUnlock(h);
        Ok(STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: h },
            pUnkForRelease: ManuallyDrop::new(None),
        })
    }
}

/// Unix 毫秒 → FILETIME（1601 年起的 100 纳秒）；不知道时是 0
fn filetime(mtime: Option<u64>) -> FILETIME {
    let t = mtime.map_or(0, |ms| (ms + 11_644_473_600_000) * 10_000);
    FILETIME {
        dwLowDateTime: t as u32,
        dwHighDateTime: (t >> 32) as u32,
    }
}

fn formatetc(cf: u16, tymed: u32) -> FORMATETC {
    FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed,
    }
}

impl IDataObject_Impl for DataObject_Impl {
    fn GetData(&self, f: *const FORMATETC) -> Result<STGMEDIUM> {
        let f = unsafe { f.as_ref() }.ok_or(windows::core::Error::from(E_INVALIDARG))?;
        let cf = formats();
        if !DataObject::supports(f) {
            return Err(DV_E_FORMATETC.into());
        }
        if f.cfFormat == cf.descriptor {
            self.descriptor()
        } else if f.cfFormat == cf.contents {
            self.contents(f.lindex)
        } else if f.cfFormat == cf.effect {
            hglobal(&DROPEFFECT_COPY.0.to_le_bytes())
        } else {
            hglobal(&std::process::id().to_le_bytes())
        }
    }

    fn GetDataHere(&self, _: *const FORMATETC, _: *mut STGMEDIUM) -> Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn QueryGetData(&self, f: *const FORMATETC) -> HRESULT {
        match unsafe { f.as_ref() } {
            Some(f) if DataObject::supports(f) => S_OK,
            _ => DV_E_FORMATETC,
        }
    }

    fn GetCanonicalFormatEtc(&self, _: *const FORMATETC, out: *mut FORMATETC) -> HRESULT {
        if let Some(out) = unsafe { out.as_mut() } {
            out.ptd = std::ptr::null_mut();
        }
        // DATA_S_SAMEFORMATETC
        HRESULT(0x0004_0130)
    }

    /// 资源管理器粘贴完会告诉数据对象做了什么（"Performed DropEffect"、"Paste Succeeded"）：收下就是了
    fn SetData(&self, _: *const FORMATETC, medium: *const STGMEDIUM, release: BOOL) -> Result<()> {
        if release.as_bool() && !medium.is_null() {
            unsafe { ReleaseStgMedium(medium.cast_mut()) };
        }
        Ok(())
    }

    fn EnumFormatEtc(&self, direction: u32) -> Result<IEnumFORMATETC> {
        if direction != DATADIR_GET.0 as u32 {
            return Err(E_NOTIMPL.into());
        }
        let cf = formats();
        let all = [
            formatetc(cf.descriptor, TYMED_HGLOBAL.0 as u32),
            formatetc(cf.contents, TYMED_ISTREAM.0 as u32),
            formatetc(cf.effect, TYMED_HGLOBAL.0 as u32),
            formatetc(cf.marker, TYMED_HGLOBAL.0 as u32),
        ];
        unsafe { SHCreateStdEnumFmtEtc(&all) }
    }

    fn DAdvise(&self, _: *const FORMATETC, _: u32, _: Ref<IAdviseSink>) -> Result<u32> {
        Err(OLE_E_ADVISENOTSUPPORTED.into())
    }

    fn DUnadvise(&self, _: u32) -> Result<()> {
        Err(OLE_E_ADVISENOTSUPPORTED.into())
    }

    fn EnumDAdvise(&self) -> Result<IEnumSTATDATA> {
        Err(OLE_E_ADVISENOTSUPPORTED.into())
    }
}

/// 对方的一个文件（`FileContents`）：资源管理器读多少向对方取多少
#[implement(IStream)]
struct RemoteStream {
    file: Mutex<Box<dyn SourceFile>>,
    mtime: Option<u64>,
}

impl ISequentialStream_Impl for RemoteStream_Impl {
    fn Read(&self, pv: *mut core::ffi::c_void, cb: u32, read: *mut u32) -> HRESULT {
        if pv.is_null() {
            return E_INVALIDARG;
        }
        // SAFETY: 调用的一方给的缓冲区有 cb 个字节
        let buf = unsafe { std::slice::from_raw_parts_mut(pv.cast::<u8>(), cb as usize) };
        let mut file = self.file.lock().unwrap();
        // 读满（或者读到末尾）：有的程序把读得比要的少当成到末尾了
        let mut got = 0;
        let result = loop {
            if got == buf.len() {
                break S_OK;
            }
            match file.read(&mut buf[got..]) {
                Ok(0) => break S_FALSE,
                Ok(n) => got += n,
                Err(e) => {
                    // 只记错误类型，不记文件名与内容
                    tracing::debug!(?e, "reading a pasted file failed");
                    break E_FAIL;
                }
            }
        };
        if let Some(read) = unsafe { read.as_mut() } {
            *read = got as u32;
        }
        result
    }

    fn Write(&self, _: *const core::ffi::c_void, _: u32, _: *mut u32) -> HRESULT {
        STG_E_INVALIDFUNCTION
    }
}

impl IStream_Impl for RemoteStream_Impl {
    fn Seek(&self, distance: i64, origin: STREAM_SEEK, new: *mut u64) -> Result<()> {
        let mut file = self.file.lock().unwrap();
        let base = match origin {
            STREAM_SEEK_SET => 0,
            STREAM_SEEK_CUR => file.position() as i64,
            STREAM_SEEK_END => file.size() as i64,
            _ => return Err(STG_E_INVALIDFUNCTION.into()),
        };
        let pos = base
            .checked_add(distance)
            .filter(|p| *p >= 0)
            .ok_or(windows::core::Error::from(STG_E_INVALIDFUNCTION))?;
        file.seek(pos as u64);
        if let Some(new) = unsafe { new.as_mut() } {
            *new = file.position();
        }
        Ok(())
    }

    fn SetSize(&self, _: u64) -> Result<()> {
        Err(STG_E_INVALIDFUNCTION.into())
    }

    fn CopyTo(&self, _: Ref<IStream>, _: u64, _: *mut u64, _: *mut u64) -> Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn Commit(&self, _: &STGC) -> Result<()> {
        Ok(())
    }

    fn Revert(&self) -> Result<()> {
        Ok(())
    }

    fn LockRegion(&self, _: u64, _: u64, _: &LOCKTYPE) -> Result<()> {
        Err(STG_E_INVALIDFUNCTION.into())
    }

    fn UnlockRegion(&self, _: u64, _: u64, _: u32) -> Result<()> {
        Err(STG_E_INVALIDFUNCTION.into())
    }

    fn Stat(&self, out: *mut STATSTG, flag: &STATFLAG) -> Result<()> {
        let out = unsafe { out.as_mut() }.ok_or(windows::core::Error::from(E_INVALIDARG))?;
        let file = self.file.lock().unwrap();
        let name = if *flag == STATFLAG_NONAME {
            PWSTR::null()
        } else {
            let wide: Vec<u16> = file.name().encode_utf16().chain([0]).collect();
            unsafe {
                let p = CoTaskMemAlloc(wide.len() * 2).cast::<u16>();
                if !p.is_null() {
                    std::ptr::copy_nonoverlapping(wide.as_ptr(), p, wide.len());
                }
                PWSTR(p)
            }
        };
        *out = STATSTG {
            pwcsName: name,
            r#type: STGTY_STREAM.0 as u32,
            cbSize: file.size(),
            mtime: filetime(self.mtime),
            ..Default::default()
        };
        Ok(())
    }

    fn Clone(&self) -> Result<IStream> {
        Err(E_NOTIMPL.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn names_follow_the_local_rules() {
        assert_eq!(local_name("a:b?.txt"), "a_b_.txt");
        assert_eq!(local_name("notes. "), "notes_");
        assert_eq!(local_name("dots..."), "dots_");
        assert_eq!(local_name("con.txt"), "_con.txt");
        assert_eq!(local_name("COM3"), "_COM3");
        assert_eq!(local_name("COMMON"), "COMMON");
        assert_eq!(local_name("tab\there"), "tab_here");
        assert_eq!(local_name("中文 名字.pdf"), "中文 名字.pdf");
    }

    fn e(path: &[&str], kind: FileKind) -> FileEntry {
        FileEntry {
            path: path.iter().map(|s| s.to_string()).collect(),
            kind,
            size: 1,
            mtime: None,
            target: None,
        }
    }

    /// Offer 清单渲染：目录在前、名字按本机规矩改过、链接与过长的跳过
    #[test]
    fn trees_become_local_paths() {
        let item = e(&["proj"], FileKind::Dir);
        let tree = [
            e(&["A.txt"], FileKind::File),
            e(&["a.txt"], FileKind::File),
            e(&["lib64"], FileKind::Link),
            e(&["src"], FileKind::Dir),
            e(&["src", "x:y.rs"], FileKind::File),
            e(&["deep"], FileKind::Dir),
            e(&["deep", &"n".repeat(300)], FileKind::Dir),
            e(&["deep", &"n".repeat(300), "f"], FileKind::File),
        ];
        let mut out = Vec::new();
        let skipped = local_names(&item, &tree, &mut Default::default(), 259, &mut out);
        let got: Vec<_> = out.iter().map(|l| l.local.join("\\")).collect();
        assert_eq!(
            got,
            [
                "proj",
                "proj\\A.txt",
                "proj\\a (2).txt",
                "proj\\src",
                "proj\\src\\x_y.rs",
                "proj\\deep"
            ]
        );
        // 链接、太长的目录和它下面的
        assert_eq!(skipped, 3);
        assert_eq!(out[4].remote, ["proj", "src", "x:y.rs"]);
    }

    /// 路径过滤：`..`、`.`、空段、带分隔符的段一律拒绝（防越界）
    #[test]
    fn paths_that_climb_out_are_rejected() {
        let item = e(&["proj"], FileKind::Dir);
        let tree = [
            e(&["ok.txt"], FileKind::File),
            e(&[".."], FileKind::File),
            e(&[".", "x"], FileKind::File),
            e(&["sub", "..", "x.txt"], FileKind::File),
            e(&["a\\b"], FileKind::File),
            e(&["c/d"], FileKind::File),
            e(&[""], FileKind::File),
            e(&["sub"], FileKind::Dir),
            e(&["sub", "y.txt"], FileKind::File),
        ];
        let mut out = Vec::new();
        let skipped = local_names(&item, &tree, &mut Default::default(), 259, &mut out);
        let got: Vec<_> = out.iter().map(|l| l.local.join("\\")).collect();
        assert_eq!(got, ["proj", "proj\\ok.txt", "proj\\sub", "proj\\sub\\y.txt"]);
        assert_eq!(skipped, 6);
        // 公告本身的一项不合规矩时整项跳过
        let mut out = Vec::new();
        let bad = e(&[".."], FileKind::File);
        assert_eq!(local_names(&bad, &[], &mut Default::default(), 259, &mut out), 1);
        assert!(out.is_empty());
    }

    /// 内存里的一组文件（不经过网络，也不碰剪贴板）
    struct Fake {
        items: Vec<FileEntry>,
        trees: HashMap<Vec<String>, Vec<FileEntry>>,
        files: HashMap<Vec<String>, Vec<u8>>,
        ready: Mutex<bool>,
        key: u64,
    }

    struct FakeFile {
        data: Vec<u8>,
        pos: u64,
        name: String,
    }

    impl SourceFile for FakeFile {
        fn read(&mut self, buf: &mut [u8]) -> std::result::Result<usize, FileError> {
            let rest = &self.data[(self.pos as usize).min(self.data.len())..];
            let n = rest.len().min(buf.len());
            buf[..n].copy_from_slice(&rest[..n]);
            self.pos += n as u64;
            Ok(n)
        }

        fn seek(&mut self, pos: u64) {
            self.pos = pos;
        }

        fn position(&self) -> u64 {
            self.pos
        }

        fn size(&self) -> u64 {
            self.data.len() as u64
        }

        fn name(&self) -> String {
            self.name.clone()
        }
    }

    impl Source for Fake {
        fn items(&self) -> Vec<FileEntry> {
            self.items.clone()
        }

        fn list(
            &self,
            path: &[String],
            _recursive: bool,
        ) -> std::result::Result<Vec<FileEntry>, FileError> {
            self.trees.get(path).cloned().ok_or(FileError::NotFound)
        }

        fn open(&self, path: Vec<String>, _: u64, _: Option<u64>) -> Box<dyn SourceFile> {
            Box::new(FakeFile {
                data: self.files.get(&path).cloned().unwrap_or_default(),
                pos: 0,
                name: path.last().cloned().unwrap_or_default(),
            })
        }

        fn ready(&self) {
            *self.ready.lock().unwrap() = true;
        }

        fn key(&self) -> u64 {
            self.key
        }
    }

    fn fake() -> Arc<Fake> {
        let mut trees = HashMap::new();
        trees.insert(
            vec!["proj".to_string()],
            vec![
                e(&["a:b.txt"], FileKind::File),
                e(&["lib64"], FileKind::Link),
                e(&["sub"], FileKind::Dir),
                e(&["sub", "big.bin"], FileKind::File),
            ],
        );
        Arc::new(Fake {
            items: vec![e(&["proj"], FileKind::Dir), e(&["note.txt"], FileKind::File)],
            trees,
            files: HashMap::new(),
            ready: Mutex::new(false),
            key: 0xa1,
        })
    }

    /// 清单渲染成 `FileGroupDescriptorW`：顺序、本机名字、目录标记都对（不经剪贴板）
    #[test]
    fn descriptor_lists_the_offer_in_local_order() {
        let source: Arc<dyn Source> = fake();
        let obj = DataObject::new(source);
        let mut medium = obj.descriptor().unwrap();
        let h = unsafe { medium.u.hGlobal };
        let p = unsafe { GlobalLock(h) }.cast::<u8>();
        assert!(!p.is_null());
        let n = unsafe { u32::from_le_bytes(*p.cast::<[u8; 4]>()) } as usize;
        let header = std::mem::offset_of!(FILEGROUPDESCRIPTORW, fgd);
        let mut got = Vec::new();
        for i in 0..n {
            let d = unsafe {
                std::ptr::read_unaligned(
                    p.add(header + i * size_of::<FILEDESCRIPTORW>())
                        .cast::<FILEDESCRIPTORW>(),
                )
            };
            let raw = d.cFileName;
            let len = raw.iter().position(|c| *c == 0).unwrap_or(raw.len());
            got.push((
                String::from_utf16_lossy(&raw[..len]),
                d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0,
            ));
        }
        let _ = unsafe { GlobalUnlock(h) };
        unsafe { ReleaseStgMedium(&mut medium) };
        assert_eq!(
            got,
            [
                ("proj".to_string(), true),
                ("proj\\a_b.txt".to_string(), false),
                ("proj\\sub".to_string(), true),
                ("proj\\sub\\big.bin".to_string(), false),
                ("note.txt".to_string(), false),
            ]
        );
    }

    /// 虚拟文件组件能初始化（STA 线程 + OLE）：失败时 connect 会回退浏览器前端
    #[test]
    fn the_components_initialize() {
        assert_eq!(probe(), Ok(()));
        // 不碰剪贴板内容：只查格式在不在
        let _ = is_ours();
    }
}
