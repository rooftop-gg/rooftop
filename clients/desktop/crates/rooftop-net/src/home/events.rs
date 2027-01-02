//! What the friends link tells the app.
use super::*;

#[derive(Debug, Clone)]
pub enum HomeEvent {
    Welcome {
        me: String,
        friends: Vec<FriendPerson>,
        asks: Vec<FriendPerson>,
        asked: Vec<FriendPerson>,
        blocked: Vec<FriendPerson>,
        groups: Vec<DmGroup>,
        upload_token: Option<String>,
        sounds: Vec<CustomSound>,
        status: Option<String>,
        mood: Option<String>,
        mood_emoji: Option<String>,
        mood_until: Option<u64>,
        avatar: Option<String>,
        room_prefs: Vec<RoomPref>,
        dm_prefs: Vec<DmPref>,
        dm_e2ee: Vec<String>,
        onboarded_at: Option<u64>,
        push_phones: (u32, u32),
        staff: bool,
        spaces: Vec<SpaceEntry>,
        space_order: Vec<String>,
        /// The order and the folders the account keeps; `None` from an older server.
        space_layout: Option<SpaceLayout>,
        hub_left: bool,
        profiles: Vec<Profile>,
        dm_privacy: String,
        friend_privacy: String,
        dm_requests: Vec<DmRequest>,
        inventory: InventorySnapshot,
    },
    Inventory(InventorySnapshot),
    LootOpened {
        crate_item: LootCrate,
        inventory: InventorySnapshot,
    },
    SelfState {
        status: Option<String>,
        mood: Option<String>,
        mood_emoji: Option<String>,
        mood_until: Option<u64>,
        avatar: Option<Option<String>>,
    },
    Blocked(Vec<FriendPerson>),
    DmPref(DmPref),
    DmE2ee {
        with: String,
        enabled: bool,
        by: String,
        device_id: Option<String>,
        ts: Option<u64>,
        sig: Option<String>,
    },
    Privacy {
        dm_privacy: String,
        friend_privacy: String,
    },
    DmRequests(Vec<DmRequest>),
    Profiles {
        profiles: Vec<Profile>,
    },
    /// The order and the folders the account keeps, at each change.
    SpaceLayout(SpaceLayout),
    /// One's spaces, all of them, each time the list changes, in their order (last talked first).
    Spaces {
        list: Vec<SpaceEntry>,
        space_order: Vec<String>,
        hub_left: bool,
    },
    PushPhones {
        ios: u32,
        android: u32,
    },
    PushTested {
        sent: u32,
        failed: u32,
        gone: u32,
        count: u32,
        detail: Option<String>,
    },
    Person {
        role: String,
        person: FriendPerson,
    },
    Gone(String),
    Group {
        group: DmGroup,
        open: bool,
    },
    GroupLeft {
        id: String,
        kicked: bool,
    },
    Note {
        with: String,
        note: DirectNote,
    },
    Notes {
        with: String,
        notes: Vec<DirectNote>,
        more: bool,
        newer: bool,
        before: Option<u64>,
        after: Option<u64>,
    },
    Wizz {
        with: String,
        from: String,
    },
    Sound {
        with: String,
        from: String,
        sound: PlayedSound,
    },
    SoundUi {
        with: String,
        from: String,
        sound: PlayedSound,
    },
    Staff(bool),
    Typing {
        with: String,
        from: String,
    },
    Reactions {
        with: String,
        note: u64,
        reactions: Vec<Reaction>,
    },
    /// A note of the conversation with new words, whole.
    Edited {
        with: String,
        note: DirectNote,
    },
    /// A note of the conversation deleted for good.
    Unnoted {
        with: String,
        id: u64,
    },
    Read {
        with: String,
        unread: Option<u32>,
        up_to: Option<u64>,
    },
    DmSearchResults {
        with: String,
        q: String,
        results: Vec<DirectNote>,
    },
    SearchAllResults {
        q: String,
        scope: rooftop_core::protocol::GlobalSearchScope,
        sort: String,
        words: Vec<String>,
        results: Vec<rooftop_core::protocol::GlobalSearchHit>,
    },
    DmPinned {
        with: String,
        id: u64,
        on: bool,
    },
    DmPins {
        with: String,
        notes: Vec<DirectNote>,
    },
    Mutuals {
        person: String,
        profile_banner: Option<String>,
        friends: Vec<MutualFriend>,
        servers: Vec<MutualServer>,
    },
    Ring(IncomingRing),
    Unring(String),
    /// Our call with them went on on another device of ours (`moved`).
    CallMoved(String),
    CallState {
        with: String,
        people: Vec<String>,
        no_clips: Vec<String>,
        recorders: Vec<String>,
        started_at: Option<u64>,
    },
    MediaPass {
        with: String,
        livekit_url: String,
        token: String,
        e2ee_suite: Option<String>,
    },
    Mls {
        with: String,
        op: rooftop_core::mls::MlsServerMsg,
    },
    E2ee(rooftop_core::e2ee::E2eeServerOp),
    Sounds(Vec<CustomSound>),
    RoomPref(RoomPref),
    /// A tag or reply on a space we are not currently viewing (`shared/home.ts` `tagged`).
    Tagged {
        base: String,
        server: String,
        room: String,
        room_id: String,
        channel: String,
        message: u64,
        from: String,
        text: String,
        reply: bool,
    },
    /// Live unread activity count from a permanent room/channel in another space (`space_activity`).
    SpaceActivity {
        base: String,
        slug: String,
        room_id: String,
        unread: u32,
        mentions: u32,
    },
    Error(String),
    /// A send of ours refused (`outbox.rs`): its nonce, error code, and optional retry-after seconds.
    SayRefused {
        nonce: String,
        code: String,
        wait: Option<u32>,
    },
    /// Front desk acknowledged a submitted DM/profile report (`t: "reported"`).
    Reported {
        nonce: Option<String>,
    },
    /// Front desk refused a submitted DM/profile report correlated by its `rep-*` nonce.
    /// The block, or its end, of this nonce was not taken.
    BlockRefused(String),
    ReportRefused {
        nonce: String,
        code: String,
        wait: Option<u32>,
    },
    Revoked,
    ServerReboot {
        at: u64,
        seconds: u32,
        reason: Option<String>,
    },
    Disconnected,
    /// The front desk asks for a rating, or says there is none (`rate_ask` / `rate_none`).
    Rate(rooftop_core::rate::RateIn),
}
