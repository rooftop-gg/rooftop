//! The small messages that come from the others.

use livekit::prelude::RemoteParticipant;
use rooftop_core::protocol::PlayedSound;
use std::sync::Arc;

use super::RoomListener;
use crate::livekit_client::messages::MediaEvent;

impl RoomListener {
    pub(super) fn data_received(
        &mut self,
        payload: Arc<Vec<u8>>,
        topic: Option<String>,
        participant: Option<RemoteParticipant>,
    ) {
        let (from_id, from_name) = participant
            .map(|p| {
                let id = p.identity().0;
                let n = p.name();
                let display = if n.is_empty() { id.clone() } else { n };
                (id, display)
            })
            .unwrap_or_default();
        let t = topic.unwrap_or_default();
        if t == "sound" || t == "sound_ui" {
            if let Ok(sound) = serde_json::from_slice::<PlayedSound>(&payload) {
                let _ = self.evt_tx.send(MediaEvent::SoundReceived {
                    from_id,
                    from_name,
                    sound,
                    play_audio: t == "sound",
                });
            }
        } else if t == "watch" {
            if !from_id.is_empty() {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&payload) {
                    let watching: Vec<String> = v
                        .get("watching")
                        .and_then(|arr| arr.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|item| item.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default();
                    let local_id = self.room.local_participant().identity().0;
                    if watching.iter().any(|w| w == &local_id) {
                        self.peers_watching_me.lock().insert(from_id.clone());
                        self.video_stats.capture_gate.set_active(true);
                    } else {
                        self.peers_watching_me.lock().remove(&from_id);
                    }
                    let _ = self.evt_tx.send(MediaEvent::PeerWatching {
                        peer_id: from_id,
                        watching,
                    });
                }
            }
        } else if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&payload) {
            let _ = self.evt_tx.send(MediaEvent::SignalReceived {
                from_id,
                from: from_name,
                topic: t,
                payload: v,
            });
        }
    }
}
