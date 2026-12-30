//! A door for the end-to-end tests of the desktop app (`tests/desktop.mjs`), shut unless
//! `ROOFTOP_TEST_DRIVE` names a Unix socket, or `tcp:<port>` for a port of this machine alone (Windows, or an
//! app on another machine, reached through SSH). In debug builds only: a published app has no such door. A test
//! writes one JSON line per question and reads one JSON line back:
//! - `{"op":"state"}`: the view, the open room's lines, the voice room;
//! - `{"op":"tree"}`: the screen-reader tree of the last frame (labels, roles, bounds);
//! - `{"op":"click","node":"<accesskit id>"}`: a click on that node, as a screen reader asks it;
//! - `{"op":"link","url":"rooftop://…"}`: a Rooftop link opened from outside, as the system hands it over.
//!
//! - `{"op":"type","text":"…"}` and `{"op":"key","key":"enter"}`: the keyboard, where no tool of the system
//!   types for the test;
//! - `{"op":"wheel","x":700,"y":500,"by":-900}`: the wheel turned at that place, down when `by` is negative.
//!
//! Everything else goes through the window like a person's hands (xdotool under Xvfb).
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::{Mutex, OnceLock, mpsc};

use gpui::{App, Entity, Focusable, Window};
use serde_json::{Value, json};

use crate::ui::{ActiveView, RooftopApp};

type Ask = (Value, mpsc::Sender<Value>);

static INBOX: OnceLock<Option<Mutex<mpsc::Receiver<Ask>>>> = OnceLock::new();

fn inbox() -> &'static Option<Mutex<mpsc::Receiver<Ask>>> {
    INBOX.get_or_init(|| {
        let at = std::env::var("ROOFTOP_TEST_DRIVE").ok().filter(|p| !p.is_empty())?;
        let (tx, rx) = mpsc::channel::<Ask>();
        if let Some(port) = at.strip_prefix("tcp:") {
            let listener = std::net::TcpListener::bind(("127.0.0.1", port.parse().ok()?)).ok()?;
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let tx = tx.clone();
                    let Ok(out) = stream.try_clone() else { continue };
                    std::thread::spawn(move || answer_on(stream, out, &tx));
                }
            });
            return Some(Mutex::new(rx));
        }
        #[cfg(not(unix))]
        return None;
        #[cfg(unix)]
        {
            let _ = std::fs::remove_file(&at);
            let listener = std::os::unix::net::UnixListener::bind(&at).ok()?;
            // Only its owner may drive the app, whatever the umask.
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&at, std::fs::Permissions::from_mode(0o600)).ok()?;
            }
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let tx = tx.clone();
                    let Ok(out) = stream.try_clone() else { continue };
                    std::thread::spawn(move || answer_on(stream, out, &tx));
                }
            });
            Some(Mutex::new(rx))
        }
    })
}

/// One test at the door: a line asked, a line answered, until it leaves.
fn answer_on(input: impl Read, mut out: impl Write, tx: &mpsc::Sender<Ask>) {
    for line in BufReader::new(input).lines().map_while(Result::ok) {
        let ask = serde_json::from_str(&line).unwrap_or(Value::Null);
        let (reply_tx, reply_rx) = mpsc::channel();
        if tx.send((ask, reply_tx)).is_err() {
            return;
        }
        let reply = reply_rx.recv().unwrap_or(json!({"error": "app gone"}));
        if writeln!(out, "{reply}").is_err() {
            return;
        }
    }
}

/// The door is open: `ROOFTOP_TEST_DRIVE` was given and its socket is listening.
pub fn active() -> bool {
    inbox().is_some()
}

/// Answers what the tests asked since the last tick (called by the pump, outside any update of the app).
pub fn serve(app: &Entity<RooftopApp>, window: &mut Window, cx: &mut App) {
    let Some(inbox) = inbox() else { return };
    if !window.is_a11y_active() {
        window.set_a11y_forced(true);
    }
    let asks: Vec<Ask> = inbox.lock().map(|rx| rx.try_iter().collect()).unwrap_or_default();
    for (ask, reply) in asks {
        // A locked or sleeping screen asks for no picture, and nothing would be there to read or click.
        if !window.is_visible() {
            window.draw(cx).clear(cx);
        }
        let answer = match ask["op"].as_str() {
            Some("state") => state(app.read(cx), window, cx),
            Some("tree") => window
                .debug_a11y_tree_json()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or(Value::Null),
            Some("click") => match ask["node"].as_str().and_then(|n| n.parse::<u64>().ok()) {
                Some(id) => {
                    window.perform_a11y_action(
                        gpui::accesskit::NodeId(id),
                        gpui::accesskit::Action::Click,
                        None,
                        cx,
                    );
                    json!({"ok": true})
                }
                None => json!({"error": "no node"}),
            },
            Some("type") => {
                for c in ask["text"].as_str().unwrap_or_default().chars() {
                    let key = gpui::Keystroke {
                        modifiers: gpui::Modifiers::default(),
                        key: c.to_lowercase().to_string(),
                        key_char: Some(c.to_string()),
                    };
                    window.dispatch_keystroke(key, cx);
                }
                json!({"ok": true})
            }
            Some("key") => match ask["key"].as_str().map(gpui::Keystroke::parse) {
                Some(Ok(key)) => json!({"ok": window.dispatch_keystroke(key, cx)}),
                _ => json!({"error": "no such key"}),
            },
            Some("wheel") => {
                let at = |k: &str| gpui::px(ask[k].as_f64().unwrap_or_default() as f32);
                window.dispatch_event(
                    gpui::PlatformInput::ScrollWheel(gpui::ScrollWheelEvent {
                        position: gpui::point(at("x"), at("y")),
                        delta: gpui::ScrollDelta::Pixels(gpui::point(gpui::px(0.), at("by"))),
                        ..Default::default()
                    }),
                    cx,
                );
                json!({"ok": true})
            }
            Some("link") => match ask["url"].as_str() {
                Some(url) => {
                    app.update(cx, |this, cx| this.handle_deep_link(url, cx));
                    json!({"ok": true})
                }
                None => json!({"error": "no url"}),
            },
            #[cfg(debug_assertions)]
            Some("clips") => {
                app.update(cx, |this, cx| {
                    this.active_modal = Some(crate::ui::ModalKind::ClipsLibrary);
                    cx.notify();
                });
                json!({"ok": true})
            }
            Some("lang") => {
                let code = ask["code"].as_str().unwrap_or("fr");
                crate::i18n::set_extra(Some(code).filter(|c| *c != "fr" && *c != "en"));
                let lang = if code == "fr" {
                    crate::i18n::Lang::Fr
                } else {
                    crate::i18n::Lang::En
                };
                app.update(cx, |this, cx| {
                    this.store.lang = lang;
                    cx.notify();
                });
                json!({"ok": true})
            }
            #[cfg(debug_assertions)]
            Some("clip") => match crate::video::made_up(ask["seconds"].as_u64().unwrap_or(40).min(90)) {
                Some(held) => {
                    app.update(cx, |this, cx| this.open_clip_cut(held, "Nora".into(), cx));
                    json!({"ok": true})
                }
                None => json!({"error": "no clip"}),
            },
            #[cfg(any(debug_assertions, test))]
            Some("set_dm_e2ee") => match (ask["with"].as_str(), ask["enabled"].as_bool()) {
                (Some(with), Some(enabled)) => {
                    app.update(cx, |this, cx| this.set_dm_e2ee(with, enabled, cx));
                    json!({"ok": true})
                }
                _ => json!({"error": "missing with or enabled"}),
            },
            _ => json!({"error": "unknown op"}),
        };
        let _ = reply.send(answer);
    }
}

fn state(app: &RooftopApp, window: &Window, cx: &App) -> Value {
    let (view, room) = match &app.active_view {
        ActiveView::Room { channel_id, .. } => ("room", Some(channel_id.clone())),
        ActiveView::Dm { with } => ("dm", Some(with.clone())),
        other => (view_name(other), None),
    };
    let lines: Vec<Value> = room
        .as_ref()
        .and_then(|r| {
            let text_ch = app
                .channels
                .iter()
                .find(|c| &c.id == r)
                .and_then(|c| c.text_id.clone())
                .unwrap_or_else(|| r.clone());
            #[cfg(not(any(debug_assertions, test)))]
            if app.is_channel_encrypted(&text_ch) {
                return None;
            }
            app.messages.get(&text_ch)
        })
        .map(|msgs| msgs.iter().map(|m| json!({"id": m.id, "name": m.name, "text": m.text})).collect())
        .unwrap_or_default();
    let editing = app
        .writing.editing
        .as_ref()
        .map(|e| json!({"id": e.id, "is_dm": e.is_dm, "target": e.target}));
    let edit_text = app
        .writing.editing
        .as_ref()
        .map(|_| app.writing.edit_input.read(cx).as_str().to_string());
    let edit_focused = app.writing.editing.is_some()
        && app.writing.edit_input.focus_handle(cx).is_focused(window);
    let chat_focused = app.writing.input.focus_handle(cx).is_focused(window);
    let chat_text = app.writing.input.read(cx).as_str().to_string();
    let edit_bounds = app
        .writing.editing
        .as_ref()
        .and_then(|_| app.writing.edit_rect.get())
        .map(|b| json!({
            "x": f32::from(b.origin.x),
            "y": f32::from(b.origin.y),
            "width": f32::from(b.size.width),
            "height": f32::from(b.size.height),
        }));
    // Gate decrypted E2EE plaintext, safety codes, and local search hits strictly to debug/test
    // builds so release binaries can never serialize decrypted E2EE content over the test socket.
    #[cfg(any(debug_assertions, test))]
    let (
        dm_notes,
        dm_e2ee_enabled,
        dm_e2ee,
        dm_kt,
        channel_e2ee,
        vault_state,
        has_recovery_key,
        search_results,
    ) = {
        let dm_notes: Vec<Value> = match &app.active_view {
            ActiveView::Dm { with } => app
                .dm_notes
                .get(with)
                .map(|notes| {
                    notes
                        .iter()
                        .map(|n| {
                            json!({
                                "id": n.id,
                                "from": n.from,
                                "name": n.name,
                                "text": n.text,
                                "e2ee": n.e2ee.is_some(),
                                "files": n.files.as_ref().map(|fs| fs.iter().map(|f| json!({
                                    "id": f.id,
                                    "name": f.name,
                                    "mime": f.mime,
                                    "encrypted": f.encrypted == Some(true),
                                })).collect::<Vec<_>>()),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default(),
            _ => Vec::new(),
        };
        let dm_e2ee_enabled = match &app.active_view {
            ActiveView::Dm { with } => app.is_dm_e2ee_enabled(with),
            _ => false,
        };
        let dm_e2ee = match &app.active_view {
            ActiveView::Dm { with } => app.dm_e2ee_session_info(with).map(|i| {
                json!({
                    "scope": i.scope,
                    "epoch": i.epoch,
                    "safety_code": i.safety_code,
                    "device_count": i.device_count,
                })
            }),
            _ => None,
        };
        let dm_kt = match &app.active_view {
            ActiveView::Dm { with } => app.dm_kt_status(with).map(|k| {
                json!({
                    "verified": k.verified,
                    "tree_size": k.tree_size,
                    "consistency_verified": k.consistency_verified,
                    "device_count": k.device_count,
                    "mismatch": k.mismatch,
                })
            }),
            _ => None,
        };
        let channel_e2ee = match &app.active_view {
            ActiveView::Room { channel_id, .. } => {
                let text_ch = app
                    .text_channel_for_room(channel_id)
                    .unwrap_or_else(|| channel_id.clone());
                app.channel_e2ee_session_info(&text_ch).map(|i| {
                    json!({
                        "scope": i.scope,
                        "epoch": i.epoch,
                        "safety_code": i.safety_code,
                        "device_count": i.device_count,
                    })
                })
            }
            _ => None,
        };
        let vault_state = app.e2ee_vault_state().map(|s| format!("{s:?}"));
        let has_recovery_key = app.e2ee_recovery_key_string().is_some();
        let search_results: Vec<Value> = app
            .msg_search_found
            .as_ref()
            .map(|f| {
                f.messages
                    .iter()
                    .map(|m| json!({"id": m.id, "channel": m.channel, "text": m.text}))
                    .collect()
            })
            .unwrap_or_default();
        (
            dm_notes,
            dm_e2ee_enabled,
            dm_e2ee,
            dm_kt,
            channel_e2ee,
            vault_state,
            has_recovery_key,
            search_results,
        )
    };
    #[cfg(not(any(debug_assertions, test)))]
    let (
        dm_notes,
        dm_e2ee_enabled,
        dm_e2ee,
        dm_kt,
        channel_e2ee,
        vault_state,
        has_recovery_key,
        search_results,
    ): (
        Vec<Value>,
        bool,
        Option<Value>,
        Option<Value>,
        Option<Value>,
        Option<String>,
        bool,
        Vec<Value>,
    ) = (Vec::new(), false, None, None, None, None, false, Vec::new());
    json!({
        "view": view,
        "room": room,
        "voice": app.active_voice_channel,
        "voice_e2ee": app.voice_e2ee,
        // The loudest of what the others said since this was last asked, on 32767: what the ears get, decrypted and decoded.
        "heard": app.audio_shared.remote_peak_pcm.swap(0, std::sync::atomic::Ordering::Relaxed),
        // Whom the call shows speaking, among the others.
        "speaking": app.live_peers.iter().filter(|p| p.speaking).map(|p| &p.id).collect::<Vec<_>>(),
        "me": app.me,
        "home_me": app.home_me,
        "space": app.active_server_url,
        "connected": format!("{:?}", app.conn_status),
        "editing": editing,
        "edit_text": edit_text,
        "edit_focused": edit_focused,
        "chat_focused": chat_focused,
        "chat_text": chat_text,
        "edit_bounds": edit_bounds,
        "mention_open": app.writing.mention_was_open,
        "channels": app.channels.iter().map(|c| json!({"id": c.id, "name": c.name, "kind": c.kind, "banner": c.banner, "encrypted": c.encrypted})).collect::<Vec<_>>(),
        "lines": lines,
        "friends": app.friends.iter().map(|f| json!({"id": f.id, "name": f.name})).collect::<Vec<_>>(),
        "dm_groups": app.dm_groups.iter().map(|g| json!({"id": g.id, "name": g.name})).collect::<Vec<_>>(),
        "dm_notes": dm_notes,
        "dm_e2ee_enabled": dm_e2ee_enabled,
        "dm_e2ee": dm_e2ee,
        "dm_kt": dm_kt,
        "channel_e2ee": channel_e2ee,
        "vault_state": vault_state,
        "has_recovery_key": has_recovery_key,
        "search_results": search_results,
        "spaces": app.spaces.iter().map(|s| json!({"slug": s.slug, "name": s.name, "kind": s.kind})).collect::<Vec<_>>(),
    })
}

fn view_name(view: &ActiveView) -> &'static str {
    match view {
        ActiveView::Door => "door",
        ActiveView::Place => "place",
        ActiveView::Room { .. } => "room",
        ActiveView::Dm { .. } => "dm",
        ActiveView::Settings => "settings",
        ActiveView::Home => "home",
        ActiveView::Discover => "discover",
        ActiveView::Loot => "loot",
    }
}
