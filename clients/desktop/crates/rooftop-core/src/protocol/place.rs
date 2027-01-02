//! A server and what is in it: voice, info, radio, watching, categories, roles, rooms, the log, reports, members.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VoiceState {
    pub channel: String,
    pub muted: bool,
    pub deafened: bool,
    #[serde(default, rename = "serverDeafened", skip_serializing_if = "Option::is_none")]
    pub server_deafened: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listen: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cam: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen: Option<bool>,
    /// The layers their screen goes out in, smallest first (« 360p30,720p60 »).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layers: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reconnecting: Option<bool>,
    /// Peer opted out of having their voice included in other members' local recordings and clips.
    #[serde(default, rename = "noClips", skip_serializing_if = "Option::is_none")]
    pub no_clips: Option<bool>,
    /// Peer is actively recording this voice room locally.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording: Option<bool>,
}

/// One regional LiveKit media server advertised by multi-region Rooftop hosts (`shared/protocol/voice.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VoiceRegion {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerInfo {
    pub app: String,
    pub protocol: u32,
    pub name: String,
    #[serde(default)]
    pub password: bool,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub about: Option<String>,
    /// The picture across the top of its card (a file of its own).
    #[serde(default)]
    pub banner: Option<String>,
    /// Its own address on the web.
    #[serde(default)]
    pub site: Option<String>,
    /// Its rules, read once on arrival and again when they change.
    #[serde(default)]
    pub rules: Option<Vec<String>>,
    #[serde(default)]
    pub online: Option<u32>,
    /// How many are in voice there now.
    #[serde(default)]
    pub voice: Option<u32>,
    #[serde(default)]
    pub members: Option<u32>,
    #[serde(default)]
    pub rooms: Option<u32>,
    #[serde(default)]
    pub open: Option<bool>,
    #[serde(default)]
    pub removable: Option<bool>,
    /// Someone new comes in only with an invitation: the place has a link its admin can change.
    #[serde(default)]
    pub invitation: Option<bool>,
    #[serde(default)]
    pub access: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub translate: bool,
    #[serde(default, rename = "afkChannelId")]
    pub afk_channel_id: Option<String>,
    #[serde(default, rename = "afkTimeoutSecs")]
    pub afk_timeout_secs: Option<u32>,
    /// Whether GIF search is enabled on this server (defaults to true when omitted by older servers).
    #[serde(default = "default_true_flag")]
    pub gifs: bool,
    /// Selectable voice SFU regions when 2+ regional media nodes are configured (empty on single-region servers).
    #[serde(default)]
    pub regions: Vec<VoiceRegion>,
    /// True only on single self-hosted VPS instances (`!hosted && !adminExtension`); omitted on hosted multi-tenant servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub standalone: Option<bool>,
    /// Effective max bytes allowed per uploaded public file on this server (default 1100 MiB).
    #[serde(default, rename = "uploadMaxBytes", skip_serializing_if = "Option::is_none")]
    pub upload_max_bytes: Option<u64>,
}

/// Server-configured per-file upload size limit returned by `/api/server/hosting` (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingUploadLimit {
    pub max_mb: u32,
    pub max_bytes: u64,
    #[serde(default)]
    pub source: String,
}

/// Login methods enabled on a standalone self-hosted server (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingAuthMethods {
    pub email_code: bool,
    pub email_password: bool,
    pub passkey: bool,
    #[serde(default)]
    pub source: String,
}

/// Non-secret SMTP settings returned by `/api/server/hosting` (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingSmtpConfig {
    pub configured: bool,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub secure: bool,
    #[serde(default, rename = "requireTLS")]
    pub require_tls: Option<bool>,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub has_pass: bool,
    #[serde(default)]
    pub from: String,
}

/// One voice SFU node status entry in `/api/server/hosting` (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingVoiceNode {
    pub id: String,
    pub label: String,
    pub up: bool,
    #[serde(default)]
    pub latency_ms: Option<i64>,
    #[serde(default)]
    pub rooms: u32,
    #[serde(default)]
    pub participants: u32,
}

/// One local account in a standalone self-hosted server's `accounts.db` (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingAccount {
    pub id: String,
    pub name: String,
    pub email: String,
    pub created_at: u64,
    pub role: String,
    pub banned: bool,
    pub online: bool,
}

/// Live container status in `/api/server/hosting` (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingHealth {
    pub online: u32,
    pub voice: u32,
    #[serde(default)]
    pub streaming: u32,
    pub accounts: u32,
    #[serde(default = "default_true_flag")]
    pub voice_ready: bool,
    #[serde(default)]
    pub voice_nodes: Vec<HostingVoiceNode>,
}

/// Full snapshot returned by `GET /api/server/hosting` on standalone self-hosted servers (`shared/protocol/rooms.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostingSnapshot {
    pub version: String,
    pub url: String,
    pub upgrade_command: String,
    pub auth_methods: HostingAuthMethods,
    pub smtp: HostingSmtpConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload_limit: Option<HostingUploadLimit>,
    pub health: HostingHealth,
    pub accounts: Vec<HostingAccount>,
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrontInfo {
    pub app: String,
    pub protocol: u32,
    pub places: String,
    #[serde(default)]
    pub main: Option<String>,
    #[serde(default)]
    pub translate: bool,
    /// Whether the front has GIFs to offer (true when an older one does not say).
    #[serde(default = "default_true_flag")]
    pub gifs: bool,
    /// Effective max bytes allowed per uploaded public file on this host (default 1100 MiB).
    #[serde(default, rename = "uploadMaxBytes", skip_serializing_if = "Option::is_none")]
    pub upload_max_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RadioState {
    pub url: String,
    #[serde(default, rename = "presetId")]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub by: String,
    #[serde(default, rename = "hostOnly")]
    pub host_only: Option<bool>,
    #[serde(default, rename = "startedAt")]
    pub started_at: u64,
}

/// The most items a room's Watch queue holds (`WATCH_QUEUE_MAX` in `shared/watch.ts`).
pub const WATCH_QUEUE_MAX: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WatchQueueItem {
    pub id: String,
    #[serde(rename = "videoId")]
    pub video_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub title: String,
    #[serde(rename = "addedBy")]
    pub added_by: String,
    #[serde(default)]
    pub live: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WatchState {
    #[serde(rename = "videoId")]
    pub video_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub title: String,
    pub playing: bool,
    #[serde(rename = "atMs")]
    pub at_ms: u64,
    #[serde(rename = "updatedAt")]
    pub updated_at: u64,
    #[serde(default)]
    pub live: Option<bool>,
    pub by: String,
    #[serde(default, rename = "hostOnly")]
    pub host_only: Option<bool>,
    #[serde(default)]
    pub queue: Vec<WatchQueueItem>,
}

/// Server-authoritative place-wide capabilities (`shared/protocol/rooms.ts` `PlaceCapabilities`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCapabilities {
    #[serde(default)]
    pub manage_channels: bool,
    #[serde(default)]
    pub manage_roles: bool,
    #[serde(default)]
    pub manage_server: bool,
    #[serde(default)]
    pub manage_afk: bool,
    #[serde(default)]
    pub manage_emojis: bool,
    #[serde(default)]
    pub view_audit_log: bool,
    #[serde(default)]
    pub ban_members: bool,
    #[serde(default)]
    pub remove_members: bool,
    #[serde(default)]
    pub delete_server: bool,
    #[serde(default)]
    pub transfer_server: bool,
    #[serde(default)]
    pub create_invite: bool,
    #[serde(default)]
    pub rename_others: bool,
    #[serde(default)]
    pub set_others_mood: bool,
    #[serde(default)]
    pub manage_events: bool,
}

/// Optional recurrence rule on a scheduled server event (`shared/protocol/events.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EventRecurrence {
    pub freq: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cancelled_dates: Vec<u64>,
}

/// One member's RSVP response on a server event (`going`, `interested`, `declined`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EventRsvp {
    pub member_id: String,
    pub status: String,
    #[serde(default)]
    pub at: u64,
}

/// Scheduled server event (`shared/protocol/events.ts`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerEvent {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub start_at: u64,
    pub end_at: u64,
    pub location_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recurrence: Option<EventRecurrence>,
    pub status: String,
    pub created_by: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub invited_member_ids: Vec<String>,
    #[serde(default)]
    pub invited_role_ids: Vec<String>,
    #[serde(default)]
    pub rsvps: Vec<EventRsvp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_start_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_end_at: Option<u64>,
}

impl ServerEvent {
    pub fn is_upcoming_or_live(&self) -> bool {
        if self.status == "cancelled" || self.status == "ended" {
            return false;
        }
        if self.status == "live" {
            return true;
        }
        self.next_start_at.is_some() || self.end_at > 0
    }

    pub fn effective_start(&self) -> u64 {
        self.next_start_at.unwrap_or(self.start_at)
    }

    pub fn effective_end(&self) -> u64 {
        self.next_end_at.unwrap_or(self.end_at)
    }
}

/// Convert an `http(s)://` iCalendar feed URL into a `webcal://` URL for Apple Calendar / Outlook / Thunderbird.
pub fn webcal_url(ics_http_url: &str) -> String {
    if let Some(rest) = ics_http_url.strip_prefix("https://") {
        format!("webcal://{rest}")
    } else if let Some(rest) = ics_http_url.strip_prefix("http://") {
        format!("webcal://{rest}")
    } else {
        ics_http_url.to_string()
    }
}

/// Minimal percent-encoding for external calendar query parameters (RFC 3986 unreserved set).
pub fn percent_encode_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Server-authoritative per-channel capabilities (`shared/protocol/rooms.ts` `ChannelCapabilities`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChannelCapabilities {
    #[serde(default)]
    pub edit: bool,
    #[serde(default)]
    pub rename: bool,
    #[serde(default)]
    pub delete: bool,
    #[serde(default)]
    pub manage_access: bool,
    #[serde(default)]
    pub change_access_mode: bool,
    #[serde(default)]
    pub lock_with_key: bool,
    #[serde(default)]
    pub moderate: bool,
    #[serde(default)]
    pub manage_webhooks: bool,
    #[serde(default)]
    pub delete_others_msg: bool,
    #[serde(default)]
    pub purge_messages: bool,
    #[serde(default)]
    pub pin_messages: bool,
    #[serde(default)]
    pub write: bool,
    #[serde(default)]
    pub attach_files: bool,
    #[serde(default)]
    pub manage_room_mods: bool,
    #[serde(default)]
    pub permanent_lobby: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Category {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub position: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Role {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub badge: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub hoist: bool,
    #[serde(default)]
    pub perms: u32,
    #[serde(default, rename = "isDefault")]
    pub is_default: Option<bool>,
    #[serde(default, rename = "isSystem")]
    pub is_system: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChannelOverride {
    #[serde(rename = "targetKind")]
    pub target_kind: String,
    #[serde(rename = "targetId")]
    pub target_id: String,
    #[serde(default)]
    pub allow: u32,
    #[serde(default)]
    pub deny: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub position: i64,
    #[serde(default, rename = "categoryId")]
    pub category_id: Option<String>,
    #[serde(default)]
    pub ephemeral: Option<bool>,
    #[serde(default)]
    pub owner: Option<String>,
    /// A voice room's own text channel, by id: its chat, never found by name.
    #[serde(default, rename = "textId")]
    pub text_id: Option<String>,
    #[serde(default)]
    pub mods: Option<Vec<String>>,
    /// Member IDs who have already joined/visited this room (sent on shared hubs to scope `@mention`s).
    #[serde(default)]
    pub visitors: Option<Vec<String>>,
    #[serde(default)]
    pub bans: Option<Vec<String>>,
    /// Who a mod muted here: their mic stays off until a mod gives it back. To its owner and mods alone.
    #[serde(default)]
    pub hushed: Option<Vec<String>>,
    /// Who a mod server-deafened here: both mic and incoming voice stay off until lifted. To its owner and mods alone.
    #[serde(default, rename = "serverDeafened")]
    pub server_deafened: Option<Vec<String>>,
    /// Who put each ban (member id), so « Débannir » shows to who may lift it: sent to its owner and mods alone.
    #[serde(default, rename = "bannedBy")]
    pub banned_by: Option<std::collections::HashMap<String, String>>,
    #[serde(default)]
    pub readonly: Option<bool>,
    #[serde(default, rename = "noInvite")]
    pub no_invite: Option<bool>,
    #[serde(default, rename = "muteOnJoin")]
    pub mute_on_join: Option<bool>,
    #[serde(default, rename = "micLocked")]
    pub mic_locked: Option<bool>,
    #[serde(default, rename = "modKickOnly")]
    pub mod_kick_only: Option<bool>,
    #[serde(default)]
    pub watch: Option<WatchState>,
    #[serde(default)]
    pub radio: Option<RadioState>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default, rename = "pinnedMsg")]
    pub pinned_msg: Option<u64>,
    /// All of a room's pins, the latest pinned first (`pinned_msg` is the first).
    #[serde(default)]
    pub pins: Option<Vec<u64>>,
    /// How many reports wait in its « Reports » list: sent to its owner and mods alone.
    #[serde(default)]
    pub reports: Option<u32>,
    /// Who is paused here and until when (ms): all of them to its owner and mods, one's own to oneself.
    #[serde(default)]
    pub pauses: Option<std::collections::HashMap<String, u64>>,
    /// Who comes in (`shared/protocol.ts` `access`): `roles`, `key`, or everyone when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access: Option<String>,
    /// `access: "key"` as servers send it for apps from before it (and older servers alone).
    #[serde(default)]
    pub closed: Option<bool>,
    /// Member IDs admitted to this private room (owner and mods only).
    #[serde(default)]
    pub keys: Option<Vec<String>>,
    #[serde(default, rename = "hasRoomKey")]
    pub has_room_key: bool,
    /// Per-room secret invite code for private rooms (`#r=<id>&rk=<code>`).
    #[serde(default, rename = "inviteCode")]
    pub invite_code: Option<String>,
    #[serde(default)]
    pub topic: Option<String>,
    /// Epoch ms when the current voice session in this room started; omitted when nobody is in voice.
    #[serde(default, rename = "voiceStartedAt")]
    pub voice_started_at: Option<u64>,
    /// Opus audio bitrate in bps for this voice channel (8000–384000, default 64000).
    #[serde(default)]
    pub bitrate: Option<u32>,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub bg: Option<String>,
    #[serde(default)]
    pub banner: Option<String>,
    #[serde(default, rename = "stylePolicy")]
    pub style_policy: Option<String>,
    #[serde(default)]
    pub overrides: Option<Vec<ChannelOverride>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encrypted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caps: Option<ChannelCapabilities>,
}

/// One line of a room's moderation log (`shared/protocol.ts` ModLogEntry): who did what to whom, when. Kept 90 days.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ModLogEntry {
    pub id: u64,
    pub at: u64,
    pub actor: String,
    #[serde(rename = "actorName")]
    pub actor_name: String,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default, rename = "targetName")]
    pub target_name: Option<String>,
    pub action: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default, rename = "roomName")]
    pub room_name: Option<String>,
}

/// A report as a room's owner and mods see it (`shared/protocol.ts` RoomReport): never who made it.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct RoomReport {
    pub id: u64,
    pub at: u64,
    pub why: String,
    pub target: String,
    #[serde(rename = "targetName")]
    pub target_name: String,
    #[serde(default)]
    pub message: Option<u64>,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Member {
    #[serde(default, rename = "profileBanner", skip_serializing_if = "Option::is_none")]
    pub profile_banner: Option<String>,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub admin: bool,
    #[serde(default)]
    pub mod_role: Option<bool>,
    #[serde(default, rename = "mod")]
    pub is_mod: Option<bool>,
    /// Platform Owner on the shared hub: holds full owner rights in every hub room.
    #[serde(default, rename = "platformOwner")]
    pub platform_owner: Option<bool>,
    /// Verified Rooftop team member (visual anti-scam badge on all servers; grants zero private-server permissions).
    #[serde(default, rename = "rooftopTeam", skip_serializing_if = "Option::is_none")]
    pub rooftop_team: Option<bool>,
    /// Permanent Early Adopter '26 profile badge (account created strictly before 2027-01-01T00:00:00Z).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub early26: Option<bool>,
    /// Out 4 Blood achievement reward profile badge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub o4b: Option<bool>,
    /// Werewolf achievement reward profile badge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub werewolf: Option<bool>,
    /// Automated bot account (e.g. legacy or agent).
    #[serde(default)]
    pub bot: Option<bool>,
    #[serde(default)]
    pub banned: Option<bool>,
    /// Moderator-only editable comment explaining why this member is banned (omitted for non-moderators).
    #[serde(default, rename = "banNote", skip_serializing_if = "Option::is_none")]
    pub ban_note: Option<String>,
    #[serde(default)]
    pub online: bool,
    /// The status they chose on their account while online (`away` or `busy`); none when simply online.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub mood: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub handle: Option<String>,
    /// ES256-verified canonical account handle (never populated for guests or mutable server nicknames).
    #[serde(default, rename = "accountHandle", skip_serializing_if = "Option::is_none")]
    pub account_handle: Option<String>,
    #[serde(default)]
    pub player: Option<bool>,
    #[serde(default)]
    pub left: Option<bool>,
    #[serde(default, rename = "roleIds")]
    pub role_ids: Option<Vec<String>>,
    #[serde(default, rename = "clientVersion", skip_serializing_if = "Option::is_none")]
    pub client_version: Option<String>,
    #[serde(default)]
    pub voice: Option<VoiceState>,
}
