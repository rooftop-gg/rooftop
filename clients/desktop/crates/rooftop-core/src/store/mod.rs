use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf};

use crate::{ambiance::AmbianceSettings, i18n::Lang, profiles::ChatStyleView, theme::{BannerAmbiance, ThemeChoice}};

// One file per subject (they were here: what was private is pub(super)).
mod prefs;
mod resume;
mod saved_clips;
mod space_folders;
pub use self::{
    prefs::*,
    resume::*,
    saved_clips::*,
    space_folders::*,
};

pub const FONT_SIZE_DEFAULT: u8 = 14;
pub const FONT_SIZE_OPTIONS: &[u8] = &[12, 14, 16, 18, 20];

fn default_font_size() -> u8 {
    FONT_SIZE_DEFAULT
}

fn default_true() -> bool {
    true
}

/// Maximum persisted personal message bookmarks.
pub const BOOKMARKS_MAX: usize = 100;
/// Maximum persisted non-E2EE clicked message translations kept across room switches & restarts.
pub const TRANSLATED_CACHE_PERSIST_MAX: usize = 500;
/// Maximum number of saved user custom radios (YouTube playlists/videos or HTTPS radio streams).
pub const CUSTOM_RADIOS_MAX: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedCustomRadio {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default = "default_true")]
    pub all_servers: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PersistedTranslation {
    pub key: String,
    pub source_text: String,
    pub target: String,
    pub text: String,
    #[serde(default)]
    pub same_language: bool,
    #[serde(default)]
    pub show_original: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BookmarkItem {
    #[serde(default)]
    pub space_base: String,
    pub channel_id: String,
    #[serde(default)]
    pub channel_name: String,
    pub msg_id: u64,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at: u64,
    #[serde(default)]
    pub is_dm: bool,
}

impl BookmarkItem {
    fn key(&self) -> (String, String, u64) {
        (
            self.space_base.trim().to_ascii_lowercase(),
            self.channel_id.trim().to_string(),
            self.msg_id,
        )
    }

    fn normalized(mut self) -> Self {
        self.space_base = self.space_base.trim().to_string();
        self.channel_id = self.channel_id.trim().to_string();
        let clean = |s: &str, max: usize| -> String {
            let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
            if collapsed.chars().count() <= max {
                collapsed
            } else {
                let mut out: String = collapsed.chars().take(max.saturating_sub(1)).collect();
                out.push('…');
                out
            }
        };
        self.channel_name = clean(&self.channel_name, 80);
        if self.channel_name.is_empty() {
            self.channel_name = self.channel_id.clone();
        }
        self.author = clean(&self.author, 64);
        if self.author.is_empty() {
            self.author = "?".into();
        }
        self.text = clean(&self.text, 240);
        self
    }
}

/// Where the window was: `win_width` and `win_height` are its normal size, under a maximized one too.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowPlace {
    /// The system's name for the screen.
    pub screen: String,
    /// Its top left corner from the screen's, in logical pixels; none when only the screen is known.
    pub at: Option<(f32, f32)>,
    pub maximized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppStateStore {
    pub theme: ThemeChoice,
    #[serde(default)]
    pub ambiance: AmbianceSettings,
    pub lang: Lang,
    /// Another language read from the English (`i18n::EXTRA_LANGS`, e.g. "es"); `lang` is then English.
    pub ui_lang: Option<String>,
    #[serde(default = "default_font_size")]
    pub font_size: u8,
    pub win_width: Option<f32>,
    pub win_height: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win_place: Option<WindowPlace>,

    // Account & session
    pub account_cookie: Option<String>,
    pub saved_name: String,
    pub saved_email: String,
    #[serde(default)]
    pub recent_emails: Vec<String>,
    pub avatar_preset: usize,
    #[serde(with = "banner_code")]
    pub banner: BannerAmbiance,
    #[serde(default)]
    pub banner_migrated: bool,
    #[serde(default)]
    pub chat_style_view: ChatStyleView,
    /// Up to 3 personal writing styles saved by the user for 1-click switching.
    #[serde(default)]
    pub saved_chat_styles: Vec<(String, crate::profiles::ChatStyle)>,
    pub status: PresenceStatus,
    pub mood: String,
    #[serde(default)]
    pub mood_emoji: String,
    #[serde(default)]
    pub mood_until: Option<u64>,
    pub auto_away: bool,
    #[serde(default)]
    pub room_chat_width: Option<f32>,
    /// Server slugs excluded from the Home Catch-up "All" view (still viewable when clicked directly).
    #[serde(default)]
    pub catchup_hidden_servers: Vec<String>,

    // Audio & Video
    pub input_device: String,
    pub output_device: String,
    pub input_mode: InputMode,
    pub ptt_key: String,
    #[serde(default = "default_ptt_release_ms")]
    pub ptt_release_ms: u32,
    #[serde(default)]
    pub ptm_key: Option<String>,
    #[serde(default)]
    pub mute_hotkey: String,
    #[serde(default)]
    pub deafen_hotkey: String,
    #[serde(default)]
    pub overlay_hotkey: Option<String>,
    #[serde(default)]
    pub clip_hotkey: Option<String>,
    pub mic_muted: bool,
    #[serde(default = "default_true")]
    pub auto_sensitivity: bool,
    pub mic_gate_db: f32,
    pub ai_suppression_db: f32,
    pub keyboard_filter: bool,
    pub gate_hold_ms: u32,
    pub mic_gain_pct: u32,
    pub voices_volume: f32,
    pub noise_mode: NoiseMode,
    pub echo_cancel: bool,
    pub auto_gain: bool,
    /// The size one's screen goes out at, and its images a second (0: not picked, the recommended
    /// one). Same table as the browser: `shared/screen-quality.json`.
    pub screen_size: u32,
    pub screen_fps: u32,
    /// The height of the last source shown (1440p is offered from a source that tall).
    pub screen_source_height: u32,
    /// The upload last measured on a call, in kb/s: the « Recommandé » of the next share.
    pub last_upload_kbps: u32,
    pub share_sound: ShareSound,
    pub last_share: Option<LastShare>,
    /// xdg-desktop-portal `restore_token` of the last Wayland share (single use, renewed each share).
    pub portal_restore_token: Option<String>,
    /// « Repartager » in a row where the system asked again despite the token (back to 0 when it
    /// restores). From `share_source::RESHARE_MISSES_TO_DROP` on, the link is no longer offered.
    pub portal_restore_misses: u8,
    pub cam_device: String,
    pub cam_quality: CamQuality,
    pub cam_mirror: bool,
    /// Use GPU hardware video encoders (NVENC / VAAPI / VideoToolbox) when available (default true).
    #[serde(default = "default_true")]
    pub hw_video_encode: bool,
    /// Opt-in experimental hardware AV1 encoding (default false: livekit Rust SDK has no H.264 backup codec).
    #[serde(default)]
    pub av1_encode: bool,
    #[serde(default)]
    pub cam_bg_blur: bool,
    #[serde(default)]
    pub hide_non_video_tiles: bool,
    pub sounds: SoundSettings,
    pub peer_listen: HashMap<String, ListenPrefs>,

    // Notifications & Overlay
    pub notify_badges: bool,
    pub notify_desktop: bool,
    pub notify_text: bool,
    /// Temporary global mute expiration timestamp in epoch milliseconds (`Some(u64::MAX)` = indefinite).
    #[serde(default)]
    pub notify_muted_until: Option<u64>,
    #[serde(default)]
    pub notify: NotifySettings,
    pub overlay: OverlaySettings,
    #[serde(default = "default_true")]
    pub overlay_show_notifs: bool,

    // Startup / OS launch & tray behavior
    pub launch_at_startup: bool,
    pub start_minimized: bool,
    /// The cross: ask, or the remembered choice. Stores from before it (`close_to_tray`) load as Ask.
    pub close_action: CloseAction,
    pub minimize_to_tray: bool,
    pub tray_hide_notice_seen: bool,
    pub startup_prompt_seen: bool,

    // Recorder & Clips
    pub clip_buffer_enabled: bool,
    pub clip_duration_secs: u64,
    /// Opt-in zero-transcode video clip buffering for watched/shared screens (disabled by default).
    #[serde(default)]
    pub video_clips_enabled: bool,
    /// Opt-in video clip buffering inside E2EE voice rooms/DMs (disabled by default even when video clips are on).
    #[serde(default)]
    pub video_clips_in_e2ee: bool,
    #[serde(default = "default_true")]
    pub allow_voice_in_clips: bool,
    pub clips: Vec<SavedClip>,

    // Streamer Mode
    #[serde(default)]
    pub streamer_mode: bool,
    #[serde(default = "default_true")]
    pub streamer_mode_auto: bool,

    // UX state
    /// Right-hand info panel in 1-on-1 DMs (`None` = auto-open on wide screens >= 1600px, `Some(b)` = user preference).
    #[serde(default)]
    pub dm_info_panel: Option<bool>,
    /// The members panel beside a server's text room, open or closed as the user last left it (open at first).
    #[serde(default = "default_true")]
    pub members_panel: bool,
    /// The column of rooms or friends beside the rail, hidden from the top bar while a room or a conversation is open.
    #[serde(default)]
    pub column_hidden: bool,
    /// Whether chat translation controls are shown to the user (default true; turning off hides globe buttons & menus).
    #[serde(default = "default_true")]
    pub translate_enabled: bool,
    /// Optional explicit target language for chat translation (`None` = automatic from OS / UI language).
    #[serde(default)]
    pub translate_target: Option<String>,
    /// Room/DM scope keys with auto-translation turned on (bounded).
    #[serde(default)]
    pub translated_scopes: Vec<String>,
    /// Last chosen target language for translating outgoing drafts per conversation scope (bounded to 100).
    #[serde(default)]
    pub draft_translate_langs: HashMap<String, String>,
    /// Most recently picked translation languages (bounded MRU list of up to 4 normalized codes).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_translate_langs: Vec<String>,
    /// Persisted non-E2EE clicked message translations kept across room switches & app restarts (bounded to 500).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub translated_cache: Vec<PersistedTranslation>,
    /// User-created custom radios from playlists or streams (optionally shared across all servers).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_radios: Vec<SavedCustomRadio>,
    /// Per-channel / per-DM unsent composer drafts (capped to `MAX_PERSISTED_DRAFTS` non-empty entries).
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub drafts: HashMap<String, String>,
    /// Personal saved message bookmarks, newest first, capped to `BOOKMARKS_MAX`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bookmarks: Vec<BookmarkItem>,
    /// Starred Soundbox sound keys (`"box:<id>"` or `"file:<hex32>"`), deduplicated & capped.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub soundbox_favorites: Vec<String>,
    /// Optional personal voice entrance sound key (`"box:<id>"` or `"file:<hex32>"`, `None` = disabled).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entrance_sound: Option<String>,
    /// True when `AppStateStore::load` restored an existing `state.json` (false on brand-new installs).
    #[serde(skip)]
    pub had_valid_state_on_load: bool,
    pub last_seen_version: u32,
    #[serde(default)]
    pub home_onboarded: bool,
    #[serde(default)]
    pub first_launch_choice_seen: bool,
    #[serde(default)]
    pub lobby_guide_collapsed: bool,
    /// Where we last talked (« ton salon habituel »): its space's address, its room's id and how we say it.
    pub usual_room: Option<UsualRoom>,
    pub recent_emojis: Vec<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub emoji_counts: HashMap<String, u32>,
    pub recent_gifs: Vec<String>,
    /// Account-synced favorite room IDs (mirrored from Home `room_prefs.pinned`).
    #[serde(default)]
    pub pinned_rooms: Vec<String>,
    /// Custom user-defined order of server slugs in the vertical space rail.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub space_order: Vec<String>,
    /// Folders of servers in that rail (`shared/space-folders.ts` says how they are kept).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub space_folders: Vec<SpaceFolder>,
    /// The ids of the folders left open.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub space_folders_open: Vec<String>,
    /// The account's own time of the column held here; 0 before the first.
    #[serde(default)]
    pub space_layout_at: u64,
    /// The column was changed here, and the account has not said it back yet.
    #[serde(default)]
    pub space_layout_changed: bool,
    /// True after this signed-in account explicitly left the shared official Rooftop hub (synced from Home).
    #[serde(default)]
    pub hub_left: bool,
    /// Last timestamp (Unix ms) when the Home feed was viewed, for highlighting new items & returning users.
    #[serde(default)]
    pub feed_last_seen: u64,
    /// Last visit timestamp (Unix ms) per room ID for Home feed ranking.
    #[serde(default)]
    pub room_last_visited: HashMap<String, u64>,
    pub room_notify: HashMap<String, String>,
    /// A room cut for a while (« Couper 1 h »): until when (ms), and the mode it goes back to then.
    pub room_cut: HashMap<String, (u64, String)>,
    /// The rules read on each server (its address, lowercase, no trailing slash): their stamp, so
    /// they are shown again only when they change (`ui::server_card::rules_stamp`).
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub rules_read: HashMap<String, String>,
    pub extended_width: Option<f32>,
    pub extended_height: Option<f32>,
    #[serde(default)]
    pub pending_resume: Option<ResumeState>,
    #[serde(default)]
    pub pending_update_target: Option<String>,
    /// Locally bookmarked standalone self-hosted Rooftop servers (never synced to rooftop.gg).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_servers: Vec<SavedCustomServer>,
    /// Target version that failed to install across a previous update restart (persisted to prevent restart loops).
    #[serde(default)]
    pub update_failed_version: Option<String>,
    #[serde(skip)]
    pub ephemeral: bool,
}

impl Default for AppStateStore {
    fn default() -> Self {
        Self {
            theme: ThemeChoice::Obsidian,
            ambiance: AmbianceSettings::default(),
            lang: Lang::Fr,
            ui_lang: None,
            font_size: FONT_SIZE_DEFAULT,
            win_width: None,
            win_height: None,
            win_place: None,
            account_cookie: None,
            saved_name: String::new(),
            saved_email: String::new(),
            recent_emails: Vec::new(),
            avatar_preset: 7,
            banner: BannerAmbiance::default(),
            banner_migrated: false,
            chat_style_view: ChatStyleView::Full,
            saved_chat_styles: Vec::new(),
            status: PresenceStatus::Online,
            mood: String::new(),
            mood_emoji: String::new(),
            mood_until: None,
            auto_away: true,
            room_chat_width: None,
            catchup_hidden_servers: Vec::new(),
            dm_info_panel: None,
            members_panel: true,
            column_hidden: false,
            translate_enabled: true,
            translate_target: None,
            translated_scopes: Vec::new(),
            draft_translate_langs: HashMap::new(),
            recent_translate_langs: Vec::new(),
            translated_cache: Vec::new(),
            custom_radios: Vec::new(),
            drafts: HashMap::new(),
            bookmarks: Vec::new(),
            soundbox_favorites: Vec::new(),
            entrance_sound: None,
            input_device: String::new(),
            output_device: String::new(),
            input_mode: InputMode::Voice,
            ptt_key: String::new(),
            ptt_release_ms: PTT_RELEASE_MS_DEFAULT,
            ptm_key: None,
            mute_hotkey: String::new(),
            deafen_hotkey: String::new(),
            overlay_hotkey: None,
            clip_hotkey: None,
            mic_muted: false,
            auto_sensitivity: true,
            mic_gate_db: -50.0,
            ai_suppression_db: 70.0,
            keyboard_filter: true,
            gate_hold_ms: 400,
            mic_gain_pct: 100,
            voices_volume: 1.0,
            noise_mode: NoiseMode::Ai,
            echo_cancel: true,
            auto_gain: true,
            screen_size: 0,
            screen_fps: 0,
            screen_source_height: 0,
            last_upload_kbps: 0,
            share_sound: ShareSound::Window,
            last_share: None,
            portal_restore_token: None,
            portal_restore_misses: 0,
            cam_device: String::new(),
            cam_quality: CamQuality::Q720,
            cam_mirror: true,
            hw_video_encode: true,
            av1_encode: false,
            cam_bg_blur: false,
            hide_non_video_tiles: false,
            sounds: SoundSettings::default(),
            peer_listen: HashMap::new(),
            notify_badges: true,
            notify_desktop: true,
            notify_text: true,
            notify_muted_until: None,
            notify: NotifySettings::default(),
            overlay: OverlaySettings::default(),
            overlay_show_notifs: true,
            launch_at_startup: false,
            start_minimized: false,
            close_action: CloseAction::Quit,
            minimize_to_tray: false,
            tray_hide_notice_seen: false,
            startup_prompt_seen: false,
            clip_buffer_enabled: false,
            clip_duration_secs: 30,
            video_clips_enabled: false,
            video_clips_in_e2ee: false,
            allow_voice_in_clips: true,
            clips: Vec::new(),
            streamer_mode: false,
            streamer_mode_auto: true,
            had_valid_state_on_load: false,
            last_seen_version: 0,
            home_onboarded: false,
            first_launch_choice_seen: false,
            lobby_guide_collapsed: false,
            usual_room: None,
            recent_emojis: vec![
                "😂".into(), "🔥".into(), "❤️".into(), "👍".into(),
                "🎉".into(), "👀".into(), "🫡".into(), "💀".into(),
            ],
            emoji_counts: HashMap::new(),
            recent_gifs: Vec::new(),
            pinned_rooms: Vec::new(),
            space_order: Vec::new(),
            space_folders: Vec::new(),
            space_folders_open: Vec::new(),
            space_layout_at: 0,
            space_layout_changed: false,
            hub_left: false,
            feed_last_seen: 0,
            room_last_visited: HashMap::new(),
            room_notify: HashMap::new(),
            room_cut: HashMap::new(),
            rules_read: HashMap::new(),
            extended_width: None,
            extended_height: None,
            pending_resume: None,
            pending_update_target: None,
            custom_servers: Vec::new(),
            update_failed_version: None,
            ephemeral: false,
        }
    }
}

impl AppStateStore {
    /// Record an emoji use for frecency ("Frequently Used").
    pub fn record_emoji_use(&mut self, emoji: &str) {
        let trimmed = emoji.trim();
        if trimmed.is_empty() {
            return;
        }
        self.emoji_counts
            .entry(trimmed.to_string())
            .and_modify(|c| *c = c.saturating_add(1))
            .or_insert(1);
        // Keep the map bounded so state.json stays lean forever, always preserving the just-used key.
        if self.emoji_counts.len() > 256 {
            let mut entries: Vec<(String, u32)> = self.emoji_counts.drain().collect();
            entries.sort_by(|a, b| {
                (b.0 == trimmed)
                    .cmp(&(a.0 == trimmed))
                    .then_with(|| b.1.cmp(&a.1))
                    .then_with(|| a.0.cmp(&b.0))
            });
            entries.truncate(192);
            self.emoji_counts = entries.into_iter().collect();
        }
        self.recent_emojis.retain(|e| e != trimmed);
        self.recent_emojis.insert(0, trimmed.to_string());
        self.recent_emojis.truncate(32);
    }

    /// Return up to `limit` most-used emojis ordered by frequency + recency, backfilled with
    /// starter staples so empty accounts still have crisp 1-click quick reactions.
    pub fn frequent_emojis(&self, limit: usize, allow: impl Fn(&str) -> bool) -> Vec<String> {
        const STARTERS: &[&str] = &["😂", "🔥", "❤️", "👍", "🎉", "👀", "🫡", "💀"];
        if limit == 0 {
            return Vec::new();
        }
        let mut seen = std::collections::HashSet::new();
        let mut candidates: Vec<(u32, usize, String)> = Vec::new();
        let mut seq = 0usize;

        let mut consider = |em: &str| {
            if !allow(em) || !seen.insert(em.to_string()) {
                return;
            }
            seq += 1;
            let count = self.emoji_counts.get(em).copied().unwrap_or(0);
            let recency_bonus = self
                .recent_emojis
                .iter()
                .position(|r| r == em)
                .map(|pos| 32u32.saturating_sub(pos as u32))
                .unwrap_or(0);
            let score = count.saturating_mul(6).saturating_add(recency_bonus);
            candidates.push((score, seq, em.to_string()));
        };

        for em in &self.recent_emojis {
            consider(em);
        }
        let mut counted: Vec<(&String, u32)> =
            self.emoji_counts.iter().map(|(k, &v)| (k, v)).collect();
        counted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        for (em, _) in counted {
            consider(em);
        }
        for em in STARTERS {
            consider(em);
        }

        candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        candidates
            .into_iter()
            .take(limit)
            .map(|(_, _, em)| em)
            .collect()
    }

    pub fn is_soundbox_favorite(&self, key: &str) -> bool {
        let Some(norm) = normalize_sound_key(key) else {
            return false;
        };
        self.soundbox_favorites.iter().any(|k| k == &norm)
    }

    /// Star or unstar a Soundbox sound key (deduplicated & capped to `SOUNDBOX_FAVS_MAX`).
    /// Returns `true` if now starred, `false` if removed or invalid.
    pub fn toggle_soundbox_favorite(&mut self, key: &str) -> bool {
        let Some(norm) = normalize_sound_key(key) else {
            return false;
        };
        self.soundbox_favorites = normalize_soundbox_favorites(&self.soundbox_favorites);
        if let Some(pos) = self.soundbox_favorites.iter().position(|k| k == &norm) {
            self.soundbox_favorites.remove(pos);
            return false;
        }
        self.soundbox_favorites.push(norm);
        if self.soundbox_favorites.len() > SOUNDBOX_FAVS_MAX {
            let excess = self.soundbox_favorites.len() - SOUNDBOX_FAVS_MAX;
            self.soundbox_favorites.drain(0..excess);
        }
        true
    }

    pub fn set_entrance_sound(&mut self, key: Option<&str>) {
        self.entrance_sound = key.and_then(normalize_sound_key);
    }

    pub fn normalize_soundbox_prefs(&mut self) {
        self.soundbox_favorites = normalize_soundbox_favorites(&self.soundbox_favorites);
        self.entrance_sound = self.entrance_sound.as_deref().and_then(normalize_sound_key);
    }

    pub fn is_bookmarked(&self, space_base: &str, channel_id: &str, msg_id: u64) -> bool {
        let needle = (
            space_base.trim().to_ascii_lowercase(),
            channel_id.trim().to_string(),
            msg_id,
        );
        self.bookmarks.iter().any(|b| b.key() == needle)
    }

    /// Add bookmark if absent (newest first, capped to `BOOKMARKS_MAX`), or remove if present.
    /// Returns `true` if added, `false` if removed.
    pub fn toggle_bookmark(&mut self, item: BookmarkItem) -> bool {
        let norm = item.normalized();
        let needle = norm.key();
        if let Some(pos) = self.bookmarks.iter().position(|b| b.key() == needle) {
            self.bookmarks.remove(pos);
            return false;
        }
        self.bookmarks.insert(0, norm);
        if self.bookmarks.len() > BOOKMARKS_MAX {
            self.bookmarks.truncate(BOOKMARKS_MAX);
        }
        true
    }

    pub fn remove_bookmark(&mut self, space_base: &str, channel_id: &str, msg_id: u64) -> bool {
        let needle = (
            space_base.trim().to_ascii_lowercase(),
            channel_id.trim().to_string(),
            msg_id,
        );
        let before = self.bookmarks.len();
        self.bookmarks.retain(|b| b.key() != needle);
        self.bookmarks.len() != before
    }
    /// What a room says now (`notifyNow` in `shared/home.ts`): cut for a while, it is back to what it was once the time
    /// is up. None when nothing is set for it.
    pub fn room_notify_now(&self, room: &str, now_ms: u64) -> Option<String> {
        match self.room_cut.get(room) {
            Some((until, back)) if now_ms >= *until => Some(back.clone()),
            _ => self.room_notify.get(room).cloned(),
        }
    }
    /// Until when a room is cut, while it is.
    pub fn room_cut_until(&self, room: &str, now_ms: u64) -> Option<u64> {
        self.room_cut.get(room).map(|(until, _)| *until).filter(|until| now_ms < *until)
    }
    /// Account-synced `room_prefs` key for muting an entire server (`space:<slug>`).
    pub fn space_notify_key(slug: &str) -> String {
        let clean = slug.trim().to_ascii_lowercase();
        if clean.is_empty() {
            String::new()
        } else {
            format!("space:{clean}")
        }
    }
    /// True when the entire server (`slug`) is muted at `now_ms`.
    pub fn is_space_muted(&self, slug: &str, now_ms: u64) -> bool {
        let key = Self::space_notify_key(slug);
        !key.is_empty() && self.room_notify_now(&key, now_ms).as_deref() == Some("muted")
    }
    /// Expiry timestamp (ms) when a server's timed mute ends, if active.
    pub fn space_cut_until(&self, slug: &str, now_ms: u64) -> Option<u64> {
        let key = Self::space_notify_key(slug);
        if key.is_empty() {
            None
        } else {
            self.room_cut_until(&key, now_ms)
        }
    }
    pub fn is_room_pinned(&self, room: &str) -> bool {
        self.pinned_rooms.iter().any(|id| id == room)
    }

    pub fn set_room_pinned(&mut self, room: &str, pinned: bool) {
        if pinned {
            if !self.pinned_rooms.iter().any(|id| id == room) {
                self.pinned_rooms.push(room.to_string());
            }
        } else {
            self.pinned_rooms.retain(|id| id != room);
        }
    }

    /// A room's setting as the server says it.
    pub fn take_room_pref(
        &mut self,
        room: String,
        pinned: Option<bool>,
        notify: Option<String>,
        until: Option<u64>,
        back: Option<String>,
    ) {
        if let Some(p) = pinned {
            self.set_room_pinned(&room, p);
        }
        match until {
            Some(until) => {
                self.room_cut.insert(room.clone(), (until, back.unwrap_or_else(|| "all".to_string())));
            }
            None => {
                self.room_cut.remove(&room);
            }
        }
        if let Some(n) = notify {
            self.room_notify.insert(room, n);
        }
    }
    pub fn font_scale(&self) -> f32 {
        let sz = if self.font_size == 0 {
            FONT_SIZE_DEFAULT
        } else {
            self.font_size
        };
        (sz.clamp(12, 20) as f32) / (FONT_SIZE_DEFAULT as f32)
    }

    pub fn load() -> Self {
        let path = store_path();
        let parsed = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Self>(&s).ok());
        let had_valid_state = parsed.is_some();
        let mut store = parsed.unwrap_or_default();
        store.had_valid_state_on_load = had_valid_state;
        if !had_valid_state {
            if let Some((sys_lang, sys_extra)) = crate::i18n::detect_system_locale() {
                store.lang = sys_lang;
                store.ui_lang = sys_extra.map(str::to_string);
            }
        }
        if store.font_size == 0 {
            store.font_size = FONT_SIZE_DEFAULT;
        }
        crate::i18n::set_extra(store.ui_lang.as_deref());
        store.normalize_soundbox_prefs();
        store.normalize_recent_emails();
        store.normalize_custom_servers();
        let mut migrated = false;
        if had_valid_state && store.sounds.migrate_granular() {
            migrated = true;
        }
        if had_valid_state && store.sounds.migrate_default_rooftop_pack() {
            migrated = true;
        }
        if migrated {
            store.save();
        }
        store
    }

    pub fn save(&self) {
        if self.ephemeral {
            return;
        }
        let path = store_path();
        if let Ok(json) = serde_json::to_string_pretty(self) {
            let _ = write_atomic_private(&path, json.as_bytes());
        }
    }
}

/// Atomically write sensitive state/key material via sibling temp file (mode `0600` on Unix from creation) + rename.
pub fn write_atomic_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("rooftop");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join(format!(".{name}.{}.{nonce}.tmp", std::process::id()));

    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = f.set_permissions(std::fs::Permissions::from_mode(0o600));
    }
    f.write_all(bytes)?;
    let _ = f.sync_all();
    drop(f);

    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Whether this program is the app, which alone may use the folders of the person at this computer.
static IS_THE_APP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Said by `main` before anything else, and by nothing else. A test signs out, and signing out erases every key: in the
/// real folders that was the keys of the Rooftop installed on the same computer. `cfg!(test)` cannot tell, it is only
/// true for the tests of the crate it is written in.
pub fn this_is_the_app() {
    IS_THE_APP.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// `ROOFTOP_CONFIG_DIR` when it is set, the person's own folder for the app, and for any other program a folder of its
/// own among the temporary ones.
fn root_or(real: fn() -> Option<PathBuf>) -> Option<PathBuf> {
    if let Some(chosen) = std::env::var_os("ROOFTOP_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(chosen.into());
    }
    if IS_THE_APP.load(std::sync::atomic::Ordering::Relaxed) {
        return real();
    }
    Some(std::env::temp_dir().join(format!("rooftop-not-the-app-{}", std::process::id())))
}

/// Whether what is logged also goes to a file: not for a test, unless it chose the folder.
pub(crate) fn keeps_a_log() -> bool {
    IS_THE_APP.load(std::sync::atomic::Ordering::Relaxed) || std::env::var_os("ROOFTOP_CONFIG_DIR").is_some_and(|d| !d.is_empty())
}

/// Where the app keeps its state: the system's config folder, or `ROOFTOP_CONFIG_DIR` for a throwaway one.
/// Windows reads its known folders from the system, not from `APPDATA`, so a test client could otherwise
/// only run on the real profile, beside a Rooftop already open.
pub fn config_root() -> Option<PathBuf> {
    root_or(dirs::config_dir)
}

/// Where what can be fetched again goes: the system's cache folder, or `ROOFTOP_CONFIG_DIR` (see `config_root`).
pub fn cache_root() -> Option<PathBuf> {
    root_or(dirs::cache_dir)
}

/// Where clips go: the system's local data folder, or `ROOFTOP_CONFIG_DIR` (see `config_root`).
pub fn data_root() -> Option<PathBuf> {
    root_or(dirs::data_local_dir)
}

pub fn store_path() -> PathBuf {
    let mut p = config_root().unwrap_or_else(|| PathBuf::from("."));
    p.push("rooftop-native");
    p.push("state.json");
    p
}

pub fn clips_dir() -> PathBuf {
    let mut p = data_root().unwrap_or_else(|| PathBuf::from("."));
    p.push("rooftop-native");
    p.push("clips");
    let _ = std::fs::create_dir_all(&p);
    p
}

/// The card colour is kept as "#RRGGBB". Versions before kept a name ("violet", "ruby"…): it comes back as its
/// code, so nobody loses the colour they chose. Anything else falls back to the default rather than failing the
/// whole settings file.
mod banner_code {
    use crate::theme::BannerAmbiance;
    use serde::{Deserialize, Deserializer, Serializer};

    const OLD_NAMES: [(&str, u32); 12] = [
        ("violet", 0x5643F0),
        ("emerald", 0x18A866),
        ("amber", 0xD98422),
        ("ruby", 0xC72844),
        ("cyan", 0x1D8FD8),
        ("obsidian", 0x24242E),
        ("rose", 0xD9468F),
        ("teal", 0x14B8A6),
        ("sunset", 0xE85D3F),
        ("indigo", 0x3B5BDB),
        ("plum", 0x9D4EDD),
        ("gold", 0xC9A227),
    ];

    pub fn parse(kept: &str) -> BannerAmbiance {
        if let Some(hex) = kept.strip_prefix('#').filter(|h| h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit())) {
            return BannerAmbiance(u32::from_str_radix(hex, 16).unwrap_or(0x5643F0));
        }
        OLD_NAMES.iter().find(|(name, _)| *name == kept).map(|&(_, code)| BannerAmbiance(code)).unwrap_or_default()
    }

    pub fn serialize<S: Serializer>(banner: &BannerAmbiance, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&banner.code())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<BannerAmbiance, D::Error> {
        let kept = serde_json::Value::deserialize(d)?;
        Ok(kept.as_str().map(parse).unwrap_or_default())
    }
}

/// Mask an email address for Streamer Mode (`john.doe@gmail.com` -> `j***@***.com`).
pub fn mask_email(email: &str) -> String {
    let trimmed = email.trim();
    let Some((local, domain)) = trimmed.split_once('@') else {
        return "***".to_string();
    };
    let local_masked = match local.chars().next() {
        Some(first) => format!("{first}***"),
        None => "***".to_string(),
    };
    let domain_masked = match domain.rsplit_once('.') {
        Some((_, tld)) if !tld.is_empty() => format!("***.{tld}"),
        _ => "***".to_string(),
    };
    format!("{local_masked}@{domain_masked}")
}

/// Bounded maximum number of recently used sign-in emails remembered on this device.
pub const MAX_RECENT_EMAILS: usize = 3;

fn normalize_recent_email(raw: &str) -> Option<String> {
    let clean = raw.trim().to_ascii_lowercase();
    if clean.is_empty() || clean.len() > 254 || clean.chars().any(char::is_whitespace) {
        return None;
    }
    let (local, domain) = clean.split_once('@')?;
    if local.is_empty() || domain.is_empty() || domain.contains('@') || !domain.contains('.') {
        return None;
    }
    let (host, tld) = domain.rsplit_once('.')?;
    if host.is_empty() || tld.is_empty() {
        return None;
    }
    Some(clean)
}

/// Suggests a corrected email address when the domain matches a common provider typo.
pub fn suggest_email_typo(raw: &str) -> Option<String> {
    let clean = raw.trim().to_ascii_lowercase();
    let (local, domain) = clean.split_once('@')?;
    if local.is_empty() || domain.is_empty() || domain.contains('@') || !domain.contains('.') {
        return None;
    }
    const MAJOR: &[&str] = &[
        "gmail.com", "outlook.com", "outlook.fr", "outlook.jp", "hotmail.com", "hotmail.fr",
        "icloud.com", "proton.me", "protonmail.com", "yahoo.com", "yahoo.fr", "yahoo.co.jp",
        "naver.com", "orange.fr", "wanadoo.fr", "laposte.net", "free.fr", "sfr.fr",
        "live.com", "live.fr", "qq.com", "163.com", "web.de", "gmx.de", "t-online.de",
    ];
    const KNOWN_REAL: &[&str] = &[
        "mail.com", "ymail.com", "email.com", "gmx.com", "gmx.net", "gmx.fr", "gmx.at",
        "gmx.ch", "msn.com", "me.com", "mac.com", "pm.me", "inbox.com", "fastmail.com",
        "hey.com", "aol.com", "zoho.com", "mail.ru", "yandex.ru", "yandex.com",
        "googlemail.com", "hotmail.co.uk", "outlook.de", "outlook.es", "yahoo.de",
        "yahoo.es", "yahoo.co.uk", "live.de", "live.co.uk", "live.jp", "icloud.fr",
        "126.com", "sina.com", "foxmail.com",
    ];
    if MAJOR.contains(&domain) || KNOWN_REAL.contains(&domain) {
        return None;
    }
    let exact = match domain {
        "gmial.com" | "gamil.com" | "gmal.com" | "gnail.com" | "gmaill.com" | "gmai.com"
        | "gmaul.com" | "gmil.com" | "gimail.com" | "gmail.co" | "gmail.con" | "gmail.cm"
        | "gmail.om" | "gmail.cim" | "gmail.fr" | "gmail.cpm" => Some("gmail.com"),
        "outlok.com" | "outllok.com" | "outloo.com" | "outloook.com" | "outlook.con"
        | "outlook.co" | "outlook.cm" => Some("outlook.com"),
        "outlok.fr" => Some("outlook.fr"),
        "outlok.jp" => Some("outlook.jp"),
        "hotmial.com" | "hotmal.com" | "hotamil.com" | "hotmaill.com" | "hotmail.con"
        | "hotmail.co" => Some("hotmail.com"),
        "hotmial.fr" | "hotmal.fr" => Some("hotmail.fr"),
        "live.con" => Some("live.com"),
        "iclod.com" | "icoud.com" | "iclould.com" | "icluod.com" | "icloud.con" | "icloud.co" => {
            Some("icloud.com")
        }
        "protonmial.com" | "protonmal.com" | "protonmail.con" => Some("protonmail.com"),
        "proton.em" | "protn.me" => Some("proton.me"),
        "yaho.com" | "yahooo.com" | "yhoo.com" | "yahoo.con" => Some("yahoo.com"),
        "yaho.fr" => Some("yahoo.fr"),
        "yahoo.co.j" | "yaho.co.jp" => Some("yahoo.co.jp"),
        "orang.fr" | "ornage.fr" => Some("orange.fr"),
        "wanado.fr" => Some("wanadoo.fr"),
        "lapost.net" => Some("laposte.net"),
        "free.f" => Some("free.fr"),
        "navre.com" | "naver.con" => Some("naver.com"),
        "qq.con" | "qq.cm" => Some("qq.com"),
        _ => None,
    };
    if let Some(fixed) = exact {
        return Some(format!("{local}@{fixed}"));
    }
    if domain.len() < 6 {
        return None;
    }
    let Some((sld, tld)) = domain.split_once('.') else {
        return None;
    };
    if sld.len() < 4 || tld.is_empty() {
        return None;
    }
    fn edit_distance_one(a: &str, b: &str) -> bool {
        let ab = a.as_bytes();
        let bb = b.as_bytes();
        if ab.len().abs_diff(bb.len()) > 1 {
            return false;
        }
        if ab.len() == bb.len() {
            let mut diffs = 0usize;
            let mut first = 0usize;
            for i in 0..ab.len() {
                if ab[i] != bb[i] {
                    if diffs == 0 {
                        first = i;
                    }
                    diffs += 1;
                    if diffs > 2 {
                        return false;
                    }
                }
            }
            return diffs == 1
                || (diffs == 2
                    && first + 1 < ab.len()
                    && ab[first] == bb[first + 1]
                    && ab[first + 1] == bb[first]);
        }
        let (shorter, longer) = if ab.len() < bb.len() { (ab, bb) } else { (bb, ab) };
        let (mut i, mut j, mut skipped) = (0, 0, false);
        while i < shorter.len() && j < longer.len() {
            if shorter[i] == longer[j] {
                i += 1;
                j += 1;
            } else if !skipped {
                skipped = true;
                j += 1;
            } else {
                return false;
            }
        }
        true
    }
    for &target in MAJOR {
        if target.len() >= 7 {
            if let Some((t_sld, t_tld)) = target.split_once('.') {
                if t_tld == tld && edit_distance_one(sld, t_sld) {
                    return Some(format!("{local}@{target}"));
                }
            }
        }
    }
    None
}

/// Returns `(provider_name, webmail_url)` for major email providers so step 2 can offer 1-click inbox open.
pub fn webmail_hint_for(email: &str) -> Option<(&'static str, &'static str)> {
    let clean = email.trim().to_ascii_lowercase();
    let (_, domain) = clean.rsplit_once('@')?;
    match domain {
        "gmail.com" | "googlemail.com" => Some(("Gmail", "https://mail.google.com")),
        "outlook.com" | "outlook.fr" | "outlook.jp" | "hotmail.com" | "hotmail.fr" | "live.com"
        | "live.fr" => Some(("Outlook", "https://outlook.live.com/mail/")),
        "icloud.com" | "me.com" | "mac.com" => Some(("iCloud Mail", "https://www.icloud.com/mail")),
        "proton.me" | "protonmail.com" | "pm.me" => Some(("Proton Mail", "https://mail.proton.me")),
        "yahoo.com" | "yahoo.fr" => Some(("Yahoo Mail", "https://mail.yahoo.com")),
        "yahoo.co.jp" => Some(("Yahoo! Mail", "https://mail.yahoo.co.jp")),
        "naver.com" => Some(("Naver Mail", "https://mail.naver.com")),
        "qq.com" => Some(("QQ Mail", "https://mail.qq.com")),
        "163.com" => Some(("163 Mail", "https://mail.163.com")),
        _ => None,
    }
}

impl AppStateStore {
    pub fn normalize_recent_emails(&mut self) {
        let mut out: Vec<String> = Vec::with_capacity(MAX_RECENT_EMAILS);
        for raw in std::mem::take(&mut self.recent_emails) {
            if let Some(norm) = normalize_recent_email(&raw) {
                if !out.iter().any(|e| e == &norm) {
                    out.push(norm);
                    if out.len() >= MAX_RECENT_EMAILS {
                        break;
                    }
                }
            }
        }
        self.recent_emails = out;
    }

    pub fn remember_recent_email(&mut self, email: &str) {
        let Some(norm) = normalize_recent_email(email) else {
            return;
        };
        self.recent_emails.retain(|e| !e.eq_ignore_ascii_case(&norm));
        self.recent_emails.insert(0, norm);
        self.recent_emails.truncate(MAX_RECENT_EMAILS);
    }

    pub fn forget_recent_email(&mut self, email: &str) {
        let target = email.trim();
        self.recent_emails.retain(|e| !e.eq_ignore_ascii_case(target));
        if self.saved_email.trim().eq_ignore_ascii_case(target) {
            self.saved_email.clear();
        }
    }

    pub fn normalize_custom_servers(&mut self) {
        let mut out: Vec<SavedCustomServer> = Vec::with_capacity(self.custom_servers.len().min(CUSTOM_SERVERS_MAX));
        for mut item in std::mem::take(&mut self.custom_servers) {
            let Some(canon) = canonical_custom_server_url(&item.url) else {
                continue;
            };
            if out.iter().any(|existing| same_server_url(&existing.url, &canon)) {
                continue;
            }
            item.url = canon;
            let trimmed_name = item.name.trim();
            item.name = if trimmed_name.is_empty() {
                custom_server_host(&item.url)
            } else {
                trimmed_name.chars().take(64).collect()
            };
            item.icon = item
                .icon
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
                .map(str::to_string);
            item.invite = item.invite.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            item.password = item.password.as_deref().filter(|s| !s.is_empty()).map(str::to_string);
            item.account_cookie = item.account_cookie.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            item.account_name = item.account_name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            out.push(item);
            if out.len() >= CUSTOM_SERVERS_MAX {
                break;
            }
        }
        self.custom_servers = out;
    }

    pub fn upsert_custom_server(&mut self, mut server: SavedCustomServer) -> Option<SavedCustomServer> {
        let canon = canonical_custom_server_url(&server.url)?;
        server.url = canon;
        let trimmed_name = server.name.trim();
        server.name = if trimmed_name.is_empty() {
            custom_server_host(&server.url)
        } else {
            trimmed_name.chars().take(64).collect()
        };
        server.icon = server
            .icon
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
            .map(str::to_string);
        server.banner = server
            .banner
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
            .map(str::to_string);
        server.invite = server.invite.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        server.password = server.password.as_deref().filter(|s| !s.is_empty()).map(str::to_string);
        server.account_cookie = server.account_cookie.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        server.account_name = server.account_name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);

        if let Some(existing) = self.custom_servers.iter_mut().find(|s| same_server_url(&s.url, &server.url)) {
            existing.url = server.url;
            existing.name = server.name;
            if server.icon.is_some() {
                existing.icon = server.icon;
            }
            if server.banner.is_some() {
                existing.banner = server.banner;
            }
            if server.invite.is_some() {
                existing.invite = server.invite;
            }
            if server.password.is_some() {
                existing.password = server.password;
            }
            if server.account_cookie.is_some() {
                existing.account_cookie = server.account_cookie;
            }
            if server.account_name.is_some() {
                existing.account_name = server.account_name;
            }
            if server.added_at_ms > 0 {
                existing.added_at_ms = server.added_at_ms;
            }
            return Some(existing.clone());
        }
        if self.custom_servers.len() >= CUSTOM_SERVERS_MAX {
            // Evict the oldest custom server to strictly enforce CUSTOM_SERVERS_MAX.
            if let Some((oldest_idx, _)) = self
                .custom_servers
                .iter()
                .enumerate()
                .min_by_key(|(_, s)| s.added_at_ms)
            {
                self.custom_servers.remove(oldest_idx);
            }
        }
        self.custom_servers.push(server.clone());
        Some(server)
    }

    pub fn custom_server_by_slug(&self, slug: &str) -> Option<&SavedCustomServer> {
        if !is_custom_space_slug(slug) {
            return None;
        }
        self.custom_servers.iter().find(|s| s.slug() == slug)
    }

    pub fn custom_server_by_url(&self, url: &str) -> Option<&SavedCustomServer> {
        self.custom_servers.iter().find(|s| same_server_url(&s.url, url))
    }

    pub fn remove_custom_server_by_slug(&mut self, slug: &str) -> Option<SavedCustomServer> {
        let idx = self.custom_servers.iter().position(|s| s.slug() == slug)?;
        Some(self.custom_servers.remove(idx))
    }

    pub fn clear_custom_server_password(&mut self, url: &str) -> bool {
        if let Some(cs) = self.custom_servers.iter_mut().find(|s| same_server_url(&s.url, url)) {
            if cs.password.take().is_some() {
                return true;
            }
        }
        false
    }

    pub fn clear_custom_server_account(&mut self, url: &str) -> bool {
        if let Some(cs) = self.custom_servers.iter_mut().find(|s| same_server_url(&s.url, url)) {
            let had_cookie = cs.account_cookie.take().is_some();
            if had_cookie {
                return true;
            }
        }
        false
    }

    pub fn is_notify_globally_muted(&self, now_ms: u64) -> bool {
        self.notify_muted_until.is_some_and(|u| u > now_ms)
    }

    pub fn notify_mute_remaining_label(&self, now_ms: u64, en: bool) -> Option<String> {
        let until = self.notify_muted_until?;
        if until <= now_ms {
            return None;
        }
        if until == u64::MAX {
            return Some(if en { "until unmuted" } else { "jusqu'à réactivation" }.to_string());
        }
        let rem_secs = until.saturating_sub(now_ms) / 1000;
        let mins = (rem_secs + 59) / 60;
        if mins < 60 {
            Some(format!("{} min", mins.max(1)))
        } else {
            let h = mins / 60;
            let m = mins % 60;
            if m == 0 {
                Some(format!("{h} h"))
            } else {
                Some(format!("{h} h {m:02}"))
            }
        }
    }
}

#[cfg(test)]
mod global_mute_tests;

#[cfg(test)]
mod tests;
