//! The small messages sent to the room: a sound played, a signal, who watches whom.

use livekit::DataPacket;
use rooftop_core::protocol::PlayedSound;

use super::MediaTask;

impl MediaTask {
    pub(super) fn send_sound(&self, sound: PlayedSound, ui_only: bool) {
        if let Some(call) = self.active.as_ref() {
            if let Ok(payload) = serde_json::to_vec(&sound.to_wire_json()) {
                let room = call.room.clone();
                let topic = if ui_only { "sound_ui" } else { "sound" };
                tokio::spawn(async move {
                    if let Err(err) = room
                        .local_participant()
                        .publish_data(DataPacket {
                            payload,
                            topic: Some(topic.to_string()),
                            reliable: true,
                            destination_identities: Vec::new(),
                        })
                        .await
                    {
                        rooftop_core::diag::log(format!(
                            "livekit publish_data({topic}) failed: {err}"
                        ));
                    }
                });
            }
        }
    }

    pub(super) fn send_signal(&self, topic: String, payload: serde_json::Value) {
        if let Some(call) = self.active.as_ref() {
            if let Ok(bytes) = serde_json::to_vec(&payload) {
                let room = call.room.clone();
                tokio::spawn(async move {
                    if let Err(err) = room
                        .local_participant()
                        .publish_data(DataPacket {
                            payload: bytes,
                            topic: Some(topic.clone()),
                            reliable: true,
                            destination_identities: Vec::new(),
                        })
                        .await
                    {
                        eprintln!("[rooftop-native] publish_data({topic}) failed: {err}");
                    }
                });
            }
        }
    }

    pub(super) fn broadcast_watching(&self, watching: Vec<String>) {
        if let Some(call) = self.active.as_ref() {
            if let Ok(payload) = serde_json::to_vec(&serde_json::json!({ "watching": watching })) {
                let room = call.room.clone();
                tokio::spawn(async move {
                    if let Err(err) = room
                        .local_participant()
                        .publish_data(DataPacket {
                            payload,
                            topic: Some("watch".to_string()),
                            reliable: true,
                            destination_identities: Vec::new(),
                        })
                        .await
                    {
                        rooftop_core::diag::log(format!(
                            "livekit publish_data(watch) failed: {err}"
                        ));
                    }
                });
            }
        }
    }
}
