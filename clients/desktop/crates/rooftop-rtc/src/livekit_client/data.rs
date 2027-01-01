//! The small messages sent to the room: a sound played, a signal, who watches whom.

use livekit::DataPacket;
use rooftop_core::protocol::PlayedSound;

use super::MediaTask;

impl MediaTask {
    pub(super) fn send_sound(&self, sound: PlayedSound, ui_only: bool) {
        // Soundboard clips are ephemeral: never attempt to publish before voice E2EE keys are installed
        // (avoids `DataPacketCryptor::Encrypt() no keys` errors) and never replay stale clips later.
        if self.e2ee_blocks_plaintext_publish() {
            return;
        }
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

    pub(super) fn send_signal(&mut self, topic: String, payload: serde_json::Value) {
        if self.e2ee_blocks_plaintext_publish() {
            if let Some(call) = self.active.as_mut() {
                upsert_deferred_signal(&mut call.pending_signals, topic, payload);
            }
            return;
        }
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

    pub(super) fn broadcast_watching(&mut self, watching: Vec<String>) {
        if self.e2ee_blocks_plaintext_publish() {
            if let Some(call) = self.active.as_mut() {
                call.pending_watching = Some(watching);
            }
            return;
        }
        if let Some(call) = self.active.as_mut() {
            call.pending_watching = None;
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

const MAX_DEFERRED_SIGNALS: usize = 8;

/// Keeps only the newest deferred signal per topic (bounded) so pre-E2EE signals never pile up or fail with `no keys`.
pub(super) fn upsert_deferred_signal(
    queue: &mut Vec<(String, serde_json::Value)>,
    topic: String,
    payload: serde_json::Value,
) {
    if let Some(existing) = queue.iter_mut().find(|(t, _)| *t == topic) {
        existing.1 = payload;
        return;
    }
    if queue.len() >= MAX_DEFERRED_SIGNALS {
        queue.remove(0);
    }
    queue.push((topic, payload));
}

#[cfg(test)]
mod tests {
    use super::{MAX_DEFERRED_SIGNALS, upsert_deferred_signal};

    #[test]
    fn deferred_signals_deduplicate_by_topic_and_stay_bounded() {
        let mut q = Vec::new();
        upsert_deferred_signal(&mut q, "rec".into(), serde_json::json!({"on": true}));
        upsert_deferred_signal(&mut q, "rec".into(), serde_json::json!({"on": false}));
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].1, serde_json::json!({"on": false}));

        for i in 0..(MAX_DEFERRED_SIGNALS + 4) {
            upsert_deferred_signal(&mut q, format!("t{i}"), serde_json::json!(i));
        }
        assert_eq!(q.len(), MAX_DEFERRED_SIGNALS);
        assert_eq!(q.last().unwrap().0, format!("t{}", MAX_DEFERRED_SIGNALS + 3));
    }
}
