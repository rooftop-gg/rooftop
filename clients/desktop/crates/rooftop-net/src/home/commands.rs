//! What the app asks the friends link, and how it is written.
use super::*;

#[derive(Debug, Clone)]
pub enum HomeCommand {
    Connect {
        front_url: String,
        pass: Option<String>,
    },
    /// Re-send a freshly minted ES256 pass on the active socket (e.g. after changing @handle) without dropping calls.
    RefreshPass,
    Disconnect,
    /// Whether one is at this computer: « active » (last hand `ago` ms back), « locked » (`ago` ms back) or « unknown ».
    Desk {
        state: &'static str,
        ago: u64,
    },
    Presence {
        status: Option<String>,
        auto: Option<bool>,
        mood: Option<String>,
        mood_emoji: Option<Option<String>>,
        mood_until: Option<Option<u64>>,
    },
    Avatar(Option<String>),
    Where {
        base: Option<String>,
        room: Option<String>,
        afk: Option<bool>,
    },
    AddFriend(String),
    AcceptFriend(String),
    RemoveFriend(String),
    BlockFriend {
        /// An account, or `name:<verified handle>` for someone met on a server.
        id: String,
        on: bool,
        /// `block-…`: a refusal of the server names it.
        nonce: String,
    },
    OpenThread(String),
    OpenThreadAfter {
        with: String,
        after: u64,
    },
    OlderThread {
        with: String,
        before: u64,
    },
    MarkRead(String),
    MarkReadUpTo {
        with: String,
        up_to: u64,
        force: bool,
    },
    SearchDm {
        with: String,
        q: String,
        from: Option<String>,
        has: Option<String>,
        pinned: Option<bool>,
        sort: Option<String>,
        limit: Option<u32>,
    },
    SearchAll {
        q: String,
        scope: rooftop_core::protocol::GlobalSearchScope,
        sort: Option<String>,
        limit: Option<u32>,
    },
    PinDm {
        with: String,
        id: u64,
        on: bool,
    },
    DmPins(String),
    /// The pins of a conversation, asked by opening its panel (counted, without anything about who).
    DmPinsShown(String),
    StartDm(String),
    Mutuals(String),
    Say {
        to: String,
        text: String,
        files: Option<Vec<String>>,
        file_meta: Option<std::collections::HashMap<String, rooftop_core::protocol::FileAttachmentMeta>>,
        reply: Option<u64>,
        sound: Option<PlayedSound>,
        call: Option<bool>,
        streamed: Option<bool>,
        /// Our own name for this send (`outbox.rs`).
        nonce: Option<String>,
        persona: Option<MessagePersona>,
    },
    ProfileSave(serde_json::Value),
    Typing(String),
    React {
        with: String,
        note: u64,
        emoji: String,
    },
    /// One's own note deleted for everyone (`shared/home.ts` `unsay`).
    Unsay {
        with: String,
        note: u64,
    },
    /// New words for one's own note (`shared/home.ts` `edit`).
    Edit {
        with: String,
        note: u64,
        text: String,
    },
    Wizz(String),
    Voice {
        with: Option<String>,
        muted: bool,
        deafened: bool,
        cam: bool,
        screen: bool,
        /// The layers our screen goes out in (`None` when not sharing).
        layers: Option<String>,
        /// Exclude our voice & screen share from peers' recordings and clips.
        no_clips: bool,
        /// Whether we are actively recording this call locally.
        recording: bool,
        /// Where we already were, said again: never takes the call back from another device of ours.
        resume: bool,
    },
    DeclineCall(String),
    /// Re-ring unjoined participants in an active DM/group call (15s cooldown).
    RingCall {
        with: String,
        target: Option<String>,
    },
    /// Update account DM / friend-request privacy settings.
    SetPrivacy {
        dm_privacy: Option<String>,
        friend_privacy: Option<String>,
    },
    /// Accept, silently ignore, or block an incoming DM message request.
    DmRequestAction {
        from: String,
        action: String,
    },
    /// Re-request a fresh LiveKit MediaPass for an active DM call (after media drop/timeout).
    RequestMedia(String),
    /// Send one voice MLS Delivery Service op for an active DM/group call.
    SendMls {
        with: String,
        op: rooftop_core::mls::MlsClientOp,
    },
    /// Send one persistent E2EE Delivery Service / vault op over Home WS.
    SendE2ee(rooftop_core::e2ee::E2eeClientOp),
    /// Enable or disable opt-in post-quantum E2EE for new messages in a DM or Group DM.
    SetDmE2ee {
        with: String,
        enabled: bool,
        device_id: Option<String>,
        ts: Option<u64>,
        sig: Option<String>,
    },
    /// Send a post-quantum E2EE DM or Group DM message.
    SayEncrypted {
        to: String,
        files: Option<Vec<String>>,
        reply: Option<u64>,
        nonce: Option<String>,
        persona: Option<MessagePersona>,
        e2ee: rooftop_core::e2ee::EncryptedMessageEnvelope,
    },
    /// Edit a post-quantum E2EE DM or Group DM note (anti-downgrade).
    EditEncrypted {
        with: String,
        note: u64,
        e2ee: rooftop_core::e2ee::EncryptedMessageEnvelope,
    },
    /// Report a DM user or DM message to the Home server (`shared/home.ts`).
    Report {
        with: String,
        note: Option<u64>,
        why: String,
        detail: Option<String>,
        nonce: Option<String>,
    },
    RoomPref {
        room: String,
        pinned: Option<bool>,
        notify: Option<String>,
        until: Option<u64>,
    },
    DmPref {
        with: String,
        pinned: Option<bool>,
        hidden: Option<bool>,
        muted: Option<bool>,
        muted_until: Option<Option<u64>>,
    },
    AddSound {
        file: String,
        name: String,
        emoji: Option<String>,
    },
    RemoveSound(String),
    /// Send a real test push notification to all registered iOS/Android phones (`push_test`).
    PushTest,
    /// `rate_check`, `rate` or `rate_skip`, worded as for a rooms server.
    Rate(rooftop_core::protocol::ClientMessage),
    /// Mark every readable text channel of a space as read without switching to it (`space_read`).
    SpaceRead(String),
    /// Explicitly join a public server from the directory so it syncs to the space list immediately (`space_join`).
    SpaceJoin(String),
    /// Off one's list of servers after leaving one: a regional server does not hold the list (`space_drop`).
    SpaceDrop(String),
    /// Save custom drag-and-drop server rail order so every device shows spaces in the exact same order (`space_order`).
    SpaceOrder(Vec<String>),
    /// The order and the folders together, instead of `SpaceOrder`, for a server that keeps folders (`space_layout`).
    SpaceLayout { order: Vec<String>, folders: Vec<rooftop_core::store::SpaceFolder> },
    /// Mark account onboarding as completed (persisted across devices).
    Onboarded,
    /// Create a new Group DM (`g:...`) with selected friends.
    MakeGroup {
        with: String,
        add: Vec<String>,
        name: Option<String>,
        icon: Option<String>,
    },
    /// Add friends to an existing Group DM.
    AddGroup {
        group: String,
        add: Vec<String>,
    },
    /// Rename a Group DM and/or update its custom icon.
    NameGroup {
        group: String,
        name: Option<String>,
        icon: Option<Option<String>>,
    },
    /// Remove a member from a Group DM (owner-only).
    KickGroup {
        group: String,
        who: String,
    },
    /// Leave a Group DM.
    LeaveGroup(String),
    /// Transfer Group DM ownership to another member (owner-only).
    TransferGroup {
        group: String,
        to: String,
    },
    /// Refresh lootboxes, badges, and voice progress (`inventory_refresh`).
    InventoryRefresh,
    /// Crack open an unopened Rooftop Collector Lootbox (`loot_open`).
    LootOpen(String),
    /// Show or hide an owned collectible badge on profile & member lists (`badge_equip`).
    BadgeEquip {
        badge: String,
        equipped: bool,
    },
}

pub(super) fn home_command_to_json(cmd: HomeCommand) -> Option<serde_json::Value> {
    Some(match cmd {
        HomeCommand::Presence { status, auto, mood, mood_emoji, mood_until } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "presence".into());
            if let Some(s) = status {
                m.insert("status".into(), s.into());
            }
            if let Some(a) = auto {
                m.insert("auto".into(), a.into());
            }
            if let Some(mo) = mood {
                m.insert("mood".into(), mo.into());
            }
            if let Some(me_opt) = mood_emoji {
                m.insert(
                    "moodEmoji".into(),
                    match me_opt {
                        Some(em) => em.into(),
                        None => serde_json::Value::Null,
                    },
                );
            }
            if let Some(mu_opt) = mood_until {
                m.insert(
                    "moodUntil".into(),
                    match mu_opt {
                        Some(ts) => ts.into(),
                        None => serde_json::Value::Null,
                    },
                );
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::Avatar(file) => serde_json::json!({ "t": "avatar", "file": file }),
        HomeCommand::Where { base, room, afk } => {
            serde_json::json!({ "t": "where", "base": base, "room": room, "afk": afk })
        }
        HomeCommand::AddFriend(name) => serde_json::json!({ "t": "add", "name": name }),
        HomeCommand::AcceptFriend(id) => serde_json::json!({ "t": "accept", "id": id }),
        HomeCommand::RemoveFriend(id) => serde_json::json!({ "t": "remove", "id": id }),
        HomeCommand::BlockFriend { id, on, nonce } => {
            serde_json::json!({ "t": "block", "id": id, "on": on, "nonce": nonce })
        },
        HomeCommand::OpenThread(with) => serde_json::json!({ "t": "open", "with": with }),
        HomeCommand::OpenThreadAfter { with, after } => {
            serde_json::json!({ "t": "open", "with": with, "after": after })
        }
        HomeCommand::OlderThread { with, before } => {
            serde_json::json!({ "t": "older", "with": with, "before": before })
        }
        HomeCommand::MarkRead(with) => serde_json::json!({ "t": "read", "with": with }),
        HomeCommand::MarkReadUpTo { with, up_to, force } => {
            serde_json::json!({ "t": "read", "with": with, "upTo": up_to, "force": force })
        }
        HomeCommand::SearchDm {
            with,
            q,
            from,
            has,
            pinned,
            sort,
            limit,
        } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "search_dm".into());
            m.insert("with".into(), with.into());
            m.insert("q".into(), q.into());
            if let Some(f) = from {
                m.insert("from".into(), f.into());
            }
            if let Some(h) = has {
                m.insert("has".into(), h.into());
            }
            if let Some(p) = pinned {
                m.insert("pinned".into(), p.into());
            }
            if let Some(s) = sort {
                m.insert("sort".into(), s.into());
            }
            if let Some(l) = limit {
                m.insert("limit".into(), l.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::SearchAll {
            q,
            scope,
            sort,
            limit,
        } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "search_all".into());
            m.insert("q".into(), q.into());
            m.insert("scope".into(), scope.as_wire().into());
            if let Some(s) = sort {
                m.insert("sort".into(), s.into());
            }
            if let Some(l) = limit {
                m.insert("limit".into(), l.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::PinDm { with, id, on } => {
            serde_json::json!({ "t": "pin_dm", "with": with, "id": id, "on": on })
        }
        HomeCommand::DmPins(with) => serde_json::json!({ "t": "dm_pins", "with": with }),
        HomeCommand::DmPinsShown(with) => serde_json::json!({ "t": "dm_pins", "with": with, "shown": true }),
        HomeCommand::StartDm(name) => serde_json::json!({ "t": "dm_start", "name": name }),
        HomeCommand::Mutuals(person) => serde_json::json!({ "t": "mutuals", "person": person }),
        HomeCommand::SpaceRead(slug) => serde_json::json!({ "t": "space_read", "slug": slug }),
        HomeCommand::SpaceJoin(slug) => serde_json::json!({ "t": "space_join", "slug": slug }),
        HomeCommand::SpaceLayout { order, folders } => serde_json::json!({ "t": "space_layout", "order": order, "folders": folders }),
        HomeCommand::SpaceDrop(slug) => serde_json::json!({ "t": "space_drop", "slug": slug }),
        HomeCommand::SpaceOrder(order) => serde_json::json!({ "t": "space_order", "order": order }),
        HomeCommand::Onboarded => serde_json::json!({ "t": "onboarded" }),
        HomeCommand::Say {
            to,
            text,
            files,
            file_meta,
            reply,
            sound,
            call,
            streamed,
            nonce,
            persona,
        } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "say".into());
            m.insert("to".into(), to.into());
            m.insert("text".into(), text.into());
            if let Some(f) = files {
                m.insert("files".into(), serde_json::to_value(f).ok()?);
            }
            if let Some(fm) = file_meta && !fm.is_empty() {
                m.insert("fileMeta".into(), serde_json::to_value(fm).ok()?);
            }
            if let Some(r) = reply {
                m.insert("reply".into(), r.into());
            }
            if let Some(s) = sound {
                m.insert("sound".into(), s.to_wire_json());
            }
            if let Some(c) = call {
                m.insert("call".into(), c.into());
            }
            if streamed == Some(true) {
                m.insert("streamed".into(), true.into());
            }
            if let Some(n) = nonce {
                m.insert("nonce".into(), n.into());
            }
            if let Some(p) = persona {
                m.insert("persona".into(), serde_json::to_value(p).ok()?);
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::ProfileSave(profile) => {
            serde_json::json!({ "t": "profile_save", "profile": profile })
        }
        HomeCommand::Typing(to) => serde_json::json!({ "t": "typing", "to": to }),
        HomeCommand::React { with, note, emoji } => {
            serde_json::json!({ "t": "react", "with": with, "note": note, "emoji": emoji })
        }
        HomeCommand::Unsay { with, note } => serde_json::json!({ "t": "unsay", "with": with, "note": note }),
        HomeCommand::Edit { with, note, text } => {
            serde_json::json!({ "t": "edit", "with": with, "note": note, "text": text })
        }
        HomeCommand::Wizz(to) => serde_json::json!({ "t": "wizz", "to": to }),
        HomeCommand::Voice {
            with,
            muted,
            deafened,
            cam,
            screen,
            layers,
            no_clips,
            recording,
            resume,
        } => {
            let mut said = serde_json::json!({
                "t": "voice",
                "with": with,
                "muted": muted,
                "deafened": deafened,
                "cam": cam,
                "screen": screen,
            });
            if let Some(layers) = layers {
                said["layers"] = serde_json::Value::String(layers);
            }
            if no_clips {
                said["noClips"] = serde_json::Value::Bool(true);
            }
            if recording {
                said["recording"] = serde_json::Value::Bool(true);
            }
            if resume {
                said["resume"] = serde_json::Value::Bool(true);
            }
            said
        }
        HomeCommand::DeclineCall(with) => serde_json::json!({ "t": "decline", "with": with }),
        HomeCommand::RingCall { with, target } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "ring".into());
            m.insert("with".into(), with.into());
            if let Some(tgt) = target {
                m.insert("target".into(), tgt.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::SetPrivacy { dm_privacy, friend_privacy } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "set_privacy".into());
            if let Some(dm) = dm_privacy {
                m.insert("dmPrivacy".into(), dm.into());
            }
            if let Some(fr) = friend_privacy {
                m.insert("friendPrivacy".into(), fr.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::DmRequestAction { from, action } => {
            serde_json::json!({ "t": "dm_request_action", "from": from, "action": action })
        }
        HomeCommand::RequestMedia(with) => serde_json::json!({ "t": "media", "with": with }),
        HomeCommand::SendMls { with, op } => {
            let mut obj = match serde_json::to_value(&op) {
                Ok(serde_json::Value::Object(m)) => m,
                other => {
                    rooftop_core::diag::log(format!("home mls serialize error with={with}: {other:?}"));
                    return None;
                }
            };
            obj.insert("t".into(), serde_json::json!("mls"));
            obj.insert("with".into(), serde_json::json!(with));
            serde_json::Value::Object(obj)
        }
        HomeCommand::SendE2ee(op) => {
            let mut obj = match serde_json::to_value(&op) {
                Ok(serde_json::Value::Object(m)) => m,
                other => {
                    rooftop_core::diag::log(format!("home e2ee serialize error: {other:?}"));
                    return None;
                }
            };
            obj.insert("t".into(), serde_json::json!("e2ee"));
            serde_json::Value::Object(obj)
        }
        HomeCommand::SetDmE2ee { with, enabled, device_id, ts, sig } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "dm_e2ee".into());
            m.insert("with".into(), with.into());
            m.insert("enabled".into(), enabled.into());
            if let Some(d) = device_id {
                m.insert("deviceId".into(), d.into());
            }
            if let Some(t) = ts {
                m.insert("ts".into(), t.into());
            }
            if let Some(s) = sig {
                m.insert("sig".into(), s.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::SayEncrypted {
            to,
            files,
            reply,
            nonce,
            persona,
            e2ee,
        } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "say".into());
            m.insert("to".into(), to.into());
            m.insert("text".into(), "".into());
            let e2ee_val = match serde_json::to_value(&e2ee) {
                Ok(v) => v,
                Err(err) => {
                    rooftop_core::diag::log(format!("home say_encrypted e2ee serialize error: {err}"));
                    return None;
                }
            };
            m.insert("e2ee".into(), e2ee_val);
            if let Some(f) = files {
                if !f.is_empty() {
                    match serde_json::to_value(&f) {
                        Ok(v) => { m.insert("files".into(), v); }
                        Err(err) => {
                            rooftop_core::diag::log(format!("home say_encrypted files serialize error: {err}"));
                            return None;
                        }
                    }
                }
            }
            if let Some(r) = reply {
                m.insert("reply".into(), r.into());
            }
            if let Some(n) = nonce {
                m.insert("nonce".into(), n.into());
            }
            if let Some(p) = persona {
                match serde_json::to_value(&p) {
                    Ok(v) => { m.insert("persona".into(), v); }
                    Err(err) => {
                        rooftop_core::diag::log(format!("home say_encrypted persona serialize error: {err}"));
                        return None;
                    }
                }
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::EditEncrypted { with, note, e2ee } => {
            serde_json::json!({
                "t": "edit",
                "with": with,
                "note": note,
                "text": "",
                "e2ee": e2ee,
            })
        }
        HomeCommand::Report { with, note, why, detail, nonce } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "report".into());
            m.insert("with".into(), with.into());
            m.insert("why".into(), why.into());
            if let Some(n) = note {
                m.insert("note".into(), n.into());
            }
            if let Some(d) = detail.filter(|s| !s.trim().is_empty()) {
                m.insert("detail".into(), d.into());
            }
            if let Some(n) = nonce {
                m.insert("nonce".into(), n.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::Desk { state, ago } => serde_json::json!({ "t": "desk", "state": state, "ago": ago }),
        HomeCommand::RoomPref { room, pinned, notify, until } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "roompref".into());
            m.insert("room".into(), room.into());
            if let Some(p) = pinned {
                m.insert("pinned".into(), p.into());
            }
            if let Some(n) = notify {
                m.insert("notify".into(), n.into());
            }
            if let Some(u) = until {
                m.insert("until".into(), u.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::DmPref { with, pinned, hidden, muted, muted_until } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "dm_pref".into());
            m.insert("with".into(), with.into());
            if let Some(p) = pinned {
                m.insert("pinned".into(), p.into());
            }
            if let Some(h) = hidden {
                m.insert("hidden".into(), h.into());
            }
            if let Some(mu) = muted {
                m.insert("muted".into(), mu.into());
            }
            if let Some(until_opt) = muted_until {
                m.insert(
                    "mutedUntil".into(),
                    match until_opt {
                        Some(ts) => ts.into(),
                        None => serde_json::Value::Null,
                    },
                );
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::AddSound { file, name, emoji } => {
            serde_json::json!({ "t": "sound", "file": file, "name": name, "emoji": emoji })
        }
        HomeCommand::RemoveSound(file) => serde_json::json!({ "t": "unsound", "file": file }),
        HomeCommand::PushTest => serde_json::json!({ "t": "push_test" }),
        HomeCommand::MakeGroup { with, add, name, icon } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "group".into());
            m.insert("with".into(), with.into());
            m.insert("add".into(), serde_json::json!(add));
            if let Some(n) = name.filter(|s| !s.trim().is_empty()) {
                m.insert("name".into(), n.into());
            }
            if let Some(ic) = icon.filter(|s| !s.trim().is_empty()) {
                m.insert("icon".into(), ic.into());
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::AddGroup { group, add } => {
            serde_json::json!({ "t": "group", "with": group, "add": add })
        }
        HomeCommand::NameGroup { group, name, icon } => {
            let mut m = serde_json::Map::new();
            m.insert("t".into(), "namegroup".into());
            m.insert("group".into(), group.into());
            if let Some(n) = name {
                m.insert("name".into(), n.into());
            }
            if let Some(ic) = icon {
                m.insert("icon".into(), match ic {
                    Some(s) => serde_json::Value::String(s),
                    None => serde_json::Value::Null,
                });
            }
            serde_json::Value::Object(m)
        }
        HomeCommand::KickGroup { group, who } => {
            serde_json::json!({ "t": "kickgroup", "group": group, "who": who })
        }
        HomeCommand::LeaveGroup(group) => serde_json::json!({ "t": "leavegroup", "group": group }),
        HomeCommand::TransferGroup { group, to } => {
            serde_json::json!({ "t": "transfergroup", "group": group, "to": to })
        }
        HomeCommand::InventoryRefresh => serde_json::json!({ "t": "inventory_refresh" }),
        HomeCommand::LootOpen(id) => serde_json::json!({ "t": "loot_open", "id": id }),
        HomeCommand::BadgeEquip { badge, equipped } => {
            serde_json::json!({ "t": "badge_equip", "badge": badge, "equipped": equipped })
        }
        HomeCommand::Rate(msg) => return serde_json::to_value(msg).ok(),
        HomeCommand::Connect { .. } | HomeCommand::RefreshPass | HomeCommand::Disconnect => return None,
    })
}
