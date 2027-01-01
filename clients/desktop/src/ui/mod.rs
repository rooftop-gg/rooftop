/// Silent grace period before showing "Connecting…" in the status bar while a cached server switch syncs.
pub(in crate::ui) const CONNECTING_UI_GRACE_MS: u64 = 1200;
/// A server update is over in seconds: shorter than this, a cut is not shown.
pub(in crate::ui) const SHORT_CUT_SECS: u64 = 8;

pub mod a11y;
pub mod ambiance;
pub mod chrome;
pub mod discover;
pub mod dm_dock;
pub mod dm_panel;
pub mod door;
pub mod focus_gate;
pub mod loot;
pub mod menu;
pub mod modals;
pub(crate) mod overlay_layer;
pub mod pieces;
pub mod presence;
pub mod rate_card;
pub mod motion;
pub mod room;
#[cfg(test)]
mod chat_bench;
pub mod room_settings;
pub mod scrollbar;
pub mod server_card;
pub mod settings;
pub use rooftop_rtc::share_source;
pub mod sidebar;
#[cfg(debug_assertions)]
pub mod test_drive;
pub mod home_catchup;
pub mod home_view;
pub mod stream_view;
pub mod toast;
pub mod watch;
mod writing;
mod app;
// What is not the window's state, one file per subject (it was here: what was private is pub(super)).
mod selection;
mod notify;
mod staged;
mod updates;
mod async_result;
mod composer;
mod space_cache;
mod launch;
mod window_place;
mod voice_rules;
mod errors;
mod room_rules;
pub mod group_ask;
pub mod shot_marks;
mod settings_tabs;
mod viewer;
mod first_launch;
pub use self::{
    selection::*,
    writing::*,
    notify::*,
    staged::*,
    updates::*,
    async_result::*,
    composer::*,
    space_cache::*,
    launch::*,
    voice_rules::*,
    room_rules::*,
    settings_tabs::*,
    viewer::*,
    app::spaces::add_server::*,
    app::voice::video_clip::{CLIP_STRIP, ClipChatTarget, ClipCut, ClipStep},
};
use self::first_launch::*;
// The window's state, in a file of its own (it was here).
mod state;
pub use self::{
    state::*,
};
pub(crate) use self::{
    errors::*,
};

/// Custom sounds per account (must match `shared/soundbox.ts` `SOUNDS_MAX`).
pub const SOUNDS_MAX: usize = 24;

use gpui::{
    AnimationExt, AnyView, App, Bounds, ClipboardEntry, ClipboardItem, Context, CursorStyle,
    Entity, EntityInputHandler, FocusHandle, Focusable, FontWeight,
    ImageFormat, KeyBinding,
    KeyDownEvent, KeyUpEvent, MouseButton, NavigationDirection, Pixels, Point, QuitMode, Render,
    RenderImage, ResizeEdge, Rgba, ScrollWheelEvent, SharedString, Subscription,
    TitlebarOptions, WeakEntity, Window, WindowBounds, WindowDecorations, WindowHandle,
    WindowOptions, actions, div, point, prelude::*, px, rgb, rgba, size,
};
use gpui_ce_elements::editable_text::{
    EditableTextElement, EditableTextState, StringStorage, TextBoundary, TextChanged,
    actions::{self as edit_actions, DEFAULT_INPUT_CONTEXT},
    text_area, text_input,
};
use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, atomic::{AtomicU64, Ordering}},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use crate::roles::{self, Step};
use crate::{
    account::{
        AccountInfo, CatchupChannelItem, CatchupServerSummary, DeviceEntry,
        HomeCatchupResponse, RooftopHttp,
    },
    assets::{ImageLibrary, RooftopAssets, icon, load_rooftop_fonts},
    audio::{AudioShared, MicNotice, ScreenAudioTarget, list_audio_devices},
    home::{CustomSound, DirectNote, DmGroup, FriendPerson, GROUP_MAX, HomeCommand, HomeEvent, IncomingRing, SpaceEntry, is_group_id},
    i18n::{Lang, Words},
    livekit_client::{LivePeer, MediaCommand, MediaEvent},
    net::{ConnStatus, NetCommand, NetEvent},
    os_shell::{self, OsCommand, TraySnapshot},
    overlay::{
        OverlaySnapshot, OverlaySpeaker, OverlayView, open_overlay_window, overlay_anchor_key,
        overlay_can_resize_in_place, overlay_height, overlay_width,
    },
    protocol::{
        CUSTOM_EMOJIS_MAX, Category, Channel, ClientMessage, CustomEmoji, FileRef, Gif,
        LinkPreview, Member, Message, clean_custom_emoji_name,
        PlayedSound, ServerInfo, VoiceState,
    },
    recorder::CallRecorder,
    sounds::{SoundCategory, SoundPlayer},
    store::{
        AppStateStore, CloseAction, InputMode, LastShare, ListenPrefs, NoiseMode, OverlayCorner, OverlaySize,
        PresenceStatus, ResumeState, ShareSound,
    },
    stream_popout::{
        PopoutCommand, PopoutDisplayInfo, PopoutSnapshot, StreamPopoutView,
        open_stream_popout_window,
    },
    theme::ThemeTokens,
    updater::{self, UpdateManifest, UpdateStatus},
    video::{
        CameraDevice, CaptureTarget, DecodedVideoFrame, PREVIEW_MODE_ACTIVE, PREVIEW_MODE_BACKGROUND, PREVIEW_MODE_OFF,
        VideoStats, list_cameras,
        list_capture_targets,
    },
};

actions!(
    rooftop_ui,
    [
        ClosePop,
        InstantClip,
        SubmitInput,
        PasteContent,
        ChatPaste,
        FeedbackPaste,
        ChatCompleteMention,
        ChatEnterOrMention,
        ChatMentionPrev,
        ChatMentionNext,
        ChatEditLast,
        OpenSwitcher,
        ChatDismissMention,
        SelectLineStart,
        SelectLineEnd,
        CloseWindow,
        MinimizeWindow,
        ZoomWindow,
        ToggleFullscreen,
        HideApp,
        HideOtherApps,
        ShowAllApps,
        QuitApp,
    ]
);

#[derive(Clone)]
pub struct FeedbackShot {
    pub id: u64,
    pub data_url: String,
    pub thumb: Arc<RenderImage>,
    pub auto: bool,
    /// Drawn on it, and in its pixels once it leaves (`shot_marks`).
    pub marks: Vec<shot_marks::Mark>,
}

/// What goes with a feedback on its way, given back if it does not arrive.
pub struct FeedbackLeaving {
    pub shots: Vec<FeedbackShot>,
    pub video: Option<(String, String, u64)>,
    /// The pictures shown before their marks were part of them.
    pub(super) undrawn: Vec<Arc<RenderImage>>,
}

impl FeedbackLeaving {
    /// Puts what was drawn in the pixels of each picture: from here on the hidden original is nowhere.
    fn burn_marks(&mut self) -> Result<(), String> {
        for shot in self.shots.iter_mut().filter(|s| !s.marks.is_empty()) {
            let (data_url, thumb) = shot_marks::burn(&shot.data_url, &shot.marks)?;
            shot.data_url = data_url;
            self.undrawn.push(std::mem::replace(&mut shot.thumb, thumb));
            shot.marks.clear();
        }
        Ok(())
    }

    /// Its pictures, to be let go of by the window.
    fn pictures(self) -> impl Iterator<Item = Arc<RenderImage>> {
        self.undrawn.into_iter().chain(self.shots.into_iter().map(|s| s.thumb))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupModalMode {
    Create,
    AddMembers { group_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActiveView {
    Door,
    /// Signed in, no room opened yet: the lobby opens as soon as the place sends its rooms.
    Place,
    Room { channel_id: String, read_only: bool },
    Dm { with: String },
    Settings,
    /// The home of faces: friends in voice by room, then online, then offline. No column.
    Home,
    /// Full-pane public server directory (`/list`), opened from the left rail above crates.
    Discover,
    /// In-client Loot & Inventory screen (unbox Rooftop lootboxes + manage collectible badges).
    Loot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LootPhase {
    #[default]
    Idle,
    Shaking,
    Cracked,
    Revealed,
}

/// Sort mode for the Messages sidebar: default Recent (unread + newest messages) vs Presence (voice/online/offline).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MessagesSort {
    #[default]
    Recent,
    Presence,
}

/// A voice to enter as soon as a space welcomes us.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PendingVoice {
    /// A room by its id (« Revenir », the usual room).
    Id(String),
    /// A room by its name (a friend's room, as the friends' service says it).
    Name(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DoorStep {
    Email,
    Code,
    Pseudo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsTab {
    Profile,
    AudioVideo,
    Notifications,
    Appearance,
    Agent,
    Account,
}

#[derive(Debug, Clone)]
pub struct WebhookSecretReveal {
    pub channel: String,
    pub id: String,
    pub url: String,
    pub github_url: String,
    pub rotated: bool,
}

/// The two tabs at the top of the left column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeftTab {
    Rooms,
    Friends,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoardTab {
    Gifs,
    Emoji,
    Soundbox,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModalKind {
    PickerBoard(BoardTab),
    ScreenPicker,
    /// « Nouveau salon »: a text or voice room, or a category, new or renamed (`RooftopApp::room_draft`).
    CreateRoom,
    /// Name and colour (`#RRGGBB` or empty) of a folder of servers, kept only once confirmed.
    SpaceFolder { id: String, color: String },
    /// « Ajouter un espace »: create a new space or join one via an invite link.
    AddSpace,
    /// First-launch onboarding: ask whether to join a server or create one.
    FirstLaunchChoice,
    ClipsLibrary,
    /// Trim, preview, save locally, or send a video clip directly into chat.
    VideoClip,
    Feedback,
    /// The question before leaving a server.
    LeaveSpace { slug: String, name: String },
    /// The last question before one's account is deleted.
    DeleteAccount,
    WhatsNew,
    /// The place's own settings for whoever leads it, all in one window: identity, roles, members, journal, delete.
    /// Framing its logo or its banner is a step of it.
    ServerOptions,
    /// Scheduled server events modal (list, RSVP, create/edit with recurrence & invites, and calendar linking).
    Events,
    /// The server's rules, read once on arrival (`ui::server_card`): « J'ai lu, j'entre ».
    ServerRules { server_url: String },
    /// Clickable member / friend profile card (banner, enlarged avatar, bio, all badges, roles, mutuals).
    /// `server_url` pins member-backed cards to the server they were opened on so switching servers closes stale cards.
    UserProfile {
        member_id: Option<String>,
        friend_id: Option<String>,
        server_url: Option<String>,
    },
    /// Create a new Group DM or add friends to an existing Group DM.
    GroupDm(GroupModalMode),
    /// A picture, a video, a PDF or a text over the whole window (`RooftopApp::viewing`).
    Viewer,
    /// Framing one's own photo.
    Report {
        account_id: String,
        target_name: String,
        /// The line it is about, if one: whether it is a private message, and its number.
        message: Option<(bool, u64)>,
        reason: String,
    },
    /// A room's settings, from its « ⋯ »: « Salon » and « Membres ».
    RoomSettings { channel: String },
}

/// Stable 64-bit scope key for a floating DM dock conversation so selections stay isolated per window.
pub(crate) fn dm_dock_scope_id(conv_id: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in conv_id.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

#[derive(Debug, Clone)]
pub struct InviteInfoCacheEntry {
    pub info: Option<ServerInfo>,
    pub fetched_at: Instant,
    pub in_flight: bool,
}

/// A choice of the Ctrl+K switcher: friends (with live voice join), live people in voice, rooms, spaces, or message search.
#[derive(Clone, Debug)]
pub enum SwitchChoice {
    Friend {
        id: String,
        name: String,
        room: Option<String>,
        base: Option<String>,
        online: bool,
        status: chrome::AvatarStatus,
        avatar: Option<String>,
    },
    VoiceMember {
        name: String,
        room_id: String,
        room_name: String,
        status: chrome::AvatarStatus,
        avatar: Option<String>,
    },
    Room {
        id: String,
        name: String,
        voice_count: usize,
        friends_in: usize,
        topic: Option<String>,
    },
    /// A space of ours (`slug`, name), « Tes espaces » or « Récents » (`recent`).
    Space(String, String, bool),
    Search(String),
}

/// Scope chosen in the message search popover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MsgSearchScopeMode {
    /// Current server (in a server view) or current DM/group (in a DM view).
    #[default]
    Current,
    /// All readable DMs & groups.
    AllDms,
    /// All readable DMs, groups, and servers.
    Everywhere,
}

/// Optional cross-DM / cross-server routing & label metadata for a message search hit.
#[derive(Debug, Clone)]
pub struct MsgSearchOrigin {
    pub server_name: Option<String>,
    pub server_url: Option<String>,
    pub chat_name: String,
    pub parent_channel_id: Option<String>,
    /// Underlying channel id when the search row's `channel` carries a server-qualified dedup key.
    pub target_channel: String,
}

/// What a search of the place's texts found: the latest first, the words to light up.
pub struct MsgSearchFound {
    pub messages: Vec<crate::protocol::Message>,
    pub more: bool,
    pub words: Vec<String>,
}

/// How far beyond the thread's view its list renders and measures rows: more than the 200 px at
/// which the edges ask for more lines, so those checks read real heights.
const CHAT_OVERDRAW: f32 = 600.0;

/// The largest message id the server reads as a number (JavaScript's safe integer).
const JS_SAFE_MAX: u64 = (1 << 53) - 1;

fn unix_now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in s.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

pub(super) fn friend_shown_name(f: &crate::home::FriendPerson) -> &str {
    f.display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&f.name)
}

#[derive(Debug, Clone)]
pub struct TranslatedMsgEntry {
    pub source_text: String,
    pub target: String,
    pub text: String,
    pub same_language: bool,
    pub show_original: bool,
    pub is_e2ee: bool,
}

pub(crate) use crate::theme::rooftop_ui_font;

/// A voice room somewhere: its space's address, its id, and how we say it (« Guild · Général »).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceSpot {
    pub url: String,
    pub channel: String,
    pub label: String,
}

/// « Nora », « Nora et Liam », « Nora, Liam et Nox »; past three, « et 4 autres ».
pub fn names_list(names: &[String], w: Words) -> String {
    let and = w.t("et", "and");
    match names.len() {
        0 => String::new(),
        1 => names[0].clone(),
        2 | 3 => format!("{} {and} {}", names[..names.len() - 1].join(", "), names[names.len() - 1]),
        4 => format!("{} {and} 1 {}", names[..3].join(", "), w.t("autre", "other")),
        n => format!("{} {and} {} {}", names[..3].join(", "), n - 3, w.t("autres", "others")),
    }
}

#[derive(Debug, Clone)]
pub struct RebootCountdownState {
    pub server_at: u64,
    pub deadline: Instant,
    pub total_secs: u32,
    pub reconnecting: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxTab {
    Unread,
    Mentions,
    Bookmarks,
}

#[derive(Clone, Debug)]
pub struct HoveredLivePreview {
    pub channel_id: String,
    pub member_id: String,
    pub member_name: String,
    pub anchor: Option<gpui::Bounds<gpui::Pixels>>,
}

/// Tracks peers already seated in our active voice room across a signaling WS reconnect so
/// a server restart without snapshot never spams false "joined" chimes when peers trickle back.
#[derive(Clone, Debug)]
pub(in crate::ui) struct VoiceReconnectQuiet {
    pub channel: String,
    pub peers: HashSet<String>,
    pub until: Instant,
}

impl VoiceReconnectQuiet {
    pub fn consume(&mut self, channel: &str, member_id: &str, now: Instant) -> bool {
        self.channel == channel && now < self.until && self.peers.remove(member_id)
    }
}

impl RooftopApp {
    pub(in crate::ui) fn cleanup_e2ee_temp_files(&mut self) {
        for path in self.e2ee_temp_files.drain(..) {
            let _ = std::fs::remove_file(&path);
        }
        if let Some(dir) = self.e2ee_temp_dir.take() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

impl Drop for RooftopApp {
    fn drop(&mut self) {
        self.watch_host.shutdown_sync();
        self.cleanup_e2ee_temp_files();
        let _ = self.media_cmd_tx.send(MediaCommand::StopMicTest);
        let _ = self.media_cmd_tx.send(MediaCommand::Leave);
        let _ = self.net_cmd_tx.send(NetCommand::Voice(None));
        let _ = self.net_cmd_tx.send(NetCommand::Disconnect);
    }
}

#[cfg(test)]
mod tests;

pub(crate) fn preferred_inbox_tab(current: InboxTab, unread: u32, mentions: u32) -> InboxTab {
    if mentions > 0 && unread == 0 {
        InboxTab::Mentions
    } else if unread > 0 && mentions == 0 && current == InboxTab::Mentions {
        InboxTab::Unread
    } else if current == InboxTab::Bookmarks && (unread > 0 || mentions > 0) {
        if mentions > 0 {
            InboxTab::Mentions
        } else {
            InboxTab::Unread
        }
    } else {
        current
    }
}

/// The conversation on screen when the app was closed, open again in Messages at the next start.
fn startup_cache_open_dm(active_kind: &str, last_dm: Option<&str>) -> Option<String> {
    last_dm.filter(|id| active_kind == "dm" && !id.is_empty()).map(str::to_string)
}

/// The view to wait on, once signed in, while what was open before an update comes back.
/// Home stays Home, never `ActiveView::Place` (which would auto-open a room).
fn view_while_resuming(resume_kind: &str) -> ActiveView {
    match resume_kind {
        "settings" => ActiveView::Settings,
        "home" | "hall" | "dm" => ActiveView::Home,
        _ => ActiveView::Place,
    }
}

/// Server refusals a person can act on, in words (a refused rename must not pass unnoticed).
/// Now, in ms since the epoch: what the server's `until` (pauses) is counted in.
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod first_launch_choice_tests;

#[cfg(test)]
mod feedback_isolation_tests;

#[cfg(test)]
mod composer_input_tests;

#[cfg(test)]
mod msg_selection_tests;

#[cfg(test)]
mod notify_tests;

#[cfg(test)]
mod mentions_tests;

#[cfg(test)]
mod call_tests;

#[cfg(test)]
mod updates_tests;

/// Adaptive backing color for uploaded transparent room/server icons that would otherwise vanish
/// against the active theme surface (e.g. a black GitHub Octocat PNG on dark/OLED themes, or a
/// white transparent logo on light Paper theme). Returns `None` for normal/colorful/opaque icons.
pub(crate) fn icon_contrast_plate(tone: crate::assets::ImageTone, t: crate::theme::ThemeTokens) -> Option<u32> {
    match (tone, t.is_light) {
        (crate::assets::ImageTone::DarkOnTransparent, false) => Some(0xECEEF2),
        (crate::assets::ImageTone::LightOnTransparent, true) => Some(0x1C1E24),
        _ => None,
    }
}
