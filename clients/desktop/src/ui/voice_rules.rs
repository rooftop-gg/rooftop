//! Voice decided: who is speaking, when the media is ready, when to leave, what a lost connection means, the isolation of a feedback note.
use super::*;

/// A conversation's call as the front desk says it: who is in it, or gone once nobody is.
pub fn apply_call_state(calls: &mut HashMap<String, Vec<String>>, with: String, people: Vec<String>) {
    if people.is_empty() {
        calls.remove(&with);
    } else {
        calls.insert(with, people);
    }
}

/// Keeps the server-synced call start timestamp aligned with active DM/group calls.
pub fn apply_call_started_at(
    started_map: &mut HashMap<String, u64>,
    with: &str,
    people_empty: bool,
    started_at: Option<u64>,
) {
    if people_empty {
        started_map.remove(with);
    } else if let Some(ts) = started_at.filter(|&v| v > 0) {
        started_map.insert(with.to_string(), ts);
    }
}

/// How many are in a conversation's call one could join: none when one is already in it (« qui a dit non peut
/// encore le rejoindre », DESIGN Appels).
pub fn joinable_call(calls: &HashMap<String, Vec<String>>, with: &str, in_this_call: bool) -> usize {
    if in_this_call { 0 } else { calls.get(with).map_or(0, Vec::len) }
}

/// You never appear in `live_peers` (LiveKit only flags remote speakers), so your own glow comes
/// from your mic, silenced while you are muted or deafened.
pub fn person_speaking(id: &str, is_me: bool, self_transmitting: bool, self_muted: bool, live_peers: &[LivePeer]) -> bool {
    if is_me {
        self_transmitting && !self_muted
    } else {
        live_peers.iter().any(|p| p.id == id && p.speaking)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum VoiceMediaReady {
    Ready,
    Connecting,
    NotInVoice,
}

pub(super) fn resolve_voice_media_ready(
    active_voice_channel: Option<&str>,
    livekit_connected: &mut bool,
    livekit_channel: Option<&str>,
) -> VoiceMediaReady {
    let Some(active) = active_voice_channel else {
        *livekit_connected = false;
        return VoiceMediaReady::NotInVoice;
    };
    if *livekit_connected {
        return VoiceMediaReady::Ready;
    }
    if livekit_channel == Some(active) {
        *livekit_connected = true;
        return VoiceMediaReady::Ready;
    }
    VoiceMediaReady::Connecting
}

pub(super) fn should_leave_voice_on_channels(active_voice_channel: Option<&str>, channels: &[Channel]) -> bool {
    let Some(vc) = active_voice_channel else {
        return false;
    };
    !channels.iter().any(|c| c.id == vc && c.kind == "voice")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MediaDisconnectAction {
    IgnoreStale,
    LeaveDeletedRoom,
    HoldAndReconnect,
}

pub(super) fn should_keep_live_media_call(
    livekit_connected: bool,
    livekit_channel: Option<&str>,
    livekit_url: Option<&str>,
    channel: &str,
    next_url: &str,
) -> bool {
    livekit_connected
        && livekit_channel == Some(channel)
        && livekit_url == Some(next_url)
}

pub(super) fn should_skip_media_teardown(
    livekit_connected: bool,
    livekit_channel: Option<&str>,
    disconnected_channel: &str,
) -> bool {
    livekit_connected && livekit_channel.is_some_and(|cur| cur != disconnected_channel)
}

pub(super) fn classify_media_disconnect(
    active_voice_channel: Option<&str>,
    disconnected_channel: &str,
    room_deleted: bool,
) -> MediaDisconnectAction {
    match active_voice_channel {
        Some(cur) if cur != disconnected_channel => MediaDisconnectAction::IgnoreStale,
        Some(_) if room_deleted => MediaDisconnectAction::LeaveDeletedRoom,
        _ => MediaDisconnectAction::HoldAndReconnect,
    }
}

#[cfg(test)]
pub(super) fn voice_is_elsewhere(
    active_voice_channel: Option<&str>,
    server_voice_here: Option<&str>,
    target_channel: &str,
) -> bool {
    active_voice_channel.is_some() && server_voice_here != Some(target_channel)
}

pub(super) fn resolve_view_after_leave_voice(
    active_view: ActiveView,
    channels: &[Channel],
    viewing_same_space: bool,
) -> (ActiveView, bool) {
    if !viewing_same_space {
        return (active_view, false);
    }
    let ActiveView::Room { channel_id, .. } = active_view else {
        return (active_view, false);
    };
    match channels.iter().find(|c| c.id == channel_id) {
        Some(ch) if ch.ephemeral == Some(true) => (ActiveView::Place, true),
        Some(_) => (
            ActiveView::Room {
                channel_id,
                read_only: true,
            },
            false,
        ),
        None => (ActiveView::Place, true),
    }
}

/// Picks the best surviving view inside the same server when the currently viewed channel is
/// deleted, so deleting a channel never kicks the user out of the server to Home.
/// Prefers permanent channels over ephemeral ones so the user is not bounced into a passing room.
pub(super) fn resolve_view_after_channel_deleted(
    prev_channels: &[Channel],
    next_channels: &[Channel],
    deleted_id: &str,
) -> (ActiveView, Option<String>) {
    if next_channels.is_empty() {
        return (ActiveView::Place, None);
    }
    let survives_perm = |id: &str| {
        next_channels
            .iter()
            .any(|c| c.id == id && c.ephemeral != Some(true))
    };
    let survives_any = |id: &str| next_channels.iter().any(|c| c.id == id);
    let pick_neighbor =
        |filter: &dyn Fn(&Channel) -> bool, allow_ephemeral: bool| -> Option<String> {
            let filtered: Vec<&Channel> = prev_channels.iter().filter(|c| filter(c)).collect();
            let pos = filtered.iter().position(|c| c.id == deleted_id)?;
            filtered[pos + 1..]
                .iter()
                .chain(filtered[..pos].iter().rev())
                .find(|c| {
                    if allow_ephemeral {
                        survives_any(&c.id)
                    } else {
                        survives_perm(&c.id)
                    }
                })
                .map(|c| c.id.clone())
        };
    let chosen = prev_channels
        .iter()
        .find(|c| c.id == deleted_id)
        .and_then(|deleted| {
            pick_neighbor(
                &|c| c.kind == deleted.kind && c.category_id == deleted.category_id,
                false,
            )
            .or_else(|| pick_neighbor(&|c| c.kind == deleted.kind, false))
            .or_else(|| {
                next_channels
                    .iter()
                    .find(|c| c.kind == deleted.kind && c.ephemeral != Some(true))
                    .map(|c| c.id.clone())
            })
        })
        .or_else(|| {
            next_channels
                .iter()
                .find(|c| c.kind == "text" && c.ephemeral != Some(true))
                .or_else(|| next_channels.iter().find(|c| c.ephemeral != Some(true)))
                .or_else(|| next_channels.first())
                .map(|c| c.id.clone())
        });
    match chosen {
        Some(channel_id) => (
            ActiveView::Room {
                channel_id: channel_id.clone(),
                read_only: true,
            },
            Some(channel_id),
        ),
        None => (ActiveView::Place, None),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum VoiceBadErrorAction {
    LeaveDeletedRoom,
    ReclaimSeat,
    LeaveLostReconnect,
    ShowError,
}

pub(super) fn classify_voice_bad_error(
    active_voice_channel: Option<&str>,
    channels: &[Channel],
    pending_media_request: bool,
    seat_reclaim_tried: bool,
    livekit_connected: bool,
) -> VoiceBadErrorAction {
    let Some(vc) = active_voice_channel else {
        return VoiceBadErrorAction::ShowError;
    };
    if !channels.is_empty() && !channels.iter().any(|c| c.id == vc && c.kind == "voice") {
        return VoiceBadErrorAction::LeaveDeletedRoom;
    }
    if pending_media_request {
        if !seat_reclaim_tried {
            return VoiceBadErrorAction::ReclaimSeat;
        }
        if !livekit_connected {
            return VoiceBadErrorAction::LeaveLostReconnect;
        }
    }
    VoiceBadErrorAction::ShowError
}

pub(super) fn should_leave_voice_on_server_error(code: &str, in_voice: bool, livekit_connected: bool) -> bool {
    if !in_voice {
        return false;
    }
    match code {
        "call_full" | "no_media" => true,
        "banned_room" | "no_guests" | "private_room" => !livekit_connected,
        _ => false,
    }
}

pub(super) fn should_leave_voice_on_home_error(code: &str, in_home_voice: bool, livekit_connected: bool) -> bool {
    if !in_home_voice {
        return false;
    }
    match code {
        "full" | "no_media" => true,
        "friends" => !livekit_connected,
        _ => false,
    }
}

/// Pure transition for isolating the active voice room when the user explicitly opts into
/// voice dictation inside Feedback. Returns `Some((muted, deafened))` when the room is
/// active and should be isolated, preserving the prior state once so re-entering never clobbers it.
pub(crate) fn feedback_voice_isolation_enter(
    in_voice_room: bool,
    saved_prev: &mut Option<(bool, bool)>,
    current_muted: bool,
    current_deafened: bool,
) -> Option<(bool, bool)> {
    if !in_voice_room {
        return None;
    }
    if saved_prev.is_none() {
        *saved_prev = Some((current_muted, current_deafened));
    }
    Some((true, true))
}

/// Pure transition for restoring the active voice room immediately when voice dictation
/// stops, submits, or closes. Returns `Some((effective_muted, deafened))` if isolated, else `None`.
pub(crate) fn feedback_voice_isolation_restore(
    saved_prev: &mut Option<(bool, bool)>,
    may_talk_in_room: bool,
) -> Option<(bool, bool)> {
    let (was_muted, was_deafened) = saved_prev.take()?;
    let eff_muted = was_muted || was_deafened || !may_talk_in_room;
    Some((eff_muted, was_deafened))
}
