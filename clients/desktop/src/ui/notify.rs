//! What pings: mentions, sounds, desktop notifications, toasts, the unread count, the banner of what is new.
use super::*;

#[derive(Debug, Clone)]
pub struct ActiveSoundCue {
    pub member_id: String,
    pub sender_name: String,
    pub emoji: String,
    pub label: String,
    pub expires: Instant,
}

#[derive(Clone)]
pub struct MsgToast {
    pub id: u64,
    pub is_dm: bool,
    pub target_id: String,
    pub msg_id: Option<u64>,
    pub space_url: Option<String>,
    pub sender_name: String,
    pub context_label: Option<String>,
    pub avatar_id: Option<String>,
    pub avatar_is_home: bool,
    /// Origin server captured when the toast was pushed so switching spaces mid-toast never fetches
    /// the avatar file ID from the wrong server.
    pub avatar_space_url: Option<String>,
    pub webhook_color: Option<u32>,
    pub preview: String,
    pub is_mention: bool,
    pub expires: Instant,
}

/// MSN-style friend-online card (`.toast-card`).
#[derive(Clone)]
pub struct OnlineToast {
    pub id: u64,
    pub friend_id: String,
    pub name: String,
    pub avatar_id: Option<String>,
    pub status: String,
    pub invited: bool,
    pub expires: Instant,
}

/// One-click join card when a friend starts a voice session (capped to once per evening).
#[derive(Clone)]
pub struct FriendVoiceToast {
    pub id: u64,
    pub friend_id: String,
    pub name: String,
    pub avatar_id: Option<String>,
    pub room_name: String,
    pub space_url: String,
    pub expires: Instant,
}

/// Fold accented Latin letters + lowercase so `@mention` matching mirrors Electron `shared/mentions.ts`.
pub fn fold_mention_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            continue;
        }
        for lc in ch.to_lowercase() {
            match lc {
                'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => out.push('a'),
                'ç' => out.push('c'),
                'è' | 'é' | 'ê' | 'ë' => out.push('e'),
                'ì' | 'í' | 'î' | 'ï' => out.push('i'),
                'ñ' => out.push('n'),
                'ò' | 'ó' | 'ô' | 'õ' | 'ö' => out.push('o'),
                'ù' | 'ú' | 'û' | 'ü' => out.push('u'),
                'ý' | 'ÿ' => out.push('y'),
                'œ' => out.push_str("oe"),
                'æ' => out.push_str("ae"),
                other => out.push(other),
            }
        }
    }
    out
}

pub fn mentions_word_eq(token: &str, name: &str) -> bool {
    let a = fold_mention_str(token);
    let b = fold_mention_str(name);
    !b.is_empty() && a == b
}

/// Broad room mention tokens (`@here`/`@ici`, `@everyone`/`@tous`) matching `shared/mentions.ts`.
pub fn broad_mention_kind(word: &str) -> Option<&'static str> {
    match fold_mention_str(word.trim()).as_str() {
        "here" | "ici" => Some("here"),
        "everyone" | "tous" => Some("everyone"),
        _ => None,
    }
}

/// What a line written in a room does, by the room's « Notifications » setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RoomLineAlert {
    /// The quiet dot beside the room: something new to read, no number.
    pub dot: bool,
    /// The red number, elevated toast, desktop notification and « mention » cue: the line tags me.
    pub mention: bool,
    /// The « chat » cue of an ordinary line (held to a short burst cooldown).
    pub chat_cue: bool,
    /// Floating in-app notification card when viewing another view/room/DM.
    pub toast: bool,
    /// Native OS desktop notification when unfocused (or always if `when_focused` is on).
    pub desktop: bool,
}

/// « Tous » alerts on every line (dot, sound, in-app toast & OS notification);
/// « @mentions » keeps the sidebar unread indicator on every line, speaks only when tagged/replied to
/// (plus a subtle chat cue and toast if away from text for messages inside the room the user is currently in);
/// « Muet » says nothing at all, not even a tag or unread indicator.
pub fn room_line_alert_in_room(mode: &str, mentions_me: bool, in_this_room: bool) -> RoomLineAlert {
    match mode {
        "muted" => RoomLineAlert::default(),
        "mentions" => RoomLineAlert {
            dot: true,
            mention: mentions_me,
            chat_cue: !mentions_me && in_this_room,
            toast: mentions_me || in_this_room,
            desktop: mentions_me,
        },
        _ => RoomLineAlert {
            dot: true,
            mention: mentions_me,
            chat_cue: !mentions_me,
            toast: true,
            desktop: true,
        },
    }
}

pub fn room_line_alert(mode: &str, mentions_me: bool) -> RoomLineAlert {
    room_line_alert_in_room(mode, mentions_me, false)
}

/// True only when the user is actively looking at the live bottom of this room's visible chat column.
pub fn is_actively_viewing_room_chat(
    viewing_room: bool,
    room_text_hidden: bool,
    fullscreen_stream: bool,
    window_focused: bool,
    at_bottom: bool,
) -> bool {
    viewing_room
        && !room_text_hidden
        && !fullscreen_stream
        && window_focused
        && at_bottom
}

/// True only when the user is actively looking at the live bottom of this DM thread.
pub fn is_actively_viewing_dm(viewing_dm: bool, window_focused: bool, at_bottom: bool) -> bool {
    viewing_dm && window_focused && at_bottom
}

/// Pure gate deciding whether a sound category is enabled in `SoundSettings`.
pub fn sound_category_enabled(sounds: &crate::store::SoundSettings, cat: SoundCategory) -> bool {
    match cat {
        SoundCategory::Presence => sounds.presence,
        SoundCategory::Dm => sounds.dm,
        SoundCategory::RoomChat => sounds.room_messages,
        SoundCategory::Mention => sounds.mentions,
        SoundCategory::Wizz => sounds.wizz,
        SoundCategory::Online => sounds.online,
        SoundCategory::Ui => sounds.ui,
        SoundCategory::Soundbox | SoundCategory::System => true,
    }
}

/// Pure gate deciding whether an incoming message should play a sound cue.
pub fn should_play_message_sound(
    sounds: &crate::store::SoundSettings,
    status: PresenceStatus,
    cat: SoundCategory,
    actively_reading: bool,
) -> bool {
    if !sounds.enabled || status == PresenceStatus::Busy {
        return false;
    }
    if !sound_category_enabled(sounds, cat) {
        return false;
    }
    !actively_reading || sounds.active_chat
}

/// Pure gate deciding whether an event should raise an OS desktop notification.
pub fn should_fire_desktop_notify(
    notify_desktop: bool,
    notify: &crate::store::NotifySettings,
    status: PresenceStatus,
    window_focused: bool,
    category_enabled: bool,
) -> bool {
    notify_desktop
        && category_enabled
        && status != PresenceStatus::Busy
        && (!window_focused || notify.when_focused)
}

/// What was new in a room's text when it came on screen: how many lines, and how many tag me.
#[derive(Clone, Debug)]
pub struct NewBanner {
    pub channel: String,
    pub count: u32,
    pub tagged: u32,
}

/// Whether to tell the front desk again (`deskNews` in `shared/desk.ts`): a new state, or a hand seen again more than
/// 30 s after the one it knows.
pub fn desk_news(last: Option<(&'static str, u64)>, state: &str, since: u64) -> bool {
    match last {
        None => true,
        Some((before, _)) if before != state => true,
        Some((_, before_since)) => state == "active" && since.saturating_sub(before_since) > 30_000,
    }
}

/// A room line tells me as an @mention does (`pings` in `shared/mentions.ts`): it tags my name, any of my RP/alt
/// aliases, a broad room tag (`@here`/`@ici`/`@everyone`/`@tous` when `allow_broad`), or answers one of my lines
/// with « @ prévenir » on.
pub fn line_pings_me_ex(
    text: &str,
    reply_author: Option<&str>,
    quiet: bool,
    me: Option<&str>,
    names: &[String],
    known: &[String],
    allow_broad: bool,
) -> bool {
    (!quiet && me.is_some_and(|me| !me.is_empty() && reply_author == Some(me)))
        || text_mentions_any(text, names, known, allow_broad)
}

/// Checks if `text` mentions any of `names` (canonical + RP/alt aliases) OR a broad tag (`@here`/`@everyone`)
/// without colliding with longer member names (e.g. `@hereford` does not trigger `@here`).
pub fn text_mentions_any(text: &str, names: &[String], known: &[String], allow_broad: bool) -> bool {
    if !text.contains('@') {
        return false;
    }
    if names.iter().any(|n| text_mentions_name(text, n, known)) {
        return true;
    }
    if !allow_broad {
        return false;
    }
    let broad_tokens = ["everyone", "here", "tous", "ici"];
    broad_tokens.iter().any(|tok| text_mentions_name(text, tok, known))
}

/// Accent-folded, word-boundary `@name` detector matching `shared/mentions.ts`: a longer name of the place read at
/// the same « @ » wins (« @Jean Pierre » tags Jean Pierre, not Jean).
pub fn text_mentions_name(text: &str, name: &str, known: &[String]) -> bool {
    let needle = fold_mention_str(name.trim());
    let longer: Vec<String> = known
        .iter()
        .map(|one| fold_mention_str(one.trim()))
        .filter(|one| one.len() > needle.len() && one.starts_with(&needle))
        .collect();
    if needle.is_empty() || !text.contains('@') {
        return false;
    }
    let hay = fold_mention_str(text);
    let is_word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-');
    let mut pos = 0usize;
    while let Some(rel) = hay[pos..].find('@') {
        let at_idx = pos + rel;
        let before_ok = at_idx == 0
            || hay[..at_idx]
                .chars()
                .next_back()
                .map(|c| !is_word(c))
                .unwrap_or(true);
        let after = &hay[at_idx + 1..];
        if before_ok && after.starts_with(&needle) {
            let tail = &after[needle.len()..];
            let after_ok = tail.chars().next().map(|c| !is_word(c)).unwrap_or(true);
            let someone_longer = longer.iter().any(|one| {
                after.starts_with(one.as_str()) && after[one.len()..].chars().next().map(|c| !is_word(c)).unwrap_or(true)
            });
            if after_ok && !someone_longer {
                return true;
            }
        }
        pos = at_idx + 1;
    }
    false
}

/// Toast for an invite link that points at a server outside the hub and its spaces.
pub(super) fn foreign_server_link_toast(lang: Lang) -> &'static str {
    lang.t(
        "Ce lien mène à un autre serveur Rooftop : il ne s'ouvre pas ici.",
        "This link leads to another Rooftop server: it can't open here.",
    )
}

/// Display name shown in message toasts, overlay notices, and OS notifications:
/// active RP/profile persona name first, falling back to canonical member name.
pub fn msg_display_name(msg: &crate::protocol::Message) -> &str {
    msg.persona
        .as_ref()
        .map(|p| p.name.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(msg.name.as_str())
}

pub fn format_msg_notify_body(
    notify_text: bool,
    text: &str,
    files: Option<&[FileRef]>,
    sound: Option<&PlayedSound>,
    is_mention: bool,
    w: Words,
) -> String {
    format_msg_notify_body_ex(notify_text, text, files, sound, is_mention, false, w)
}

pub fn format_msg_notify_body_ex(
    notify_text: bool,
    text: &str,
    files: Option<&[FileRef]>,
    sound: Option<&PlayedSound>,
    is_mention: bool,
    is_reply_only: bool,
    w: Words,
) -> String {
    if !notify_text {
        return if is_reply_only {
            w.t("t'a répondu", "replied to you").to_string()
        } else if is_mention {
            w.t("t'a mentionné", "mentioned you").to_string()
        } else {
            w.t("Nouveau message", "New message").to_string()
        };
    }
    if let Some(snd) = sound {
        let label = if !snd.name.trim().is_empty() {
            snd.name.trim()
        } else {
            w.t("Son", "Sound")
        };
        return format!("🔊 {label}");
    }
    let trimmed = text.trim();
    if !trimmed.is_empty() {
        let low = trimmed.to_ascii_lowercase();
        let is_gif_only = (low.starts_with("https://") || low.starts_with("http://"))
            && !low.contains(' ')
            && (low.contains("tenor.com")
                || low.contains("giphy.com")
                || low.contains("klipy.com")
                || low.ends_with(".gif"));
        if is_gif_only {
            return "GIF".to_string();
        }
        let single_line = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
        return truncate_chars(&single_line, 140);
    }
    if let Some(list) = files.filter(|f| !f.is_empty()) {
        let all_non_image = list.iter().all(|f| !f.mime.starts_with("image/"));
        return if all_non_image {
            w.t("Fichier envoyé", "Sent a file").to_string()
        } else {
            w.t("Photo envoyée", "Sent a picture").to_string()
        };
    }
    w.t("Nouveau message", "New message").to_string()
}

pub(super) const HOME_RECONNECT_QUIET_SECS: u64 = 45;
pub(super) const FRIEND_VOICE_EVENING_COOLDOWN_SECS: u64 = 6 * 3600;

pub(super) fn should_announce_friend_online(
    now: Instant,
    last_told: Option<Instant>,
    quiet_until: Option<Instant>,
    cooldown: Duration,
) -> bool {
    if quiet_until.is_some_and(|until| now < until) {
        return false;
    }
    last_told
        .map(|prev| now.duration_since(prev) >= cooldown)
        .unwrap_or(true)
}

/// Pure gate for the one-click "friend joined voice" alert (1 per 6 h evening window across all friends).
#[allow(clippy::too_many_arguments)]
pub fn should_announce_friend_voice(
    enabled: bool,
    status: PresenceStatus,
    on_door: bool,
    self_in_voice: bool,
    is_official: bool,
    dm_muted: bool,
    prev_room: Option<&str>,
    next_room: Option<&str>,
    space_url: Option<&str>,
    now: Instant,
    last_told: Option<Instant>,
    quiet_until: Option<Instant>,
) -> bool {
    if !enabled || status == PresenceStatus::Busy || on_door || self_in_voice {
        return false;
    }
    if is_official || dm_muted {
        return false;
    }
    if quiet_until.is_some_and(|until| now < until) {
        return false;
    }
    let Some(room) = next_room.map(str::trim).filter(|r| !r.is_empty()) else {
        return false;
    };
    if space_url.map(str::trim).is_none_or(str::is_empty) {
        return false;
    }
    // Only alert when entering voice from outside voice (room hops mid-session never re-alert).
    if prev_room.map(str::trim).is_some_and(|r| !r.is_empty()) {
        return false;
    }
    if crate::protocol::is_afk_room(room) {
        return false;
    }
    last_told
        .map(|prev| now.duration_since(prev) >= Duration::from_secs(FRIEND_VOICE_EVENING_COOLDOWN_SECS))
        .unwrap_or(true)
}

pub(super) fn should_sync_unread_badge(last: Option<u32>, current: u32) -> bool {
    last != Some(current)
}

pub(super) fn should_clear_unread_badge_on_quit(
    last: Option<u32>,
    ephemeral: bool,
    has_audit_scene: bool,
) -> bool {
    !ephemeral && !has_audit_scene && last.is_some_and(|n| n > 0)
}

pub(super) fn compute_unread_badge_parts(
    notify_badges: bool,
    dm_unread: u32,
    friend_asks: u32,
    room_mentions: u32,
) -> (u32, u32, u32) {
    if !notify_badges {
        return (0, 0, 0);
    }
    let messages = dm_unread.saturating_add(friend_asks);
    let total = messages.saturating_add(room_mentions);
    (messages, room_mentions, total)
}
