//! Wire protocol & state types for SOTA 2027 post-quantum Voice/Video/Screen E2EE
//! (`mls-xwing-sframe-v1`), mirroring `shared/mls.ts` 1:1.

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

pub const VOICE_MLS_SUITE: &str = "mls-xwing-sframe-v1";
pub const VOICE_SFRAME_KEY_RING_SIZE: i32 = 16;
pub const VOICE_SFRAME_RATCHET_SALT: &str = "LKFrameEncryptionKey";

/// Domain-separated MLS group ID matching `shared/mls.ts::voiceMlsScope`.
pub fn voice_mls_scope(server_origin: &str, room_name: &str) -> String {
    let trimmed = server_origin.trim();
    let normalized = if trimmed.contains("://") {
        url::Url::parse(trimmed)
            .ok()
            .filter(|u| u.host_str().is_some())
            .map(|u| {
                let host = u.host_str().unwrap_or("").to_ascii_lowercase();
                match u.port() {
                    Some(p) => format!("{}://{host}:{p}", u.scheme().to_ascii_lowercase()),
                    None => format!("{}://{host}", u.scheme().to_ascii_lowercase()),
                }
            })
            .unwrap_or_else(|| trimmed.to_ascii_lowercase().trim_end_matches('/').to_string())
    } else {
        trimmed.to_ascii_lowercase().trim_end_matches('/').to_string()
    };
    format!("rooftop-voice-v1:{}:{normalized}:{}", normalized.len(), room_name.trim())
}

/// Extract `video.room` from a LiveKit JWT payload without verifying it (room-identity matching only),
/// mirroring `shared/protocol.ts::tokenRoom`.
pub fn token_room(jwt: &str) -> Option<String> {
    let body = jwt.split('.').nth(1)?;
    let raw = URL_SAFE_NO_PAD.decode(body.trim_end_matches('=')).ok()?;
    let val: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    let room = val.get("video")?.get("room")?.as_str()?.trim();
    if room.is_empty() {
        None
    } else {
        Some(room.to_string())
    }
}

pub use rooftop_crypto::voice_wire::{
    MlsClientOp, MlsPendingPeer, MlsServerMsg, MlsServerOp, VoiceE2eeState, VoiceE2eeStatus, VoiceE2eeWarning,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_matches_typescript_normalization() {
        assert_eq!(
            voice_mls_scope("https://HUB.rooftop.gg/", "hub.lounge"),
            "rooftop-voice-v1:22:https://hub.rooftop.gg:hub.lounge"
        );
        assert_eq!(
            voice_mls_scope("http://127.0.0.1:4300/ws", "ch-1"),
            "rooftop-voice-v1:21:http://127.0.0.1:4300:ch-1"
        );
        assert_eq!(
            voice_mls_scope("tauri://localhost", "hub.lounge"),
            "rooftop-voice-v1:17:tauri://localhost:hub.lounge"
        );
        assert_eq!(
            voice_mls_scope("localhost:3000/", "hub.lounge"),
            "rooftop-voice-v1:14:localhost:3000:hub.lounge"
        );
        assert_ne!(
            voice_mls_scope("https://h:8080", "r"),
            voice_mls_scope("https://h", "8080:r")
        );
    }

    #[test]
    fn wire_json_matches_shared_mls_ts() {
        let join = MlsClientOp::Join {
            suite: VOICE_MLS_SUITE.into(),
            key_package: "AAAA".into(),
            ask: Some(7),
        };
        let v = serde_json::to_value(&join).unwrap();
        assert_eq!(v["op"], "join");
        assert_eq!(v["keyPackage"], "AAAA");
        assert_eq!(v["ask"], 7);

        let state: MlsServerOp = serde_json::from_str(
            r#"{"op":"state","suite":"mls-xwing-sframe-v1","epoch":2,"committer":"a","inGroup":["a","b"],"pending":[{"id":"c","keyPackage":"KP"}],"pendingRemoves":["d"],"legacyPeers":[]}"#,
        )
        .unwrap();
        assert!(matches!(state, MlsServerOp::State { epoch: 2, .. }));
    }
}
