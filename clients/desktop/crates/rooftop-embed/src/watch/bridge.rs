//! The small local server the player page talks to: who plays what, where, how loud, and the buttons pressed in the page.

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, watch},
};
use tokio_tungstenite::tungstenite::Message as WsMsg;

use rooftop_core::protocol::{ClientMessage, WatchState};
use rooftop_net::net::NetCommand;

use super::{links::sanitize_next_video_id, page::render_watch_html};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BridgeSnapshot {
    pub channel: String,
    #[serde(rename = "roomName")]
    pub room_name: String,
    pub watch: Option<WatchState>,
    #[serde(rename = "canControl")]
    pub can_control: bool,
    pub visible: bool,
    #[serde(rename = "volumePct")]
    pub volume_pct: u8,
    pub muted: bool,
    #[serde(rename = "twitchChatOpen")]
    pub twitch_chat_open: bool,
    #[serde(rename = "resyncNonce")]
    pub resync_nonce: u64,
}

impl Default for BridgeSnapshot {
    fn default() -> Self {
        Self {
            channel: String::new(),
            room_name: String::new(),
            watch: None,
            can_control: false,
            visible: false,
            volume_pct: 100,
            muted: false,
            twitch_chat_open: false,
            resync_nonce: 0,
        }
    }
}

#[derive(Debug, Deserialize)]
struct PlayerActionMsg {
    op: String,
    #[serde(default, rename = "atMs")]
    at_ms: Option<u64>,
    #[serde(default, rename = "videoId")]
    video_id: Option<String>,
    #[serde(default, rename = "volumePct")]
    volume_pct: Option<u8>,
    #[serde(default)]
    muted: Option<bool>,
}

/// Local-only authenticated HTTP + WebSocket sync bridge for the official YouTube IFrame player.
pub struct WatchBridge {
    port: u16,
    token: String,
    tx: watch::Sender<BridgeSnapshot>,
    player_audio: Arc<Mutex<Option<(u8, bool)>>>,
    connected: Arc<AtomicUsize>,
    _task: tokio::task::JoinHandle<()>,
    _task_v6: Option<tokio::task::JoinHandle<()>>,
}

impl WatchBridge {
    pub fn start(
        rt: &tokio::runtime::Handle,
        net_cmd_tx: mpsc::UnboundedSender<NetCommand>,
    ) -> anyhow::Result<Self> {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        std_listener.set_nonblocking(true)?;
        let port = std_listener.local_addr()?.port();
        // Best-effort IPv6 loopback listener on the same port so `http://localhost:{port}`
        // succeeds instantaneously whether the OS resolves `localhost` to `127.0.0.1` or `::1`.
        let std_listener_v6 = std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, port))
            .ok()
            .and_then(|l| l.set_nonblocking(true).ok().map(|()| l));

        use p256::{ecdsa::SigningKey, elliptic_curve::Generate};
        use sha2::{Digest, Sha256};
        let ephemeral = SigningKey::generate();
        let digest = Sha256::digest(ephemeral.to_bytes());
        let token: String = digest.iter().take(24).map(|b| format!("{b:02x}")).collect();

        let (tx, rx) = watch::channel(BridgeSnapshot::default());
        let player_audio = Arc::new(Mutex::new(None));
        let player_audio_v4 = player_audio.clone();
        let connected = Arc::new(AtomicUsize::new(0));
        let connected_bg = connected.clone();
        let token_bg = token.clone();
        let rx_v4 = rx.clone();
        let net_v4 = net_cmd_tx.clone();

        let task = rt.spawn(async move {
            let Ok(listener) = TcpListener::from_std(std_listener) else {
                return;
            };
            loop {
                let Ok((stream, _peer)) = listener.accept().await else {
                    break;
                };
                let tok = token_bg.clone();
                let rx_c = rx_v4.clone();
                let net_tx = net_v4.clone();
                let conn_c = connected_bg.clone();
                let audio_c = player_audio_v4.clone();
                tokio::spawn(async move {
                    handle_conn(stream, port, tok, rx_c, net_tx, conn_c, audio_c).await;
                });
            }
        });

        let task_v6 = std_listener_v6.map(|l_v6| {
            let tok_v6 = token.clone();
            let conn_v6 = connected.clone();
            let audio_v6 = player_audio.clone();
            rt.spawn(async move {
                let Ok(listener) = TcpListener::from_std(l_v6) else {
                    return;
                };
                loop {
                    let Ok((stream, _peer)) = listener.accept().await else {
                        break;
                    };
                    let tok = tok_v6.clone();
                    let rx_c = rx.clone();
                    let net_tx = net_cmd_tx.clone();
                    let conn_c = conn_v6.clone();
                    let audio_c = audio_v6.clone();
                    tokio::spawn(async move {
                        handle_conn(stream, port, tok, rx_c, net_tx, conn_c, audio_c).await;
                    });
                }
            })
        });

        Ok(Self {
            port,
            token,
            tx,
            player_audio,
            connected,
            _task: task,
            _task_v6: task_v6,
        })
    }

    pub fn url(&self, embedded: bool) -> String {
        if embedded {
            format!(
                "http://localhost:{}/watch?t={}&embedded=1",
                self.port, self.token
            )
        } else {
            format!("http://localhost:{}/watch?t={}", self.port, self.token)
        }
    }

    pub fn publish(&self, snap: BridgeSnapshot) {
        if *self.tx.borrow() != snap {
            let _ = self.tx.send(snap);
        }
    }

    /// Consumes the latest viewer-local `(volume_pct, muted)` reported by the embedded player
    /// (e.g. when the user drags YouTube's built-in volume slider).
    pub fn take_player_audio(&self) -> Option<(u8, bool)> {
        self.player_audio.lock().ok().and_then(|mut g| g.take())
    }

    pub fn connected_count(&self) -> usize {
        self.connected.load(Ordering::Relaxed)
    }

    #[cfg(target_os = "linux")]
    pub fn connected_counter(&self) -> Arc<AtomicUsize> {
        self.connected.clone()
    }
}

impl Drop for WatchBridge {
    fn drop(&mut self) {
        self._task.abort();
        if let Some(t) = self._task_v6.take() {
            t.abort();
        }
    }
}

fn extract_query_param(path_and_query: &str, key: &str) -> Option<String> {
    let (_, query) = path_and_query.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v.to_string());
            }
        }
    }
    None
}

async fn handle_conn(
    mut stream: TcpStream,
    port: u16,
    token: String,
    mut rx: watch::Receiver<BridgeSnapshot>,
    net_cmd_tx: mpsc::UnboundedSender<NetCommand>,
    connected: Arc<AtomicUsize>,
    player_audio: Arc<Mutex<Option<(u8, bool)>>>,
) {
    let mut peek_buf = [0u8; 2048];
    let Ok(n) = stream.peek(&mut peek_buf).await else {
        return;
    };
    if n == 0 {
        return;
    }
    let req_head = String::from_utf8_lossy(&peek_buf[..n]);
    let first_line = req_head.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    let provided = extract_query_param(target, "t").unwrap_or_default();
    if method != "GET" || provided != token {
        let mut drain = [0u8; 1024];
        let _ = stream.read(&mut drain).await;
        let _ = stream
            .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return;
    }

    if target.starts_with("/ws") {
        let Ok(ws) = tokio_tungstenite::accept_async(stream).await else {
            return;
        };
        connected.fetch_add(1, Ordering::Relaxed);
        let (mut sink, mut source) = ws.split();
        // Send initial state immediately
        let initial = rx.borrow_and_update().clone();
        if let Ok(json) = serde_json::to_string(&initial) {
            if sink.send(WsMsg::Text(json.into())).await.is_err() {
                connected.fetch_sub(1, Ordering::Relaxed);
                return;
            }
        }
        loop {
            tokio::select! {
                changed = rx.changed() => {
                    if changed.is_err() { break; }
                    let snap = rx.borrow_and_update().clone();
                    if let Ok(json) = serde_json::to_string(&snap) {
                        if sink.send(WsMsg::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                }
                incoming = source.next() => {
                    match incoming {
                        Some(Ok(WsMsg::Text(txt))) => {
                            if let Ok(act) = serde_json::from_str::<PlayerActionMsg>(&txt) {
                                if act.op == "volume" {
                                    let snap = rx.borrow().clone();
                                    let vol = act.volume_pct.unwrap_or(snap.volume_pct).min(100);
                                    let muted = act.muted.unwrap_or(vol == 0);
                                    if let Ok(mut guard) = player_audio.lock() {
                                        *guard = Some((vol, muted));
                                    }
                                    continue;
                                }
                                let snap = rx.borrow().clone();
                                if !snap.channel.is_empty() && snap.can_control && matches!(act.op.as_str(), "play" | "pause" | "seek" | "next") {
                                    let forwarded_vid = if act.op == "next" {
                                        act.video_id.and_then(|v| sanitize_next_video_id(&v))
                                    } else {
                                        None
                                    };
                                    let _ = net_cmd_tx.send(NetCommand::SendRaw(ClientMessage::Watch {
                                        channel: snap.channel,
                                        op: act.op,
                                        video_id: forwarded_vid,
                                        provider: None,
                                        kind: None,
                                        title: None,
                                        live: None,
                                        at_ms: act.at_ms,
                                        item_id: None,
                                        host_only: None,
                                    }));
                                }
                            }
                        }
                        Some(Ok(WsMsg::Ping(p))) => {
                            let _ = sink.send(WsMsg::Pong(p)).await;
                        }
                        Some(Ok(WsMsg::Close(_))) | None | Some(Err(_)) => break,
                        _ => {}
                    }
                }
            }
        }
        connected.fetch_sub(1, Ordering::Relaxed);
        return;
    }

    // Drain HTTP request headers
    let mut drain = [0u8; 2048];
    let _ = stream.read(&mut drain).await;
    if !target.starts_with("/watch") {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return;
    }
    let embedded = extract_query_param(target, "embedded").as_deref() == Some("1");
    let html = render_watch_html(port, &token, embedded);
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nReferrer-Policy: strict-origin-when-cross-origin\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    let _ = stream.write_all(resp.as_bytes()).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn player_action_msg_parses_next_video_id_guard() {
        let act: PlayerActionMsg =
            serde_json::from_str(r#"{"op":"next","videoId":"mIYzp5rcTvU"}"#).unwrap();
        assert_eq!(act.op, "next");
        assert_eq!(act.video_id.as_deref(), Some("mIYzp5rcTvU"));
        assert_eq!(act.at_ms, None);
        assert_eq!(
            sanitize_next_video_id("mIYzp5rcTvU").as_deref(),
            Some("mIYzp5rcTvU")
        );
        assert_eq!(
            sanitize_next_video_id("2184930211").as_deref(),
            Some("2184930211")
        );
        assert_eq!(sanitize_next_video_id("kamet0").as_deref(), Some("kamet0"));
        assert_eq!(sanitize_next_video_id("javascript:alert(1)"), None);
    }

    #[test]
    fn player_action_msg_parses_local_volume_sync() {
        let act: PlayerActionMsg =
            serde_json::from_str(r#"{"op":"volume","volumePct":35,"muted":false}"#).unwrap();
        assert_eq!(act.op, "volume");
        assert_eq!(act.volume_pct, Some(35));
        assert_eq!(act.muted, Some(false));
    }

    #[test]
    fn bridge_snapshot_defaults_volume_and_serializes_controls() {
        let snap = BridgeSnapshot::default();
        assert_eq!(snap.volume_pct, 100);
        assert!(!snap.muted);
        assert!(!snap.twitch_chat_open);
        assert_eq!(snap.resync_nonce, 0);
        let json = serde_json::to_string(&snap).unwrap();
        assert!(json.contains("\"volumePct\":100"));
        assert!(json.contains("\"twitchChatOpen\":false"));
        assert!(json.contains("\"resyncNonce\":0"));
    }
}
