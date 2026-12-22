//! 后端 → sidecar 的本地控制接口（回环 + 一次性令牌，契约 §3.1）。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use airhand_link::controller::{Command, ConnectOptions, Frontend};
use airhand_proto::session::DeviceOp;

use crate::state::{
    token_eq, App, ConnectReq, UiSession,
};

/// 单条业务请求（含参数 JSON）的载荷上限：大块通道 2 MiB 留出封装余量
const DEVICE_PAYLOAD_MAX: usize = 2 * 1024 * 1024 - 8 * 1024;

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/control/status", get(status))
        .route("/control/connect", post(connect))
        .route("/control/disconnect", post(disconnect))
        .route("/control/lease", post(set_lease))
        .route("/control/ui-token", post(ui_token))
        .route("/control/ui-token/revoke", post(ui_token_revoke))
        .route("/control/device", post(device))
        .route("/control/clipboard", post(clipboard_sync))
        .route("/ui", get(crate::ui::upgrade))
        .with_state(app)
}

fn err(code: &str, message: impl Into<String>) -> Response {
    let status = status_for(code);
    (
        status,
        Json(json!({ "code": code, "message": message.into() })),
    )
        .into_response()
}

pub fn status_for(code: &str) -> StatusCode {
    match code {
        "UNAUTHORIZED" => StatusCode::UNAUTHORIZED,
        "BAD_ARGS" => StatusCode::BAD_REQUEST,
        "SESSION_NOT_FOUND" | "CODE_NOT_FOUND" => StatusCode::NOT_FOUND,
        "PAIRING_FAILED" | "OP_NOT_ALLOWED" => StatusCode::FORBIDDEN,
        "PAIRING_REQUIRED" | "PROTOCOL_MISMATCH" | "HOST_KEY_CHANGED" | "INPUT_LEASE_TAKEN"
        | "HOST_BUSY" | "DIRECT_REQUIRED" | "DIRECT_LOST" => StatusCode::CONFLICT,
        "RELAY_UNREACHABLE" => StatusCode::BAD_GATEWAY,
        "SIDECAR_UNAVAILABLE" | "HOST_OFFLINE" => StatusCode::SERVICE_UNAVAILABLE,
        "PAYLOAD_TOO_LARGE" => StatusCode::PAYLOAD_TOO_LARGE,
        "RESULT_UNKNOWN" => StatusCode::ACCEPTED,
        "RATE_LIMITED" => StatusCode::TOO_MANY_REQUESTS,
        "SESSION_ENDED" => StatusCode::GONE,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

fn authorized(app: &App, headers: &HeaderMap) -> bool {
    let Some(value) = headers.get(axum::http::header::AUTHORIZATION) else {
        return false;
    };
    let Ok(text) = value.to_str() else {
        return false;
    };
    let token = text.strip_prefix("Bearer ").unwrap_or(text);
    token_eq(token.trim(), &app.args.control_token)
}

macro_rules! require_auth {
    ($app:expr, $headers:expr) => {
        if !authorized(&$app, &$headers) {
            return err("UNAUTHORIZED", "控制接口需要 Bearer 令牌");
        }
    };
}

async fn status(State(app): State<Arc<App>>, headers: HeaderMap) -> Response {
    require_auth!(app, headers);
    Json(app.status()).into_response()
}

async fn connect(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<ConnectReq>,
) -> Response {
    require_auth!(app, headers);
    let quality = req.settings.unwrap_or(crate::state::ConnectSettings {
        width: 1920,
        height: 1080,
        fps: 30,
        bitrate_kbps: 4000,
    });
    let ui = Arc::new(UiSession::new(app.results.clone(), app.sessions.clone()));
    let mut opts = ConnectOptions::default();
    opts.pairing = req.pairing.filter(|p| !p.trim().is_empty());
    opts.host_key = req.host_key.filter(|k| !k.trim().is_empty());
    opts.settings = quality.quality();
    opts.audio = false;
    // 本机剪贴板由 sidecar 同步（桌面前端）；组件起不来就回退浏览器前端，会话不受影响
    let sync = req.clipboard_sync.unwrap_or(true);
    let (frontend, clipboard_mode) = match crate::start_clipboard(sync) {
        Ok(frontend) => (frontend, "desktop"),
        Err(e) => {
            tracing::warn!(error = %e, "本机剪贴板组件初始化失败，回退浏览器前端");
            (Frontend::Browser, "browser")
        }
    };
    match app.svc.connect(&req.code, opts, ui.clone(), frontend).await {
        Ok(info) => {
            ui.sid.store(info.sid, std::sync::atomic::Ordering::Relaxed);
            ui.attach(&app);
            let session = Arc::new(crate::state::Session {
                sid: info.sid,
                device_id: req.device_id.clone(),
                host_key: info.host_key.clone(),
                safety: info.safety.clone(),
                path: "relay".into(),
                state: Mutex::new("connected".into()),
                ui,
                clipboard_mode,
                clipboard: Mutex::new(sync),
            });
            app.sessions
                .lock()
                .unwrap()
                .insert(info.sid, session);
            Json(json!({
                "sid": info.sid,
                "hostKey": info.host_key,
                "safety": info.safety,
                "path": "relay",
                "clipboardMode": clipboard_mode,
            }))
            .into_response()
        }
        Err(p) => err(crate::problem_code(&p), p.to_string()),
    }
}

#[derive(Deserialize)]
struct ClipboardReq {
    sid: u32,
    enabled: bool,
}

/// 会话内开关本机剪贴板同步（`Command::ClipboardSync`，鉴权与既有 `/control/*` 相同）
async fn clipboard_sync(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<ClipboardReq>,
) -> Response {
    require_auth!(app, headers);
    let session = app.sessions.lock().unwrap().get(&req.sid).cloned();
    let Some(session) = session else {
        return err("SESSION_NOT_FOUND", "会话不存在或已结束");
    };
    // 组件初始化失败的回退态：本机剪贴板同步不可用（会话本身照常）
    if session.clipboard_mode != "desktop" {
        return Json(json!({
            "ok": true,
            "enabled": false,
            "clipboardMode": "browser",
        }))
        .into_response();
    }
    if let Err(p) = app.svc.command(Command::ClipboardSync {
        sid: req.sid,
        enabled: req.enabled,
    }) {
        return err(crate::problem_code(&p), p.to_string());
    }
    *session.clipboard.lock().unwrap() = req.enabled;
    Json(json!({
        "ok": true,
        "enabled": req.enabled,
        "clipboardMode": "desktop",
    }))
    .into_response()
}

#[derive(Deserialize)]
struct SidReq {
    sid: u32,
}

async fn disconnect(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<SidReq>,
) -> Response {
    require_auth!(app, headers);
    app.svc.disconnect(req.sid);
    app.sessions.lock().unwrap().remove(&req.sid);
    app.leases.lock().unwrap().remove(&req.sid);
    app.revoke_tokens(Some(req.sid));
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeaseReq {
    sid: u32,
    holder: String,
    #[serde(default)]
    session_id: String,
    #[serde(default = "default_lease_ttl")]
    ttl_sec: u64,
}

fn default_lease_ttl() -> u64 {
    900
}

async fn set_lease(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<LeaseReq>,
) -> Response {
    require_auth!(app, headers);
    if !matches!(req.holder.as_str(), "none" | "human" | "agent") {
        return err("BAD_ARGS", "holder 只能是 none / human / agent");
    }
    if !app.sessions.lock().unwrap().contains_key(&req.sid) {
        return err("SESSION_NOT_FOUND", "会话不存在或已结束");
    }
    let lease = if req.holder == "none" {
        app.leases.lock().unwrap().remove(&req.sid);
        json!({
            "sid": req.sid, "holder": "none", "sessionId": "", "expiresAt": 0.0, "preempted": false
        })
    } else {
        serde_json::to_value(app.set_lease(req.sid, &req.holder, &req.session_id, req.ttl_sec))
            .unwrap_or(Value::Null)
    };
    Json(lease).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenReq {
    sid: u32,
    role: String,
    #[serde(default)]
    session_id: String,
    #[serde(default = "default_token_ttl")]
    ttl_sec: u64,
}

fn default_token_ttl() -> u64 {
    3600
}

async fn ui_token(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<TokenReq>,
) -> Response {
    require_auth!(app, headers);
    if !matches!(req.role.as_str(), "viewer" | "controller") {
        return err("BAD_ARGS", "role 只能是 viewer / controller");
    }
    if !app.sessions.lock().unwrap().contains_key(&req.sid) {
        return err("SESSION_NOT_FOUND", "会话不存在或已结束");
    }
    Json(app.issue_token(req.sid, &req.role, &req.session_id, req.ttl_sec)).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevokeReq {
    #[serde(default)]
    token: Option<String>,
    #[serde(default)]
    sid: Option<u32>,
}

async fn ui_token_revoke(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<RevokeReq>,
) -> Response {
    require_auth!(app, headers);
    match (req.token, req.sid) {
        (Some(token), _) => {
            app.tokens.lock().unwrap().remove(&token);
        }
        (None, Some(sid)) => app.revoke_tokens(Some(sid)),
        (None, None) => app.revoke_tokens(None),
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceReq {
    req_id: u64,
    sid: u32,
    op: DeviceOp,
    #[serde(default)]
    args: Value,
    #[serde(default = "default_device_timeout")]
    timeout_ms: u64,
    #[serde(default)]
    actor: String,
    #[serde(default)]
    session_id: String,
}

fn default_device_timeout() -> u64 {
    30_000
}

async fn device(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<DeviceReq>,
) -> Response {
    require_auth!(app, headers);
    let session_ok = {
        let sessions = app.sessions.lock().unwrap();
        sessions
            .get(&req.sid)
            .is_some_and(|s| s.state.lock().unwrap().as_str() == "connected")
    };
    if !session_ok {
        return err("SESSION_NOT_FOUND", "会话不存在或已结束");
    }
    let args_text = match &req.args {
        Value::Null => String::new(),
        other => other.to_string(),
    };
    if args_text.len() > DEVICE_PAYLOAD_MAX {
        return err(
            "PAYLOAD_TOO_LARGE",
            format!("参数 {} 字节，超过单条 2 MiB 上限", args_text.len()),
        );
    }
    if req.op == DeviceOp::Input {
        let actor = if req.actor.is_empty() {
            "agent"
        } else {
            req.actor.as_str()
        };
        if let Err(code) = app.check_input(req.sid, actor, &req.session_id) {
            return err(&code, "输入控制权不在本主体（人接管时 AI 键鼠被拒）");
        }
    }
    // 同一个 reqId 在会话内只执行一次；结果未知时按 reqId 查询（契约 §1 幂等）
    let fresh = app.results.begin(req.sid, req.req_id);
    if fresh {
        if let Err(p) = app.svc.command(Command::DeviceRequest {
            sid: req.sid,
            id: req.req_id,
            op: req.op,
            args: req.args.clone(),
        }) {
            app.results.forget(req.sid, req.req_id);
            return err(crate::problem_code(&p), p.to_string());
        }
    }
    let timeout = Duration::from_millis(req.timeout_ms.clamp(1_000, 130_000));
    match app.results.wait(req.sid, req.req_id, timeout).await {
        Some(resp) => {
            let status = if resp.ok {
                StatusCode::OK
            } else {
                status_for(&resp.code)
            };
            (status, Json(serde_json::to_value(resp).unwrap_or(Value::Null))).into_response()
        }
        None => (
            StatusCode::ACCEPTED,
            Json(json!({
                "reqId": req.req_id,
                "ok": false,
                "code": "RESULT_UNKNOWN",
                "data": Value::Null,
                "bytes": 0,
            })),
        )
            .into_response(),
    }
}
