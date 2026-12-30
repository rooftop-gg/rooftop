//! Preferences: presence, noise, input, sharing, camera, closing, the overlay, sounds, notifications, listening, the soundbox, drafts.
use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PresenceStatus {
    #[default]
    Online,
    Away,
    Busy,
    Invisible,
}

impl PresenceStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            PresenceStatus::Online => "online",
            PresenceStatus::Away => "away",
            PresenceStatus::Busy => "busy",
            PresenceStatus::Invisible => "invisible",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "away" => PresenceStatus::Away,
            "busy" => PresenceStatus::Busy,
            "invisible" => PresenceStatus::Invisible,
            _ => PresenceStatus::Online,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum NoiseMode {
    #[default]
    Ai,
    Browser,
    Off,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum InputMode {
    #[default]
    Voice,
    Ptt,
}

/// What viewers hear with a screen share, chosen in the share window and kept for next time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ShareSound {
    /// Only the shared window's app (falls back to the whole computer where the OS cannot tell).
    #[default]
    Window,
    /// Everything the computer plays, except Rooftop's own voices.
    System,
    /// Picture only.
    Off,
}

/// The last thing shared, offered again as « Repartager » in the share window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct LastShare {
    pub name: String,
    pub is_window: bool,
    /// Window or screen id; window ids change between runs, so `app_name` and `name` back it up.
    pub id: Option<u32>,
    pub app_name: String,
    /// Chosen in the Wayland system picker; reshared with `portal_restore_token`.
    pub portal: bool,
    /// Linux: the app whose sound went with it, heard again first when it is reshared.
    pub sound_app: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CamQuality {
    Q360,
    #[default]
    Q720,
    Q1080,
}

/// What the window's cross does. It asked until 3064: a store that says « ask » quits, as a cross does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CloseAction {
    /// Minimize to the taskbar.
    Minimize,
    #[default]
    #[serde(alias = "ask")]
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum OverlayCorner {
    #[default]
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OverlayMode {
    #[default]
    All,
    Speaking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OverlaySize {
    Compact,
    #[default]
    Normal,
    Large,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverlaySettings {
    pub enabled: bool,
    pub corner: OverlayCorner,
    pub mode: OverlayMode,
    pub size: OverlaySize,
    pub opacity: f32,
    pub offset_x: i32,
    pub offset_y: i32,
    #[serde(default)]
    pub display_idx: usize,
    pub onboarded: bool,
}

impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            enabled: false,
            corner: OverlayCorner::TopLeft,
            mode: OverlayMode::All,
            size: OverlaySize::Normal,
            opacity: 0.55,
            offset_x: 16,
            offset_y: 16,
            display_idx: 0,
            onboarded: false,
        }
    }
}

pub(super) fn default_soundbox_volume() -> f32 {
    0.75
}

pub(super) fn default_radio_volume() -> f32 {
    0.35
}

pub(super) fn default_video_volume() -> f32 {
    1.0
}

pub const PTT_RELEASE_MS_DEFAULT: u32 = 200;

pub const PTT_RELEASE_MS_MAX: u32 = 2000;

pub(super) fn default_ptt_release_ms() -> u32 {
    PTT_RELEASE_MS_DEFAULT
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoundPack {
    Classic,
    Rooftop,
    #[default]
    Neutral,
    Msn,
}

pub(super) fn deserialize_sound_pack<'de, D: serde::Deserializer<'de>>(d: D) -> Result<SoundPack, D::Error> {
    let raw: Option<String> = Option::deserialize(d).unwrap_or(None);
    Ok(match raw.as_deref() {
        Some("classic") => SoundPack::Classic,
        Some("rooftop") => SoundPack::Rooftop,
        Some("msn") => SoundPack::Msn,
        _ => SoundPack::Neutral,
    })
}

impl SoundPack {
    pub fn to_u8(self) -> u8 {
        match self {
            Self::Classic => 0,
            Self::Rooftop => 1,
            Self::Neutral => 2,
            Self::Msn => 3,
        }
    }

    pub fn from_u8(raw: u8) -> Self {
        match raw {
            0 => Self::Classic,
            1 => Self::Rooftop,
            3 => Self::Msn,
            _ => Self::Neutral,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SoundSettings {
    pub enabled: bool,
    #[serde(default, deserialize_with = "deserialize_sound_pack")]
    pub pack: SoundPack,
    pub volume: f32,
    #[serde(default = "default_soundbox_volume")]
    pub soundbox_volume: f32,
    #[serde(default = "default_radio_volume")]
    pub radio_volume: f32,
    #[serde(default = "default_video_volume")]
    pub video_volume: f32,
    pub presence: bool,
    pub chat: bool,
    #[serde(default = "default_true")]
    pub dm: bool,
    #[serde(default = "default_true")]
    pub room_messages: bool,
    #[serde(default = "default_true")]
    pub mentions: bool,
    #[serde(default = "default_true")]
    pub wizz: bool,
    /// Play a sound even while the window and active chat thread are focused (great for voice/dual-monitor).
    #[serde(default = "default_true")]
    pub active_chat: bool,
    pub online: bool,
    pub ui: bool,
    pub voice_announce: bool,
    #[serde(default)]
    pub granular_migrated: bool,
    #[serde(default)]
    pub rooftop_pack_migrated: bool,
}

impl Default for SoundSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            pack: SoundPack::Neutral,
            volume: 0.75,
            soundbox_volume: 0.75,
            radio_volume: 0.35,
            video_volume: 1.0,
            presence: true,
            chat: true,
            dm: true,
            room_messages: true,
            mentions: true,
            wizz: true,
            active_chat: true,
            online: true,
            ui: true,
            voice_announce: false,
            granular_migrated: true,
            rooftop_pack_migrated: true,
        }
    }
}

impl SoundSettings {
    /// One-time migration from legacy coarse `chat` toggle to granular DM / room / mention / wizz flags.
    pub fn migrate_granular(&mut self) -> bool {
        if self.granular_migrated {
            return false;
        }
        if !self.chat {
            self.dm = false;
            self.room_messages = false;
            self.mentions = false;
            self.wizz = false;
        }
        self.granular_migrated = true;
        true
    }

    /// One-time migration moving legacy users to the neutral default while respecting any later Classic choice.
    pub fn migrate_default_rooftop_pack(&mut self) -> bool {
        if self.rooftop_pack_migrated {
            return false;
        }
        self.pack = SoundPack::Neutral;
        self.rooftop_pack_migrated = true;
        true
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(from = "NotifySettingsWire")]
pub struct NotifySettings {
    /// Also raise OS system notifications while Rooftop is focused (useful on multi-monitor / gaming).
    pub when_focused: bool,
    /// Floating in-app notification cards when viewing another view/room/DM.
    pub in_app_toasts: bool,
    /// System notifications & toasts for direct messages.
    pub dm: bool,
    /// System notifications & toasts for ordinary room messages (when the room is set to « Tous »).
    pub room_messages: bool,
    /// System notifications & toasts for @mentions and replies.
    pub mentions: bool,
    /// System notifications for incoming calls and wizz nudges.
    pub calls: bool,
    /// System notifications & toasts when a friend joins voice (at most once per evening, on by default).
    pub friend_voice: bool,
    /// System notifications & toasts for friends coming online (off by default to avoid spam).
    pub friends: bool,
    /// System notifications for incoming and accepted friend requests.
    pub friend_requests: bool,
    /// Tell the OS notification daemon to suppress its own chime when Rooftop already plays a sound cue.
    pub suppress_os_sound: bool,
}

#[derive(Deserialize)]
pub(super) struct NotifySettingsWire {
    #[serde(default)]
    pub(super) when_focused: bool,
    #[serde(default = "default_true")]
    pub(super) in_app_toasts: bool,
    #[serde(default = "default_true")]
    pub(super) dm: bool,
    #[serde(default = "default_true")]
    pub(super) room_messages: bool,
    #[serde(default = "default_true")]
    pub(super) mentions: bool,
    #[serde(default = "default_true")]
    pub(super) calls: bool,
    #[serde(default = "default_true")]
    pub(super) friend_voice: bool,
    #[serde(default)]
    pub(super) friends: Option<bool>,
    #[serde(default)]
    pub(super) friend_requests: Option<bool>,
    #[serde(default = "default_true")]
    pub(super) suppress_os_sound: bool,
}

impl From<NotifySettingsWire> for NotifySettings {
    fn from(w: NotifySettingsWire) -> Self {
        // Legacy configs had a single `friends` toggle covering presence + requests.
        // Preserve an explicit `friends: false` opt-out for `friend_requests` when upgrading.
        let friend_requests = w.friend_requests.unwrap_or_else(|| w.friends.unwrap_or(true));
        Self {
            when_focused: w.when_focused,
            in_app_toasts: w.in_app_toasts,
            dm: w.dm,
            room_messages: w.room_messages,
            mentions: w.mentions,
            calls: w.calls,
            friend_voice: w.friend_voice,
            friends: w.friends.unwrap_or(false),
            friend_requests,
            suppress_os_sound: w.suppress_os_sound,
        }
    }
}

impl Default for NotifySettings {
    fn default() -> Self {
        Self {
            when_focused: false,
            in_app_toasts: true,
            dm: true,
            room_messages: true,
            mentions: true,
            calls: true,
            friend_voice: true,
            friends: false,
            friend_requests: true,
            suppress_os_sound: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenPrefs {
    pub volume: f32,
    pub muted: bool,
    pub screen_volume: f32,
    pub screen_muted: bool,
}

impl Default for ListenPrefs {
    fn default() -> Self {
        Self {
            volume: 1.0,
            muted: false,
            screen_volume: 1.0,
            screen_muted: false,
        }
    }
}

/// Maximum number of starred Soundbox favorites persisted per user.
pub const SOUNDBOX_FAVS_MAX: usize = 24;

/// Anti-spam cooldown between automatic voice entrance sounds across room hops (ms).
pub const ENTRANCE_SOUND_COOLDOWN_MS: u64 = 10_000;

/// Whether `id` matches one of Rooftop's built-in Soundbox starter IDs (1:1 `shared/soundbox.ts`).
pub fn is_known_starter_sound(id: &str) -> bool {
    matches!(
        id,
        "airhorn"
            | "rimshot"
            | "applause"
            | "laugh"
            | "trombone"
            | "boo"
            | "crickets"
            | "levelup"
    )
}

/// Normalize a Soundbox sound key (`"box:<starter>"`, bare `"<starter>"`, or `"file:<hex32>"`).
pub fn normalize_sound_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(id) = trimmed.strip_prefix("box:") {
        return is_known_starter_sound(id).then(|| format!("box:{id}"));
    }
    if let Some(file) = trimmed.strip_prefix("file:") {
        if file.len() == 32 && file.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(format!("file:{}", file.to_ascii_lowercase()));
        }
        return None;
    }
    is_known_starter_sound(trimmed).then(|| format!("box:{trimmed}"))
}

/// Deduplicate, validate, and cap a list of Soundbox favorite keys.
pub fn normalize_soundbox_favorites(raw: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len().min(SOUNDBOX_FAVS_MAX));
    for item in raw {
        let Some(norm) = normalize_sound_key(item) else {
            continue;
        };
        if out.contains(&norm) {
            continue;
        }
        out.push(norm);
        if out.len() >= SOUNDBOX_FAVS_MAX {
            break;
        }
    }
    out
}

/// True when the anti-spam cooldown since the previous entrance sound has elapsed.
pub fn entrance_sound_cooldown_ready(
    last_played_at: Option<std::time::Instant>,
    now: std::time::Instant,
    cooldown_ms: u64,
) -> bool {
    last_played_at.is_none_or(|prev| {
        now.saturating_duration_since(prev) >= std::time::Duration::from_millis(cooldown_ms)
    })
}

/// Maximum number of non-empty per-channel drafts persisted on disk.
pub const MAX_PERSISTED_DRAFTS: usize = 50;

/// Maximum character length of a single persisted draft.
pub const MAX_DRAFT_CHARS: usize = 8000;

/// Filter out empty drafts, truncate each to `MAX_DRAFT_CHARS`, and cap total entries to `MAX_PERSISTED_DRAFTS`.
pub fn cap_drafts(drafts: &HashMap<String, String>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (k, v) in drafts {
        if out.len() >= MAX_PERSISTED_DRAFTS {
            break;
        }
        if k.trim().is_empty() || v.trim().is_empty() {
            continue;
        }
        out.insert(k.clone(), v.chars().take(MAX_DRAFT_CHARS).collect());
    }
    out
}
