//! 本机剪贴板双向同步（控制端；只保留 Windows）。
//!
//! 移植自 Airhand 客户端 `client/src-tauri/src/clipboard.rs` 的控制器侧部分：
//!
//! * 检测到变化后才读取内容（`GetClipboardSequenceNumber`，不读内容就能判断有没有新东西）；
//! * 记录「双方已一致」的内容哈希，抑制回声（对端写入本机剪贴板 → 本机检测到变化 → 又发回对端）；
//! * 对端复制的文件由 [`clipfiles`] 以「虚拟文件」放进本机剪贴板；本机剪贴板里是自己放的那些时
//!   不算本机复制了文件（`is_ours` 回环过滤）；
//! * 剪贴板被别的程序占用时 40ms × 3 重试；
//! * 会话结束时把还在剪贴板里的对端文件拿掉。
//!
//! **安全红线**：剪贴板内容零日志、零落盘——本模块只记序号、字节数与错误类型，绝不记内容。

use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use airhand_link::controller::{Clip, ClipboardSync, Frontend};
use airhand_link::files::RemoteOffer;
use airhand_proto::session::MAX_CLIPBOARD_TEXT;

pub mod clipfiles;
pub mod windows;

/// 剪贴板被别的程序占用时的重试次数与间隔（与上游一致：40ms × 3）
const RETRIES: u32 = 3;
const RETRY_DELAY: Duration = Duration::from_millis(40);

/// 一次读取这么久还没返回算慢（内容要现做、要经网络取时要好几秒）。
/// 读的还是剪贴板里现在的内容就一直等：晚到的照样同步；剪贴板已经换了内容的就不再等它，读新的
const READ_TIMEOUT: Duration = Duration::from_secs(5);
/// 同时在跑的读取最多这么多个，包括不再等的、还卡着的：卡住的线程收不回来，不能每次都开新的
const MAX_READS: usize = 3;
/// 连续读失败这么多次（约 3 秒）才记警告：别的程序偶尔正开着剪贴板，下一次就好了
const FAILURES_TO_WARN: u32 = 10;

fn hash(s: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    // 0 保留为「未同步」
    h.finish() | 1
}

fn hash_clip(c: &Clip) -> u64 {
    match c {
        Clip::Text(t) => hash(t),
        Clip::Files(paths) => {
            let mut h = std::collections::hash_map::DefaultHasher::new();
            "files".hash(&mut h);
            paths.hash(&mut h);
            h.finish() | 1
        }
    }
}

/// 剪贴板里复制的文件（没有时为 `None`）。自己放进去的对端的文件不算本机复制的
fn local_files() -> Result<Option<Vec<std::path::PathBuf>>, arboard::Error> {
    match windows::file_list() {
        Ok(files) if !files.is_empty() => Ok(Some(files)),
        // 有的平台上剪贴板里不是文件时报的是别的错误：当作没有文件，接着读文本
        Ok(_) | Err(arboard::Error::ContentNotAvailable) | Err(arboard::Error::ConversionFailure) => {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// 剪贴板里是什么：复制的文件优先，不然是文本
fn read_once() -> Result<Option<Clip>, arboard::Error> {
    if let Some(files) = local_files()? {
        return Ok(Some(Clip::Files(files)));
    }
    match windows::get_text() {
        Ok(t) => Ok(Some(Clip::Text(t))),
        Err(arboard::Error::ContentNotAvailable) => Ok(None),
        Err(e) => Err(e),
    }
}

/// 剪贴板里是什么：自己放进去的对端的文件不算（不然又公告回去），被占用时重试
fn read_clip() -> Result<Option<Clip>, arboard::Error> {
    read_clip_with(
        clipfiles::is_ours,
        read_once,
        || std::thread::sleep(RETRY_DELAY),
    )
}

/// [`read_clip`] 的可注入版本：单测用 fake reader，不碰真实剪贴板
fn read_clip_with(
    ours: impl Fn() -> bool,
    mut read: impl FnMut() -> Result<Option<Clip>, arboard::Error>,
    mut wait: impl FnMut(),
) -> Result<Option<Clip>, arboard::Error> {
    if ours() {
        return Ok(None);
    }
    for attempt in 0..RETRIES {
        match read() {
            Ok(clip) => return Ok(clip),
            Err(e) if attempt + 1 == RETRIES => return Err(e),
            // 其它程序正占用剪贴板，稍后重试；失败不能被缓存成这个序号没有内容
            Err(_) => wait(),
        }
    }
    unreachable!()
}

/// 写文本（占用时重试）；不记内容
fn write_text(t: &str) -> bool {
    for _ in 0..RETRIES {
        if windows::set_text(t).is_ok() {
            return true;
        }
        std::thread::sleep(RETRY_DELAY);
    }
    false
}

/// 整个进程只有一个写入任务。正在写一项时，其余更新只保留最新的一项；
/// 不让不同会话或连续更新创建无界的阻塞任务，也不让旧写入晚于新写入完成。
#[derive(Default)]
struct ClipboardWriter(Mutex<Writes>);

#[derive(Default)]
struct Writes {
    running: bool,
    pending: Option<Update>,
}

struct Update {
    text: String,
    synced: std::sync::Weak<AtomicU64>,
}

impl ClipboardWriter {
    fn busy(&self) -> bool {
        self.0.lock().unwrap().running
    }

    /// true 表示调用方需要启动唯一的写任务。
    fn push(&self, text: String, synced: &Arc<AtomicU64>) -> bool {
        let mut state = self.0.lock().unwrap();
        state.pending = Some(Update {
            text,
            synced: Arc::downgrade(synced),
        });
        !std::mem::replace(&mut state.running, true)
    }

    fn drain(&self, mut write: impl FnMut(&str) -> bool) {
        loop {
            let update = {
                let mut state = self.0.lock().unwrap();
                match state.pending.take() {
                    Some(update) => update,
                    None => {
                        state.running = false;
                        return;
                    }
                }
            };
            // 会话已经结束的、尚未开始的写入不再执行。
            let Some(synced) = update.synced.upgrade() else {
                continue;
            };
            if write(&update.text) {
                synced.store(hash(&update.text), Ordering::Release);
            } else {
                tracing::debug!("writing the clipboard failed");
            }
        }
    }
}

fn writer() -> &'static Arc<ClipboardWriter> {
    static WRITER: OnceLock<Arc<ClipboardWriter>> = OnceLock::new();
    WRITER.get_or_init(Arc::default)
}

type ReadResult = Result<Option<Arc<Clip>>, arboard::Error>;

/// 只等一个读取的结果。所有会话共享按剪贴板序号缓存的结果；
/// poll 只取已经完成的结果，慢的系统调用不能暂停会话或堆积阻塞任务。
#[derive(Default)]
struct ClipboardReader(Mutex<Reads>);

#[derive(Default)]
struct Reads {
    latest: Option<(u32, Option<Arc<Clip>>)>,
    pending: Option<Pending>,
    /// 在跑的读取，包括不再等的、还没返回的
    running: Arc<AtomicUsize>,
    /// 连续读失败的次数
    failures: u32,
    /// 卡着的读取占满了名额，在等它们返回（只记一次日志）
    saturated: bool,
}

/// 正在等结果的读取
struct Pending {
    seq: u32,
    started: Instant,
    rx: tokio::sync::oneshot::Receiver<ReadResult>,
    /// 已经记过「读得慢」的日志
    slow: bool,
}

/// 在跑的一个读取：读完（或者读取 panic）时从计数里减掉
struct Running(Arc<AtomicUsize>);

impl Running {
    fn start(count: &Arc<AtomicUsize>) -> Self {
        count.fetch_add(1, Ordering::AcqRel);
        Self(count.clone())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

impl ClipboardReader {
    /// 读剪贴板只在这个线程外的阻塞任务里做；这里只收已完成的结果。
    /// `read` 是可注入的（单测用 fake，不碰真实剪贴板）。
    fn poll(
        &self,
        seq: u32,
        now: Instant,
        read: impl FnOnce() -> Result<Option<Clip>, arboard::Error> + Send + 'static,
    ) -> Option<Option<Arc<Clip>>> {
        use tokio::sync::oneshot::error::TryRecvError;

        let mut guard = self.0.lock().unwrap();
        let state = &mut *guard;
        if let Some(p) = &mut state.pending {
            match p.rx.try_recv() {
                Ok(Ok(clip)) => {
                    if state.failures >= FAILURES_TO_WARN {
                        tracing::info!("reading the clipboard works again");
                    }
                    state.failures = 0;
                    state.latest = Some((p.seq, clip));
                    state.pending = None;
                }
                // 下一次 poll 重读
                Ok(Err(e)) => {
                    state.failures += 1;
                    if state.failures == FAILURES_TO_WARN {
                        tracing::warn!(%e, "reading the clipboard keeps failing");
                    } else {
                        tracing::debug!(%e, "reading the clipboard failed");
                    }
                    state.pending = None;
                }
                Err(TryRecvError::Closed) => {
                    tracing::warn!("reading the clipboard panicked");
                    state.pending = None;
                }
                Err(TryRecvError::Empty)
                    if now.saturating_duration_since(p.started) < READ_TIMEOUT => {}
                // 剪贴板已经换了内容：不再等旧的（线程收不回来，还算在 running 里），读新的
                Err(TryRecvError::Empty) if p.seq != seq => {
                    tracing::warn!(
                        seq = p.seq,
                        "reading the clipboard got no answer in {READ_TIMEOUT:?} and the content \
                         has changed since, reading the new content instead"
                    );
                    state.pending = None;
                }
                // 读的还是现在的内容：接着等，晚到的照样同步
                Err(TryRecvError::Empty) => {
                    if !std::mem::replace(&mut p.slow, true) {
                        tracing::warn!(
                            seq = p.seq,
                            "reading the clipboard got no answer in {READ_TIMEOUT:?}, still \
                             waiting (the program that copied it may be slow or not responding)"
                        );
                    }
                }
            }
        }
        if let Some((at, clip)) = &state.latest {
            if *at == seq {
                return Some(clip.clone());
            }
        }
        if state.pending.is_none() {
            if state.running.load(Ordering::Acquire) >= MAX_READS {
                if !std::mem::replace(&mut state.saturated, true) {
                    tracing::warn!(
                        "{MAX_READS} clipboard reads are stuck, waiting for one of them to return"
                    );
                }
                return None;
            }
            state.saturated = false;
            let (tx, rx) = tokio::sync::oneshot::channel();
            state.pending = Some(Pending {
                seq,
                started: now,
                rx,
                slow: false,
            });
            let running = Running::start(&state.running);
            tokio::task::spawn_blocking(move || {
                let started = Instant::now();
                let clip = read()
                    .map(|clip| {
                        clip.filter(|c| match c {
                            Clip::Text(t) => !t.is_empty() && t.len() <= MAX_CLIPBOARD_TEXT,
                            Clip::Files(f) => !f.is_empty(),
                        })
                        .map(Arc::new)
                    });
                drop(running);
                let took = started.elapsed();
                if took >= READ_TIMEOUT {
                    tracing::info!(?took, "a slow clipboard read returned");
                }
                let _ = tx.send(clip);
            });
        }
        None
    }
}

fn reader() -> &'static ClipboardReader {
    static READER: OnceLock<ClipboardReader> = OnceLock::new();
    READER.get_or_init(ClipboardReader::default)
}

/// 单个会话的同步状态（一次会话一个实例）。
pub struct ClipSync {
    last_seq: u32,
    synced: Arc<AtomicU64>,
    /// 最近放进本机剪贴板的对端的文件：会话结束时还在剪贴板里的话拿掉
    applied: Mutex<Option<RemoteOffer>>,
}

impl ClipSync {
    pub fn new() -> Self {
        // 从「当前状态」开始，只同步之后的变化
        Self {
            last_seq: windows::sequence(),
            synced: Arc::new(AtomicU64::new(0)),
            applied: Mutex::new(None),
        }
    }

    /// 本机剪贴板有新内容（文本、复制的文件，且不是对端刚写入的）时返回它。
    pub fn poll(&mut self) -> Option<Clip> {
        // 写入过程中不读取中间状态，否则 A、B 连续更新时会把短暂的 A 当成本机变化回传。
        if writer().busy() {
            return None;
        }
        let seq = windows::sequence();
        if seq == self.last_seq {
            return None;
        }
        let clip = reader().poll(seq, Instant::now(), read_clip)?;
        if writer().busy() || windows::sequence() != seq {
            return None;
        }
        self.last_seq = seq;
        let clip = clip?;
        let h = hash_clip(&clip);
        if self.synced.swap(h, Ordering::AcqRel) == h {
            return None;
        }
        Some((*clip).clone())
    }

    /// 对端复制了文件：放进本机剪贴板（粘贴时才传，见 [`clipfiles`]）。
    /// 放好了（放不了也一样）通知对端——在 [`clipfiles`] 的工作线程上调用 `ready`。
    pub fn apply_files(&self, offer: RemoteOffer) {
        // 之后本机再复制同样的东西也要同步过去
        self.synced.store(0, Ordering::Release);
        *self.applied.lock().unwrap() = Some(offer.clone());
        clipfiles::apply(offer);
    }

    /// 串行写入对端的最新文本。只有写入成功才更新同步哈希；写入期间 poll 不回传中间状态。
    pub fn apply(&self, text: String) {
        if text.len() > MAX_CLIPBOARD_TEXT {
            return;
        }
        let writer = writer();
        if !writer.busy() && self.synced.load(Ordering::Acquire) == hash(&text) {
            return;
        }
        if writer.push(text, &self.synced) {
            let writer = writer.clone();
            tokio::task::spawn_blocking(move || writer.drain(write_text));
        }
    }
}

/// 会话用它同步本机剪贴板（`Frontend::Desktop`）
impl ClipboardSync for ClipSync {
    fn poll(&mut self) -> Option<Clip> {
        ClipSync::poll(self)
    }

    fn apply(&self, text: String) {
        ClipSync::apply(self, text)
    }

    fn apply_files(&self, offer: RemoteOffer) {
        ClipSync::apply_files(self, offer)
    }
}

impl Drop for ClipSync {
    /// 会话结束了：本机剪贴板里还是它的文件的话拿掉（之后粘贴也取不到了）
    fn drop(&mut self) {
        if let Some(offer) = self.applied.lock().unwrap().take() {
            clipfiles::withdraw(&offer);
        }
    }
}

/// 建会话用的桌面前端；组件初始化失败时返回原因，调用方回退 `Frontend::Browser`（会话不受影响）。
pub fn start(sync: bool) -> Result<Frontend, String> {
    // 虚拟文件要一个 STA 线程 + OLE：起不来就放不了对端复制的文件，按回退处理
    clipfiles::probe()?;
    Ok(Frontend::Desktop {
        clipboard: Box::new(ClipSync::new()),
        sync,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn text(s: &str) -> Option<Clip> {
        Some(Clip::Text(s.into()))
    }

    #[test]
    fn our_own_files_are_not_read_as_local_copies() {
        let mut reads = 0;
        let got = read_clip_with(
            || true,
            || {
                reads += 1;
                Ok(text("x"))
            },
            || panic!("no retry when it is our own offer"),
        );
        // 自己放进去的虚拟文件：不读、不同步（否则又公告回去）
        assert!(matches!(got, Ok(None)));
        assert_eq!(reads, 0);
    }

    #[test]
    fn busy_clipboard_is_retried_before_giving_up() {
        let mut reads = 0;
        let mut waits = 0;
        let got = read_clip_with(
            || false,
            || {
                reads += 1;
                match reads {
                    1 | 2 => Err(arboard::Error::ClipboardOccupied),
                    _ => Ok(text("done")),
                }
            },
            || waits += 1,
        );
        assert_eq!(reads, 3);
        assert_eq!(waits, 2);
        assert_eq!(got.unwrap(), text("done"));
    }

    #[test]
    fn busy_clipboard_keeps_failing_after_the_last_retry() {
        let mut reads = 0;
        let got = read_clip_with(
            || false,
            || {
                reads += 1;
                Err(arboard::Error::ClipboardOccupied)
            },
            || {},
        );
        assert_eq!(reads, 3);
        assert!(matches!(got, Err(arboard::Error::ClipboardOccupied)));
    }

    #[test]
    fn text_and_files_hash_differently() {
        assert_ne!(
            hash_clip(&Clip::Text("a".into())),
            hash_clip(&Clip::Files(vec!["a".into()]))
        );
        // 0 保留给「未同步」
        assert_ne!(hash(""), 0);
        assert_ne!(hash("x"), 0);
    }

    #[tokio::test]
    async fn stalled_clipboard_read_is_shared_and_never_blocks_polling() {
        let reader = ClipboardReader::default();
        let now = Instant::now();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (release, wait) = mpsc::channel();
        assert!(reader
            .poll(1, now, move || {
                let _ = started.send(());
                wait.recv().unwrap();
                Ok(text("old"))
            })
            .is_none());
        ready.await.unwrap();
        for _ in 0..100 {
            assert!(reader
                .poll(2, now, || panic!("must not start another blocked read"))
                .is_none());
        }
        // 同一线程上的会话仍可处理心跳；序号变化后只发布新读数。
        tokio::task::yield_now().await;
        release.send(()).unwrap();
        let got = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(text) =
                    reader.poll(2, now, || Ok(Some(Clip::Text("new".into()))))
                {
                    break text;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let new = Clip::Text("new".into());
        assert_eq!(got.as_deref(), Some(&new));
        assert_eq!(
            reader
                .poll(2, now, || panic!("reuse the same sequence"))
                .unwrap()
                .as_deref(),
            Some(&new)
        );
    }

    /// 一直轮询到读出结果（读取在阻塞线程上）
    async fn poll_until(
        reader: &ClipboardReader,
        seq: u32,
        now: Instant,
        value: &'static str,
    ) -> Option<Arc<Clip>> {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(clip) =
                    reader.poll(seq, now, move || Ok(Some(Clip::Text(value.into()))))
                {
                    break clip;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap()
    }

    /// 复制它的程序现做得很慢：剪贴板还是它时一直等，不开新的读取，晚到的照样交出来
    #[tokio::test]
    async fn a_slow_read_of_the_current_content_is_still_delivered() {
        let reader = ClipboardReader::default();
        let start = Instant::now();
        let (release, wait) = mpsc::channel::<()>();
        assert!(reader
            .poll(1, start, move || {
                let _ = wait.recv();
                Ok(text("late"))
            })
            .is_none());
        for t in [READ_TIMEOUT / 2, READ_TIMEOUT, READ_TIMEOUT * 10] {
            assert!(reader
                .poll(1, start + t, || panic!("keep waiting for the same content"))
                .is_none());
            assert!(reader.0.lock().unwrap().pending.is_some());
        }
        release.send(()).unwrap();
        let got = poll_until(&reader, 1, start + READ_TIMEOUT * 10, "read again").await;
        assert_eq!(got.as_deref(), Some(&Clip::Text("late".into())));
    }

    /// 读取一直不返回、剪贴板又换了内容：等一会儿（READ_TIMEOUT）就不再等旧的，读新的
    #[tokio::test]
    async fn a_stuck_read_of_replaced_content_is_left_behind() {
        let reader = ClipboardReader::default();
        let start = Instant::now();
        let (_release, wait) = mpsc::channel::<()>();
        assert!(reader
            .poll(1, start, move || {
                let _ = wait.recv();
                Ok(text("stuck"))
            })
            .is_none());
        // 旧的还没等够：接着等，不开新的读取
        assert!(reader
            .poll(2, start + READ_TIMEOUT / 2, || panic!("still waiting"))
            .is_none());
        assert_eq!(reader.0.lock().unwrap().pending.as_ref().unwrap().seq, 1);
        // 等够了：读新的（卡住的那个还没返回）
        let got = poll_until(&reader, 2, start + READ_TIMEOUT, "new").await;
        assert_eq!(got.as_deref(), Some(&Clip::Text("new".into())));
    }

    /// 卡住的读取最多留 MAX_READS 个：满了就先不读，有一个返回了再接着读
    #[tokio::test]
    async fn stuck_reads_are_capped() {
        let reader = ClipboardReader::default();
        let start = Instant::now();
        let mut releases = Vec::new();
        for seq in 0..MAX_READS as u32 {
            let (release, wait) = mpsc::channel::<()>();
            releases.push(release);
            assert!(reader
                .poll(seq, start + READ_TIMEOUT * seq, move || {
                    let _ = wait.recv();
                    Ok(None)
                })
                .is_none());
            assert_eq!(reader.0.lock().unwrap().pending.as_ref().unwrap().seq, seq);
        }
        let seq = MAX_READS as u32;
        let late = start + READ_TIMEOUT * seq;
        assert!(reader.poll(seq, late, || panic!("too many")).is_none());
        assert!(reader.0.lock().unwrap().pending.is_none());
        // 一个卡住的返回了
        releases.pop().unwrap().send(()).unwrap();
        let got = poll_until(&reader, seq, late, "new").await;
        assert_eq!(got.as_deref(), Some(&Clip::Text("new".into())));
    }

    #[test]
    fn clipboard_writes_are_serial_and_keep_only_the_latest_pending_value() {
        let writer = Arc::new(ClipboardWriter::default());
        let synced = Arc::new(AtomicU64::new(0));
        assert!(writer.push("A".into(), &synced));
        let (started, ready) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let w = writer.clone();
        let task = std::thread::spawn(move || {
            let mut written = Vec::new();
            w.drain(|text| {
                if text == "A" {
                    started.send(()).unwrap();
                    wait.recv().unwrap();
                }
                written.push(text.to_string());
                true
            });
            written
        });
        ready.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(writer.busy());
        assert!(!writer.push("B".into(), &synced));
        assert!(!writer.push("C".into(), &synced));
        release.send(()).unwrap();
        assert_eq!(task.join().unwrap(), ["A", "C"]);
        assert_eq!(synced.load(Ordering::Acquire), hash("C"));
        assert!(!writer.busy());
        assert!(writer.push("failed".into(), &synced));
        writer.drain(|_| false);
        assert_eq!(synced.load(Ordering::Acquire), hash("C"));
        assert!(writer.push("cancelled".into(), &synced));
        drop(synced);
        writer.drain(|_| panic!("a closed session must not write queued text"));
    }
}
