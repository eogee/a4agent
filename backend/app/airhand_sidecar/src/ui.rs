//! 浏览器/WebView ↔ sidecar 的画面与输入 WS（回环 + 会话令牌 + Origin 校验，契约 DD-3/DD-2）。
//!
//! 服务 → 界面：
//! * 二进制：`sid u32 LE | 媒体包`（`airhand_proto::media` 格式，原样转交，浏览器自己解码）；
//! * 文本：`{"type":"ready",...}`、`{"type":"event","event":<SessionEvent>}`、`{"type":"inputRejected",...}`。
//! 界面 → 服务：
//! * 二进制：`1u8 | sid u32 LE | seq u32 LE | 第几路 u8`（画面确认，与上游控制台同一格式）；
//! * 文本：输入、画质、关键帧、视图等命令（camelCase）。

use std::collections::HashMap;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::header::ORIGIN;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;

use airhand_link::controller::Command;
use airhand_proto::session::{InputEvent, QualitySettings, StreamView};

use crate::state::{App, Session, UiToken};

pub async fn upgrade(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(token) = params.get("token") else {
        return (StatusCode::UNAUTHORIZED, "missing token").into_response();
    };
    let Some(info) = app.verify_token(token) else {
        return (StatusCode::UNAUTHORIZED, "invalid token").into_response();
    };
    if !origin_allowed(&headers) {
        return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }
    let session = app.sessions.lock().unwrap().get(&info.sid).cloned();
    let Some(session) = session else {
        return (StatusCode::NOT_FOUND, "session not found").into_response();
    };
    ws.max_message_size(4 << 20)
        .on_upgrade(move |socket| run(app, session, info, socket))
        .into_response()
}

/// 只接受本机页面：浏览器总会带 Origin；非浏览器客户端（没有 Origin）由令牌把关
fn origin_allowed(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(ORIGIN) else {
        return true;
    };
    let Ok(text) = origin.to_str() else {
        return false;
    };
    if let Ok(list) = std::env::var("A4AGENT_UI_ORIGINS") {
        if list
            .split(',')
            .any(|o| !o.trim().is_empty() && o.trim() == text)
        {
            return true;
        }
    }
    let host = text.split_once("://").map(|(_, h)| h).unwrap_or("");
    let hostname = host.split(':').next().unwrap_or("");
    matches!(hostname, "127.0.0.1" | "localhost" | "[::1]")
}

/// 画面确认：`1u8 | sid | seq | 第几路`（第 0 路可以不写最后一个字节）
fn parse_ack(b: &[u8]) -> Option<(u32, u8, u32)> {
    let (head, stream) = match b.len() {
        10 => (&b[..9], b[9]),
        9 => (&b[..9], 0),
        _ => return None,
    };
    if head[0] != 1 {
        return None;
    }
    Some((
        u32::from_le_bytes([head[1], head[2], head[3], head[4]]),
        stream,
        u32::from_le_bytes([head[5], head[6], head[7], head[8]]),
    ))
}

/// 一条服务 → 界面的二进制帧：`sid u32 LE | 媒体包`
fn framed(sid: u32, packet: &[u8]) -> Message {
    let mut m = Vec::with_capacity(4 + packet.len());
    m.extend_from_slice(&sid.to_le_bytes());
    m.extend_from_slice(packet);
    Message::Binary(m.into())
}

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum UiCmd {
    Input {
        sid: u32,
        events: Vec<InputEvent>,
    },
    Settings {
        sid: u32,
        settings: QualitySettings,
    },
    Keyframe {
        sid: u32,
        #[serde(default)]
        stream: u8,
    },
    View {
        sid: u32,
        streams: Vec<StreamView>,
    },
    Display {
        sid: u32,
        index: u8,
    },
    Audio {
        sid: u32,
        enabled: bool,
    },
    ReleaseAll {
        sid: u32,
    },
    Ping,
}

async fn run(app: Arc<App>, session: Arc<Session>, token: UiToken, socket: WebSocket) {
    let sid = session.sid;
    let (mut sink, mut stream) = socket.split();
    let mut packets = session.ui.packets.subscribe();
    let mut events = session.ui.events.subscribe();
    let ready = json!({
        "type": "ready",
        "sid": sid,
        "protocolVersion": crate::PROTOCOL_VERSION,
        "role": token.role,
        "deviceId": session.device_id,
        "hostKey": session.host_key,
        "safety": session.safety,
    });
    if sink.send(Message::Text(ready.to_string().into())).await.is_err() {
        return;
    }
    // 新观看者：补确认（清掉被控端的在途帧窗口）、补发缓存的关键帧、再请求一个新的关键帧
    let (keys, seqs, cursors) = session.ui.resume_for_viewer();
    for (stream, seq) in seqs {
        let _ = app.svc.ack(sid, stream, seq);
        session.ui.note_ack(stream);
    }
    for key in keys {
        if sink.send(framed(sid, &key)).await.is_err() {
            return;
        }
    }
    // 光标形状是"发了就只发引用"的：不补这些图像，新页面只收到 cached 引用，光标就一直停在默认形状
    for cursor in cursors {
        if sink.send(framed(sid, &cursor)).await.is_err() {
            return;
        }
    }
    let _ = app.svc.command(Command::Keyframe { sid, stream: 0 });
    let mut ping = tokio::time::interval(Duration::from_secs(15));
    ping.tick().await;
    loop {
        let outgoing: Option<Message> = tokio::select! {
            r = packets.recv() => match r {
                Ok(p) => {
                    let mut m = Vec::with_capacity(4 + p.len());
                    m.extend_from_slice(&sid.to_le_bytes());
                    m.extend_from_slice(&p);
                    Some(Message::Binary(m.into()))
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            },
            r = events.recv() => match r {
                Ok(text) => Some(Message::Text(
                    format!("{{\"type\":\"event\",\"event\":{text}}}").into(),
                )),
                Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                    Some(Message::Text(json!({"type":"lagged","skipped":n}).to_string().into()))
                }
                Err(_) => break,
            },
            m = stream.next() => match m {
                Some(Ok(Message::Text(text))) => handle_command(&app, sid, &token, &text),
                Some(Ok(Message::Binary(b))) => {
                    if let Some((s, stream, seq)) = parse_ack(&b) {
                        let _ = app.svc.ack(s, stream, seq);
                        session.ui.note_ack(stream);
                    }
                    None
                }
                Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => None,
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
            },
            _ = ping.tick() => Some(Message::Ping(Vec::new().into())),
        };
        if let Some(msg) = outgoing {
            if sink.send(msg).await.is_err() {
                break;
            }
        }
    }
    // 断线（页面关闭、失焦后重连等）：释放全部按下的键；控制权本身由后端决定
    if token.role == "controller" {
        let _ = app.svc.command(Command::Input {
            sid,
            events: vec![InputEvent::ReleaseAll],
        });
    }
}

/// 处理一条界面命令；需要回话时返回一条文本消息
fn handle_command(app: &Arc<App>, sid: u32, token: &UiToken, text: &str) -> Option<Message> {
    let cmd: UiCmd = match serde_json::from_str(text) {
        Ok(c) => c,
        Err(e) => {
            return Some(Message::Text(
                json!({ "type": "badCommand", "message": e.to_string() })
                    .to_string()
                    .into(),
            ));
        }
    };
    let reject = |code: &str, message: &str| {
        Some(Message::Text(
            json!({ "type": "inputRejected", "code": code, "message": message })
                .to_string()
                .into(),
        ))
    };
    let sid_of = |c: &UiCmd| match c {
        UiCmd::Input { sid, .. }
        | UiCmd::Settings { sid, .. }
        | UiCmd::Keyframe { sid, .. }
        | UiCmd::View { sid, .. }
        | UiCmd::Display { sid, .. }
        | UiCmd::Audio { sid, .. }
        | UiCmd::ReleaseAll { sid } => Some(*sid),
        UiCmd::Ping => None,
    };
    if let Some(s) = sid_of(&cmd) {
        if s != sid || s != token.sid {
            return reject("OP_NOT_ALLOWED", "令牌只对签发时的会话有效");
        }
    }
    match cmd {
        UiCmd::Ping => None,
        UiCmd::Input { sid, events } => {
            if token.role != "controller" {
                return reject("OP_NOT_ALLOWED", "只读观察不取得操作权");
            }
            match app.check_input(sid, "human", &token.session_id) {
                Ok(_) => {
                    let _ = app.svc.command(Command::Input { sid, events });
                    None
                }
                Err(code) => reject(&code, "输入控制权不在本界面（可能已被他人接管）"),
            }
        }
        UiCmd::ReleaseAll { sid } => {
            let _ = app.svc.command(Command::Input {
                sid,
                events: vec![InputEvent::ReleaseAll],
            });
            None
        }
        UiCmd::Settings { sid, settings } => {
            let _ = app
                .svc
                .command(Command::Settings { sid, settings });
            None
        }
        UiCmd::Keyframe { sid, stream } => {
            let _ = app.svc.command(Command::Keyframe { sid, stream });
            None
        }
        UiCmd::View { sid, streams } => {
            let _ = app.svc.command(Command::View { sid, streams });
            None
        }
        UiCmd::Display { sid, index } => {
            let _ = app.svc.command(Command::Display { sid, index });
            None
        }
        UiCmd::Audio { sid, enabled } => {
            let _ = app.svc.command(Command::Audio { sid, enabled });
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn acks_match_the_console_format() {
        assert_eq!(
            parse_ack(&[1, 3, 0, 0, 0, 0x2a, 1, 0, 0, 2]),
            Some((3, 2, 298))
        );
        assert_eq!(parse_ack(&[1, 3, 0, 0, 0, 0x2a, 1, 0, 0]), Some((3, 0, 298)));
        assert_eq!(parse_ack(&[2, 3, 0, 0, 0, 0, 0, 0, 0]), None);
        assert_eq!(parse_ack(&[1]), None);
    }

    #[test]
    fn origins_must_be_local() {
        let mut headers = HeaderMap::new();
        assert!(origin_allowed(&headers));
        headers.insert(ORIGIN, HeaderValue::from_static("http://127.0.0.1:18900"));
        assert!(origin_allowed(&headers));
        headers.insert(ORIGIN, HeaderValue::from_static("http://localhost:8080"));
        assert!(origin_allowed(&headers));
        headers.insert(ORIGIN, HeaderValue::from_static("https://evil.example"));
        assert!(!origin_allowed(&headers));
        headers.insert(ORIGIN, HeaderValue::from_static("http://evil.example"));
        assert!(!origin_allowed(&headers));
    }
}

#[cfg(test)]
mod parse_tests {
    use super::*;

    #[test]
    fn parses_input_command() {
        let cmd: UiCmd = serde_json::from_str(
            r#"{"cmd":"input","sid":1,"events":[{"type":"text","text":"x"}]}"#,
        )
        .unwrap();
        assert!(matches!(cmd, UiCmd::Input { sid: 1, ref events } if events.len() == 1));
        let cmd: UiCmd = serde_json::from_str(r#"{"cmd":"releaseAll","sid":1}"#).unwrap();
        assert!(matches!(cmd, UiCmd::ReleaseAll { sid: 1 }));
    }
}
