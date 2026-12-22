//! sidecar 的共享状态：会话、控制权、界面令牌、业务结果、中转连接状态。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use airhand_link::ServerState;
use airhand_link::controller::{ControllerService, SessionEvent, SessionUi, UiClosed};
use airhand_proto::session::{CURSOR_SLOTS, QualitySettings};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Notify, broadcast};

/// 启动参数（后端传入）
pub struct CliArgs {
    pub relay: String,
    pub relay_pin: String,
    pub data_dir: PathBuf,
    pub name: String,
    pub control_token: String,
}

/// 中转连接的展示状态（`SidecarStatus.relay`）
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RelayView {
    pub connected: bool,
    pub state: String,
    pub last_error: Option<String>,
}

impl RelayView {
    pub fn from_server_state(s: &ServerState) -> Self {
        match s {
            ServerState::Connecting => Self {
                connected: false,
                state: "connecting".into(),
                last_error: None,
            },
            ServerState::Connected => Self {
                connected: true,
                state: "connected".into(),
                last_error: None,
            },
            ServerState::Disconnected { reason } => Self {
                connected: false,
                state: "disconnected".into(),
                last_error: Some(reason.to_string()),
            },
        }
    }
}

/// 一个远程会话
pub struct Session {
    pub sid: u32,
    pub device_id: String,
    pub host_key: String,
    pub safety: String,
    pub path: String,
    pub state: Mutex<String>,
    pub ui: Arc<UiSession>,
    /// 本机剪贴板同步的形态：`desktop`（sidecar 内已启用）/ `browser`（组件初始化失败的回退态）
    pub clipboard_mode: &'static str,
    /// 该会话当前是否同步剪贴板（连接参数与 `/control/clipboard` 开关）
    pub clipboard: Mutex<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub sid: u32,
    pub device_id: String,
    pub path: String,
    pub state: String,
    /// 打洞直连已建立（中继之外的那条路通着）
    pub direct: bool,
    /// 大块通道（文件传输）可用：直连已建立且本会话未因直连断开作废过
    pub bulk_ready: bool,
    /// 本会话大块通道已在直连断开后作废（需要重新建会话再传文件）
    pub bulk_broken: bool,
}

/// 控制权（契约 §3.2）
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lease {
    pub sid: u32,
    pub holder: String,
    pub session_id: String,
    pub expires_at: f64,
    pub preempted: bool,
}

impl Lease {
    fn expired(&self, now: f64) -> bool {
        self.expires_at > 0.0 && self.expires_at <= now
    }
}

/// 界面 WS 令牌（后端签发登记）
#[derive(Clone, Debug)]
pub struct UiToken {
    pub sid: u32,
    pub role: String,
    pub session_id: String,
    pub expires_at: f64,
}

/// 业务结果（按 (sid, reqId) 去重与缓存，契约 §1 幂等）
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceResp {
    pub req_id: u64,
    pub ok: bool,
    pub code: String,
    pub data: Value,
    pub bytes: u64,
}

#[derive(Default)]
pub struct ResultStore {
    map: Mutex<HashMap<(u32, u64), DeviceResp>>,
    inflight: Mutex<std::collections::HashSet<(u32, u64)>>,
    notify: Notify,
}

impl ResultStore {
    pub fn cached(&self, sid: u32, req_id: u64) -> Option<DeviceResp> {
        self.map.lock().unwrap().get(&(sid, req_id)).cloned()
    }

    /// 标记 (sid, reqId) 已在途：true = 第一次见，可以发给对端；false = 已有请求在跑，只等结果
    pub fn begin(&self, sid: u32, req_id: u64) -> bool {
        self.inflight.lock().unwrap().insert((sid, req_id))
    }

    pub fn forget(&self, sid: u32, req_id: u64) {
        self.inflight.lock().unwrap().remove(&(sid, req_id));
    }

    pub fn complete(&self, sid: u32, req_id: u64, resp: DeviceResp) {
        self.inflight.lock().unwrap().remove(&(sid, req_id));
        self.map.lock().unwrap().insert((sid, req_id), resp);
        self.notify.notify_waiters();
    }

    /// 等到结果或超时；超时返回 `None`（调用方回 RESULT_UNKNOWN）
    pub async fn wait(&self, sid: u32, req_id: u64, timeout: Duration) -> Option<DeviceResp> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Some(r) = self.cached(sid, req_id) {
                return Some(r);
            }
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                return None;
            }
            let _ = tokio::time::timeout(left, self.notify.notified()).await;
        }
    }
}

/// 光标包的种类（头的第 1 个字节，见 `airhand_proto::media` 的表）
const CURSOR_KIND: u8 = 2;
/// 光标包头的 bit1：本包装着新形状的图像负载（bit2 是"用槽位里已有的形状"）
const CURSOR_FLAG_SHAPE: u8 = 0x2;

/// 光标包的头（只看前 3 个字节，不碰负载）：`(标志, 槽位)`；不是光标包时为 `None`
fn cursor_header(packet: &[u8]) -> Option<(u8, u8)> {
    (packet.len() >= 3 && packet[0] == CURSOR_KIND).then(|| (packet[1], packet[2]))
}

/// 控制端服务的界面回调：画面包与事件广播给所有 `/ui` 连接。
///
/// 记住每一路最新的帧序号与最后一个关键帧：没有观看者时被控端的在途帧窗口会停住，
/// 新观看者接入时先补确认、再请求关键帧，并把缓存的关键帧直接补发过去。
///
/// 光标同样要补：被控端对每个形状只投递一次图像，之后只发"用槽位里的形状"的引用。
/// 所以按 `CURSOR_SLOTS` 个槽位各缓存最新一份带图像的光标包，
/// 外加最近一个光标状态包，新观看者接入时先回放这些，界面才认得后面那些引用。
pub struct UiSession {
    pub sid: AtomicU32,
    pub packets: broadcast::Sender<Vec<u8>>,
    pub events: broadcast::Sender<String>,
    pub last_seq: Mutex<HashMap<u8, u32>>,
    pub last_key: Mutex<HashMap<u8, Vec<u8>>>,
    /// 每个光标槽位里最新的那一份"带图像"的光标包（整包，头 + RGBA 负载）
    cursor_images: Mutex<HashMap<u8, Vec<u8>>>,
    /// 最近一个光标状态包（可见性 / 换了哪个槽位）；任何光标包都更新它
    cursor_state: Mutex<Option<Vec<u8>>>,
    /// 每一路最近一次界面转发的帧确认时刻（秒）：界面停止确认时 sidecar 替它确认，防止被控端
    /// 因“控制端停止确认”结束会话
    last_ack: Mutex<HashMap<u8, f64>>,
    app: Mutex<Option<std::sync::Weak<App>>>,
    results: Arc<ResultStore>,
    sessions: Arc<Mutex<HashMap<u32, Arc<Session>>>>,
}

impl UiSession {
    pub fn new(
        results: Arc<ResultStore>,
        sessions: Arc<Mutex<HashMap<u32, Arc<Session>>>>,
    ) -> Self {
        Self {
            sid: AtomicU32::new(0),
            packets: broadcast::channel(512).0,
            events: broadcast::channel(256).0,
            last_seq: Mutex::default(),
            last_key: Mutex::default(),
            cursor_images: Mutex::default(),
            cursor_state: Mutex::default(),
            last_ack: Mutex::default(),
            app: Mutex::default(),
            results,
            sessions,
        }
    }

    pub fn attach(&self, app: &Arc<App>) {
        *self.app.lock().unwrap() = Some(Arc::downgrade(app));
    }

    pub fn app(&self) -> Option<Arc<App>> {
        self.app.lock().unwrap().as_ref().and_then(|w| w.upgrade())
    }

    fn remember(&self, packet: &[u8]) {
        if let Some(h) = airhand_proto::media::VideoHeader::decode_any(packet) {
            self.last_seq.lock().unwrap().insert(h.stream, h.seq);
            if h.key && packet.len() <= 8 * 1024 * 1024 {
                self.last_key.lock().unwrap().insert(h.stream, packet.to_vec());
            }
        }
        self.remember_cursor(packet);
    }

    /// 光标包的缓存：带图像的包按槽位各留最新一份（槽位只有 `CURSOR_SLOTS` 个），
    /// 任何光标包都更新"最近状态"。只看头的 3 个字节，不解负载
    fn remember_cursor(&self, packet: &[u8]) {
        let Some((flags, slot)) = cursor_header(packet) else {
            return;
        };
        if flags & CURSOR_FLAG_SHAPE != 0 && slot < CURSOR_SLOTS {
            self.cursor_images
                .lock()
                .unwrap()
                .insert(slot, packet.to_vec());
        }
        *self.cursor_state.lock().unwrap() = Some(packet.to_vec());
    }

    /// 新观看者要补的光标：先按槽位顺序回放各槽的图像包，再补最近一个状态包。
    /// 状态包本身就是最近那张新图时（带图像的包也是状态）不重复发
    fn cursor_replay(&self) -> Vec<Vec<u8>> {
        let mut images: Vec<(u8, Vec<u8>)> = self
            .cursor_images
            .lock()
            .unwrap()
            .iter()
            .map(|(slot, packet)| (*slot, packet.clone()))
            .collect();
        // 槽位升序：回放顺序稳定（HashMap 的顺序不保证），方便排查
        images.sort_by_key(|(slot, _)| *slot);
        let state = self.cursor_state.lock().unwrap().clone();
        let mut out: Vec<Vec<u8>> = Vec::with_capacity(images.len() + 1);
        let mut state_included = false;
        for (_, packet) in images {
            if state.as_ref() == Some(&packet) {
                state_included = true;
            }
            out.push(packet);
        }
        if let Some(state) = state {
            if !state_included {
                out.push(state);
            }
        }
        out
    }

    /// 界面转发的确认
    pub fn note_ack(&self, stream: u8) {
        self.last_ack
            .lock()
            .unwrap()
            .insert(stream, App::now());
    }

    /// 没有观看者、或观看者已经 3 秒没有确认时替它确认（帧照收不照显示，防止被控端判定控制端失联）
    fn maybe_auto_ack(&self, packet: &[u8]) {
        let Some(h) = airhand_proto::media::VideoHeader::decode_any(packet) else {
            return;
        };
        let now = App::now();
        let stale = {
            let acks = self.last_ack.lock().unwrap();
            acks
                .get(&h.stream)
                .is_none_or(|t| now - *t > 3.0)
        };
        if self.packets.receiver_count() == 0 || stale {
            if let Some(app) = self.app() {
                let sid = self.sid.load(Ordering::Relaxed);
                if sid != 0 {
                    let _ = app.svc.ack(sid, h.stream, h.seq);
                    self.note_ack(h.stream);
                }
            }
        }
    }

    /// 新观看者接入时要补的东西：缓存的关键帧、每一路的最新序号（用于补确认）、
    /// 以及光标回放包（见 [`Self::cursor_replay`]）
    pub fn resume_for_viewer(&self) -> (Vec<Vec<u8>>, Vec<(u8, u32)>, Vec<Vec<u8>>) {
        let keys = self.last_key.lock().unwrap().values().cloned().collect();
        let seqs = self
            .last_seq
            .lock()
            .unwrap()
            .iter()
            .map(|(s, q)| (*s, *q))
            .collect();
        (keys, seqs, self.cursor_replay())
    }

    fn sid(&self) -> u32 {
        self.sid.load(Ordering::Relaxed)
    }
}

impl SessionUi for UiSession {
    fn packet(&self, packet: Vec<u8>) -> Result<(), UiClosed> {
        self.remember(&packet);
        self.maybe_auto_ack(&packet);
        let _ = self.packets.send(packet);
        Ok(())
    }

    fn event(&self, event: SessionEvent) -> Result<(), UiClosed> {
        let sid = self.sid();
        if sid != 0 {
            match &event {
                SessionEvent::DeviceResult {
                    id,
                    ok,
                    code,
                    data,
                } => {
                    let parsed: Value =
                        serde_json::from_str(data).unwrap_or(Value::Null);
                    self.results.complete(
                        sid,
                        *id,
                        DeviceResp {
                            req_id: *id,
                            ok: *ok,
                            code: code.clone(),
                            data: parsed,
                            bytes: data.len() as u64,
                        },
                    );
                }
                SessionEvent::Closed { .. } => {
                    if let Some(s) = self.sessions.lock().unwrap().get(&sid) {
                        *s.state.lock().unwrap() = "closed".into();
                    }
                }
                _ => {}
            }
        }
        if let Ok(text) = serde_json::to_string(&event) {
            let _ = self.events.send(text);
        }
        Ok(())
    }
}

pub struct App {
    pub args: CliArgs,
    pub svc: ControllerService,
    pub relay: Arc<Mutex<RelayView>>,
    pub sessions: Arc<Mutex<HashMap<u32, Arc<Session>>>>,
    pub leases: Mutex<HashMap<u32, Lease>>,
    pub tokens: Mutex<HashMap<String, UiToken>>,
    pub results: Arc<ResultStore>,
}

impl App {
    pub fn new(args: CliArgs, svc: ControllerService, relay: Arc<Mutex<RelayView>>) -> Self {
        Self {
            args,
            svc,
            relay,
            sessions: Arc::default(),
            leases: Mutex::default(),
            tokens: Mutex::default(),
            results: Arc::default(),
        }
    }

    pub fn now() -> f64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0)
    }

    pub fn status(&self) -> Value {
        let relay = self.relay.lock().unwrap().clone();
        let sessions: Vec<SessionView> = self
            .sessions
            .lock()
            .unwrap()
            .values()
            .map(|s| {
                let d = self.svc.direct_state(s.sid);
                SessionView {
                    sid: s.sid,
                    device_id: s.device_id.clone(),
                    path: s.path.clone(),
                    state: s.state.lock().unwrap().clone(),
                    direct: d.is_some_and(|d| d.connected),
                    bulk_ready: d.is_some_and(|d| d.bulk_ready),
                    bulk_broken: d.is_some_and(|d| d.bulk_broken),
                }
            })
            .collect();
        serde_json::json!({
            "protocolVersion": crate::PROTOCOL_VERSION,
            "state": if relay.connected { "ready" } else { "starting" },
            "relay": {
                "server": self.args.relay,
                "pinned": !self.args.relay_pin.is_empty(),
                "connected": relay.connected,
                "state": relay.state,
                "lastError": relay.last_error,
            },
            "sessions": sessions,
            "lastError": Value::Null,
        })
    }

    /// 签发界面令牌（后端签发的主体绑定在这里落到具体连接上）
    pub fn issue_token(&self, sid: u32, role: &str, session_id: &str, ttl_sec: u64) -> Value {
        let token = random_hex(32);
        let expires_at = Self::now() + ttl_sec.clamp(30, 86_400) as f64;
        self.tokens.lock().unwrap().insert(
            token.clone(),
            UiToken {
                sid,
                role: role.to_string(),
                session_id: session_id.to_string(),
                expires_at,
            },
        );
        serde_json::json!({ "token": token, "sid": sid, "role": role, "expiresAt": expires_at })
    }

    pub fn verify_token(&self, token: &str) -> Option<UiToken> {
        let tokens = self.tokens.lock().unwrap();
        let info = tokens.get(token)?;
        if info.expires_at <= Self::now() {
            return None;
        }
        Some(info.clone())
    }

    pub fn revoke_tokens(&self, sid: Option<u32>) {
        let mut tokens = self.tokens.lock().unwrap();
        match sid {
            Some(sid) => tokens.retain(|_, t| t.sid != sid),
            None => tokens.clear(),
        }
    }

    /// 设置控制权；人类接管时立刻释放 AI 可能按住的键（DD-2：只停 AI 键鼠）
    pub fn set_lease(&self, sid: u32, holder: &str, session_id: &str, ttl_sec: u64) -> Lease {
        let lease = Lease {
            sid,
            holder: holder.to_string(),
            session_id: session_id.to_string(),
            expires_at: Self::now() + ttl_sec.clamp(5, 3600) as f64,
            preempted: false,
        };
        self.leases.lock().unwrap().insert(sid, lease.clone());
        if holder == "human" {
            let _ = self.svc.command(airhand_link::controller::Command::Input {
                sid,
                events: vec![airhand_proto::session::InputEvent::ReleaseAll],
            });
        }
        lease
    }

    /// 输入控制权检查：人接管时 AI 键鼠被拒；只读观察者不取得操作权
    pub fn check_input(&self, sid: u32, actor: &str, session_id: &str) -> Result<Lease, String> {
        let mut leases = self.leases.lock().unwrap();
        let now = Self::now();
        let lease = leases.entry(sid).or_insert(Lease {
            sid,
            holder: "none".into(),
            session_id: String::new(),
            expires_at: 0.0,
            preempted: false,
        });
        if lease.expired(now) {
            lease.holder = "none".into();
            lease.session_id.clear();
        }
        match actor {
            "agent" => {
                if lease.holder == "human" {
                    return Err("INPUT_LEASE_TAKEN".into());
                }
                if lease.holder == "none" {
                    lease.holder = "agent".into();
                    lease.session_id = "agent".into();
                    lease.expires_at = now + 300.0;
                }
                Ok(lease.clone())
            }
            "human" => {
                if lease.holder != "human" || lease.session_id != session_id {
                    return Err("INPUT_LEASE_TAKEN".into());
                }
                Ok(lease.clone())
            }
            _ => Err("OP_NOT_ALLOWED".into()),
        }
    }
}

pub fn random_hex(bytes: usize) -> String {
    let raw: Vec<u8> = (0..bytes).map(|_| rand::random::<u8>()).collect();
    raw.iter().map(|b| format!("{b:02x}")).collect()
}

/// 常量时间比较（令牌）
pub fn token_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectReq {
    pub device_id: String,
    pub code: String,
    #[serde(default)]
    pub pairing: Option<String>,
    #[serde(default)]
    pub host_key: Option<String>,
    #[serde(default)]
    pub settings: Option<ConnectSettings>,
    /// 是否同步本机剪贴板（缺省 true，对应 D1「默认开」）
    #[serde(default)]
    pub clipboard_sync: Option<bool>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectSettings {
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_fps")]
    pub fps: u8,
    #[serde(default = "default_bitrate")]
    pub bitrate_kbps: u32,
}

fn default_width() -> u32 {
    1920
}
fn default_height() -> u32 {
    1080
}
fn default_fps() -> u8 {
    30
}
fn default_bitrate() -> u32 {
    4000
}

impl ConnectSettings {
    pub fn quality(self) -> QualitySettings {
        QualitySettings {
            fps: self.fps.clamp(1, 120),
            bitrate_kbps: self.bitrate_kbps.clamp(100, 100_000),
            max_short: self.width.min(self.height) as u16,
            adaptive: true,
            codec: airhand_proto::session::Codec::H264,
            draw_cursor: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_and_leases() {
        assert!(token_eq("abc", "abc"));
        assert!(!token_eq("abc", "abd"));
        assert!(!token_eq("abc", "ab"));
        let now = App::now();
        let lease = Lease {
            sid: 1,
            holder: "human".into(),
            session_id: "s".into(),
            expires_at: now + 10.0,
            preempted: false,
        };
        assert!(!lease.expired(now));
        assert!(lease.expired(now + 11.0));
    }

    #[test]
    fn connect_settings_map_to_quality() {
        let q = ConnectSettings {
            width: 1280,
            height: 720,
            fps: 60,
            bitrate_kbps: 8000,
        }
        .quality();
        assert_eq!((q.fps, q.bitrate_kbps, q.max_short), (60, 8000, 720));
        assert!(q.adaptive);
    }

    #[test]
    fn random_hex_shape() {
        let h = random_hex(16);
        assert_eq!(h.len(), 32);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }

    /// 与 `airhand_proto::media::cursor_packet` 同格式：24 字节头（种类 2 | 标志 | 槽位 | 头长），
    /// 带图像时头后面是 RGBA
    fn cursor(slot: u8, image: Option<&[u8]>) -> Vec<u8> {
        let mut p = vec![0u8; airhand_proto::media::HEADER_LEN];
        p[0] = CURSOR_KIND;
        p[1] = 0x1; // 可见
        p[2] = slot;
        p[3] = airhand_proto::media::HEADER_LEN as u8;
        match image {
            Some(rgba) => {
                p[1] |= CURSOR_FLAG_SHAPE;
                p.extend_from_slice(rgba);
            }
            None => p[1] |= 0x4, // 用槽位里已有的形状
        }
        p
    }

    fn empty_ui() -> UiSession {
        UiSession::new(Arc::default(), Arc::default())
    }

    #[test]
    fn cursor_replay_lists_images_then_the_latest_state() {
        let ui = empty_ui();
        let second = cursor(10, Some(&[1, 2, 3, 4]));
        let first = cursor(3, Some(&[9, 9, 9, 9]));
        let state = cursor(10, None);
        ui.packet(second.clone()).unwrap();
        ui.packet(first.clone()).unwrap();
        ui.packet(state.clone()).unwrap();
        let replay = ui.cursor_replay();
        // 先各槽的图像（槽位升序 3、10），再最近的状态包
        assert_eq!(replay, vec![first, second, state]);
    }

    #[test]
    fn cursor_replay_keeps_only_the_newest_image_of_a_slot() {
        let ui = empty_ui();
        let old = cursor(5, Some(&[1, 1]));
        let new = cursor(5, Some(&[2, 2]));
        ui.packet(old).unwrap();
        ui.packet(new.clone()).unwrap();
        // 最近状态就是这张新图：状态包去重，只剩一份
        let replay = ui.cursor_replay();
        assert_eq!(replay, vec![new]);
    }

    #[test]
    fn cursor_replay_of_an_empty_cache_is_empty() {
        let ui = empty_ui();
        assert!(ui.cursor_replay().is_empty());
        // 画面包不进入光标缓存
        let mut video = vec![0u8; airhand_proto::media::HEADER_LEN];
        video[0] = 1;
        video[3] = airhand_proto::media::HEADER_LEN as u8;
        ui.packet(video).unwrap();
        assert!(ui.cursor_replay().is_empty());
    }

    #[test]
    fn a_state_packet_without_an_image_is_replayed() {
        let ui = empty_ui();
        let state = cursor(7, None);
        ui.packet(state.clone()).unwrap();
        assert_eq!(ui.cursor_replay(), vec![state]);
    }

    #[test]
    fn cursor_cache_is_bounded_by_the_slot_count() {
        let ui = empty_ui();
        for slot in 0..CURSOR_SLOTS {
            ui.packet(cursor(slot, Some(&[slot]))).unwrap();
        }
        // 超出槽位上限的（对方的版本更新、或者坏包）不占缓存
        ui.packet(cursor(CURSOR_SLOTS, Some(&[0xff]))).unwrap();
        let images = ui.cursor_images.lock().unwrap();
        assert_eq!(images.len(), CURSOR_SLOTS as usize);
        assert_eq!(
            images.get(&(CURSOR_SLOTS - 1)),
            Some(&cursor(CURSOR_SLOTS - 1, Some(&[CURSOR_SLOTS - 1])))
        );
    }
}
