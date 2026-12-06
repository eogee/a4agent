//! sidecar 的共享状态：会话、控制权、界面令牌、业务结果、中转连接状态。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use airhand_link::ServerState;
use airhand_link::controller::{ControllerService, SessionEvent, SessionUi, UiClosed};
use airhand_proto::session::QualitySettings;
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
    pub started_at: f64,
    pub settings: QualitySettings,
    pub state: Mutex<String>,
    pub ui: Arc<UiSession>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub sid: u32,
    pub device_id: String,
    pub path: String,
    pub state: String,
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

/// 控制端服务的界面回调：画面包与事件广播给所有 `/ui` 连接。
///
/// 记住每一路最新的帧序号与最后一个关键帧：没有观看者时被控端的在途帧窗口会停住，
/// 新观看者接入时先补确认、再请求关键帧，并把缓存的关键帧直接补发过去。
pub struct UiSession {
    pub sid: AtomicU32,
    pub packets: broadcast::Sender<Vec<u8>>,
    pub events: broadcast::Sender<String>,
    pub last_seq: Mutex<HashMap<u8, u32>>,
    pub last_key: Mutex<HashMap<u8, Vec<u8>>>,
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

    /// 新观看者接入时要补的东西：缓存的关键帧与每一路的最新序号（用于补确认）
    pub fn resume_for_viewer(&self) -> (Vec<Vec<u8>>, Vec<(u8, u32)>) {
        let keys = self.last_key.lock().unwrap().values().cloned().collect();
        let seqs = self
            .last_seq
            .lock()
            .unwrap()
            .iter()
            .map(|(s, q)| (*s, *q))
            .collect();
        (keys, seqs)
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
            .map(|s| SessionView {
                sid: s.sid,
                device_id: s.device_id.clone(),
                path: s.path.clone(),
                state: s.state.lock().unwrap().clone(),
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

    pub fn lease_of(&self, sid: u32) -> Lease {
        let now = Self::now();
        let mut leases = self.leases.lock().unwrap();
        match leases.get(&sid) {
            Some(l) if !l.expired(now) => l.clone(),
            _ => Lease {
                sid,
                holder: "none".into(),
                session_id: String::new(),
                expires_at: 0.0,
                preempted: false,
            },
        }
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
}
