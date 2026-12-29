//! What the server sends.
use super::*;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ServerMessage {
    Challenge {
        nonce: String,
        info: ServerInfo,
    },
    RoomUnlocked {
        channel: String,
    },
    Welcome {
        me: String,
        info: ServerInfo,
        channels: Vec<Channel>,
        #[serde(default)]
        categories: Vec<Category>,
        #[serde(default)]
        roles: Vec<Role>,
        members: Vec<Member>,
        #[serde(default)]
        emojis: Vec<CustomEmoji>,
        #[serde(default)]
        events: Vec<ServerEvent>,
        #[serde(default)]
        upload: Option<String>,
        #[serde(default)]
        invite: Option<String>,
        #[serde(default)]
        staff: Option<bool>,
        #[serde(default)]
        caps: Option<PlaceCapabilities>,
    },
    Caps {
        caps: PlaceCapabilities,
    },
    Media {
        channel: String,
        url: String,
        token: String,
        #[serde(default, rename = "e2eeSuite")]
        e2ee_suite: Option<String>,
    },
    Mls {
        channel: String,
        #[serde(flatten)]
        op: crate::mls::MlsServerMsg,
    },
    E2ee {
        #[serde(flatten)]
        op: crate::e2ee::E2eeServerOp,
    },
    Member {
        member: Member,
    },
    Channels {
        channels: Vec<Channel>,
        #[serde(default)]
        categories: Option<Vec<Category>>,
    },
    Categories {
        categories: Vec<Category>,
    },
    Roles {
        roles: Vec<Role>,
    },
    Emojis {
        emojis: Vec<CustomEmoji>,
    },
    #[serde(rename = "events")]
    Events {
        #[serde(default)]
        events: Vec<ServerEvent>,
    },
    #[serde(rename = "event_calendar")]
    EventCalendar {
        #[serde(rename = "personalUrl")]
        personal_url: String,
        url: String,
    },
    #[serde(rename = "event_reminder")]
    EventReminder {
        #[serde(rename = "occurrenceStartAt", default)]
        occurrence_start_at: u64,
        event: ServerEvent,
        phase: String,
    },
    Watch {
        channel: String,
        #[serde(default)]
        watch: Option<WatchState>,
    },
    Radio {
        channel: String,
        #[serde(default)]
        radio: Option<RadioState>,
    },
    Info {
        info: ServerInfo,
    },
    /// The card's numbers again, on a timer (`numbers` in `shared/protocol.ts`).
    Numbers {
        online: u32,
        members: u32,
        voice: u32,
    },
    Message {
        message: Message,
    },
    Reactions {
        channel: String,
        message: u64,
        reactions: Vec<Reaction>,
    },
    Unsaid {
        channel: String,
        message: u64,
    },
    Edited {
        channel: String,
        message: Message,
    },
    Typing {
        channel: String,
        member: String,
    },
    /// A send taken without a message written (a bot command): it stops waiting.
    Taken {
        nonce: String,
    },
    /// Where we stopped reading each text channel, said after `welcome`.
    Reads {
        reads: Vec<ChannelRead>,
    },
    /// One channel's mark moved, here or on another device of ours.
    Read(ChannelRead),
    History {
        channel: String,
        messages: Vec<Message>,
        #[serde(default)]
        more: bool,
        /// Lines after these exist: a page around a message, or after one, not the present.
        #[serde(default)]
        newer: bool,
        #[serde(default)]
        around: Option<u64>,
        #[serde(default)]
        after: Option<u64>,
        #[serde(default)]
        before: Option<u64>,
    },
    /// A room's pinned messages, the latest pinned first.
    Pins {
        channel: String,
        #[serde(default)]
        messages: Vec<Message>,
    },
    /// What a search found, with the words to light up. `before`: the page cursor asked; `sort`: order used.
    Found {
        q: String,
        messages: Vec<Message>,
        #[serde(default)]
        more: bool,
        #[serde(default)]
        words: Vec<String>,
        #[serde(default)]
        before: Option<u64>,
        #[serde(default)]
        sort: Option<SearchSort>,
    },
    Wizz {
        channel: String,
        from: String,
    },
    Sound {
        channel: String,
        from: String,
        sound: PlayedSound,
    },
    SoundUi {
        channel: String,
        from: String,
        sound: PlayedSound,
    },
    Staff {
        staff: bool,
    },
    Move {
        channel: String,
        #[serde(default)]
        afk: Option<bool>,
    },
    RoomKicked {
        channel: String,
        #[serde(default)]
        banned: Option<bool>,
    },
    Sanction {
        kind: String,
        #[serde(default)]
        channel: Option<String>,
        member: String,
        #[serde(default)]
        actor: Option<String>,
    },
    ServerReboot {
        at: u64,
        seconds: u32,
        #[serde(default)]
        reason: Option<String>,
    },
    RoomMuted {
        channel: String,
    },
    /// A mod lifted the mute they put on us there: the mic may go on again.
    RoomUnmuted {
        channel: String,
    },
    /// Force-deafened by a room moderator: mutes both mic and incoming voice audio until lifted.
    RoomDeafened {
        channel: String,
    },
    /// A mod lifted the server deafen they put on us there.
    RoomUndeafened {
        channel: String,
    },
    /// Paused there until then (ms) by its owner or a mod: we read, but neither write nor talk; `null`: lifted.
    Paused {
        channel: String,
        #[serde(default)]
        until: Option<u64>,
    },
    Modlog {
        channel: String,
        #[serde(default)]
        entries: Vec<ModLogEntry>,
    },
    Reports {
        channel: String,
        #[serde(default)]
        entries: Vec<RoomReport>,
    },
    Webhooks {
        channel: String,
        #[serde(default)]
        hooks: Vec<WebhookSummary>,
    },
    WebhookSecret {
        channel: String,
        id: String,
        url: String,
        #[serde(rename = "githubUrl", default)]
        github_url: String,
        #[serde(default)]
        rotated: Option<bool>,
    },
    WebhookAvatar {
        channel: String,
        id: String,
        #[serde(default)]
        avatar: Option<String>,
    },
    Invite {
        invite: String,
    },
    Reported {
        #[serde(default)]
        nonce: Option<String>,
    },
    Refused {
        reason: String,
    },
    /// `wait` and `channel`: with `slow_down`, the seconds left before one may send again, and where.
    Error {
        code: String,
        #[serde(default)]
        wait: Option<u32>,
        #[serde(default)]
        channel: Option<String>,
        /// The `say` refused, when it carried a nonce.
        #[serde(default)]
        nonce: Option<String>,
    },
    Pong,
    /// The server wants a 0-5 rating now (`ctx`: `voice` after leaving a call, `leave` on sign-out or quit).
    RateAsk {
        ask: String,
        #[serde(default)]
        ctx: Option<String>,
    },
    /// Answer to `rate_check`: nothing to rate.
    RateNone,
    #[serde(other)]
    Other,
}
