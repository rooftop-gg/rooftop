//! What the app sends.
use super::*;

/// This desktop app, as told to a server at hello.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DeviceHint {
    pub kind: &'static str,
    pub os: &'static str,
    pub engine: &'static str,
    pub version: String,
}

impl DeviceHint {
    pub fn this_app() -> Self {
        Self { kind: "desktop", os: std::env::consts::OS, engine: "rust", version: app_version().to_string() }
    }
}

/// Sort order for server message search (`shared/search.ts`).
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchSort {
    #[default]
    Newest,
    Oldest,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ClientMessage {
    Hello {
        protocol: u32,
        key: PublicKey,
        signature: String,
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        password: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        invite: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        admin: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        account: Option<String>,
        /// What runs this client (same shape as the front desk's `DeviceHint`): the version drives server rules.
        device: DeviceHint,
        /// One-shot explicit user rejoin intent for the shared hub after leaving; never sent on background reconnects.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        rejoin: bool,
    },
    Voice {
        state: Option<VoiceState>,
        /// Where we already were, said again (a reconnect, a mute): it never takes the call from another device of ours.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        resume: bool,
    },
    Media,
    Mls {
        channel: String,
        #[serde(flatten)]
        op: crate::mls::MlsClientOp,
    },
    /// Serialize-only encrypted Place message frame (`ClientMessage` intentionally does NOT derive `Deserialize`).
    /// Attachment `spoiler` and `alt` metadata stay inside the encrypted MLS payload (`E2eeAttachmentDescriptor`)
    /// rather than plaintext `fileMeta` so zero attachment descriptions leak to the server.
    #[serde(rename = "say")]
    SayEncrypted {
        channel: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        files: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reply: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        nonce: Option<String>,
        #[serde(skip_serializing_if = "std::ops::Not::not", default)]
        quiet: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        persona: Option<crate::profiles::MessagePersona>,
        e2ee: crate::e2ee::EncryptedMessageEnvelope,
    },
    #[serde(rename = "edit")]
    EditEncrypted {
        message: u64,
        text: String,
        e2ee: crate::e2ee::EncryptedMessageEnvelope,
    },
    #[serde(rename = "channel")]
    CreateEncryptedChannel {
        op: String,
        name: String,
        kind: String,
        closed: bool,
        encrypted: bool,
        #[serde(skip_serializing_if = "Option::is_none", rename = "categoryId")]
        category_id: Option<String>,
    },
    E2ee {
        #[serde(flatten)]
        op: crate::e2ee::E2eeClientOp,
    },
    Say {
        channel: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        files: Option<Vec<String>>,
        #[serde(rename = "fileMeta", skip_serializing_if = "Option::is_none")]
        file_meta: Option<std::collections::HashMap<String, FileAttachmentMeta>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reply: Option<u64>,
        /// Our own name for this send (`outbox.rs`): the same send come again is written once.
        #[serde(skip_serializing_if = "Option::is_none")]
        nonce: Option<String>,
        /// A reply that does not tell the one it answers (« @ prévenir » turned off).
        #[serde(skip_serializing_if = "std::ops::Not::not", default)]
        quiet: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        persona: Option<crate::profiles::MessagePersona>,
    },
    React {
        message: u64,
        emoji: String,
    },
    Typing {
        channel: String,
    },
    Unsay {
        message: u64,
    },
    /// `/delete N`: a text channel's last N messages (1 to `PURGE_MAX`), for whoever may manage messages there.
    Purge {
        channel: String,
        count: u32,
    },
    /// New words for one's own message (`shared/protocol.ts`).
    Edit {
        message: u64,
        text: String,
    },
    /// Search the texts one may read (`shared/search.ts` says how it is read), paginated by `before` and ordered by `sort`.
    Search {
        q: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        before: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sort: Option<SearchSort>,
    },
    /// The latest page, or older than `before`, newer than `after`, or the one `around` a message.
    History {
        channel: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        before: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        after: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        around: Option<u64>,
    },
    /// Read up to this message, on this device: the mark is the member's, on every device.
    Read {
        channel: String,
        #[serde(rename = "upTo")]
        up_to: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        rewind: Option<bool>,
    },
    /// Every text channel of the place read (« Tout marquer comme lu »).
    Readall,
    Channel {
        op: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ephemeral: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tag: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        readonly: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "noInvite")]
        no_invite: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        closed: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "muteOnJoin")]
        mute_on_join: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "micLocked")]
        mic_locked: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "modKickOnly")]
        mod_kick_only: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ids: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "categoryId")]
        category_id: Option<Option<String>>,
    },
    Category {
        op: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ids: Option<Vec<String>>,
    },
    Role {
        op: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        badge: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        hoist: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        perms: Option<u32>,
        #[serde(rename = "permsV2", skip_serializing_if = "Option::is_none")]
        perms_v2: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ids: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        member: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "roleIds")]
        role_ids: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        channel: Option<String>,
        /// The « Accès » tab: who comes in (`all`, `roles`, `key`), then one box: its bit and whether it is ticked.
        #[serde(skip_serializing_if = "Option::is_none")]
        who: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        perm: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        on: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "targetKind")]
        target_kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "targetId")]
        target_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        allow: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        deny: Option<u32>,
    },
    Topic {
        channel: String,
        topic: String,
    },
    /// A room's options, each field present a change: guests turned away, its pinned
    /// message (`null` unpins), its picture (`Some(Some(id))` sets, `Some(None)` removes), or old modes.
    Roomcfg {
        channel: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        closed: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        grant: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        revoke: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "rotateKey")]
        rotate_key: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        readonly: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "noInvite")]
        no_invite: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "muteOnJoin")]
        mute_on_join: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "micLocked")]
        mic_locked: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "modKickOnly")]
        mod_kick_only: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        bitrate: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pin: Option<Option<u64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        unpin: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        image: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        bg: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        banner: Option<Option<String>>,
    },
    /// Unlock a private room using its secret invite code (`#r=<id>&rk=<key>`).
    #[serde(rename = "room_unlock")]
    RoomUnlock {
        channel: String,
        key: String,
    },
    /// Synchronized Watch Together (YouTube IFrame player) controls & shared queue.
    Watch {
        channel: String,
        op: String,
        #[serde(skip_serializing_if = "Option::is_none", rename = "videoId")]
        video_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        live: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "atMs")]
        at_ms: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "itemId")]
        item_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "hostOnly")]
        host_only: Option<bool>,
    },
    Radio {
        channel: String,
        op: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "presetId")]
        preset_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        genre: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "hostOnly")]
        host_only: Option<bool>,
    },
    /// A room's pinned messages, to list them.
    Pins {
        channel: String,
        /// Opened by the reader (counted as a panel shown), not asked again as its pins change.
        #[serde(skip_serializing_if = "Option::is_none")]
        shown: Option<bool>,
    },
    /// Room moderation (`shared/protocol.ts` `room`): mod, unmod, kick, ban, unban, transfer, mute, unmute, pause,
    /// unpause. `minutes` for a pause (PAUSE_MINUTES), `purge` for a ban that wipes their last 24 h.
    Room {
        op: String,
        channel: String,
        member: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        minutes: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        purge: Option<bool>,
    },
    /// Place-level moderation (`remove`, `ban`, `unban`, `ban-note`, `mod`, `unmod`, `transfer`).
    Moderate {
        op: String,
        member: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    /// The place's own settings, for its admin (`server/place/messages/settings.ts` `server`): each field present is a change.
    Server {
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        icon: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        about: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "newInvite")]
        new_invite: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        remove: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        access: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tags: Option<Vec<String>>,
        /// The picture across the top of its card: `Some(None)` takes it away.
        #[serde(skip_serializing_if = "Option::is_none")]
        banner: Option<Option<String>>,
        /// Its own address on the web; `""` takes it away.
        #[serde(skip_serializing_if = "Option::is_none")]
        site: Option<String>,
        /// Its rules, one line each; empty takes them away.
        #[serde(skip_serializing_if = "Option::is_none")]
        rules: Option<Vec<String>>,
    },
    /// Custom server emoji CRUD (place owner or staff).
    Emoji {
        op: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", rename = "fileId")]
        file_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Move {
        member: String,
        channel: String,
    },
    Rename {
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        member: Option<String>,
    },
    SetMood {
        member: String,
        mood: String,
    },
    Avatar {
        file: Option<String>,
    },
    Profile {
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        avatar: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        mood: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<Option<String>>,
    },
    Report {
        why: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        member: Option<String>,
        /// The room it was in, for a member reported from a room: it reaches that room's owner and mods.
        #[serde(skip_serializing_if = "Option::is_none")]
        channel: Option<String>,
        /// Short reason required on profile-only reports (when `message` is None).
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        /// Optional request nonce echoed back on `reported` and report `error` frames.
        #[serde(skip_serializing_if = "Option::is_none")]
        nonce: Option<String>,
    },
    /// A room's open reports, for its owner and mods: answered `reports`.
    Reports {
        channel: String,
    },
    /// What the owner or a mod does with a report: `delete` the message, `pause` its author (`minutes`), `dismiss`.
    ReportAct {
        id: u64,
        act: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        minutes: Option<u32>,
    },
    /// A room's moderation log, newest first: its owner and mods alone. Answered `modlog`.
    Modlog {
        channel: String,
    },
    Wizz {
        channel: String,
    },
    Sound {
        channel: String,
        sound: PlayedSound,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        streamed: Option<bool>,
    },
    /// Room owner's incoming webhook management (list, create, update, rotate, test, delete).
    Webhooks {
        channel: String,
    },
    WebhookCreate {
        channel: String,
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        avatar: Option<String>,
        #[serde(rename = "githubSecret", skip_serializing_if = "Option::is_none")]
        github_secret: Option<String>,
    },
    WebhookUpdate {
        channel: String,
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        avatar: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        enabled: Option<bool>,
        #[serde(rename = "githubSecret", skip_serializing_if = "Option::is_none")]
        github_secret: Option<Option<String>>,
    },
    WebhookRotate {
        channel: String,
        id: String,
    },
    WebhookTest {
        channel: String,
        id: String,
    },
    WebhookDelete {
        channel: String,
        id: String,
    },
    /// Scheduled server events: list, create, update, delete, RSVP, targeted invite, and personal iCalendar feed link.
    Events,
    EventCreate {
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(rename = "startAt")]
        start_at: u64,
        #[serde(rename = "endAt", skip_serializing_if = "Option::is_none")]
        end_at: Option<u64>,
        #[serde(rename = "locationKind")]
        location_kind: String,
        #[serde(rename = "channelId", skip_serializing_if = "Option::is_none")]
        channel_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        recurrence: Option<EventRecurrence>,
        #[serde(rename = "invitedMemberIds", skip_serializing_if = "Option::is_none")]
        invited_member_ids: Option<Vec<String>>,
        #[serde(rename = "invitedRoleIds", skip_serializing_if = "Option::is_none")]
        invited_role_ids: Option<Vec<String>>,
        #[serde(rename = "shareChannelId", skip_serializing_if = "Option::is_none")]
        share_channel_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        location: Option<String>,
    },
    #[serde(rename = "event_update")]
    EventUpdate {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(rename = "startAt", skip_serializing_if = "Option::is_none")]
        start_at: Option<u64>,
        #[serde(rename = "endAt", skip_serializing_if = "Option::is_none")]
        end_at: Option<u64>,
        #[serde(rename = "locationKind", skip_serializing_if = "Option::is_none")]
        location_kind: Option<String>,
        #[serde(rename = "channelId", skip_serializing_if = "Option::is_none")]
        channel_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        location: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        recurrence: Option<Option<EventRecurrence>>,
        #[serde(rename = "invitedMemberIds", skip_serializing_if = "Option::is_none")]
        invited_member_ids: Option<Vec<String>>,
        #[serde(rename = "invitedRoleIds", skip_serializing_if = "Option::is_none")]
        invited_role_ids: Option<Vec<String>>,
        #[serde(rename = "cancelOccurrenceAt", skip_serializing_if = "Option::is_none")]
        cancel_occurrence_at: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status: Option<String>,
    },
    #[serde(rename = "event_delete")]
    EventDelete {
        id: String,
    },
    #[serde(rename = "event_rsvp")]
    EventRsvp {
        id: String,
        status: String,
    },
    #[serde(rename = "event_invite")]
    EventInvite {
        id: String,
        #[serde(rename = "memberIds", skip_serializing_if = "Option::is_none")]
        member_ids: Option<Vec<String>>,
        #[serde(rename = "roleIds", skip_serializing_if = "Option::is_none")]
        role_ids: Option<Vec<String>>,
        #[serde(rename = "channelId", skip_serializing_if = "Option::is_none")]
        channel_id: Option<String>,
    },
    #[serde(rename = "event_calendar_token")]
    EventCalendarToken {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        rotate: bool,
    },
    /// Leaving (sign-out or quit): may the server want a rating first? Answered `rate_ask` or `rate_none`.
    RateCheck,
    /// A 0-5 rating of the session the server asked about (`ask`); sent again with `reasons` / `text` when given.
    Rate {
        ask: String,
        score: u8,
        #[serde(skip_serializing_if = "Option::is_none")]
        reasons: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    /// The rating card went away without a score.
    RateSkip {
        ask: String,
    },
    /// Update server-level voice/AFK settings (place owner or staff).
    Settings {
        #[serde(default, rename = "afkChannelId", skip_serializing_if = "Option::is_none")]
        afk_channel_id: Option<Option<String>>,
        #[serde(default, rename = "afkTimeoutSecs", skip_serializing_if = "Option::is_none")]
        afk_timeout_secs: Option<u32>,
    },
    /// Heartbeat ping from a seated voice client reporting active speech/interaction to reset the server AFK timer.
    VoiceActivity,
    Ping,
    /// Reports whether this pooled socket is currently on screen (`true`) or parked warm (`false`).
    Viewing {
        on: bool,
    },
}

impl ClientMessage {
    /// A room op on someone with nothing more to say (no pause length, reason or purge).
    pub fn room(op: impl Into<String>, channel: impl Into<String>, member: impl Into<String>) -> Self {
        ClientMessage::Room { op: op.into(), channel: channel.into(), member: member.into(), minutes: None, reason: None, purge: None }
    }

    pub fn role_base(op: impl Into<String>) -> Self {
        ClientMessage::Role {
            op: op.into(),
            id: None,
            name: None,
            color: None,
            badge: None,
            hoist: None,
            perms: None,
            perms_v2: None,
            ids: None,
            member: None,
            role_ids: None,
            channel: None,
            who: None,
            perm: None,
            on: None,
            target_kind: None,
            target_id: None,
            allow: None,
            deny: None,
        }
    }

    pub fn role_create(name: impl Into<String>, color: impl Into<String>, badge: Option<String>, hoist: bool) -> Self {
        let mut msg = Self::role_base("create");
        if let ClientMessage::Role { name: n, color: c, badge: b, hoist: h, .. } = &mut msg {
            *n = Some(name.into());
            *c = Some(color.into());
            *b = badge;
            *h = Some(hoist);
        }
        msg
    }

    pub fn role_create_with_perms(
        name: impl Into<String>,
        color: impl Into<String>,
        badge: Option<String>,
        hoist: bool,
        perms: u32,
    ) -> Self {
        let mut msg = Self::role_create(name, color, badge, hoist);
        if let ClientMessage::Role { perms: p, perms_v2: v2, .. } = &mut msg {
            *p = Some(perms);
            *v2 = Some(true);
        }
        msg
    }

    pub fn role_update_look(id: impl Into<String>, color: Option<String>, hoist: Option<bool>) -> Self {
        let mut msg = Self::role_base("update");
        if let ClientMessage::Role { id: rid, color: c, hoist: h, .. } = &mut msg {
            *rid = Some(id.into());
            *c = color;
            *h = hoist;
        }
        msg
    }

    /// A role's rights, all of them at once, as the site sends them (`{ t: 'role', op: 'update', id, perms }`).
    pub fn role_update_perms(id: impl Into<String>, perms: u32) -> Self {
        let mut msg = Self::role_base("update");
        if let ClientMessage::Role { id: rid, perms: p, perms_v2: v2, .. } = &mut msg {
            *rid = Some(id.into());
            *p = Some(perms);
            *v2 = Some(true);
        }
        msg
    }

    /// A role's new name (`{ t: 'role', op: 'update', id, name }`).
    pub fn role_rename(id: impl Into<String>, name: impl Into<String>) -> Self {
        let mut msg = Self::role_base("update");
        if let ClientMessage::Role { id: rid, name: n, .. } = &mut msg {
            *rid = Some(id.into());
            *n = Some(name.into());
        }
        msg
    }

    pub fn role_delete(id: impl Into<String>) -> Self {
        let mut msg = Self::role_base("delete");
        if let ClientMessage::Role { id: rid, .. } = &mut msg {
            *rid = Some(id.into());
        }
        msg
    }

    pub fn role_assign(member: impl Into<String>, role_ids: Vec<String>) -> Self {
        let mut msg = Self::role_base("assign");
        if let ClientMessage::Role { member: m, role_ids: r, .. } = &mut msg {
            *m = Some(member.into());
            *r = Some(role_ids);
        }
        msg
    }

    /// Who comes into a room: `all`, `roles` or `key`.
    pub fn role_access(channel: impl Into<String>, who: &str) -> Self {
        let mut msg = Self::role_base("access");
        if let ClientMessage::Role { channel: ch, who: w, .. } = &mut msg {
            *ch = Some(channel.into());
            *w = Some(who.to_string());
        }
        msg
    }

    /// One box of a room's « Accès » grid: a role's (or the guests') line, one of the four bits, ticked or not.
    pub fn role_cell(channel: impl Into<String>, target: impl Into<String>, perm: u32, on: bool) -> Self {
        let mut msg = Self::role_base("cell");
        if let ClientMessage::Role { channel: ch, target_id: tid, perm: p, on: o, .. } = &mut msg {
            *ch = Some(channel.into());
            *tid = Some(target.into());
            *p = Some(perm);
            *o = Some(on);
        }
        msg
    }
}

pub const VOICE_BITRATE_DEFAULT: u32 = 64_000;

pub const VOICE_BITRATE_MIN: u32 = 8_000;

pub const VOICE_BITRATE_MAX: u32 = 384_000;

pub const VOICE_BITRATE_PRESETS: &[u32] = &[32_000, 64_000, 96_000, 128_000, 256_000, 384_000];

pub const REPORT_DETAIL_MIN: usize = 5;

pub const REPORT_DETAIL_MAX: usize = 400;
