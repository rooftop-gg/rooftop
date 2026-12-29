use serde::{Deserialize, Serialize};

// One file per subject (they were here: what was private is pub(super)).
mod place;
mod lines;
mod client;
mod server;
pub mod space_layout;
pub use self::{
    place::*,
    lines::*,
    client::*,
    server::*,
};

pub const PROTOCOL: u32 = 2;
/// The longest words of a message, in UTF-16 units as the server counts them (`shared/protocol.ts`).
pub const MESSAGE_MAX: usize = 4000;
/// The most messages one `/delete N` takes away at once (`shared/protocol.ts` PURGE_MAX).
pub const PURGE_MAX: u32 = 100;
/// The longest name (of a room, of someone), in UTF-16 units as the server counts them (`shared/protocol.ts`).
pub const NAME_MAX: usize = 32;

/// A server's message with half an emoji left alone in some text (`\ud83d` with nothing after it) is
/// read with that half as `\ufffd`, instead of the whole message being refused: serde refuses such
/// a half, and one bad sentence must never stop the app from reading the rest (the door included).
pub fn mend_lone_halves(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains("\\u") {
        return std::borrow::Cow::Borrowed(text);
    }
    let bytes = text.as_bytes();
    let unit = |at: usize| text.get(at..at + 4).and_then(|hex| u16::from_str_radix(hex, 16).ok());
    let mut out: Option<String> = None;
    let (mut i, mut copied) = (0, 0);
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            i += 1;
            continue;
        }
        if bytes.get(i + 1) != Some(&b'u') {
            i += 2;
            continue;
        }
        let Some(first) = unit(i + 2) else {
            i += 2;
            continue;
        };
        let alone = match first {
            0xD800..=0xDBFF => {
                let paired = bytes.get(i + 6) == Some(&b'\\')
                    && bytes.get(i + 7) == Some(&b'u')
                    && unit(i + 8).is_some_and(|second| (0xDC00..=0xDFFF).contains(&second));
                if paired {
                    i += 12;
                    continue;
                }
                true
            }
            0xDC00..=0xDFFF => true,
            _ => false,
        };
        if alone {
            let mended = out.get_or_insert_with(|| String::with_capacity(text.len()));
            mended.push_str(&text[copied..i]);
            mended.push_str("\\ufffd");
            copied = i + 6;
        }
        i += 6;
    }
    match out {
        None => std::borrow::Cow::Borrowed(text),
        Some(mut mended) => {
            mended.push_str(&text[copied..]);
            std::borrow::Cow::Owned(mended)
        }
    }
}

/// `shared/protocol.ts` `cleanName`: a name as the server keeps it, inner spaces collapsed, trimmed, cut to
/// `NAME_MAX` UTF-16 units (never inside a character).
pub fn clean_name(raw: &str) -> String {
    let mut out = String::new();
    let mut units = 0;
    for ch in raw.split_whitespace().collect::<Vec<_>>().join(" ").chars() {
        units += ch.len_utf16();
        if units > NAME_MAX {
            break;
        }
        out.push(ch);
    }
    out
}

pub const fn parse_major_version(v: &str) -> u32 {
    let bytes = v.as_bytes();
    let mut i = 0;
    let mut acc: u32 = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'.' {
            break;
        }
        if b >= b'0' && b <= b'9' {
            acc = acc * 10 + (b - b'0') as u32;
        }
        i += 1;
    }
    acc
}

use std::sync::atomic::{AtomicU32, Ordering};

static RUNTIME_APP_VERSION: AtomicU32 = AtomicU32::new(0);

/// Initialize the runtime app version once from `rooftop-native`'s `CARGO_PKG_VERSION`.
/// Keeping `rooftop-core` at a fixed internal crate version prevents release bumps from
/// invalidating compiled workspace crates and untouched UI modules.
pub fn init_app_version(full: &'static str) {
    RUNTIME_APP_VERSION.store(parse_major_version(full), Ordering::Relaxed);
}

pub fn app_version() -> u32 {
    RUNTIME_APP_VERSION.load(Ordering::Relaxed)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PublicKey {
    pub kty: String,
    pub crv: String,
    pub x: String,
    pub y: String,
}

pub fn resolve_media_url(server_base: &str, media_url: &str) -> String {
    if media_url.starts_with("ws://") || media_url.starts_with("wss://") {
        return media_url.to_string();
    }
    if media_url.starts_with("http://") {
        return format!("ws://{}", &media_url["http://".len()..]);
    }
    if media_url.starts_with("https://") {
        return format!("wss://{}", &media_url["https://".len()..]);
    }
    let trimmed = server_base.trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_string()
    } else {
        format!("ws://{trimmed}")
    };
    let path = if media_url.starts_with('/') {
        media_url.to_string()
    } else {
        format!("/{media_url}")
    };
    format!("{ws_base}{path}")
}

pub fn ws_url(server_base: &str) -> String {
    let trimmed = server_base.trim().trim_end_matches('/');
    let base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_string()
    } else {
        format!("ws://{trimmed}")
    };
    if base.ends_with("/ws") {
        base
    } else {
        format!("{base}/ws")
    }
}

pub fn home_ws_url(front_base: &str) -> String {
    let trimmed = front_base.trim().trim_end_matches('/');
    let base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_string()
    } else {
        format!("wss://{trimmed}")
    };
    format!("{base}/api/home")
}

/// Extract lowercase hostname audience string from an HTTP(S) URL for `/account/token`,
/// matching Electron (`new URL(base).hostname`) and server (`rpOf(url.hostname)` / `hosted.front`).
pub fn audience_of(url_str: &str) -> String {
    url::Url::parse(url_str)
        .ok()
        .and_then(|u| u.host_str().map(str::to_lowercase))
        .unwrap_or_else(|| url_str.to_lowercase())
}

/// `shared/protocol.ts` `VOICE_ACTIVITY_EVERY_MS`: how often, at most, a client that is talking says so
/// (`voice_activity`). The server sweeps every 15 s and its shortest AFK timeout is 60 s, so a speaker is never
/// moved to the AFK room.
pub const VOICE_ACTIVITY_EVERY_MS: u64 = 20_000;

/// Whether a client that is talking says so now: at once the first time, then not before `VOICE_ACTIVITY_EVERY_MS`
/// has passed since it last did.
pub fn voice_activity_due(last_sent: Option<std::time::Instant>, now: std::time::Instant) -> bool {
    match last_sent {
        None => true,
        Some(at) => now.saturating_duration_since(at) >= std::time::Duration::from_millis(VOICE_ACTIVITY_EVERY_MS),
    }
}

/// `shared/protocol.ts` `isAfkRoom`: the AFK room is known by its name alone. A read-only (announcement) room is
/// not one: it still invites and shares its screen.
pub fn is_afk_room(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("afk")
}

/// `shared/protocol.ts` `isAfkChannel`: true when a channel is either the server's configured
/// `afkChannelId` or a legacy `"AFK"` room by name.
pub fn is_afk_channel(ch: &Channel, info: Option<&ServerInfo>) -> bool {
    if let Some(afk_id) = info.and_then(|i| i.afk_channel_id.as_deref()) {
        if !afk_id.is_empty() && ch.id == afk_id {
            return true;
        }
    }
    is_afk_room(&ch.name)
}

#[cfg(test)]
mod tests;
