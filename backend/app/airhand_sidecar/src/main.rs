//! a4agent Airhand sidecar：本机回环上的控制端服务。
//!
//! * 后端（a4agent Python）经 `/control/*`（回环 + 一次性令牌）管理会话、身份绑定、控制权与业务请求；
//! * 浏览器/WebView 经 `/ui`（回环 + 会话令牌 + Origin 校验）直接拿画面包、发输入与帧确认，
//!   视频不经后端转发（契约 DD-3）；
//! * 对端是 Airhand 被控端：视频、键鼠与受限设备业务走同一条加密会话（契约 D5）。
//!
//! 启动握手：stdout 输出一行 `{"event":"ready","port":N,"protocolVersion":1}`；
//! 控制令牌由环境变量 `A4AGENT_SIDECAR_TOKEN` 给出；stdin 关闭（后端退出）时进程退出。

mod control;
#[cfg(windows)]
mod clipboard;
mod state;
mod ui;

use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use airhand_link::net::{LinkConfig, Trust, TrustStore};
use airhand_link::secure::{self, Identity};
use airhand_link::controller::{ControllerService, Frontend};
use airhand_link::Problem;
use state::{App, CliArgs};

/// 协议版本：与后端握手用；不匹配时后端拒绝使用本 sidecar
pub const PROTOCOL_VERSION: u32 = 1;

/// 建会话用的桌面前端（本机剪贴板由 sidecar 同步）；失败时返回原因，
/// 调用方回退 [`Frontend::Browser`]——会话本身不受影响
#[cfg(windows)]
fn start_clipboard(sync: bool) -> Result<Frontend, String> {
    clipboard::start(sync)
}

/// 非 Windows：没有本机剪贴板同步实现，一律按浏览器前端处理
#[cfg(not(windows))]
fn start_clipboard(_sync: bool) -> Result<Frontend, String> {
    Err("本机剪贴板同步仅支持 Windows".into())
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == name).map(|w| w[1].clone())
}

impl CliArgs {
    fn parse() -> anyhow::Result<Self> {
        let argv: Vec<String> = std::env::args().collect();
        let relay = arg(&argv, "--relay")
            .ok_or_else(|| anyhow::anyhow!("缺少 --relay host:port"))?;
        let data_dir = arg(&argv, "--data-dir")
            .ok_or_else(|| anyhow::anyhow!("缺少 --data-dir"))?;
        let name = arg(&argv, "--name").unwrap_or_else(|| "a4agent".to_string());
        let pin = arg(&argv, "--relay-pin").unwrap_or_default();
        let token = std::env::var("A4AGENT_SIDECAR_TOKEN")
            .map_err(|_| anyhow::anyhow!("缺少环境变量 A4AGENT_SIDECAR_TOKEN"))?;
        if token.len() < 16 {
            anyhow::bail!("A4AGENT_SIDECAR_TOKEN 太短");
        }
        Ok(Self {
            relay,
            relay_pin: pin,
            data_dir: data_dir.into(),
            name,
            control_token: token,
        })
    }
}

/// 中转证书指纹的持久 TOFU（第一次连上时记下，之后只认它）
struct FileTrustStore {
    path: std::path::PathBuf,
    server: String,
}

impl TrustStore for FileTrustStore {
    fn load(&self, server: &str) -> Option<[u8; 32]> {
        if server != self.server {
            return None;
        }
        let text = std::fs::read_to_string(&self.path).ok()?;
        let text = text.trim();
        // 文件内容可能是 "<server> <fp>" 或只有指纹
        let fp_text = text.split_whitespace().last().unwrap_or("");
        if text.split_whitespace().count() == 2 && !text.starts_with(server) {
            return None;
        }
        secure::unhex32(fp_text)
    }

    fn save(&self, server: &str, fp: [u8; 32]) {
        let _ = std::fs::write(&self.path, format!("{server} {}\n", secure::hex(&fp)));
    }
}

fn load_identity(path: &std::path::Path) -> Identity {
    if let Ok(text) = std::fs::read_to_string(path) {
        if let Some(private) = secure::unhex32(text.trim()) {
            return Identity::from_private(private);
        }
    }
    let id = Identity::generate();
    if let Err(e) = std::fs::write(path, secure::hex(id.private())) {
        tracing::warn!(error = %e, "无法保存 sidecar 身份，重启后会重新配对");
    }
    id
}

fn link_config(args: &CliArgs) -> anyhow::Result<LinkConfig> {
    let trust = if args.relay_pin.is_empty() {
        let store = FileTrustStore {
            path: args.data_dir.join("relay-pin.txt"),
            server: args.relay.clone(),
        };
        Trust::FirstUse(Arc::new(store))
    } else {
        let fp = secure::unhex32(&args.relay_pin)
            .ok_or_else(|| anyhow::anyhow!("--relay-pin 不是 64 位十六进制"))?;
        Trust::Pinned(fp)
    };
    if let Some(dir) = args.relay.rsplit_once(':').map(|(h, _)| h) {
        if dir.trim().is_empty() {
            anyhow::bail!("--relay 格式应为 host:port");
        }
    }
    Ok(LinkConfig {
        server: args.relay.clone(),
        trust,
        name: args.name.clone(),
        os: format!("Windows {} (a4agent)", os_version()),
    })
}

fn os_version() -> String {
    std::env::var("OS").unwrap_or_else(|_| "11".to_string())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .with_writer(std::io::stderr)
        .init();

    let args = CliArgs::parse()?;
    std::fs::create_dir_all(&args.data_dir)?;
    let identity = load_identity(&args.data_dir.join("identity.hex"));
    let cfg = link_config(&args)?;
    eprintln!("a4agent-sidecar: relay={} pinned={}", args.relay, cfg.pinned());

    let relay_report: Arc<std::sync::Mutex<state::RelayView>> = Arc::default();
    let report_slot = relay_report.clone();
    let report = Arc::new(move |s: airhand_link::ServerState| {
        *report_slot.lock().unwrap() = state::RelayView::from_server_state(&s);
    });
    let svc = ControllerService::start(
        Arc::new(cfg),
        tokio::runtime::Handle::current(),
        report,
        Arc::new(|_| {}),
        identity,
    );

    let app = Arc::new(App::new(args, svc, relay_report));
    let router = control::router(app.clone());
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    println!(
        "{}",
        serde_json::json!({
            "event": "ready",
            "port": port,
            "protocolVersion": PROTOCOL_VERSION,
        })
    );
    std::io::stdout().flush()?;

    // 后端关闭 stdin（进程退出/重启）时本进程随之退出：sidecar 的生命周期绑在后端上
    let stdin_close = async {
        use tokio::io::AsyncReadExt;
        let mut stdin = tokio::io::stdin();
        let mut buf = [0u8; 1024];
        loop {
            match stdin.read(&mut buf).await {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
        }
    };
    let shutdown = async {
        tokio::select! {
            _ = stdin_close => tracing::info!("stdin closed, shutting down"),
            _ = tokio::signal::ctrl_c() => tracing::info!("ctrl-c, shutting down"),
        }
    };
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown)
        .await?;
    // 给会话 1 秒发送 ReleaseAll（Drop ControllerService 时会断开全部会话）
    tokio::time::sleep(Duration::from_millis(300)).await;
    Ok(())
}

/// `Problem` → 契约 §5 的错误码（不在表里的用补充码，见 README）
pub fn problem_code(p: &Problem) -> &'static str {
    match p {
        Problem::NotConnected
        | Problem::ServerUnreachable { .. }
        | Problem::ServerLost { .. }
        | Problem::CertMismatch => "RELAY_UNREACHABLE",
        Problem::Incompatible { .. } | Problem::PeerIncompatible { .. } => "PROTOCOL_MISMATCH",
        Problem::InvalidCode | Problem::CodeNotFound => "CODE_NOT_FOUND",
        Problem::RateLimited => "RATE_LIMITED",
        Problem::HostBusy => "HOST_BUSY",
        Problem::ServerTimeout => "RELAY_UNREACHABLE",
        Problem::HostOffline => "HOST_OFFLINE",
        Problem::HostKeyChanged => "HOST_KEY_CHANGED",
        Problem::PairingRequired => "PAIRING_REQUIRED",
        Problem::PairingFailed | Problem::PairingUnavailable => "PAIRING_FAILED",
        Problem::HostEnded | Problem::HostUnresponsive | Problem::Kicked | Problem::CodeChanged => {
            "SESSION_ENDED"
        }
        Problem::SessionEnded | Problem::NoSession => "SESSION_NOT_FOUND",
        Problem::DirectRequired => "DIRECT_REQUIRED",
        Problem::DirectLost => "DIRECT_LOST",
        Problem::NoClipboardText => "INTERNAL",
        Problem::Failed { .. } => "INTERNAL",
    }
}
