use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message as WsMessage;

use crate::account::RooftopHttp;
use rooftop_core::{identity::Identity, protocol::{
        Category, Channel, ClientMessage, CustomEmoji, Member, Message, PROTOCOL, PlaceCapabilities, PlayedSound, RadioState, Reaction, Role,
        ServerEvent, ServerInfo, ServerMessage, VoiceState, WatchState, resolve_media_url, ws_url,
    }};

#[derive(Debug, Clone)]
pub enum NetCommand {
    Connect {
        /// Monotonic nonzero connection ID allocated by the UI thread so every event emitted by
        /// this socket is routed (active, parked, or dropped) without async `Park`/`Unpark` races.
        conn_id: u64,
        server_url: String,
        name: String,
        password: Option<String>,
        invite: Option<String>,
        admin: Option<String>,
        account_pass: Option<String>,
        /// True only for first-party hosted Rooftop spaces; false for standalone self-hosted servers
        /// so Rooftop account passes and session cookies are NEVER requested or sent to third-party hosts.
        use_account_pass: bool,
        /// Optional isolated session cookie scoped strictly to a standalone self-hosted server's own `/account`
        /// service (used ONLY when `!use_account_pass`; NEVER sent to `rooftop.gg` or other servers).
        local_cookie: Option<String>,
        rejoin: bool,
    },
    Disconnect,
    /// Abort only the viewed server's socket while leaving any parked voice call untouched (and without emitting `Idle`).
    DisconnectView,
    SendRaw(ClientMessage),
    Voice(Option<VoiceState>),
    /// Where we already are, said again: never takes the call back from another device of ours.
    VoiceAgain(VoiceState),
    /// Re-request a fresh LiveKit MediaPass for the current voice channel (after media drop/timeout).
    RequestMedia,
    /// Send one post-quantum MLS Delivery Service op for the active voice channel.
    SendMls {
        channel: String,
        op: rooftop_core::mls::MlsClientOp,
    },
    /// Send one persistent E2EE Delivery Service op for an opt-in encrypted private channel.
    SendE2ee(rooftop_core::e2ee::E2eeClientOp),
    /// Send a post-quantum E2EE message on an encrypted private channel.
    SayEncrypted {
        channel: String,
        files: Option<Vec<String>>,
        reply: Option<u64>,
        nonce: Option<String>,
        quiet: bool,
        persona: Option<rooftop_core::profiles::MessagePersona>,
        e2ee: rooftop_core::e2ee::EncryptedMessageEnvelope,
    },
    /// Edit an E2EE message on an encrypted private channel (anti-downgrade).
    EditEncrypted {
        message: u64,
        e2ee: rooftop_core::e2ee::EncryptedMessageEnvelope,
    },
    /// Create an opt-in Encrypted Private Text Channel (`closed: true, encrypted: true`).
    CreateEncryptedChannel {
        name: String,
        category_id: Option<String>,
    },
    Say {
        channel: String,
        text: String,
        files: Option<Vec<String>>,
        file_meta: Option<std::collections::HashMap<String, rooftop_core::protocol::FileAttachmentMeta>>,
        reply: Option<u64>,
        nonce: Option<String>,
        quiet: bool,
        persona: Option<rooftop_core::profiles::MessagePersona>,
    },
    SetProfile {
        name: Option<String>,
        avatar: Option<Option<String>>,
        mood: Option<String>,
        color: Option<Option<String>>,
    },
    React {
        message: u64,
        emoji: String,
    },
    History {
        channel: String,
        before: Option<u64>,
        after: Option<u64>,
        around: Option<u64>,
    },
    Search {
        q: String,
        before: Option<u64>,
        sort: Option<rooftop_core::protocol::SearchSort>,
    },
    /// Read up to this message: the server keeps the mark for all our devices.
    Read {
        channel: String,
        up_to: u64,
        rewind: bool,
    },
    /// Every text channel of the place read.
    ReadAll,
    /// The protocol's room `create` carries no topic: one typed with it is sent once the room exists
    /// (`PendingRoomTopic`).
    CreateRoom {
        name: String,
        ephemeral: bool,
        closed: bool,
        text_only: bool,
        category_id: Option<String>,
    },
    SetTopic {
        channel: String,
        topic: String,
    },
    Wizz {
        channel: String,
    },
    PlaySound {
        channel: String,
        sound: PlayedSound,
        streamed: bool,
    },
    /// The space we look at is left for another while we talk in it: its connection is kept, as the
    /// voice's; events stay tagged with its `conn_id` (`NetEvent::From`) and the UI routes them.
    Park,
    /// Back in the space where we talk: its kept connection is the one we look at again.
    Unpark,
    /// The voice's kept connection is let go, once what was queued for it (leaving the call) is sent.
    DropVoice,
    /// Open a background warm connection directly into `warm_pool` without disturbing the active view or voice slot.
    Prewarm {
        conn_id: u64,
        server_url: String,
        name: String,
        password: Option<String>,
        invite: Option<String>,
        account_pass: Option<String>,
        use_account_pass: bool,
        local_cookie: Option<String>,
    },
    /// Park the currently viewed server socket into the bounded foreground warm pool (`conn_id`).
    ParkWarm {
        conn_id: u64,
    },
    /// Promote a warm pooled server socket (`conn_id`) back to the active viewed slot with zero reconnect.
    ActivateWarm {
        conn_id: u64,
    },
    /// Abort and remove one warm pooled server socket (eviction, leave, delete, refusal).
    DropWarm {
        conn_id: u64,
    },
    /// Abort and clear all idle warm pooled sockets without touching active view or voice.
    DropAllWarm,
    /// Something for the space where we talk (a sound, a wizz): to the kept connection when there is one.
    OnVoice(Box<NetCommand>),
}

#[derive(Debug, Clone)]
pub enum NetEvent {
    Status {
        server_url: Option<String>,
        state: ConnStatus,
        detail: String,
    },
    Welcome {
        server_url: String,
        me: String,
        info: ServerInfo,
        channels: Vec<Channel>,
        categories: Vec<Category>,
        roles: Vec<Role>,
        members: Vec<Member>,
        emojis: Vec<CustomEmoji>,
        events: Vec<ServerEvent>,
        upload_token: Option<String>,
        invite: Option<String>,
        staff: bool,
        caps: Option<PlaceCapabilities>,
    },
    Caps(PlaceCapabilities),
    /// The place's name, picture, sentence or counts changed (an admin's `server` change, someone in or out).
    Info(ServerInfo),
    /// The card's numbers again (`numbers`): who is connected, who belongs, who is in a call.
    Numbers { online: u32, members: u32, voice: u32 },
    /// The admin reset the invitation link: the key it carries from now on.
    Invite(String),
    Member(Member),
    Channels(Vec<Channel>),
    Categories(Vec<Category>),
    Roles { server_url: String, roles: Vec<Role> },
    Emojis(Vec<CustomEmoji>),
    Events(Vec<ServerEvent>),
    EventCalendar {
        url: String,
        personal_url: String,
    },
    EventReminder {
        event: ServerEvent,
        phase: String,
        occurrence_start_at: u64,
    },
    Watch {
        channel: String,
        watch: Option<WatchState>,
    },
    Radio {
        channel: String,
        radio: Option<RadioState>,
    },
    MediaPass {
        channel: String,
        livekit_url: String,
        token: String,
        e2ee_suite: Option<String>,
    },
    Mls {
        channel: String,
        op: rooftop_core::mls::MlsServerMsg,
    },
    E2ee {
        server_url: String,
        op: rooftop_core::e2ee::E2eeServerOp,
    },
    Message(Message),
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
    History {
        channel: String,
        messages: Vec<Message>,
        more: bool,
        newer: bool,
        around: Option<u64>,
        after: Option<u64>,
        before: Option<u64>,
    },
    Found {
        q: String,
        messages: Vec<Message>,
        more: bool,
        words: Vec<String>,
        before: Option<u64>,
        sort: Option<rooftop_core::protocol::SearchSort>,
    },
    Pins {
        channel: String,
        messages: Vec<Message>,
    },
    /// Where we stopped reading each text channel (all of them after `welcome`, then one at a time).
    Reads(Vec<rooftop_core::protocol::ChannelRead>),
    Read(rooftop_core::protocol::ChannelRead),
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
    Staff(bool),
    Moved { channel: String, afk: bool },
    RoomUnlocked(String),
    RoomKicked {
        channel: String,
        banned: bool,
    },
    Sanction {
        kind: String,
        channel: Option<String>,
        member: String,
        actor: Option<String>,
    },
    ServerReboot {
        at: u64,
        seconds: u32,
        reason: Option<String>,
    },
    RoomMuted(String),
    /// A mod lifted the mute they put on us in this room.
    RoomUnmuted(String),
    /// A mod server-deafened us in this room.
    RoomDeafened(String),
    /// A mod lifted the server deafen in this room.
    RoomUndeafened(String),
    /// Paused in this room until then (ms since the epoch); `None`: lifted.
    Paused {
        channel: String,
        until: Option<u64>,
    },
    Modlog {
        channel: String,
        entries: Vec<rooftop_core::protocol::ModLogEntry>,
    },
    Reports {
        channel: String,
        entries: Vec<rooftop_core::protocol::RoomReport>,
    },
    Webhooks {
        channel: String,
        hooks: Vec<rooftop_core::protocol::WebhookSummary>,
    },
    WebhookSecret {
        channel: String,
        id: String,
        url: String,
        github_url: String,
        rotated: bool,
    },
    WebhookAvatar {
        channel: String,
        id: String,
        avatar: Option<String>,
    },
    /// A refusal (`forbidden`, `paused`, `slow`…), with the seconds left to wait and where for `slow`.
    ServerError {
        code: String,
        wait: Option<u32>,
        channel: Option<String>,
    },
    /// A send of ours refused (`outbox.rs`): its nonce, error code, and optional retry-after seconds.
    SayRefused {
        nonce: String,
        code: String,
        wait: Option<u32>,
    },
    /// A send taken without a message written: it stops waiting.
    SayTaken(String),
    /// Server acknowledged a submitted user/message report (`t: "reported"`).
    Reported {
        nonce: Option<String>,
    },
    /// Server refused a submitted report correlated by its `rep-*` nonce.
    ReportRefused {
        nonce: String,
        code: String,
        wait: Option<u32>,
    },
    LatencyMs(u32),
    /// The server asks for a rating, or says there is none to give (`rate_ask` / `rate_none`).
    Rate(rooftop_core::rate::RateIn),
    /// Envelope tagging every connection-scoped event with the `conn_id` passed to `NetCommand::Connect`.
    /// Routing (active view vs parked voice space vs stale drop) runs synchronously on the UI thread.
    From {
        conn_id: u64,
        event: Box<NetEvent>,
    },
    /// Emitted if `ActivateWarm` targeted a `conn_id` that was already evicted/absent in `warm_pool`,
    /// allowing the UI to fall back to a clean cold reconnect instead of stalling in `Connecting`.
    WarmMiss {
        conn_id: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnStatus {
    Idle,
    Connecting,
    Online,
    Offline,
    Refused,
}

/// Which of the two connections a command goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slot {
    /// The space we look at.
    View,
    /// The space where we talk, kept while we look at another one.
    Voice,
}

/// Where a command goes: the call's own words (`Voice`, `VoiceAgain`, `Media`, and what is wrapped in
/// `OnVoice`) to the kept connection when there is one; everything else to the space we look at.
fn slot_for(cmd: &NetCommand, has_voice: bool) -> Slot {
    if !has_voice {
        return Slot::View;
    }
    match cmd {
        NetCommand::Voice(_)
        | NetCommand::VoiceAgain(_)
        | NetCommand::RequestMedia
        | NetCommand::SendMls { .. }
        | NetCommand::OnVoice(_) => {
            Slot::Voice
        }
        _ => Slot::View,
    }
}

/// What a connection says, tagged with its immutable `conn_id` so the UI routes it synchronously.
#[derive(Clone)]
struct Emitter {
    tx: mpsc::UnboundedSender<NetEvent>,
    conn_id: u64,
}

impl Emitter {
    fn send(&self, evt: NetEvent) -> Result<(), mpsc::error::SendError<NetEvent>> {
        self.tx.send(NetEvent::From {
            conn_id: self.conn_id,
            event: Box::new(evt),
        })
    }
}

/// One connection to a space: its immutable id, task, viewing flag, and the way to talk to it.
struct Conn {
    conn_id: u64,
    task: tokio::task::JoinHandle<()>,
    out: mpsc::UnboundedSender<ClientMessage>,
    viewing: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl Conn {
    fn abort(self) {
        self.task.abort();
    }
}

/// The client message a command stands for, on whichever connection it goes to.
fn client_message(cmd: NetCommand) -> Option<ClientMessage> {
    Some(match cmd {
        NetCommand::SendRaw(msg) => msg,
        NetCommand::Voice(state) => ClientMessage::Voice { state, resume: false },
        NetCommand::VoiceAgain(state) => ClientMessage::Voice { state: Some(state), resume: true },
        NetCommand::RequestMedia => ClientMessage::Media,
        NetCommand::SendMls { channel, op } => ClientMessage::Mls { channel, op },
        NetCommand::SendE2ee(op) => ClientMessage::E2ee { op },
        NetCommand::SayEncrypted {
            channel,
            files,
            reply,
            nonce,
            quiet,
            persona,
            e2ee,
        } => ClientMessage::SayEncrypted {
            channel,
            text: String::new(),
            files,
            reply,
            nonce,
            quiet: quiet && reply.is_some(),
            persona,
            e2ee,
        },
        NetCommand::EditEncrypted { message, e2ee } => ClientMessage::EditEncrypted {
            message,
            text: String::new(),
            e2ee,
        },
        NetCommand::CreateEncryptedChannel {
            name,
            category_id,
        } => ClientMessage::CreateEncryptedChannel {
            op: "create".to_string(),
            name,
            kind: "text".to_string(),
            closed: true,
            encrypted: true,
            category_id,
        },
        NetCommand::Say {
            channel,
            text,
            files,
            file_meta,
            reply,
            nonce,
            quiet,
            persona,
        } => ClientMessage::Say {
            channel,
            text,
            files,
            file_meta,
            quiet: quiet && reply.is_some(),
            reply,
            nonce,
            persona,
        },
        NetCommand::SetProfile {
            name,
            avatar,
            mood,
            color,
        } => ClientMessage::Profile {
            name,
            avatar,
            mood,
            color,
        },
        NetCommand::React { message, emoji } => ClientMessage::React { message, emoji },
        NetCommand::Search { q, before, sort } => ClientMessage::Search { q, before, sort },
        NetCommand::History {
            channel,
            before,
            after,
            around,
        } => ClientMessage::History {
            channel,
            before,
            after,
            around,
        },
        NetCommand::Read { channel, up_to, rewind } => ClientMessage::Read {
            channel,
            up_to,
            rewind: rewind.then_some(true),
        },
        NetCommand::ReadAll => ClientMessage::Readall,
        NetCommand::CreateRoom { name, ephemeral, closed, text_only, category_id } => ClientMessage::Channel {
            op: "create".to_string(),
            id: None,
            name: Some(name),
            kind: Some(if text_only { "text" } else { "voice" }.to_string()),
            ephemeral: Some(ephemeral),
            tag: None,
            readonly: None,
            no_invite: None,
            closed: if closed { Some(true) } else { None },
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            ids: None,
            category_id: category_id.map(Some),
        },
        NetCommand::SetTopic { channel, topic } => ClientMessage::Topic { channel, topic },
        NetCommand::Wizz { channel } => ClientMessage::Wizz { channel },
        NetCommand::PlaySound {
            channel,
            sound,
            streamed,
        } => ClientMessage::Sound {
            channel,
            sound: sound.canonical(),
            streamed: if streamed { Some(true) } else { None },
        },
        NetCommand::OnVoice(inner) => return client_message(*inner),
        NetCommand::Connect { .. }
        | NetCommand::Disconnect
        | NetCommand::Park
        | NetCommand::DisconnectView
        | NetCommand::Unpark
        | NetCommand::DropVoice
        | NetCommand::Prewarm { .. }
        | NetCommand::ParkWarm { .. }
        | NetCommand::ActivateWarm { .. }
        | NetCommand::DropWarm { .. }
        | NetCommand::DropAllWarm => return None,
    })
}

/// Maximum simultaneous open server sockets kept warm in the foreground (view + voice + warm pool).
pub const MAX_NET_POOL_CONNS: usize = 12;

fn trim_warm_pool(warm_pool: &mut Vec<(u64, Conn)>, has_view: bool, has_voice: bool) {
    let fixed = usize::from(has_view) + usize::from(has_voice);
    let max_warm = MAX_NET_POOL_CONNS.saturating_sub(fixed);
    while warm_pool.len() > max_warm {
        let (_, old) = warm_pool.remove(0);
        old.abort();
    }
}

pub fn spawn_net_task(
    identity: Identity,
    http: RooftopHttp,
    mut cmd_rx: mpsc::UnboundedReceiver<NetCommand>,
    evt_tx: mpsc::UnboundedSender<NetEvent>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        // Bounded foreground connection pool: active view + optional parked voice + up to MAX_NET_POOL_CONNS total.
        let mut view: Option<Conn> = None;
        let mut voice: Option<Conn> = None;
        let mut warm_pool: Vec<(u64, Conn)> = Vec::new();

        while let Some(cmd) = cmd_rx.recv().await {
            match cmd {
                NetCommand::Connect {
                    conn_id,
                    server_url,
                    name,
                    password,
                    invite,
                    admin,
                    account_pass,
                    use_account_pass,
                    local_cookie,
                    rejoin,
                } => {
                    if let Some(old) = view.take() {
                        old.abort();
                    }
                    let (out_tx, out_rx) = mpsc::unbounded_channel();
                    let viewing = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
                    let emit = Emitter {
                        tx: evt_tx.clone(),
                        conn_id,
                    };
                    let task = spawn_connection(
                        identity.clone(),
                        http.clone(),
                        out_rx,
                        emit,
                        ConnTarget {
                            server_url,
                            name,
                            password,
                            invite,
                            admin,
                            account_pass: if use_account_pass || local_cookie.is_some() { account_pass } else { None },
                            use_account_pass,
                            local_cookie: if use_account_pass { None } else { local_cookie },
                            rejoin,
                            viewing: viewing.clone(),
                        },
                    );
                    view = Some(Conn {
                        conn_id,
                        task,
                        out: out_tx,
                        viewing,
                    });
                    trim_warm_pool(&mut warm_pool, view.is_some(), voice.is_some());
                }
                NetCommand::Prewarm {
                    conn_id,
                    server_url,
                    name,
                    password,
                    invite,
                    account_pass,
                    use_account_pass,
                    local_cookie,
                } => {
                    if let Some(pos) = warm_pool.iter().position(|(id, _)| *id == conn_id) {
                        let (_, dup) = warm_pool.remove(pos);
                        dup.abort();
                    }
                    let (out_tx, out_rx) = mpsc::unbounded_channel();
                    let viewing = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                    let emit = Emitter {
                        tx: evt_tx.clone(),
                        conn_id,
                    };
                    let task = spawn_connection(
                        identity.clone(),
                        http.clone(),
                        out_rx,
                        emit,
                        ConnTarget {
                            server_url,
                            name,
                            password,
                            invite,
                            admin: None,
                            account_pass: if use_account_pass || local_cookie.is_some() { account_pass } else { None },
                            use_account_pass,
                            local_cookie: if use_account_pass { None } else { local_cookie },
                            rejoin: false,
                            viewing: viewing.clone(),
                        },
                    );
                    warm_pool.push((
                        conn_id,
                        Conn {
                            conn_id,
                            task,
                            out: out_tx,
                            viewing,
                        },
                    ));
                    trim_warm_pool(&mut warm_pool, view.is_some(), voice.is_some());
                }
                NetCommand::Disconnect => {
                    if let Some(old) = view.take() {
                        old.abort();
                    }
                    if let Some(old) = voice.take() {
                        old.abort();
                    }
                    for (_, old) in warm_pool.drain(..) {
                        old.abort();
                    }
                    let _ = evt_tx.send(NetEvent::Status {
                        server_url: None,
                        state: ConnStatus::Idle,
                        detail: "Déconnecté".to_string(),
                    });
                }
                NetCommand::DisconnectView => {
                    if let Some(old) = view.take() {
                        old.abort();
                    }
                }
                NetCommand::Park => {
                    if let Some(conn) = view.take() {
                        conn.viewing.store(false, std::sync::atomic::Ordering::Relaxed);
                        let _ = conn.out.send(ClientMessage::Viewing { on: false });
                        if let Some(old) = voice.replace(conn) {
                            old.abort();
                        }
                        trim_warm_pool(&mut warm_pool, view.is_some(), voice.is_some());
                    }
                }
                NetCommand::Unpark => {
                    if let Some(conn) = voice.take() {
                        conn.viewing.store(true, std::sync::atomic::Ordering::Relaxed);
                        let _ = conn.out.send(ClientMessage::Viewing { on: true });
                        if let Some(old) = view.replace(conn) {
                            old.abort();
                        }
                        trim_warm_pool(&mut warm_pool, view.is_some(), voice.is_some());
                    }
                }
                NetCommand::DropVoice => {
                    // Dropping its sender ends the connection once what is queued is sent (`out_rx` gives `None`).
                    voice = None;
                }
                NetCommand::ParkWarm { conn_id } => {
                    if let Some(conn) = view.take() {
                        // Never park a socket under a mismatched `conn_id` (e.g. a forced reconnect race before `Connect` ran).
                        if conn.conn_id != conn_id {
                            conn.abort();
                            continue;
                        }
                        conn.viewing.store(false, std::sync::atomic::Ordering::Relaxed);
                        let _ = conn.out.send(ClientMessage::Viewing { on: false });
                        if let Some(pos) = warm_pool.iter().position(|(id, _)| *id == conn_id) {
                            let (_, dup) = warm_pool.remove(pos);
                            dup.abort();
                        }
                        warm_pool.push((conn_id, conn));
                        trim_warm_pool(&mut warm_pool, view.is_some(), voice.is_some());
                    }
                }
                NetCommand::ActivateWarm { conn_id } => {
                    if let Some(pos) = warm_pool.iter().position(|(id, _)| *id == conn_id) {
                        let (_, conn) = warm_pool.remove(pos);
                        conn.viewing.store(true, std::sync::atomic::Ordering::Relaxed);
                        let _ = conn.out.send(ClientMessage::Viewing { on: true });
                        if let Some(old) = view.replace(conn) {
                            old.abort();
                        }
                        trim_warm_pool(&mut warm_pool, view.is_some(), voice.is_some());
                    } else {
                        let _ = evt_tx.send(NetEvent::WarmMiss { conn_id });
                    }
                }
                NetCommand::DropWarm { conn_id } => {
                    if let Some(pos) = warm_pool.iter().position(|(id, _)| *id == conn_id) {
                        let (_, old) = warm_pool.remove(pos);
                        old.abort();
                    }
                }
                NetCommand::DropAllWarm => {
                    for (_, old) in warm_pool.drain(..) {
                        old.abort();
                    }
                }
                other => {
                    let target = match slot_for(&other, voice.is_some()) {
                        Slot::Voice => voice.as_ref(),
                        Slot::View => view.as_ref(),
                    };
                    if let (Some(conn), Some(msg)) = (target, client_message(other)) {
                        let _ = conn.out.send(msg);
                    }
                }
            }
        }
    })
}

/// Where a connection goes and who it says we are.
struct ConnTarget {
    server_url: String,
    name: String,
    password: Option<String>,
    invite: Option<String>,
    admin: Option<String>,
    account_pass: Option<String>,
    use_account_pass: bool,
    local_cookie: Option<String>,
    rejoin: bool,
    viewing: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

/// When the user is signed in (`has_cookie`), targeting a first-party hosted server (`use_account_pass`),
/// and has no cached pass yet (`!has_pass`), always defer opening the WebSocket and retry `get_pass`
/// with backoff instead of sending an unauthenticated guest `Hello` that the server will refuse.
/// Never blocks standalone self-hosted servers (`!use_account_pass`).
fn should_defer_ws_without_pass(
    use_account_pass: bool,
    has_cookie: bool,
    has_pass: bool,
) -> bool {
    use_account_pass && has_cookie && !has_pass
}

fn spawn_connection(
    identity: Identity,
    http: RooftopHttp,
    mut out_rx: mpsc::UnboundedReceiver<ClientMessage>,
    tx: Emitter,
    target: ConnTarget,
) -> tokio::task::JoinHandle<()> {
    let ConnTarget {
        server_url,
        name,
        password,
        invite,
        admin,
        account_pass,
        use_account_pass,
        local_cookie,
        rejoin,
        viewing,
    } = target;
    let id = identity;
    let http_c = http;
    tokio::spawn(async move {
        let mut tries: u32 = 0;
        let mut cur_pass = if use_account_pass || local_cookie.is_some() { account_pass } else { None };
        let mut want_rejoin = rejoin;
        let mut attempt: u32 = 0;
        let mut absence = crate::ws::Absence::default();
        let mut held = HeldActions::default();
        loop {
            if !use_account_pass {
                if let Some(ref cookie) = local_cookie {
                    if attempt > 0 || cur_pass.is_none() {
                        match http_c.selfhost_get_pass(&server_url, cookie, "fr").await {
                            Ok(fresh) => {
                                cur_pass = Some(fresh);
                            }
                            Err(err) => {
                                let code = err.to_string();
                                rooftop_core::diag::log(format!(
                                    "net ws selfhost_get_pass failed url={server_url} err='{code}'"
                                ));
                                if code == "unauthorized" {
                                    let _ = tx.send(NetEvent::Status {
                                        server_url: Some(server_url.clone()),
                                        state: ConnStatus::Refused,
                                        detail: "identity".to_string(),
                                    });
                                    break;
                                }
                            }
                        }
                    }
                } else {
                    cur_pass = None;
                }
            } else if http_c.current_cookie().is_none() {
                cur_pass = None;
                let _ = tx.send(NetEvent::Status {
                    server_url: Some(server_url.clone()),
                    state: ConnStatus::Refused,
                    detail: "identity".to_string(),
                });
                break;
            } else if attempt > 0 || cur_pass.is_none() {
                // Keep any previously fetched pass intact if the refresh endpoint is briefly down
                // so reconnects to a reachable server still succeed without waiting on the account host.
                match http_c.get_pass(&server_url, "fr").await {
                    Ok(fresh) => {
                        cur_pass = Some(fresh);
                    }
                    Err(err) => {
                        let has_cookie = http_c.current_cookie().is_some();
                        rooftop_core::diag::log(format!(
                            "net ws get_pass failed url={server_url} has_cookie={has_cookie} has_cached_pass={} err='{err:#}'",
                            cur_pass.is_some(),
                        ));
                        if !has_cookie {
                            cur_pass = None;
                            let _ = tx.send(NetEvent::Status {
                                server_url: Some(server_url.clone()),
                                state: ConnStatus::Refused,
                                detail: "identity".to_string(),
                            });
                            break;
                        }
                        if should_defer_ws_without_pass(
                            use_account_pass,
                            has_cookie,
                            cur_pass.is_some(),
                        ) {
                            let pause = crate::ws::come_back_in(tries);
                            let _ = tx.send(NetEvent::Status {
                                server_url: Some(server_url.clone()),
                                state: ConnStatus::Offline,
                                detail: format!(
                                    "Session temporairement indisponible : nouvelle tentative dans {} s…",
                                    pause.as_secs().max(1)
                                ),
                            });
                            // Wait without draining `out_rx` so initial queued actions (e.g. a voice join)
                            // remain buffered in order for `run_connection` once the pass arrives.
                            let deadline = tokio::time::Instant::now() + pause;
                            while tokio::time::Instant::now() < deadline {
                                if out_rx.is_closed() {
                                    return;
                                }
                                let step = deadline
                                    .saturating_duration_since(tokio::time::Instant::now())
                                    .min(Duration::from_millis(200));
                                tokio::time::sleep(step).await;
                            }
                            tries = tries.saturating_add(1);
                            continue;
                        }
                    }
                }
            }
            attempt = attempt.saturating_add(1);
            let mut welcomed = false;
            match run_connection(
                &server_url,
                &name,
                password.as_deref(),
                invite.as_deref(),
                admin.as_deref(),
                cur_pass.as_deref(),
                want_rejoin,
                &id,
                &viewing,
                &mut out_rx,
                &tx,
                &mut welcomed,
                &mut held,
            )
            .await
            {
                Ok(NetConnOutcome::Refused) => break,
                Ok(NetConnOutcome::Disconnected(reason)) => {
                    rooftop_core::diag::log(format!(
                        "net ws disconnected url={server_url} welcomed={welcomed} reason='{reason}' try={tries}"
                    ));
                    if welcomed {
                        want_rejoin = false;
                        tries = 0;
                        absence.over();
                    } else {
                        let lasts = absence.failed(std::time::Instant::now());
                        if lasts {
                            http_c.report_error_async(
                                "net_ws",
                                format!("url={server_url} closed before welcome: {reason}"),
                            );
                        }
                    }
                    let _ = tx.send(NetEvent::Status {
                        server_url: Some(server_url.clone()),
                        state: ConnStatus::Offline,
                        detail: format!("{reason} : reconnexion…"),
                    });
                }
                Err(err) => {
                    rooftop_core::diag::log(format!(
                        "net ws error url={server_url} welcomed={welcomed} err='{err:#}' try={tries}"
                    ));
                    if welcomed {
                        want_rejoin = false;
                        tries = 0;
                        absence.over();
                    } else {
                        let lasts = absence.failed(std::time::Instant::now());
                        let err_str = format!("{err:#}");
                        if lasts && !crate::ws::is_transient_network_error(&err_str) {
                            http_c.report_error_async("net_ws", format!("url={server_url} err={err_str}"));
                        }
                    }
                    let _ = tx.send(NetEvent::Status {
                        server_url: Some(server_url.clone()),
                        state: ConnStatus::Offline,
                        detail: format!("Connexion interrompue ({err}) : reconnexion…"),
                    });
                }
            }
            let sleep = tokio::time::sleep(crate::ws::come_back_in(tries));
            tokio::pin!(sleep);
            loop {
                tokio::select! {
                    _ = &mut sleep => break,
                    msg = out_rx.recv() => {
                        let Some(m) = msg else { return };
                        let Some(m) = held.keep(m, std::time::Instant::now()) else { continue };
                        if !matches!(m, ClientMessage::Ping | ClientMessage::Typing { .. }) {
                            let _ = tx.send(NetEvent::Status {
                                server_url: Some(server_url.clone()),
                                state: ConnStatus::Offline,
                                detail: "Hors-ligne : action non envoyée, reconnexion en cours…".to_string(),
                            });
                        }
                    }
                }
            }
            tries = tries.saturating_add(1);
        }
    })
}

enum NetConnOutcome {
    Refused,
    Disconnected(String),
}

/// What someone did while the server was away for a few seconds (an update): it goes once the server is back, as messages do
/// (`outbox.rs`). Only what means the same a moment later, and not what was done longer ago (the same rule on the web,
/// `held-actions.ts`, and on Android, `HeldActions.kt`).
#[derive(Default)]
struct HeldActions(Vec<(std::time::Instant, ClientMessage)>);

impl HeldActions {
    const FOR: Duration = Duration::from_secs(15);
    const MOST: usize = 48;

    /// Keeps the action, or gives it back when it is not one that waits.
    fn keep(&mut self, action: ClientMessage, now: std::time::Instant) -> Option<ClientMessage> {
        if !matches!(
            action,
            ClientMessage::React { .. }
                | ClientMessage::Unsay { .. }
                | ClientMessage::Edit { .. }
                | ClientMessage::Read { .. }
                | ClientMessage::Readall
        ) {
            return Some(action);
        }
        if self.0.len() >= Self::MOST {
            self.0.remove(0);
        }
        self.0.push((now, action));
        None
    }

    fn take(&mut self, now: std::time::Instant) -> Vec<ClientMessage> {
        std::mem::take(&mut self.0)
            .into_iter()
            .filter(|(at, _)| now.saturating_duration_since(*at) < Self::FOR)
            .map(|(_, action)| action)
            .collect()
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_connection(
    server_base: &str,
    name: &str,
    password: Option<&str>,
    invite: Option<&str>,
    admin: Option<&str>,
    account_pass: Option<&str>,
    rejoin: bool,
    identity: &Identity,
    viewing: &std::sync::atomic::AtomicBool,
    out_rx: &mut mpsc::UnboundedReceiver<ClientMessage>,
    evt_tx: &Emitter,
    welcomed: &mut bool,
    held: &mut HeldActions,
) -> Result<NetConnOutcome> {
    let url = ws_url(server_base);
    let _ = evt_tx.send(NetEvent::Status {
        server_url: Some(server_base.to_string()),
        state: ConnStatus::Connecting,
        detail: format!("Connexion à {url}…"),
    });

    let ws_stream = tokio::time::timeout(Duration::from_secs(15), crate::ws::connect_ws(&url))
        .await
        .map_err(|_| anyhow::anyhow!("timeout connexion {url}"))?
        .with_context(|| format!("connect_ws({url})"))?;
    let (mut sink, mut stream) = ws_stream.split();

    let mut heartbeat = tokio::time::interval(Duration::from_secs(12));
    heartbeat.tick().await;
    let mut ping_sent_at: Option<std::time::Instant> = None;
    let mut awaiting_pong_since: Option<std::time::Instant> = None;

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if let Some(since) = awaiting_pong_since {
                    if since.elapsed() >= Duration::from_secs(24) {
                        anyhow::bail!("ping timeout");
                    }
                }
                let now = std::time::Instant::now();
                ping_sent_at = Some(now);
                awaiting_pong_since.get_or_insert(now);
                let raw = serde_json::to_string(&ClientMessage::Ping)?;
                sink.send(WsMessage::Text(raw.into())).await?;
            }
            outbound = out_rx.recv() => {
                let Some(outbound) = outbound else {
                    return Ok(NetConnOutcome::Refused);
                };
                // Before its welcome the server listens to nothing but the hello.
                let outbound = if *welcomed { Some(outbound) } else { held.keep(outbound, std::time::Instant::now()) };
                let Some(outbound) = outbound else { continue };
                let raw = serde_json::to_string(&outbound)?;
                sink.send(WsMessage::Text(raw.into())).await?;
            }
            incoming = stream.next() => {
                let Some(frame) = incoming else { break };
                let frame = frame?;
                match frame {
                    WsMessage::Text(text) => {
                        let msg: ServerMessage = match serde_json::from_str(&rooftop_core::protocol::mend_lone_halves(&text)) {
                            Ok(m) => m,
                            Err(err) => {
                                let preview: String = text.chars().take(160).collect();
                                rooftop_core::diag::log(format!("net ws parse skipped: {err} raw={preview}"));
                                continue;
                            }
                        };
                        match msg {
                            ServerMessage::Challenge { nonce, .. } => {
                                let signature = identity.sign_nonce(&nonce);
                                let hello = ClientMessage::Hello {
                                    protocol: PROTOCOL,
                                    key: identity.public_key.clone(),
                                    signature,
                                    name: name.to_string(),
                                    password: password.map(str::to_string),
                                    invite: invite.map(str::to_string),
                                    admin: admin.map(str::to_string),
                                    account: account_pass.map(str::to_string),
                                    device: rooftop_core::protocol::DeviceHint::this_app(),
                                    // Asked again on a line already in (the server was replaced): coming back was said once.
                                    rejoin: rejoin && !*welcomed,
                                };
                                let raw = serde_json::to_string(&hello)?;
                                sink.send(WsMessage::Text(raw.into())).await?;
                            }
                            ServerMessage::Welcome { me, info, channels, categories, roles, members, emojis, events, upload, invite, staff, caps } => {
                                *welcomed = true;
                                rooftop_core::diag::log(format!(
                                    "net welcome server='{}' channels={} members={} emojis={} events={}",
                                    info.name,
                                    channels.len(),
                                    members.len(),
                                    emojis.len(),
                                    events.len()
                                ));
                                let label = format!("Connecté à {}", info.name);
                                let _ = evt_tx.send(NetEvent::Welcome {
                                    server_url: server_base.to_string(),
                                    me,
                                    info,
                                    channels,
                                    categories,
                                    roles,
                                    members,
                                    emojis,
                                    events,
                                    upload_token: upload,
                                    invite,
                                    staff: staff == Some(true),
                                    caps,
                                });
                                let _ = evt_tx.send(NetEvent::Status {
                                    server_url: Some(server_base.to_string()),
                                    state: ConnStatus::Online,
                                    detail: label,
                                });
                                let now = std::time::Instant::now();
                                ping_sent_at = Some(now);
                                awaiting_pong_since = Some(now);
                                let _ = sink.send(WsMessage::Text(r#"{"t":"ping"}"#.into())).await;
                                if !viewing.load(std::sync::atomic::Ordering::Relaxed) {
                                    let _ = sink.send(WsMessage::Text(r#"{"t":"viewing","on":false}"#.into())).await;
                                }
                                for action in held.take(std::time::Instant::now()) {
                                    sink.send(WsMessage::Text(serde_json::to_string(&action)?.into())).await?;
                                }
                            }
                            ServerMessage::Media { channel, url, token, e2ee_suite } => {
                                let livekit_url = resolve_media_url(server_base, &url);
                                let _ = evt_tx.send(NetEvent::MediaPass { channel, livekit_url, token, e2ee_suite });
                            }
                            ServerMessage::Mls { channel, op } => {
                                let _ = evt_tx.send(NetEvent::Mls { channel, op });
                            }
                            ServerMessage::E2ee { op } => {
                                let _ = evt_tx.send(NetEvent::E2ee {
                                    server_url: server_base.to_string(),
                                    op,
                                });
                            }
                            ServerMessage::Info { info } => {
                                let _ = evt_tx.send(NetEvent::Info(info));
                            }
                            ServerMessage::Numbers { online, members, voice } => {
                                let _ = evt_tx.send(NetEvent::Numbers { online, members, voice });
                            }
                            ServerMessage::Invite { invite } => {
                                let _ = evt_tx.send(NetEvent::Invite(invite));
                            }
                            ServerMessage::Member { member } => {
                                let _ = evt_tx.send(NetEvent::Member(member));
                            }
                            ServerMessage::RoomUnlocked { channel } => {
                                let _ = evt_tx.send(NetEvent::RoomUnlocked(channel));
                            }
                            ServerMessage::Channels { channels, categories } => {
                                let _ = evt_tx.send(NetEvent::Channels(channels));
                                if let Some(cats) = categories {
                                    let _ = evt_tx.send(NetEvent::Categories(cats));
                                }
                            }
                            ServerMessage::Categories { categories } => {
                                let _ = evt_tx.send(NetEvent::Categories(categories));
                            }
                            ServerMessage::Roles { roles } => {
                                let _ = evt_tx.send(NetEvent::Roles { server_url: server_base.to_string(), roles });
                            }
                            ServerMessage::Emojis { emojis } => {
                                let _ = evt_tx.send(NetEvent::Emojis(emojis));
                            }
                            ServerMessage::Events { events } => {
                                let _ = evt_tx.send(NetEvent::Events(events));
                            }
                            ServerMessage::EventCalendar { url, personal_url } => {
                                let _ = evt_tx.send(NetEvent::EventCalendar { url, personal_url });
                            }
                            ServerMessage::EventReminder { event, phase, occurrence_start_at } => {
                                let _ = evt_tx.send(NetEvent::EventReminder { event, phase, occurrence_start_at });
                            }
                            ServerMessage::Watch { channel, watch } => {
                                let _ = evt_tx.send(NetEvent::Watch { channel, watch });
                            }
                            ServerMessage::Radio { channel, radio } => {
                                let _ = evt_tx.send(NetEvent::Radio { channel, radio });
                            }
                            ServerMessage::Message { message } => {
                                let _ = evt_tx.send(NetEvent::Message(message));
                            }
                            ServerMessage::Reactions { channel, message, reactions } => {
                                let _ = evt_tx.send(NetEvent::Reactions { channel, message, reactions });
                            }
                            ServerMessage::Unsaid { channel, message } => {
                                let _ = evt_tx.send(NetEvent::Unsaid { channel, message });
                            }
                            ServerMessage::Edited { channel, message } => {
                                let _ = evt_tx.send(NetEvent::Edited { channel, message });
                            }
                            ServerMessage::Typing { channel, member } => {
                                let _ = evt_tx.send(NetEvent::Typing { channel, member });
                            }
                            ServerMessage::Pins { channel, messages } => {
                                let _ = evt_tx.send(NetEvent::Pins { channel, messages });
                            }
                            ServerMessage::Found { q, messages, more, words, before, sort } => {
                                let _ = evt_tx.send(NetEvent::Found { q, messages, more, words, before, sort });
                            }
                            ServerMessage::History { channel, messages, more, newer, around, after, before } => {
                                let _ = evt_tx.send(NetEvent::History { channel, messages, more, newer, around, after, before });
                            }
                            ServerMessage::Taken { nonce } => {
                                let _ = evt_tx.send(NetEvent::SayTaken(nonce));
                            }
                            ServerMessage::Reads { reads } => {
                                let _ = evt_tx.send(NetEvent::Reads(reads));
                            }
                            ServerMessage::Read(mark) => {
                                let _ = evt_tx.send(NetEvent::Read(mark));
                            }
                            ServerMessage::Wizz { channel, from } => {
                                let _ = evt_tx.send(NetEvent::Wizz { channel, from });
                            }
                            ServerMessage::Sound { channel, from, sound } => {
                                let _ = evt_tx.send(NetEvent::Sound { channel, from, sound });
                            }
                            ServerMessage::SoundUi { channel, from, sound } => {
                                let _ = evt_tx.send(NetEvent::SoundUi { channel, from, sound });
                            }
                            ServerMessage::Staff { staff } => {
                                let _ = evt_tx.send(NetEvent::Staff(staff));
                            }
                            ServerMessage::Caps { caps } => {
                                let _ = evt_tx.send(NetEvent::Caps(caps));
                            }
                            ServerMessage::Move { channel, afk } => {
                                let _ = evt_tx.send(NetEvent::Moved {
                                    channel,
                                    afk: afk.unwrap_or(false),
                                });
                            }
                            ServerMessage::RoomKicked { channel, banned } => {
                                let _ = evt_tx.send(NetEvent::RoomKicked {
                                    channel,
                                    banned: banned.unwrap_or(false),
                                });
                            }
                            ServerMessage::Sanction {
                                kind,
                                channel,
                                member,
                                actor,
                            } => {
                                let _ = evt_tx.send(NetEvent::Sanction {
                                    kind,
                                    channel,
                                    member,
                                    actor,
                                });
                            }
                            ServerMessage::ServerReboot {
                                at,
                                seconds,
                                reason,
                            } => {
                                let _ = evt_tx.send(NetEvent::ServerReboot {
                                    at,
                                    seconds,
                                    reason,
                                });
                            }
                            ServerMessage::RoomMuted { channel } => {
                                let _ = evt_tx.send(NetEvent::RoomMuted(channel));
                            }
                            ServerMessage::RoomUnmuted { channel } => {
                                let _ = evt_tx.send(NetEvent::RoomUnmuted(channel));
                            }
                            ServerMessage::RoomDeafened { channel } => {
                                let _ = evt_tx.send(NetEvent::RoomDeafened(channel));
                            }
                            ServerMessage::RoomUndeafened { channel } => {
                                let _ = evt_tx.send(NetEvent::RoomUndeafened(channel));
                            }
                            ServerMessage::Paused { channel, until } => {
                                let _ = evt_tx.send(NetEvent::Paused { channel, until });
                            }
                            ServerMessage::Modlog { channel, entries } => {
                                let _ = evt_tx.send(NetEvent::Modlog { channel, entries });
                            }
                            ServerMessage::Reports { channel, entries } => {
                                let _ = evt_tx.send(NetEvent::Reports { channel, entries });
                            }
                            ServerMessage::Webhooks { channel, hooks } => {
                                let _ = evt_tx.send(NetEvent::Webhooks { channel, hooks });
                            }
                            ServerMessage::WebhookSecret {
                                channel,
                                id,
                                url,
                                github_url,
                                rotated,
                            } => {
                                let _ = evt_tx.send(NetEvent::WebhookSecret {
                                    channel,
                                    id,
                                    url,
                                    github_url,
                                    rotated: rotated == Some(true),
                                });
                            }
                            ServerMessage::WebhookAvatar {
                                channel,
                                id,
                                avatar,
                            } => {
                                let _ = evt_tx.send(NetEvent::WebhookAvatar {
                                    channel,
                                    id,
                                    avatar,
                                });
                            }
                            ServerMessage::Pong => {
                                awaiting_pong_since = None;
                                if let Some(sent) = ping_sent_at.take() {
                                    let ms = sent.elapsed().as_millis().max(1) as u32;
                                    let _ = evt_tx.send(NetEvent::LatencyMs(ms));
                                }
                            }
                            ServerMessage::Refused { reason } => {
                                rooftop_core::diag::log(format!("net refused url={server_base} reason='{reason}'"));
                                let _ = evt_tx.send(NetEvent::Status {
                                    server_url: Some(server_base.to_string()),
                                    state: ConnStatus::Refused,
                                    detail: format!("Refusé : {reason}"),
                                });
                                return Ok(NetConnOutcome::Refused);
                            }
                            // ServerMessage::Reported is emitted by every Rooftop room server (`shared/protocol.ts`).
                            ServerMessage::Reported { nonce } => {
                                let _ = evt_tx.send(NetEvent::Reported { nonce });
                            }
                            ServerMessage::Error { code, wait, channel, nonce } => {
                                if let Some(nonce) = nonce {
                                    if nonce.starts_with("rep-") {
                                        let _ = evt_tx.send(NetEvent::ReportRefused { nonce, code, wait });
                                    } else {
                                        let _ = evt_tx.send(NetEvent::SayRefused { nonce, code, wait });
                                    }
                                    continue;
                                }
                                let _ = evt_tx.send(NetEvent::ServerError { code, wait, channel });
                            }
                            ServerMessage::RateAsk { .. } | ServerMessage::RateNone => {
                                if let Some(rate) = rooftop_core::rate::RateIn::from_server(&msg) {
                                    let _ = evt_tx.send(NetEvent::Rate(rate));
                                }
                            }
                            _ => {}
                        }
                    }
                    WsMessage::Ping(payload) => {
                        let _ = sink.send(WsMessage::Pong(payload)).await;
                    }
                    WsMessage::Pong(_) => {
                        awaiting_pong_since = None;
                    }
                    WsMessage::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    Ok(NetConnOutcome::Disconnected("Serveur fermé".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voice_state() -> VoiceState {
        VoiceState {
            channel: "a1".into(),
            muted: false,
            deafened: false,
            server_deafened: None,
            listen: None,
            cam: None,
            screen: None,
            reconnecting: None,
            layers: None,
            no_clips: None,
            recording: None,
        }
    }

    #[test]
    fn without_a_kept_connection_everything_goes_to_the_space_we_look_at() {
        assert_eq!(slot_for(&NetCommand::Voice(None), false), Slot::View);
        assert_eq!(slot_for(&NetCommand::RequestMedia, false), Slot::View);
        assert_eq!(
            slot_for(&NetCommand::OnVoice(Box::new(NetCommand::Wizz { channel: "a1".into() })), false),
            Slot::View
        );
    }

    #[test]
    fn the_call_goes_to_the_kept_connection_the_rest_to_the_space_we_look_at() {
        assert_eq!(slot_for(&NetCommand::Voice(None), true), Slot::Voice);
        assert_eq!(slot_for(&NetCommand::VoiceAgain(voice_state()), true), Slot::Voice);
        assert_eq!(slot_for(&NetCommand::RequestMedia, true), Slot::Voice);
        assert_eq!(
            slot_for(&NetCommand::OnVoice(Box::new(NetCommand::Wizz { channel: "a1".into() })), true),
            Slot::Voice
        );
        assert_eq!(slot_for(&NetCommand::Wizz { channel: "b1".into() }, true), Slot::View);
        assert_eq!(
            slot_for(
                &NetCommand::Say {
                    channel: "b1".into(),
                    text: "salut".into(),
                    files: None,
                    file_meta: None,
                    reply: None,
                    nonce: None,
                    quiet: false,
                    persona: None,
                },
                true
            ),
            Slot::View
        );
    }

    #[test]
    fn a_wrapped_command_says_the_same_as_the_bare_one() {
        let bare = client_message(NetCommand::Wizz { channel: "a1".into() }).unwrap();
        let wrapped = client_message(NetCommand::OnVoice(Box::new(NetCommand::Wizz { channel: "a1".into() }))).unwrap();
        assert_eq!(serde_json::to_string(&bare).unwrap(), serde_json::to_string(&wrapped).unwrap());
        assert!(client_message(NetCommand::Park).is_none());
        assert!(client_message(NetCommand::DropVoice).is_none());
        assert!(client_message(NetCommand::DisconnectView).is_none());
        assert!(client_message(NetCommand::ParkWarm { conn_id: 1 }).is_none());
        assert!(client_message(NetCommand::ActivateWarm { conn_id: 1 }).is_none());
        assert!(client_message(NetCommand::DropWarm { conn_id: 1 }).is_none());
        assert!(client_message(NetCommand::DropAllWarm).is_none());
    }

    #[tokio::test]
    async fn trim_warm_pool_enforces_lru_cap_and_preserves_voice_slot() {
        let mk = |id: u64| {
            let (out, _rx) = mpsc::unbounded_channel();
            let task = tokio::spawn(async { tokio::time::sleep(Duration::from_secs(60)).await });
            let viewing = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            (id, Conn { conn_id: id, task, out, viewing })
        };
        let total = (MAX_NET_POOL_CONNS as u64) + 1;
        let mut pool: Vec<(u64, Conn)> = (1..=total).map(mk).collect();
        // With active view (1) and no voice: cap allows at most MAX_NET_POOL_CONNS - 1 warm entries; oldest (1..=2) evicted.
        trim_warm_pool(&mut pool, true, false);
        let ids: Vec<u64> = pool.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, (3..=total).collect::<Vec<u64>>());
        // With both view (1) and voice (1): cap allows at most MAX_NET_POOL_CONNS - 2 warm entries; oldest (3) evicted.
        trim_warm_pool(&mut pool, true, true);
        let ids: Vec<u64> = pool.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, (4..=total).collect::<Vec<u64>>());
        for (_, c) in pool {
            c.abort();
        }
    }

    #[test]
    fn emitter_tags_every_event_with_its_connection_id() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emit_a = Emitter { tx: tx.clone(), conn_id: 7 };
        let emit_b = Emitter { tx, conn_id: 8 };
        emit_a.send(NetEvent::LatencyMs(10)).unwrap();
        emit_b.send(NetEvent::LatencyMs(20)).unwrap();
        match rx.try_recv().unwrap() {
            NetEvent::From { conn_id: 7, event } => assert!(matches!(*event, NetEvent::LatencyMs(10))),
            other => panic!("expected From(7, LatencyMs(10)), got {other:?}"),
        }
        match rx.try_recv().unwrap() {
            NetEvent::From { conn_id: 8, event } => assert!(matches!(*event, NetEvent::LatencyMs(20))),
            other => panic!("expected From(8, LatencyMs(20)), got {other:?}"),
        }
    }

    #[tokio::test]
    async fn dropping_the_kept_connection_still_sends_what_was_queued() {
        // The kept connection's sender is dropped right after leaving the call is queued: the queue
        // gives the goodbye first, then says it is over.
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<ClientMessage>();
        out_tx.send(ClientMessage::Voice { state: None, resume: false }).unwrap();
        drop(out_tx);
        assert!(matches!(out_rx.recv().await, Some(ClientMessage::Voice { state: None, .. })));
        assert!(out_rx.recv().await.is_none());
    }

    #[test]
    fn what_was_done_too_long_ago_is_forgotten_and_the_list_is_bounded() {
        let t0 = std::time::Instant::now();
        let mut held = HeldActions::default();
        assert!(held.keep(ClientMessage::Ping, t0).is_some());
        assert!(held.keep(ClientMessage::Voice { state: None, resume: false }, t0).is_some());
        assert!(held.keep(ClientMessage::Unsay { message: 1 }, t0).is_none());
        assert!(held.keep(ClientMessage::Unsay { message: 2 }, t0 + Duration::from_secs(14)).is_none());
        let due = held.take(t0 + Duration::from_secs(16));
        assert!(matches!(due.as_slice(), [ClientMessage::Unsay { message: 2 }]));
        for message in 0..100 {
            held.keep(ClientMessage::Unsay { message }, t0);
        }
        assert_eq!(held.take(t0).len(), HeldActions::MOST);
    }

    /// A reaction given while the server was away, and another before its welcome: both after the hello, once, in order.
    #[tokio::test]
    async fn net_loopback_what_was_done_during_a_cut_goes_after_the_welcome() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (out_tx, mut out_rx) = mpsc::unbounded_channel();
        let (tx, _events) = mpsc::unbounded_channel();
        let react = |message| ClientMessage::React { message, emoji: "x".into() };
        let mut held = HeldActions::default();
        assert!(held.keep(react(1), std::time::Instant::now()).is_none());
        out_tx.send(react(2)).unwrap();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let info = serde_json::json!({ "app": "rooftop", "protocol": 2, "name": "Rooftop", "password": false });
            // Long enough for what waits to go too early, if it did.
            tokio::time::sleep(Duration::from_millis(150)).await;
            ws.send(WsMessage::Text(serde_json::json!({ "t": "challenge", "nonce": "n", "info": info }).to_string().into())).await.unwrap();
            let mut said = Vec::new();
            while said.iter().filter(|one: &&serde_json::Value| one["t"] == "react").count() < 2 {
                let WsMessage::Text(text) = ws.next().await.unwrap().unwrap() else { continue };
                let one: serde_json::Value = serde_json::from_str(&text).unwrap();
                if one["t"] == "hello" {
                    let welcome = serde_json::json!({
                        "t": "welcome", "me": "me", "info": info, "channels": [], "categories": [], "roles": [],
                        "members": [], "emojis": [], "events": [],
                    });
                    ws.send(WsMessage::Text(welcome.to_string().into())).await.unwrap();
                }
                said.push(one);
            }
            said
        };
        let identity = Identity::generate_ephemeral();
        let viewing = std::sync::atomic::AtomicBool::new(true);
        let emitter = Emitter { tx, conn_id: 1 };
        let mut welcomed = false;
        let client = run_connection(
            &base, "Zoe", None, None, None, None, false, &identity, &viewing, &mut out_rx, &emitter, &mut welcomed, &mut held,
        );
        let said = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::select! { said = server => said, _ = client => panic!("the connection ended first") }
        })
        .await
        .unwrap();
        assert_eq!(said[0]["t"], "hello");
        let reacted: Vec<_> = said.iter().filter(|one| one["t"] == "react").map(|one| one["message"].as_u64().unwrap()).collect();
        assert_eq!(reacted, [1, 2]);
    }

    #[test]
    fn signed_in_reconnect_never_downgrades_hosted_ws_to_unauthenticated_guest() {
        assert!(should_defer_ws_without_pass(true, true, false));
        // Cached pass, signed-out session (refused upstream), or self-hosted server never block here.
        assert!(!should_defer_ws_without_pass(true, true, true));
        assert!(!should_defer_ws_without_pass(true, false, false));
        assert!(!should_defer_ws_without_pass(false, true, false));
    }

    #[test]
    fn viewing_message_serializes_to_protocol_wire_format() {
        let off = serde_json::to_value(ClientMessage::Viewing { on: false }).unwrap();
        let on = serde_json::to_value(ClientMessage::Viewing { on: true }).unwrap();
        assert_eq!(off, serde_json::json!({ "t": "viewing", "on": false }));
        assert_eq!(on, serde_json::json!({ "t": "viewing", "on": true }));
    }

    #[tokio::test]
    async fn activate_warm_miss_emits_warm_miss_for_cold_fallback() {
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (evt_tx, mut evt_rx) = mpsc::unbounded_channel();
        let http = RooftopHttp::new(
            "https://new.rooftop.test".into(),
            "https://new.rooftop.test".into(),
            "https://new.rooftop.test".into(),
            None,
        );
        let task = spawn_net_task(Identity::generate_ephemeral(), http, cmd_rx, evt_tx);
        cmd_tx.send(NetCommand::ActivateWarm { conn_id: 42 }).unwrap();
        let evt = tokio::time::timeout(Duration::from_secs(2), evt_rx.recv())
            .await
            .expect("WarmMiss must arrive promptly")
            .expect("channel open");
        assert!(
            matches!(evt, NetEvent::WarmMiss { conn_id: 42 }),
            "ActivateWarm on missing conn_id must emit WarmMiss(42), got {evt:?}"
        );
        drop(cmd_tx);
        let _ = task.await;
    }
}
