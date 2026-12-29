//! Telling the others a recording runs, and who records.
use super::*;

/// LiveKit data topic of the "X is recording" notice, shared with the browser (`src/runtime/recorder.ts`).
pub const REC_TOPIC: &str = "rec";

/// While recording, "rec on" is sent again this often (and to every newcomer).
pub const REC_ANNOUNCE_EVERY: Duration = Duration::from_secs(60);

/// Safety net only: a recorder not heard from for this long is dropped (two missed announces).
pub const REC_PEER_TTL: Duration = Duration::from_secs(150);

/// `{ "on": bool, "name": "..." }`, the same message as the browser.
pub fn rec_signal_payload(on: bool, name: &str) -> serde_json::Value {
    serde_json::json!({ "on": on, "name": name })
}

/// Reads a "rec" notice: `Some((on, name))`, `None` when it is not one.
pub fn parse_rec_signal(payload: &serde_json::Value) -> Option<(bool, Option<String>)> {
    let on = payload.get("on")?.as_bool()?;
    let name = payload
        .get("name")
        .and_then(|n| n.as_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(String::from);
    Some((on, name))
}

/// Who else in the call is recording, keyed by LiveKit identity.
#[derive(Default)]
pub struct PeerRecorders {
    pub(super) by_id: HashMap<String, (String, Instant)>,
}

impl PeerRecorders {
    /// Applies a "rec" notice. Returns true when this peer just started (first "on").
    pub fn on_signal(&mut self, id: &str, name: &str, on: bool, now: Instant) -> bool {
        if !on {
            self.by_id.remove(id);
            return false;
        }
        self.by_id
            .insert(id.to_string(), (name.to_string(), now + REC_PEER_TTL))
            .is_none()
    }

    /// Drops recorders no longer in the call.
    pub fn retain_present(&mut self, present: impl Fn(&str) -> bool) {
        self.by_id.retain(|id, _| present(id));
    }

    /// Drops recorders not heard from in `REC_PEER_TTL`. Returns true if any was dropped.
    pub fn expire(&mut self, now: Instant) -> bool {
        let before = self.by_id.len();
        self.by_id.retain(|_, (_, exp)| *exp > now);
        self.by_id.len() != before
    }

    pub fn clear(&mut self) {
        self.by_id.clear();
    }

    /// Display names, sorted so the pill does not reshuffle.
    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.by_id.values().map(|(n, _)| n.clone()).collect();
        names.sort();
        names
    }
}
