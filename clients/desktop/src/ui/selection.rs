//! A message picked: edited, acted on, or selected with the mouse, and the words that go with it.
use super::*;

/// A message of a room's text (`target`: the text channel) or of a conversation (`target`: the friend).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EditingMsg {
    pub is_dm: bool,
    pub target: String,
    pub id: u64,
}

/// How long a deleted message can still be brought back.
pub const UNDO_DELETE: Duration = Duration::from_secs(5);

/// A message deleted here whose deletion is not sent yet (`target`: as in `EditingMsg`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unsaying {
    pub is_dm: bool,
    pub target: String,
    pub id: u64,
    pub until: Instant,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MsgAction {
    Edit,
    Delete,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MsgSelectionScope {
    MainChat,
    DmDock(u64),
}

#[derive(Clone, Debug)]
pub struct MsgSelection {
    pub scope: MsgSelectionScope,
    pub anchor_msg_id: u64,
    pub anchor_offset: usize,
    pub anchor_text: SharedString,
    pub focus_msg_id: u64,
    pub focus_offset: usize,
    pub focus_text: SharedString,
    pub dragging: bool,
    pub down_pos: Point<Pixels>,
    pub down_link: Option<String>,
}

pub(super) fn safe_selection_slice(s: &str, raw_start: usize, raw_end: usize) -> &str {
    let len = s.len();
    let mut a = raw_start.min(len);
    let mut b = raw_end.min(len);
    while a > 0 && !s.is_char_boundary(a) {
        a -= 1;
    }
    while b < len && !s.is_char_boundary(b) {
        b += 1;
    }
    if a >= b { "" } else { &s[a..b] }
}

/// Pure helper computing the selected byte range within `msg_id` (of byte length `text_len`)
/// given a possibly cross-message `MsgSelection` and a display-order lookup `order_of`.
pub fn selection_range_for_message(
    sel: &MsgSelection,
    msg_id: u64,
    text_len: usize,
    order_of: impl Fn(u64) -> Option<usize>,
) -> Option<std::ops::Range<usize>> {
    if sel.anchor_msg_id == sel.focus_msg_id {
        if msg_id != sel.anchor_msg_id {
            return None;
        }
        let lo = sel.anchor_offset.min(sel.focus_offset).min(text_len);
        let hi = sel.anchor_offset.max(sel.focus_offset).min(text_len);
        return (lo < hi).then_some(lo..hi);
    }

    let anchor_ord = order_of(sel.anchor_msg_id)?;
    let focus_ord = order_of(sel.focus_msg_id)?;
    let msg_ord = order_of(msg_id)?;

    let (start_id, start_off, start_ord, end_id, end_off, end_ord) = if anchor_ord <= focus_ord {
        (
            sel.anchor_msg_id,
            sel.anchor_offset,
            anchor_ord,
            sel.focus_msg_id,
            sel.focus_offset,
            focus_ord,
        )
    } else {
        (
            sel.focus_msg_id,
            sel.focus_offset,
            focus_ord,
            sel.anchor_msg_id,
            sel.anchor_offset,
            anchor_ord,
        )
    };

    if msg_ord < start_ord || msg_ord > end_ord {
        return None;
    }
    if msg_id == start_id {
        let a = start_off.min(text_len);
        (a < text_len).then_some(a..text_len)
    } else if msg_id == end_id {
        let b = end_off.min(text_len);
        (b > 0).then_some(0..b)
    } else {
        (text_len > 0).then_some(0..text_len)
    }
}

/// Pure helper extracting the combined selected text across one or more messages in display order.
pub fn extract_selected_text(sel: &MsgSelection, ordered_msgs: &[(u64, String)]) -> Option<String> {
    extract_selected_lines(sel, ordered_msgs, |_| String::new())
}

pub(super) fn extract_selected_lines(
    sel: &MsgSelection,
    ordered_msgs: &[(u64, String)],
    header: impl Fn(usize) -> String,
) -> Option<String> {
    if sel.anchor_msg_id == sel.focus_msg_id {
        let s = sel.anchor_text.as_ref();
        let lo = sel.anchor_offset.min(sel.focus_offset);
        let hi = sel.anchor_offset.max(sel.focus_offset);
        let slice = safe_selection_slice(s, lo, hi);
        return (!slice.is_empty()).then(|| slice.to_string());
    }

    let anchor_idx = ordered_msgs.iter().position(|(id, _)| *id == sel.anchor_msg_id)?;
    let focus_idx = ordered_msgs.iter().position(|(id, _)| *id == sel.focus_msg_id)?;

    let (start_idx, start_off, start_override, end_idx, end_off, end_override) =
        if anchor_idx <= focus_idx {
            (
                anchor_idx,
                sel.anchor_offset,
                sel.anchor_text.as_ref(),
                focus_idx,
                sel.focus_offset,
                sel.focus_text.as_ref(),
            )
        } else {
            (
                focus_idx,
                sel.focus_offset,
                sel.focus_text.as_ref(),
                anchor_idx,
                sel.anchor_offset,
                sel.anchor_text.as_ref(),
            )
        };

    let mut parts: Vec<String> = Vec::with_capacity(end_idx - start_idx + 1);
    for (i, (_, msg_text)) in ordered_msgs.iter().enumerate().take(end_idx + 1).skip(start_idx) {
        let piece = if i == start_idx {
            let s = if !start_override.is_empty() {
                start_override
            } else {
                msg_text.as_str()
            };
            safe_selection_slice(s, start_off, s.len())
        } else if i == end_idx {
            let s = if !end_override.is_empty() {
                end_override
            } else {
                msg_text.as_str()
            };
            safe_selection_slice(s, 0, end_off)
        } else {
            msg_text.as_str()
        };
        if !piece.is_empty() {
            parts.push(header(i) + piece);
        }
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

/// Why the server refused an edit or a deletion (`shared/protocol.ts`, `shared/home.ts`), in words.
pub(super) fn msg_action_refusal_text(action: MsgAction, code: &str, w: Words) -> Option<&'static str> {
    Some(match (action, code) {
        (MsgAction::Edit, "forbidden") => w.t(
            "Tu ne peux modifier que tes propres messages.",
            "You can only edit your own messages.",
        ),
        (MsgAction::Delete, "forbidden") => w.t(
            "Tu n'as pas le droit de supprimer ce message.",
            "You are not allowed to delete this message.",
        ),
        (MsgAction::Edit, "bad") => w.t(
            "Modification refusée : ce message n'existe plus ou le texte n'est pas accepté.",
            "Edit refused: this message is gone or the text is not accepted.",
        ),
        (MsgAction::Delete, "bad") => w.t("Ce message n'existe plus.", "This message no longer exists."),
        (_, "closed" | "banned_room") => w.t(
            "Tu n'as plus accès à ce salon.",
            "You no longer have access to this room.",
        ),
        (MsgAction::Edit, "readonly") => w.t(
            "Salon d'annonces : tu ne peux pas y modifier de message.",
            "Announcement room: you cannot edit messages here.",
        ),
        (_, "friends") => w.t(
            "Tu ne fais plus partie de cette conversation.",
            "You are no longer part of this conversation.",
        ),
        _ => return None,
    })
}
