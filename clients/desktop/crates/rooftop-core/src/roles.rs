//! Who someone is in a room, in five steps: the same rule as `shared/roles.ts` (`stepIn`), so the app shows only what
//! the server lets through.
//!
//! - Owner (Propriétaire): it is theirs. They alone name or remove its mods.
//! - Mod (Modo): keeps it livable: mutes, pauses, kicks, bans, never another mod nor the owner.
//! - Member (Membre): has an account; talks, writes, invites.
//! - Guest (Invité): came in by a link with a first name, no account.
//!
//! The Rooftop team is the fifth, above them, but it has no step inside a room: it works from /admin.
//!
//! A room with an owner is led by that owner and the mods they named. A room with none (every room of a server of
//! one's own, and the hub's own rooms such as the Lobby) is led by the place's owner (`admin`) and mods (`mod`).

use crate::i18n::Words;
use crate::protocol::{Channel, ChannelCapabilities, Member, PlaceCapabilities, Role};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Step {
    Guest,
    Member,
    Mod,
    Owner,
}

impl Step {
    /// Its name, the same everywhere: never « admin ».
    pub fn word(self, w: Words) -> &'static str {
        match self {
            Step::Owner => w.t("Propriétaire", "Owner"),
            Step::Mod => w.t("Modo", "Mod"),
            Step::Member => w.t("Membre", "Member"),
            Step::Guest => w.t("Invité", "Guest"),
        }
    }
}

/// The fifth step, above the others and outside the rooms.
pub fn team_word(w: Words) -> &'static str {
    w.t("Équipe Rooftop", "Rooftop team")
}

/// Whether a member specifically carries the server-wide `mod` role (not merely `admin`).
pub fn has_mod_role(m: &Member) -> bool {
    match m.role_ids.as_deref() {
        Some(ids) if !ids.is_empty() => ids.iter().any(|r| r == "mod"),
        _ => m.is_mod == Some(true) || m.mod_role == Some(true),
    }
}

fn is_place_mod(m: &Member) -> bool {
    has_mod_role(m)
        || m.role_ids.as_ref().is_some_and(|ids| ids.iter().any(|r| r == "admin"))
}

/// Someone's step in a room; with no room, in the place itself (its owner and mods).
pub fn step_in(room: Option<&Channel>, who: Option<&Member>) -> Step {
    let Some(who) = who else {
        return Step::Guest;
    };
    if who.bot == Some(true) {
        return Step::Mod;
    }
    if who.platform_owner == Some(true) {
        return Step::Owner;
    }
    let owner = room.and_then(|r| r.owner.as_deref());
    if owner == Some(who.id.as_str()) {
        return Step::Owner;
    }
    // The place's own staff keep their step in every room, the ones people made included (20 Dec. 2026): its owner
    // owns them all, its admins and mods lead them all.
    if who.admin || who.role_ids.as_ref().is_some_and(|ids| ids.iter().any(|r| r == "owner")) {
        return Step::Owner;
    }
    if owner.is_some() && room.is_some_and(|r| r.mods.as_ref().is_some_and(|v| v.iter().any(|x| x == &who.id))) {
        return Step::Mod;
    }
    if is_place_mod(who) {
        return Step::Mod;
    }
    if who.player == Some(true) { Step::Member } else { Step::Guest }
}

/// The owner or one of the mods: who may moderate there.
pub fn leads(room: Option<&Channel>, who: Option<&Member>) -> bool {
    step_in(room, who) >= Step::Mod
}

/// The owner alone: names mods, turns guests away.
pub fn owns(room: Option<&Channel>, who: Option<&Member>) -> bool {
    step_in(room, who) == Step::Owner
}

/// Whether `who` administers the place itself: owner, platform owner, or system `admin` role.
/// Matches `server/place/messages/receive.ts` `placeAdmin` (channels, settings, emojis, webhooks; never delete-server or transfer).
pub fn is_place_admin(who: Option<&Member>) -> bool {
    owns(None, who)
        || who.is_some_and(|m| m.role_ids.as_ref().is_some_and(|ids| ids.iter().any(|r| r == "admin")))
}

/// Whether `who` owns `room`, or administers the place on an unowned room (`server/place/messages/receive.ts` `ownsOrAdmin`).
pub fn owns_or_admin(room: Option<&Channel>, who: Option<&Member>) -> bool {
    owns(room, who) || (room.is_none_or(|r| r.owner.is_none()) && is_place_admin(who))
}

/// `shared/roles.ts` `canAdminOwnedRoom`: room owner, Server Owner, Place Admin on an unowned channel, or Place Admin
/// strictly outranking a member/mod-owned room's maker (never a peer Admin's or Server Owner's room).
pub fn can_admin_owned_room(
    room: Option<&Channel>,
    actor: Option<&Member>,
    room_owner: Option<&Member>,
    roles: &[Role],
) -> bool {
    if owns_or_admin(room, actor) {
        return true;
    }
    if room.is_none_or(|r| r.owner.is_none()) || !is_place_admin(actor) {
        return false;
    }
    room_owner.is_none_or(|o| outranks_with_roles(None, actor, Some(o), roles))
}

/// `shared/roles.ts` `makerOrRoomMod`: whether `who` made this room or is one of the mods its maker named, the only ones
/// who hold its keys and say who comes in once someone made it.
pub fn maker_or_room_mod(room: &Channel, who: Option<&Member>) -> bool {
    match (room.owner.as_deref(), who) {
        (Some(owner), Some(m)) => owner == m.id || room.mods.iter().flatten().any(|id| id == &m.id),
        _ => false,
    }
}

/// Whether `actor` may act on `target` there (mute, pause, kick, ban, move, rename): a mod at least, above them, never
/// on oneself. A mod never acts on another mod nor on the owner; nobody acts on the owner.
pub fn outranks(room: Option<&Channel>, actor: Option<&Member>, target: Option<&Member>) -> bool {
    outranks_with_roles(room, actor, target, &[])
}

/// The moderation bits that make a role part of the place's staff (`place_staff`).
const STAFF_PERMS: u32 = PERM_MODERATE_VOICE | PERM_TIMEOUT | PERM_TIMEOUT_BAN | PERM_MANAGE_ROLES;

/// `shared/roles.ts` `placeStaff`: the place's owner, its admins and mods, or a role of the place that moderates;
/// never a bot. Above any room's maker (`outranks_with_roles`).
pub fn place_staff(who: Option<&Member>, roles: &[Role]) -> bool {
    let Some(who) = who else { return false };
    if who.bot == Some(true) {
        return false;
    }
    if who.platform_owner == Some(true) || who.admin || who.is_mod == Some(true) || who.mod_role == Some(true) {
        return true;
    }
    if who.role_ids.iter().flatten().any(|r| r == "owner" || r == "admin" || r == "mod") {
        return true;
    }
    !roles.is_empty() && can_in(Some(who), None, STAFF_PERMS, roles)
}

/// Role-hierarchy-aware `outranks` matching `shared/roles.ts` `outranks(room, actor, target, roles)`.
/// Falls back to step-based ranking for user-owned rooms or when `roles` is empty.
pub fn outranks_with_roles(
    room: Option<&Channel>,
    actor: Option<&Member>,
    target: Option<&Member>,
    roles: &[Role],
) -> bool {
    let (Some(a), Some(t)) = (actor, target) else {
        return false;
    };
    if a.id == t.id {
        return false;
    }
    // In a room someone made, the place's staff stand above its maker and its mods, and rank among themselves as in
    // the place; its maker never acts on them.
    if room.is_some_and(|r| r.owner.is_some()) {
        let (a_staff, t_staff) = (place_staff(Some(a), roles), place_staff(Some(t), roles));
        if a_staff && t_staff {
            return outranks_with_roles(None, Some(a), Some(t), roles);
        }
        if t_staff {
            return false;
        }
        if a_staff && t.bot != Some(true) {
            return true;
        }
    }
    if !roles.is_empty() && room.is_none_or(|r| r.owner.is_none()) {
        let a_pos = highest_role_position(Some(a), roles);
        let t_pos = highest_role_position(Some(t), roles);
        let mut effective_ids: Vec<&str> = a
            .role_ids
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(String::as_str)
            .collect();
        if (a.is_mod == Some(true) || a.mod_role == Some(true))
            && !effective_ids.contains(&"admin")
            && !effective_ids.contains(&"mod")
        {
            effective_ids.push("mod");
        }
        let has_role_mod_perm = roles
            .iter()
            .any(|r| effective_ids.contains(&r.id.as_str()) && (r.perms & STAFF_PERMS) != 0);
        let has_mod_power = a.platform_owner == Some(true) || owns(None, Some(a)) || has_role_mod_perm;
        if !has_mod_power {
            return false;
        }
        return a_pos > t_pos;
    }
    let mine = step_in(room, Some(a));
    mine >= Step::Mod && mine > step_in(room, Some(t))
}

/// Whether `actor` may kick `target` from a voice room:
/// - Moderation kick (`outranks`): always allowed (owner/mod on lower rank, no cooldown).
/// - Fun voice kick: when `!room.mod_kick_only`, any signed-in member (never a guest) currently
///   in the same voice call may kick another participant (never oneself, never a bot).
pub fn may_kick_in_room(
    room: Option<&Channel>,
    actor: Option<&Member>,
    target: Option<&Member>,
    same_voice: bool,
) -> bool {
    may_kick_in_room_with_roles(room, actor, target, same_voice, &[])
}

pub fn may_kick_in_room_with_roles(
    room: Option<&Channel>,
    actor: Option<&Member>,
    target: Option<&Member>,
    same_voice: bool,
    roles: &[Role],
) -> bool {
    let (Some(r), Some(a), Some(t)) = (room, actor, target) else {
        return false;
    };
    if a.id == t.id || t.bot == Some(true) {
        return false;
    }
    if outranks_with_roles(Some(r), Some(a), Some(t), roles)
        && (roles.is_empty() || can_in(Some(a), Some(r), PERM_MODERATE_VOICE, roles))
    {
        return true;
    }
    // The fun kick never reaches who leads there, the place's staff, nor anyone above the one kicking.
    if leads(Some(r), Some(t)) || place_staff(Some(t), roles) || outranks_with_roles(Some(r), Some(t), Some(a), roles) {
        return false;
    }
    same_voice && r.mod_kick_only != Some(true) && step_in(Some(r), Some(a)) != Step::Guest
}

/// How long a pause lasts, in minutes, and nothing else: 10 min, 1 h, 1 day, 1 week.
pub const PAUSE_MINUTES: [u32; 4] = [10, 60, 1440, 10080];

pub fn pause_word(minutes: u32, w: Words) -> &'static str {
    match minutes {
        10 => w.t("10 min", "10 min"),
        60 => w.t("1 h", "1 h"),
        1440 => w.t("1 jour", "1 day"),
        _ => w.t("1 semaine", "1 week"),
    }
}

/// The pace an old slow-mode line of the moderation log speaks of (the slow mode itself is gone).
pub fn slow_word(seconds: u32, w: Words) -> &'static str {
    match seconds {
        0 => w.t("Non", "Off"),
        10 => "10 s",
        30 => "30 s",
        60 => "1 min",
        _ => "5 min",
    }
}

/// A time left, short: « 9 min », « 2 h », « 3 j ».
pub fn left_words(ms: u64, w: Words) -> String {
    let min = ms.div_ceil(60_000);
    if min < 60 {
        format!("{min} min")
    } else if min < 48 * 60 {
        format!("{} h", min.div_ceil(60))
    } else {
        format!("{} {}", min.div_ceil(1440), w.t("j", "d"))
    }
}

/// A line of the moderation log in words: « mis en pause », « banni »…
pub fn log_action_word(action: &str, w: Words) -> String {
    match action {
        "mute" => w.t("a coupé le micro de", "muted"),
        "unmute" => w.t("a rendu le micro à", "unmuted"),
        "deafen" => w.t("a rendu sourd", "server-deafened"),
        "undeafen" => w.t("a rétabli le son de", "server-undeafened"),
        "muzzle" => w.t("a mis la muselière à", "muzzled"),
        "unmuzzle" => w.t("a retiré la muselière à", "unmuzzled"),
        "pause" => w.t("a mis en pause", "paused"),
        "unpause" => w.t("a levé la pause de", "lifted the pause of"),
        "kick" => w.t("a exclu", "kicked"),
        "remove" => w.t("a expulsé du serveur", "removed from server"),
        "move" => w.t("a déplacé", "moved"),
        "kick-mods" => w.t("a réservé le kick aux modos", "restricted kick to mods"),
        "kick-open" => w.t("a ouvert le kick en vocal", "opened voice kick to members"),
        "mic-lock" => w.t("a bloqué les micros (salon Chill)", "locked microphones (Chill room)"),
        "mic-unlock" => w.t("a débloqué les micros", "unlocked microphones"),
        "ban" => w.t("a banni", "banned"),
        "unban" => w.t("a débanni", "unbanned"),
        "ban-note" => w.t("a modifié la note de ban de", "updated ban note for"),
        "mod" => w.t("a nommé modo", "made mod"),
        "unmod" => w.t("a retiré modo", "removed mod"),
        "transfer" => w.t("a transféré la propriété à", "transferred ownership to"),
        "delete" => w.t("a supprimé un message de", "deleted a message of"),
        "purge" => w.t("a effacé", "deleted"),
        "slow" => w.t("a réglé le mode lent", "set slow mode"),
        "close" => w.t("a passé le salon en privé", "made the room private"),
        "open" => w.t("a passé le salon en public", "made the room public"),
        "rotate-key" => w.t("a régénéré la clé privée", "rotated the private key"),
        "let" => w.t("a invité", "invited"),
        "revoke" => w.t("a retiré l'accès de", "revoked access for"),
        "no-guests" => w.t("a refusé les invités", "turned guests away"),
        "guests" => w.t("a accepté les invités", "welcomed guests"),
        "user-limit" => w.t("a réglé la limite de places", "set user limit"),
        "bitrate" => w.t("a réglé le débit audio", "set audio bitrate"),
        "role-create" => w.t("a créé le rôle", "created role"),
        "role-update" => w.t("a modifié le rôle", "updated role"),
        "role-delete" => w.t("a supprimé le rôle", "deleted role"),
        "role-reorder" => w.t("a réorganisé les rôles", "reordered roles"),
        "role-assign" => w.t("a modifié les rôles de", "updated roles for"),
        "role-preset" => w.t("a appliqué le modèle de salon", "applied room preset"),
        "role-override" => w.t("a modifié une permission de salon", "updated room permission override"),
        "role-override-clear" => w.t("a réinitialisé une permission de salon", "cleared room permission override"),
        "report-dismiss" => w.t("a ignoré un signalement sur", "dismissed a report on"),
        "webhook-create" => w.t("a créé le webhook", "created webhook"),
        "webhook-pause" => w.t("a mis en pause le webhook", "paused webhook"),
        "webhook-resume" => w.t("a réactivé le webhook", "resumed webhook"),
        "webhook-rotate" => w.t("a régénéré le secret du webhook", "rotated webhook secret"),
        "webhook-delete" => w.t("a supprimé le webhook", "deleted webhook"),
        "anti_nuke" => w.t("a déclenché la protection anti-raid (actions bloquées 24 h)", "triggered anti-nuke protection (actions frozen 24h)"),
        other => return other.to_string(),
    }
    .to_string()
}

/// Why a report was made, in words (`shared/protocol/reports.ts` REPORT_WHYS).
pub fn report_why_word(why: &str, w: Words) -> &'static str {
    match why {
        "child" => w.t("Mineur en danger", "Child safety"),
        "hate" => w.t("Haine", "Hate"),
        "sexual" => w.t("Contenu sexuel", "Sexual content"),
        "violence" => w.t("Violence", "Violence"),
        "spam" => w.t("Spam", "Spam"),
        _ => w.t("Autre", "Other"),
    }
}

/// WoW rarity hex colors calibrated for WCAG AA (>= 4.5:1) on Obsidian (`shared/roles.ts` `WOW_RARITY`).
pub const WOW_LEGENDARY: u32 = 0xFF8000;
pub const WOW_RARE: u32 = 0x2E90FF;
pub const WOW_UNCOMMON: u32 = 0x1EFF00;
pub const WOW_COMMON: u32 = 0xFFFFFF;
pub const WOW_POOR: u32 = 0x9D9D9D;

pub const PERM_MANAGE_CHANNELS: u32 = 1 << 0;
pub const PERM_MANAGE_ROLES: u32 = 1 << 1;
pub const PERM_SEND_MESSAGES: u32 = 1 << 4;
pub const PERM_ATTACH_FILES: u32 = 1 << 5;
pub const PERM_MANAGE_MESSAGES: u32 = 1 << 7;
pub const PERM_MODERATE_VOICE: u32 = 1 << 10;
pub const PERM_TIMEOUT_BAN: u32 = 1 << 11;
pub const PERM_TIMEOUT: u32 = 1 << 13;
pub const SERVER_PERM_BITS: [u32; 13] = [
    1 << 0, 1 << 1, 1 << 2, 1 << 3,
    1 << 4, 1 << 5, 1 << 6, 1 << 7,
    1 << 8, 1 << 9, 1 << 10, 1 << 11, 1 << 13,
];
pub fn is_server_perm_bit(bit: u32) -> bool {
    (PERM_ALL & bit) != 0
}

pub fn can_manage_channels(who: Option<&Member>, roles: &[Role]) -> bool {
    let Some(m) = who else { return false };
    if m.platform_owner == Some(true) || m.admin {
        return true;
    }
    let Some(ids) = m.role_ids.as_deref() else { return false };
    if ids.iter().any(|id| id == "owner" || id == "admin") {
        return true;
    }
    roles.iter().any(|r| {
        ids.iter().any(|id| id == &r.id) && (r.perms & PERM_MANAGE_CHANNELS) != 0
    })
}

pub fn highest_role_position(who: Option<&Member>, roles: &[Role]) -> i64 {
    let Some(who) = who else { return -1 };
    if who.platform_owner == Some(true) { return 1000; }
    if who.admin || who.role_ids.as_ref().is_some_and(|v| v.iter().any(|r| r == "owner")) { return 100; }
    if who.bot == Some(true) { return 60; }
    let mut top: i64 = if who.player == Some(false) { -1 } else { 0 };
    let mut effective_ids: Vec<&str> = who
        .role_ids
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(String::as_str)
        .collect();
    if (who.is_mod == Some(true) || who.mod_role == Some(true))
        && !effective_ids.contains(&"admin")
        && !effective_ids.contains(&"mod")
    {
        effective_ids.push("mod");
    }
    for r in roles {
        if effective_ids.contains(&r.id.as_str()) && r.position > top {
            top = r.position;
        }
    }
    if top <= 0 {
        if effective_ids.contains(&"admin") { top = 80; }
        else if effective_ids.contains(&"mod") || is_place_mod(who) { top = 60; }
    }
    top
}

pub fn parse_hex_rgb(raw: &str) -> Option<u32> {
    let hex = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    if hex.len() != 6 {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayRole {
    pub id: String,
    pub name: String,
    pub color_rgb: u32,
    pub color_hex: String,
    pub badge: String,
    pub icon: String,
    pub hoist: bool,
    pub position: i64,
    pub is_custom_or_staff: bool,
}

pub fn member_display_role(who: Option<&Member>, roles: &[Role]) -> DisplayRole {
    let Some(who) = who else {
        return DisplayRole {
            id: "guest".into(),
            name: "Invité".into(),
            color_rgb: WOW_POOR,
            color_hex: "#9D9D9D".into(),
            badge: "INVITÉ".into(),
            icon: String::new(),
            hoist: false,
            position: -1,
            is_custom_or_staff: false,
        };
    };
    let has_role_ids = who.role_ids.as_ref().is_some_and(|v| !v.is_empty());
    if who.player == Some(false) && !who.admin && !is_place_mod(who) && !has_role_ids && who.platform_owner != Some(true) {
        return DisplayRole {
            id: "guest".into(),
            name: "Invité".into(),
            color_rgb: WOW_POOR,
            color_hex: "#9D9D9D".into(),
            badge: "INVITÉ".into(),
            icon: String::new(),
            hoist: false,
            position: -1,
            is_custom_or_staff: false,
        };
    }
    let is_owner = who.admin || who.platform_owner == Some(true) || who.role_ids.as_ref().is_some_and(|v| v.iter().any(|r| r == "owner"));
    if is_owner {
        let r = roles.iter().find(|r| r.id == "owner");
        let hex = r.map(|r| r.color.clone()).unwrap_or_else(|| "#FF8000".into());
        return DisplayRole {
            id: "owner".into(),
            name: r.map(|r| r.name.clone()).unwrap_or_else(|| "Propriétaire".into()),
            color_rgb: parse_hex_rgb(&hex).unwrap_or(WOW_LEGENDARY),
            color_hex: hex,
            badge: r.and_then(|r| r.badge.clone()).unwrap_or_default(),
            icon: "crown".into(),
            hoist: r.map(|r| r.hoist).unwrap_or(true),
            position: r.map(|r| r.position).unwrap_or(100),
            is_custom_or_staff: true,
        };
    }
    if let Some(ids) = who.role_ids.as_ref() {
        let mut best: Option<&Role> = None;
        for r in roles {
            if r.is_default == Some(true) || !ids.iter().any(|id| id == &r.id) {
                continue;
            }
            if best.is_none_or(|b| r.position > b.position) {
                best = Some(r);
            }
        }
        if let Some(r) = best {
            return DisplayRole {
                id: r.id.clone(),
                name: r.name.clone(),
                color_rgb: parse_hex_rgb(&r.color).unwrap_or(WOW_UNCOMMON),
                color_hex: r.color.clone(),
                badge: r.badge.clone().unwrap_or_default(),
                icon: r.icon.clone().unwrap_or_default(),
                hoist: r.hoist,
                position: r.position,
                is_custom_or_staff: true,
            };
        }
    }
    if is_place_mod(who) {
        return DisplayRole {
            id: "mod".into(),
            name: "Modérateur".into(),
            color_rgb: WOW_RARE,
            color_hex: "#2E90FF".into(),
            badge: "MOD".into(),
            icon: String::new(),
            hoist: true,
            position: 60,
            is_custom_or_staff: true,
        };
    }
    let def = roles.iter().find(|r| r.is_default == Some(true));
    let hex = def.map(|r| r.color.clone()).unwrap_or_else(|| "#FFFFFF".into());
    DisplayRole {
        id: "member".into(),
        name: def.map(|r| r.name.clone()).unwrap_or_else(|| "Membre".into()),
        color_rgb: parse_hex_rgb(&hex).unwrap_or(WOW_COMMON),
        color_hex: hex,
        badge: String::new(),
        icon: String::new(),
        hoist: false,
        position: 0,
        is_custom_or_staff: false,
    }
}

pub fn can_manage_roles(who: Option<&Member>, roles: &[Role]) -> bool {
    let Some(who) = who else { return false };
    if who.bot == Some(true) {
        return false;
    }
    if who.admin || who.platform_owner == Some(true) || who.role_ids.as_ref().is_some_and(|v| v.iter().any(|r| r == "owner")) {
        return true;
    }
    can_in(Some(who), None, PERM_MANAGE_ROLES, roles)
}

/// `shared/roles.ts` `canManageRole`: never the owner's role; the owner and platform owners any other; else whoever
/// holds `MANAGE_ROLES`, on the default role or on a role strictly below their highest.
pub fn can_manage_role(actor: Option<&Member>, target: &Role, roles: &[Role]) -> bool {
    let Some(me) = actor else { return false };
    if target.id == "owner" {
        return false;
    }
    if me.platform_owner == Some(true) || me.admin || me.role_ids.as_ref().is_some_and(|v| v.iter().any(|r| r == "owner")) {
        return true;
    }
    if !can_in(actor, None, PERM_MANAGE_ROLES, roles) {
        return false;
    }
    if target.is_default == Some(true) {
        return true;
    }
    highest_role_position(actor, roles) > target.position
}

/// `shared/roles.ts` `toggledRoleIds`: next explicit role id list when toggling `role_id` on `target`
/// (preserving legacy `mod` when `role_ids` is absent).
pub fn toggled_role_ids(target: &Member, role_id: &str) -> Vec<String> {
    let mut next: Vec<String> = match target.role_ids.as_deref() {
        Some(ids) if !ids.is_empty() => ids.to_vec(),
        _ if target.is_mod == Some(true) || target.mod_role == Some(true) => vec!["mod".into()],
        _ => Vec::new(),
    };
    if let Some(pos) = next.iter().position(|id| id == role_id) {
        next.remove(pos);
    } else {
        next.push(role_id.to_string());
    }
    next
}

/// `shared/roles.ts` `canAssignRoleTo`: whether `actor` may give or take `target_role` on `target`
/// (`server/place/messages/roles.ts` `op: 'assign'`).
pub fn can_assign_role_to(actor: Option<&Member>, target: &Member, target_role: &Role, roles: &[Role]) -> bool {
    let Some(me) = actor else { return false };
    if target_role.id == "owner" || target_role.is_default == Some(true) {
        return false;
    }
    if !can_manage_role(actor, target_role, roles) {
        return false;
    }
    if target.bot == Some(true) {
        return false;
    }
    let currently_holds = target
        .role_ids
        .as_ref()
        .is_some_and(|ids| ids.iter().any(|id| id == &target_role.id))
        || (target_role.id == "mod"
            && (target.is_mod == Some(true) || target.mod_role == Some(true))
            && target.role_ids.as_ref().is_none_or(|ids| ids.is_empty()));
    // Departed, banned, or guest members (no account) can have existing roles revoked, never new ones granted.
    if (target.left == Some(true) || target.banned == Some(true) || target.player == Some(false)) && !currently_holds {
        return false;
    }
    let is_owner = me.platform_owner == Some(true)
        || me.admin
        || me.role_ids.as_ref().is_some_and(|v| v.iter().any(|r| r == "owner"));
    if is_owner {
        return true;
    }
    let actor_pos = highest_role_position(actor, roles);
    if target.id != me.id && highest_role_position(Some(target), roles) >= actor_pos {
        return false;
    }
    if target.id == me.id {
        let next = toggled_role_ids(target, &target_role.id);
        let next_mod = next.iter().any(|r| r == "mod" || r == "admin");
        let mut after = me.clone();
        after.role_ids = Some(next);
        after.is_mod = Some(next_mod);
        after.mod_role = Some(next_mod);
        if !can_in(Some(&after), None, PERM_MANAGE_ROLES, roles) {
            return false;
        }
        for bit in SERVER_PERM_BITS {
            if can_in(Some(&after), None, bit, roles) && !can_in(actor, None, bit, roles) {
                return false;
            }
        }
    }
    true
}

pub const PERM_CONNECT_SPEAK: u32 = 1 << 8;
pub const PERM_STREAM_VIDEO: u32 = 1 << 9;
pub const PERM_VIEW_CHANNEL: u32 = 1 << 12;
/// `shared/roles.ts` `DEFAULT_MEMBER_PERMS` and `GUEST_BASE_PERMS`.
pub const DEFAULT_MEMBER_PERMS: u32 = (1 << 2) | PERM_SEND_MESSAGES | (1 << 5) | PERM_CONNECT_SPEAK | PERM_STREAM_VIDEO;
const GUEST_BASE_PERMS: u32 = PERM_SEND_MESSAGES | PERM_CONNECT_SPEAK | PERM_STREAM_VIDEO;

/// A room's « Accès » tab (`shared/roles.ts` `ACCESS_PERMS`): see it, write in it, speak in it, share a screen there.
pub const ACCESS_PERMS: [u32; 4] = [PERM_VIEW_CHANNEL, PERM_SEND_MESSAGES, PERM_CONNECT_SPEAK, PERM_STREAM_VIDEO];
/// The line of those who came by a link without an account (`shared/roles.ts` `GUEST_TARGET`).
pub const GUEST_TARGET: &str = "guest";

/// Who comes in (`shared/roles.ts` `accessWho`, M1, a field of the room): `"all"`, `"roles"` or `"key"`; from a server
/// before that field, its `closed` is the key.
pub fn access_who(ch: &Channel) -> &'static str {
    match ch.access.as_deref() {
        Some("roles") => "roles",
        Some("key") => "key",
        Some(_) => "all",
        None if ch.closed == Some(true) => "key",
        None => "all",
    }
}

/// The staff's lines (`shared/roles.ts` `isStaffLine`, M2): the four boxes always theirs, never edited in the grid.
pub fn is_staff_line(id: &str) -> bool {
    id == "owner" || id == "admin" || id == "mod"
}

/// Whether a role (or the guests' line) may do `bit` in the room (`shared/roles.ts` `accessCell`).
pub fn access_cell(ch: &Channel, roles: &[Role], target: &str, bit: u32) -> bool {
    if is_staff_line(target) {
        return true;
    }
    let mode = access_who(ch);
    let ov = |id: &str| ch.overrides.iter().flatten().find(|o| o.target_kind == "role" && o.target_id == id);
    let said = |o: Option<&crate::protocol::ChannelOverride>| -> Option<bool> {
        let o = o?;
        if o.deny & bit != 0 {
            Some(false)
        } else if o.allow & bit != 0 {
            Some(true)
        } else {
            None
        }
    };
    if target == GUEST_TARGET {
        if bit == PERM_VIEW_CHANNEL {
            return mode != "roles" && said(ov(GUEST_TARGET)) != Some(false);
        }
        if let Some(on) = said(ov(GUEST_TARGET)) {
            return on;
        }
        if bit == PERM_SEND_MESSAGES && ch.readonly == Some(true) {
            return false;
        }
        return GUEST_BASE_PERMS & bit != 0;
    }
    let def = roles.iter().find(|r| r.is_default == Some(true)).or_else(|| roles.iter().find(|r| r.id == "member"));
    let def_id = def.map_or("member", |r| r.id.as_str());
    let line = said(ov(target)).or_else(|| if target != def_id { said(ov("member")) } else { None });
    if bit == PERM_VIEW_CHANNEL {
        return match mode {
            "all" => line != Some(false),
            _ => line == Some(true),
        };
    }
    if let Some(on) = line {
        return on;
    }
    if bit == PERM_SEND_MESSAGES && ch.readonly == Some(true) {
        return false;
    }
    let own_perms = roles.iter().find(|r| r.id == target).map_or(0, |r| r.perms);
    (own_perms | def.map_or(DEFAULT_MEMBER_PERMS, |r| r.perms)) & bit != 0
}

const PERM_ALL: u32 = ((1 << 12) - 1) | PERM_TIMEOUT;
pub const DEFAULT_TRIAL_MOD_PERMS: u32 = DEFAULT_MEMBER_PERMS | (1 << 3) | (1 << 6) | (1 << 7) | PERM_MODERATE_VOICE | PERM_TIMEOUT;
const DEFAULT_MOD_PERMS: u32 = DEFAULT_TRIAL_MOD_PERMS | PERM_TIMEOUT_BAN;
const DEFAULT_MOD_ROLE_PERMS: u32 = DEFAULT_MOD_PERMS | PERM_MANAGE_CHANNELS;
const PERM_MOD_ONLY: u32 = PERM_MANAGE_CHANNELS | PERM_MANAGE_ROLES | (1 << 3) | (1 << 6) | (1 << 7) | PERM_MODERATE_VOICE | PERM_TIMEOUT | PERM_TIMEOUT_BAN;

/// `shared/roles.ts` `effectiveRoleIdsOf`: the roles someone holds, the server's default one included (not a guest's).
pub fn effective_role_ids(who: &Member, roles: &[Role]) -> Vec<String> {
    let mut out: Vec<String> = who.role_ids.clone().unwrap_or_default();
    let add = |out: &mut Vec<String>, id: &str| if !out.iter().any(|x| x == id) { out.push(id.to_string()) };
    if who.admin {
        add(&mut out, "owner");
    }
    if (who.is_mod == Some(true) || who.mod_role == Some(true)) && !out.iter().any(|x| x == "admin") {
        add(&mut out, "mod");
    }
    let guest = who.player == Some(false) && out.is_empty();
    if !guest {
        let def = roles.iter().find(|r| r.is_default == Some(true)).or_else(|| roles.iter().find(|r| r.id == "member"));
        add(&mut out, def.map_or("member", |r| r.id.as_str()));
    }
    out
}

/// `shared/roles.ts` `canIn`: whether someone may do `perm` in a room (or the place, with none), its « Accès » read.
pub fn can_in(who: Option<&Member>, room: Option<&Channel>, perm: u32, roles: &[Role]) -> bool {
    let Some(who) = who else { return false };
    if who.platform_owner == Some(true) {
        return true;
    }
    if who.bot == Some(true) {
        return if perm == PERM_VIEW_CHANNEL { room.is_none_or(|r| access_who(r) != "key") } else { DEFAULT_MOD_PERMS & perm != 0 };
    }
    let server_admin = is_place_admin(Some(who));
    let owned_by_other = room.is_some_and(|r| r.owner.as_deref().is_some_and(|o| o != who.id));
    if room.is_some_and(|r| r.owner.as_deref() == Some(who.id.as_str())) {
        return true;
    }
    // The server's owner and system admins bypass channel permission overrides on every room, but see into a locked
    // member-owned room only with a key or explicit access like anyone else.
    if server_admin && (!owned_by_other || perm != PERM_VIEW_CHANNEL) {
        return true;
    }
    let ids = effective_role_ids(who, roles);
    let has = |id: &str| ids.iter().any(|x| x == id);
    let in_list = |list: &Option<Vec<String>>| list.iter().flatten().any(|x| *x == who.id);
    // M2: the server's staff (on its own rooms) and a room's mods see, write, speak and share there, whatever a box says.
    let staff = !owned_by_other && (has("admin") || has("mod") || who.is_mod == Some(true));
    let room_mod = room.is_some_and(|r| in_list(&r.mods));
    if room.is_some() && (staff || room_mod) && ACCESS_PERMS.contains(&perm) {
        return true;
    }
    // Guests read their own line, never the members'.
    let line_ids: Vec<&str> = if ids.is_empty() { vec![GUEST_TARGET] } else { ids.iter().map(String::as_str).collect() };
    let (mut mem_a, mut mem_d, mut role_a, mut role_d, mut def_a, mut def_d) = (0u32, 0u32, 0u32, 0u32, 0u32, 0u32);
    for o in room.and_then(|r| r.overrides.as_ref()).into_iter().flatten() {
        if o.target_kind == "member" && o.target_id == who.id {
            mem_a |= o.allow;
            mem_d |= o.deny;
        } else if o.target_kind == "role" && line_ids.contains(&o.target_id.as_str()) {
            if o.target_id == "member" {
                def_a |= o.allow;
                def_d |= o.deny;
            } else {
                role_a |= o.allow;
                role_d |= o.deny;
            }
        }
    }
    let decision = if mem_d & perm != 0 {
        Some(false)
    } else if mem_a & perm != 0 {
        Some(true)
    } else if role_d & perm != 0 {
        Some(false)
    } else if role_a & perm != 0 {
        Some(true)
    } else if def_d & perm != 0 {
        Some(false)
    } else if def_a & perm != 0 {
        Some(true)
    } else {
        None
    };
    // M1 « Voir »: on a key, as before « Accès », the key or a line ticked, never someone unticked; on « Rôles choisis »
    // a line ticked, never a guest; otherwise not unticked.
    if let (true, Some(r)) = (perm == PERM_VIEW_CHANNEL, room) {
        return match access_who(r) {
            "key" => decision == Some(true) || (decision != Some(false) && in_list(&r.keys)),
            "roles" => !ids.is_empty() && decision == Some(true),
            _ => decision != Some(false),
        };
    }
    if let Some(on) = decision {
        return on;
    }
    if room_mod && DEFAULT_MOD_PERMS & perm != 0 {
        return true;
    }
    if perm == PERM_VIEW_CHANNEL {
        return true;
    }
    let mut base = 0u32;
    if ids.is_empty() {
        base = GUEST_BASE_PERMS;
    } else {
        let mut matched = false;
        for r in roles {
            if has(&r.id) {
                base |= r.perms;
                matched = true;
            }
        }
        if !matched {
            base = if has("admin") { PERM_ALL } else if has("mod") || who.is_mod == Some(true) { DEFAULT_MOD_ROLE_PERMS } else { DEFAULT_MEMBER_PERMS };
        }
    }
    // In a room someone made, only the place's staff (a role that moderates) keep their moderation rights.
    if owned_by_other && base & STAFF_PERMS == 0 {
        base &= !PERM_MOD_ONLY;
    }
    if perm == PERM_SEND_MESSAGES && room.is_some_and(|r| r.readonly == Some(true)) && !leads(room, Some(who)) {
        return false;
    }
    base & perm != 0
}

/// Whose line a box is on (`shared/roles.ts` `mayChangeAccess`): a role (or the guests), or a rank of one's own.
pub enum AccessTarget<'a> {
    Role(&'a str),
    Rank(i64),
}

/// What is changed in « Accès » (`shared/roles.ts` `mayChangeAccess`): who comes in, a key given or taken back from
/// someone of that rank, or boxes of a line.
pub enum AccessChange<'a> {
    Who,
    Key(i64),
    Bits(AccessTarget<'a>, u32),
}

/// `shared/roles.ts` `mayEditAccess`: who opens a room's « Accès » tab at all (its owner, the server's admins, or whoever
/// manages the server's channels on one of its rooms).
pub fn may_edit_access(actor: Option<&Member>, room: &Channel, roles: &[Role]) -> bool {
    owns_or_admin(Some(room), actor) || owns(Some(room), actor) || (room.owner.is_none() && can_manage_channels(actor, roles))
}

/// `shared/roles.ts` `accessRank`: its owner and the server's owner above all, the guests below all.
fn access_rank(me: &Member, room: &Channel, roles: &[Role]) -> i64 {
    if me.platform_owner == Some(true) || room.owner.as_deref() == Some(me.id.as_str()) || (room.owner.is_none() && (me.admin || me.role_ids.iter().flatten().any(|r| r == "owner"))) {
        i64::MAX
    } else {
        highest_role_position(Some(me), roles)
    }
}

/// R1, `shared/roles.ts` `mayChangeAccess`: « Qui entre ici » is its maker's or the server's admins'; a key is given or
/// taken back by whoever leads the room (in a room someone made, its maker and their mods alone), never from someone level with or above them; a box is for a line strictly
/// below one's own rank (the guests lowest), never the staff's (M2), a right one holds there; « Voir » follows the mode.
pub fn may_change_access(actor: Option<&Member>, room: &Channel, roles: &[Role], change: AccessChange) -> bool {
    let Some(me) = actor else { return false };
    // A room someone made: its maker alone says who comes in, and only they and their mods hold its keys.
    let top = match room.owner.as_deref() {
        Some(owner) => owner == me.id,
        None => owns_or_admin(Some(room), actor),
    };
    if let AccessChange::Key(rank) = change {
        let holds = if room.owner.is_some() { maker_or_room_mod(room, actor) } else { leads(Some(room), actor) || may_edit_access(actor, room, roles) };
        return holds && rank < access_rank(me, room, roles);
    }
    if !may_edit_access(actor, room, roles) {
        return false;
    }
    let AccessChange::Bits(target, bits) = change else { return top };
    if bits == 0 {
        return false;
    }
    let mode = access_who(room);
    let seeing = bits & PERM_VIEW_CHANNEL != 0;
    let target_rank: i64 = match target {
        AccessTarget::Role(id) if id == GUEST_TARGET => {
            if seeing && (!top || mode == "roles") {
                return false;
            }
            i64::MIN
        }
        AccessTarget::Role(id) => match roles.iter().find(|r| r.id == id) {
            Some(r) if !is_staff_line(&r.id) => if r.is_default == Some(true) { 0 } else { r.position },
            _ => return false,
        },
        AccessTarget::Rank(rank) => rank,
    };
    if target_rank >= access_rank(me, room, roles) {
        return false;
    }
    (0..32).map(|i| 1u32 << i).filter(|bit| bits & bit != 0).all(|bit| can_in(actor, Some(room), bit, roles))
}

pub fn role_display_name<'a>(role: &'a Role, w: Words) -> &'a str {
    if role.is_system == Some(true) {
        if role.id == "owner" && (role.name == "Propriétaire" || role.name == "Owner") {
            return w.t("Propriétaire", "Owner");
        }
        if role.id == "mod" && (role.name == "Modérateur" || role.name == "Moderator") {
            return w.t("Modérateur", "Moderator");
        }
        if role.id == "member" && (role.name == "Membre" || role.name == "Member") {
            return w.t("Membre", "Member");
        }
    }
    &role.name
}

const PERM_CREATE_INVITE: u32 = 1 << 2;
const PERM_VIEW_MOD_LOG: u32 = 1 << 3;
const PERM_PIN_MESSAGES: u32 = 1 << 6;

/// `shared/roles.ts` `isPermanentHubLobby`: strictly the shared open hub's permanent unowned VOICE Lobby.
/// Standalone text channels named `Lobby` are regular text channels and are NEVER protected.
pub fn is_permanent_hub_lobby(ch: &Channel, open_hub: bool) -> bool {
    open_hub
        && ch.kind == "voice"
        && ch.owner.is_none()
        && ch.name.trim().eq_ignore_ascii_case("lobby")
}

/// `shared/roles.ts` `seesRoom`: not banned from the room and passes `PERM_VIEW_CHANNEL` (team without key excluded on user rooms).
pub fn sees_room(who: Option<&Member>, room: &Channel, roles: &[Role]) -> bool {
    let Some(w) = who else { return false };
    if room.bans.as_ref().is_some_and(|b| b.iter().any(|id| id == &w.id)) {
        return false;
    }
    if w.platform_owner == Some(true) {
        let mut stripped = w.clone();
        stripped.platform_owner = None;
        return can_in(Some(&stripped), Some(room), PERM_VIEW_CHANNEL, roles);
    }
    can_in(Some(w), Some(room), PERM_VIEW_CHANNEL, roles)
}

/// Fallback mirror of `shared/roles.ts` `computePlaceCapabilities` used only when connected to an older
/// server that does not yet emit `welcome.caps` / `{ t: "caps" }`.
pub fn compute_place_capabilities(
    actor: Option<&Member>,
    open_hub: bool,
    hub_staff: bool,
    is_real_owner: bool,
    roles: &[Role],
) -> PlaceCapabilities {
    let is_guest = actor.is_none_or(|w| w.platform_owner != Some(true) && effective_role_ids(w, roles).is_empty());
    let place_admin = !is_guest && is_place_admin(actor);
    let staff = !is_guest && open_hub && hub_staff;
    let manage_channels = !is_guest && (place_admin || staff || can_in(actor, None, PERM_MANAGE_CHANNELS, roles));
    let manage_roles = !is_guest && (place_admin || can_in(actor, None, PERM_MANAGE_ROLES, roles));
    let manage_server = place_admin;
    let manage_afk = place_admin || staff;
    let manage_emojis = place_admin || staff;
    let view_audit_log = !is_guest && (leads(None, actor) || staff || can_in(actor, None, PERM_VIEW_MOD_LOG, roles));
    let ban_members = !is_guest && (place_admin || can_in(actor, None, PERM_TIMEOUT_BAN, roles));
    let remove_members = !open_hub && ban_members;
    let delete_server = !open_hub && is_real_owner;
    let transfer_server = !open_hub && is_real_owner;
    let create_invite = !is_guest && (place_admin || can_in(actor, None, PERM_CREATE_INVITE, roles));
    let has_place_mod = place_admin || leads(None, actor) || place_staff(actor, roles);
    let rename_others = !is_guest && if open_hub { place_admin } else { has_place_mod };
    let set_others_mood = !open_hub && !is_guest && has_place_mod;
    let manage_events = !is_guest && (leads(None, actor) || staff);
    PlaceCapabilities {
        manage_channels,
        manage_roles,
        manage_server,
        manage_afk,
        manage_emojis,
        view_audit_log,
        ban_members,
        remove_members,
        delete_server,
        transfer_server,
        create_invite,
        rename_others,
        set_others_mood,
        manage_events,
    }
}

/// Fallback mirror of `shared/roles.ts` `computeChannelCapabilities` used only when connected to an older
/// server that does not yet attach `Channel.caps`.
#[allow(clippy::too_many_arguments)]
pub fn compute_channel_capabilities(
    actor: Option<&Member>,
    room: &Channel,
    open_hub: bool,
    hub_staff: bool,
    is_afk: bool,
    text_channel_count: usize,
    is_game_room: bool,
    roles: &[Role],
    place_caps: &PlaceCapabilities,
    room_owner: Option<&Member>,
) -> ChannelCapabilities {
    let permanent_lobby = is_permanent_hub_lobby(room, open_hub);
    let afk_voice = room.kind == "voice" && is_afk;
    let can_see = sees_room(actor, room, roles);
    let is_maker_or_mod = maker_or_room_mod(room, actor);
    let leads_here = actor.is_some() && leads(Some(room), actor) && (is_maker_or_mod || can_see);
    let unowned_manager = room.owner.is_none() && place_caps.manage_channels;
    let admin_owned = can_admin_owned_room(Some(room), actor, room_owner, roles);

    let edit = !afk_voice && (leads_here || unowned_manager);
    let rename = !permanent_lobby && (leads_here || unowned_manager) && (place_caps.manage_channels || !is_game_room);
    let is_last_text = room.kind == "text" && text_channel_count <= 1;
    let delete = !permanent_lobby
        && !is_last_text
        && (admin_owned || (open_hub && hub_staff) || unowned_manager);
    let manage_access = !afk_voice
        && may_edit_access(actor, room, roles)
        && (room.owner.is_none() || is_maker_or_mod || can_see);
    let change_access_mode = manage_access
        && may_change_access(actor, room, roles, AccessChange::Who);
    let lock_with_key = change_access_mode && !permanent_lobby;
    let moderate = leads_here
        || (actor.is_some()
            && (is_maker_or_mod || can_see)
            && (can_in(actor, Some(room), PERM_MODERATE_VOICE, roles)
                || can_in(actor, Some(room), PERM_TIMEOUT, roles)
                || can_in(actor, Some(room), PERM_TIMEOUT_BAN, roles)));
    let manage_webhooks = room.kind == "text"
        && room.encrypted != Some(true)
        && admin_owned
        && (room.owner.is_none() || is_maker_or_mod || can_see);
    let delete_others_msg = actor.is_some()
        && can_see
        && (leads(Some(room), actor) || can_in(actor, Some(room), PERM_MANAGE_MESSAGES, roles));
    let purge_messages = actor.is_some()
        && room.kind == "text"
        && can_see
        && can_in(actor, Some(room), PERM_MANAGE_MESSAGES, roles);
    let pin_messages = actor.is_some()
        && room.kind == "text"
        && !afk_voice
        && can_see
        && (leads_here || unowned_manager || can_in(actor, Some(room), PERM_PIN_MESSAGES, roles));
    let write = actor.is_some() && can_see && can_in(actor, Some(room), PERM_SEND_MESSAGES, roles);
    let attach_files = write
        && actor.is_some_and(|w| {
            !(w.player == Some(true) || open_hub) || can_in(Some(w), Some(room), PERM_ATTACH_FILES, roles)
        });
    let manage_room_mods = room.owner.is_some()
        && actor.is_some_and(|w| admin_owned && (room.owner.as_deref() == Some(w.id.as_str()) || can_see));

    ChannelCapabilities {
        edit,
        rename,
        delete,
        manage_access,
        change_access_mode,
        lock_with_key,
        moderate,
        manage_webhooks,
        delete_others_msg,
        purge_messages,
        pin_messages,
        write,
        attach_files,
        manage_room_mods,
        permanent_lobby,
    }
}

/// `shared/roles.ts` `canRenameOtherMember`.
pub fn can_rename_other_member(
    actor: Option<&Member>,
    target: Option<&Member>,
    place_caps: &PlaceCapabilities,
    roles: &[Role],
) -> bool {
    let (Some(a), Some(t)) = (actor, target) else { return false };
    a.id != t.id && place_caps.rename_others && outranks_with_roles(None, Some(a), Some(t), roles)
}

/// `shared/roles.ts` `canEditOtherMemberMood`.
pub fn can_edit_other_member_mood(
    actor: Option<&Member>,
    target: Option<&Member>,
    place_caps: &PlaceCapabilities,
    roles: &[Role],
    non_empty: bool,
) -> bool {
    let (Some(a), Some(t)) = (actor, target) else { return false };
    if a.id == t.id || !outranks_with_roles(None, Some(a), Some(t), roles) {
        return false;
    }
    !non_empty || place_caps.set_others_mood
}


#[cfg(test)]
mod tests {
    use super::*;

    /// As `shared/roles.ts` `canIn` for `SEND_MESSAGES`: open, read only, an override that takes it away, its owner.
    #[test]
    fn can_in_send_messages_follows_the_servers_rule() {
        let me: Member = serde_json::from_value(serde_json::json!({ "id": "me", "name": "Moi", "player": true })).unwrap();
        let room = |extra: serde_json::Value| -> Channel {
            let mut v = serde_json::json!({ "id": "t1", "name": "équipe", "kind": "text" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        assert!(can_in(Some(&me), Some(&room(serde_json::json!({}))), PERM_SEND_MESSAGES, &[]));
        assert!(!can_in(Some(&me), Some(&room(serde_json::json!({ "readonly": true }))), PERM_SEND_MESSAGES, &[]));
        let denied = room(serde_json::json!({ "overrides": [{ "targetKind": "role", "targetId": "member", "allow": 0, "deny": PERM_SEND_MESSAGES }] }));
        assert!(!can_in(Some(&me), Some(&denied), PERM_SEND_MESSAGES, &[]));
        let me_denied = room(serde_json::json!({ "overrides": [{ "targetKind": "member", "targetId": "me", "allow": 0, "deny": PERM_SEND_MESSAGES }] }));
        assert!(!can_in(Some(&me), Some(&me_denied), PERM_SEND_MESSAGES, &[]));
        let mine = room(serde_json::json!({ "owner": "me", "readonly": true }));
        assert!(can_in(Some(&me), Some(&mine), PERM_SEND_MESSAGES, &[]));
        assert!(!can_in(None, Some(&mine), PERM_SEND_MESSAGES, &[]));
    }

    fn room(owner: Option<&str>, mods: &[&str]) -> Channel {
        serde_json::from_value(serde_json::json!({ "id": "r1", "name": "Raid", "kind": "voice", "owner": owner, "mods": mods })).unwrap()
    }

    fn m(id: &str, extra: serde_json::Value) -> Member {
        let mut v = serde_json::json!({ "id": id, "name": id, "player": true });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn a_named_role_lets_one_write_where_the_members_may_not_as_the_server_does() {
        let with = |extra: serde_json::Value| -> Channel {
            let mut v = serde_json::json!({ "id": "r1", "name": "Raid", "kind": "voice", "owner": "heri" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        let tom = m("tom", serde_json::json!({ "roleIds": ["member"] }));
        let speaker = m("tom", serde_json::json!({ "roleIds": ["member", "annonceurs"] }));
        // A named role's allow beats the members' deny, and lifts an announcement room (`evalOverrides`, `canIn`).
        let by_role = with(serde_json::json!({ "readonly": true, "overrides": [
            { "targetKind": "role", "targetId": "member", "allow": 0, "deny": PERM_SEND_MESSAGES },
            { "targetKind": "role", "targetId": "annonceurs", "allow": PERM_SEND_MESSAGES, "deny": 0 }
        ] }));
        assert!(can_in(Some(&speaker), Some(&by_role), PERM_SEND_MESSAGES, &[]));
        assert!(!can_in(Some(&tom), Some(&by_role), PERM_SEND_MESSAGES, &[]));
        // Oneself refused beats a role's allow.
        let not_tom = with(serde_json::json!({ "overrides": [
            { "targetKind": "role", "targetId": "annonceurs", "allow": PERM_SEND_MESSAGES, "deny": 0 },
            { "targetKind": "member", "targetId": "tom", "allow": 0, "deny": PERM_SEND_MESSAGES }
        ] }));
        assert!(!can_in(Some(&speaker), Some(&not_tom), PERM_SEND_MESSAGES, &[]));
        // Files: refused to the members, the right to write stays.
        let no_files = with(serde_json::json!({ "overrides": [{ "targetKind": "role", "targetId": "member", "allow": 0, "deny": PERM_ATTACH_FILES }] }));
        assert!(can_in(Some(&tom), Some(&no_files), PERM_SEND_MESSAGES, &[]));
        assert!(!can_in(Some(&tom), Some(&no_files), PERM_ATTACH_FILES, &[]));
    }

    #[test]
    fn a_room_with_an_owner_is_led_by_its_owner_and_mods_only() {
        let r = room(Some("heri"), &["nora"]);
        let boss = m("boss", serde_json::json!({ "admin": true }));
        let place_mod = m("pm", serde_json::json!({ "mod": true }));
        assert_eq!(step_in(Some(&r), Some(&m("heri", serde_json::json!({})))), Step::Owner);
        assert_eq!(step_in(Some(&r), Some(&m("nora", serde_json::json!({})))), Step::Mod);
        // The place keeps control (20 Dec. 2026): its owner owns someone's room, its mods lead it.
        assert_eq!(step_in(Some(&r), Some(&boss)), Step::Owner);
        assert_eq!(step_in(Some(&r), Some(&place_mod)), Step::Mod);
    }

    #[test]
    fn the_place_staff_stand_above_a_rooms_maker() {
        let r = room(Some("heri"), &["nora"]);
        let (heri, nora) = (m("heri", serde_json::json!({})), m("nora", serde_json::json!({})));
        let boss = m("boss", serde_json::json!({ "admin": true }));
        let place_mod = m("pm", serde_json::json!({ "mod": true }));
        let place_admin = m("pa", serde_json::json!({ "roleIds": ["admin"] }));
        for staff in [&boss, &place_mod, &place_admin] {
            assert!(outranks(Some(&r), Some(staff), Some(&heri)));
            assert!(outranks(Some(&r), Some(staff), Some(&nora)));
            assert!(!outranks(Some(&r), Some(&heri), Some(staff)));
            assert!(!outranks(Some(&r), Some(&nora), Some(staff)));
            assert!(!may_kick_in_room(Some(&r), Some(&heri), Some(staff), true));
            assert!(leads(Some(&r), Some(staff)));
        }
        assert!(outranks(Some(&r), Some(&boss), Some(&place_mod)));
        assert!(!outranks(Some(&r), Some(&place_mod), Some(&boss)));
        assert!(!outranks(Some(&r), Some(&place_mod), Some(&m("pm2", serde_json::json!({ "mod": true })))));
        // A role of the place that moderates counts as staff, its rights kept in someone's room.
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "guard", "name": "Guard", "color": "#2E90FF", "position": 50, "hoist": false, "perms": PERM_TIMEOUT_BAN | (1 << 7) },
            { "id": "member", "name": "Member", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": PERM_SEND_MESSAGES, "isDefault": true },
        ])).unwrap();
        let guard = m("g", serde_json::json!({ "roleIds": ["guard"] }));
        assert!(outranks_with_roles(Some(&r), Some(&guard), Some(&heri), &roles));
        assert!(!outranks_with_roles(Some(&r), Some(&heri), Some(&guard), &roles));
        assert!(can_in(Some(&guard), Some(&r), 1 << 7, &roles));
        assert!(!can_in(Some(&m("x", serde_json::json!({}))), Some(&r), 1 << 7, &roles));
    }

    #[test]
    fn platform_owner_has_full_owner_rights_in_every_room_and_is_protected() {
        let r = room(Some("liam"), &["nora"]);
        let liam = m("liam", serde_json::json!({}));
        let nora = m("nora", serde_json::json!({}));
        let tom = m("tom", serde_json::json!({}));
        let ayk = m("ayk", serde_json::json!({ "platformOwner": true }));
        let mat = m("mat", serde_json::json!({}));

        assert_eq!(step_in(Some(&r), Some(&ayk)), Step::Owner);
        assert!(owns(Some(&r), Some(&ayk)));
        assert!(leads(Some(&r), Some(&ayk)));
        assert!(outranks(Some(&r), Some(&ayk), Some(&nora)));
        assert!(outranks(Some(&r), Some(&ayk), Some(&tom)));
        // Protected from room mods and room owner.
        assert!(!outranks(Some(&r), Some(&nora), Some(&ayk)));
        assert!(!outranks(Some(&r), Some(&liam), Some(&ayk)));
        // A member with no place role has no moderation step in another user's room.
        assert_eq!(step_in(Some(&r), Some(&mat)), Step::Member);
        assert!(!leads(Some(&r), Some(&mat)));
    }

    #[test]
    fn a_room_with_no_owner_is_led_by_the_place() {
        let lobby = room(None, &[]);
        assert_eq!(step_in(Some(&lobby), Some(&m("boss", serde_json::json!({ "admin": true })))), Step::Owner);
        assert_eq!(step_in(Some(&lobby), Some(&m("pm", serde_json::json!({ "mod": true })))), Step::Mod);
        assert_eq!(step_in(None, Some(&m("pm", serde_json::json!({ "mod": true })))), Step::Mod);
    }

    #[test]
    fn no_account_is_a_guest() {
        let r = room(Some("heri"), &[]);
        assert_eq!(step_in(Some(&r), Some(&m("lea", serde_json::json!({ "player": false })))), Step::Guest);
        assert_eq!(step_in(Some(&r), None), Step::Guest);
    }

    #[test]
    fn a_mod_never_acts_on_a_mod_nor_on_the_owner() {
        let r = room(Some("heri"), &["nora", "kael"]);
        let (heri, nora, kael, tom) = (
            m("heri", serde_json::json!({})),
            m("nora", serde_json::json!({})),
            m("kael", serde_json::json!({})),
            m("tom", serde_json::json!({})),
        );
        assert!(outranks(Some(&r), Some(&nora), Some(&tom)));
        assert!(!outranks(Some(&r), Some(&nora), Some(&kael)));
        assert!(!outranks(Some(&r), Some(&nora), Some(&heri)));
        assert!(outranks(Some(&r), Some(&heri), Some(&nora)));
        assert!(!outranks(Some(&r), Some(&heri), Some(&heri)));
        assert!(!outranks(Some(&r), Some(&tom), Some(&tom)));
        assert!(leads(Some(&r), Some(&nora)) && !owns(Some(&r), Some(&nora)) && owns(Some(&r), Some(&heri)));
    }

    #[test]
    fn the_five_steps_in_words_never_say_admin() {
        let fr = Words::new(crate::i18n::Lang::Fr);
        let en = Words::new(crate::i18n::Lang::En);
        let all = [Step::Owner, Step::Mod, Step::Member, Step::Guest];
        assert_eq!(all.map(|s| s.word(fr)), ["Propriétaire", "Modo", "Membre", "Invité"]);
        assert_eq!(all.map(|s| s.word(en)), ["Owner", "Mod", "Member", "Guest"]);
        assert_eq!(team_word(fr), "Équipe Rooftop");
        assert_eq!(team_word(en), "Rooftop team");
    }

    #[test]
    fn time_left_reads_short() {
        let fr = Words::new(crate::i18n::Lang::Fr);
        assert_eq!(left_words(9 * 60_000 + 1, fr), "10 min");
        assert_eq!(left_words(3 * 3_600_000, fr), "3 h");
        assert_eq!(left_words(6 * 86_400_000, fr), "6 j");
    }

    #[test]
    fn free_voice_kick_matches_shared_roles_and_respects_mod_kick_only() {
        let mut open = room(Some("heri"), &["nora", "tom"]);
        let heri = m("heri", serde_json::json!({}));
        let nora = m("nora", serde_json::json!({}));
        let tom = m("tom", serde_json::json!({}));
        let liam = m("liam", serde_json::json!({}));
        let guest = m("lea", serde_json::json!({ "player": false }));
        let bot = m("bot-1", serde_json::json!({ "bot": true, "player": false }));

        // The fun kick reaches a member, never one who leads there nor the place's staff.
        assert!(may_kick_in_room(Some(&open), Some(&liam), Some(&m("kim", serde_json::json!({}))), true));
        assert!(!may_kick_in_room(Some(&open), Some(&liam), Some(&heri), true));
        assert!(!may_kick_in_room(Some(&open), Some(&nora), Some(&tom), true));
        assert!(!may_kick_in_room(Some(&open), Some(&liam), Some(&nora), true));
        assert!(!may_kick_in_room(Some(&open), Some(&liam), Some(&m("pm", serde_json::json!({ "mod": true }))), true));
        assert!(!may_kick_in_room(Some(&room(None, &[])), Some(&liam), Some(&m("pm", serde_json::json!({ "mod": true }))), true));
        assert!(!may_kick_in_room(Some(&open), Some(&liam), Some(&heri), false));
        assert!(may_kick_in_room(Some(&open), Some(&heri), Some(&liam), false));
        assert!(!may_kick_in_room(Some(&open), Some(&guest), Some(&liam), true));
        assert!(!may_kick_in_room(Some(&open), Some(&heri), Some(&bot), true));
        assert!(!may_kick_in_room(Some(&open), Some(&liam), Some(&liam), true));

        open.mod_kick_only = Some(true);
        assert!(!may_kick_in_room(Some(&open), Some(&liam), Some(&heri), true));
        assert!(!may_kick_in_room(Some(&open), Some(&nora), Some(&tom), true));
        assert!(may_kick_in_room(Some(&open), Some(&nora), Some(&liam), true));
        assert!(may_kick_in_room(Some(&open), Some(&heri), Some(&nora), true));
    }

    #[test]
    fn wow_rarity_display_role_and_presets_match_shared_ts() {
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "icon": "crown", "position": 100, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "admin", "name": "Admin", "color": "#B557FF", "icon": "shield", "position": 80, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "badge": "MOD", "position": 60, "hoist": true, "perms": 4092, "isSystem": true },
            { "id": "guild", "name": "Guilde", "color": "#1EFF00", "badge": "GUILDE", "position": 30, "hoist": true, "perms": 16 },
            { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": 16, "isDefault": true, "isSystem": true },
        ])).unwrap();
        assert_eq!(member_display_role(Some(&m("o", serde_json::json!({ "admin": true }))), &roles).color_rgb, WOW_LEGENDARY);
        let po_disp = member_display_role(Some(&m("po", serde_json::json!({ "admin": false, "mod": true, "platformOwner": true, "roleIds": ["mod"] }))), &roles);
        assert_eq!(po_disp.id, "owner");
        assert_eq!(po_disp.color_rgb, WOW_LEGENDARY);
        assert_eq!(po_disp.position, 100);
        assert_eq!(member_display_role(Some(&m("a", serde_json::json!({ "roleIds": ["admin", "guild"] }))), &roles).color_rgb, 0xB557FF);
        assert_eq!(member_display_role(Some(&m("mo", serde_json::json!({ "roleIds": ["mod", "guild"] }))), &roles).color_rgb, WOW_RARE);
        assert_eq!(member_display_role(Some(&m("g", serde_json::json!({ "roleIds": ["guild"] }))), &roles).color_rgb, WOW_UNCOMMON);
        assert_eq!(member_display_role(Some(&m("u", serde_json::json!({}))), &roles).color_rgb, WOW_COMMON);
        assert_eq!(member_display_role(Some(&m("x", serde_json::json!({ "player": false }))), &roles).color_rgb, WOW_POOR);
        assert!(can_manage_roles(Some(&m("a", serde_json::json!({ "roleIds": ["admin"] }))), &roles));
        assert!(!can_manage_roles(Some(&m("u", serde_json::json!({}))), &roles));
    }

    /// R1, the same answers as the server (`server/place/access-rights.test.ts`).
    #[test]
    fn who_may_change_what_matches_the_server() {
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "position": 100, "perms": 4095, "isSystem": true },
            { "id": "admin", "name": "Admin", "color": "#B557FF", "position": 80, "perms": 4095, "isSystem": true },
            { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "position": 60, "perms": 4093, "isSystem": true },
            { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "perms": 820, "isDefault": true, "isSystem": true },
        ])).unwrap();
        let ayk = m("ayk", serde_json::json!({ "admin": true }));
        let nora = m("nora", serde_json::json!({ "roleIds": ["mod"] }));
        let liam = m("liam", serde_json::json!({}));
        let lounge = room(None, &[]);
        let bits = |target: &'static str, bits: u32| AccessChange::Bits(AccessTarget::Role(target), bits);
        assert!(may_change_access(Some(&ayk), &lounge, &roles, AccessChange::Who));
        assert!(may_edit_access(Some(&ayk), &lounge, &roles));
        assert!(!may_change_access(Some(&nora), &lounge, &roles, AccessChange::Who));
        // The staff's lines are nobody's to edit, the owner's included (M2).
        assert!(!may_change_access(Some(&nora), &lounge, &roles, bits("admin", PERM_SEND_MESSAGES)));
        assert!(!may_change_access(Some(&nora), &lounge, &roles, bits("mod", PERM_SEND_MESSAGES)));
        assert!(!may_change_access(Some(&ayk), &lounge, &roles, bits("mod", PERM_SEND_MESSAGES)));
        assert!(may_change_access(Some(&nora), &lounge, &roles, bits("member", PERM_STREAM_VIDEO)));
        assert!(!may_change_access(Some(&nora), &lounge, &roles, bits("member", PERM_MANAGE_ROLES)));
        assert!(!may_change_access(Some(&nora), &lounge, &roles, bits(GUEST_TARGET, PERM_VIEW_CHANNEL)));
        assert!(!may_change_access(Some(&liam), &lounge, &roles, bits("member", PERM_SEND_MESSAGES)));
        // A key is given by whoever leads the room, never taken back from someone level with or above them.
        assert!(may_change_access(Some(&nora), &lounge, &roles, AccessChange::Key(0)));
        assert!(!may_change_access(Some(&nora), &lounge, &roles, AccessChange::Key(60)));
        assert!(!may_change_access(Some(&liam), &lounge, &roles, AccessChange::Key(i64::MIN)));
        // « Rôles choisis » is a mode: never the guests' « Voir ».
        let mut chosen = room(None, &[]);
        chosen.access = Some("roles".into());
        assert!(!may_change_access(Some(&ayk), &chosen, &roles, bits(GUEST_TARGET, PERM_VIEW_CHANNEL)));
        assert!(may_change_access(Some(&ayk), &chosen, &roles, bits("member", PERM_VIEW_CHANNEL)));
        assert!(!can_in(Some(&liam), Some(&chosen), PERM_VIEW_CHANNEL, &roles));
        assert!(can_in(Some(&nora), Some(&chosen), PERM_VIEW_CHANNEL, &roles));
        let mut keyed = room(None, &[]);
        keyed.access = Some("key".into());
        // On a key, as before « Accès »: the key or a line ticked opens it, someone unticked stays out, key or not.
        assert!(may_change_access(Some(&ayk), &keyed, &roles, bits("member", PERM_VIEW_CHANNEL)));
        assert!(may_change_access(Some(&ayk), &keyed, &roles, bits(GUEST_TARGET, PERM_VIEW_CHANNEL)));
        assert!(!can_in(Some(&liam), Some(&keyed), PERM_VIEW_CHANNEL, &roles));
        keyed.overrides = Some(vec![crate::protocol::ChannelOverride { target_kind: "role".into(), target_id: "member".into(), allow: PERM_VIEW_CHANNEL, deny: 0 }]);
        assert!(can_in(Some(&liam), Some(&keyed), PERM_VIEW_CHANNEL, &roles));
        assert!(can_in(Some(&nora), Some(&keyed), PERM_VIEW_CHANNEL, &roles));
        keyed.overrides = Some(vec![crate::protocol::ChannelOverride { target_kind: "member".into(), target_id: "liam".into(), allow: 0, deny: PERM_VIEW_CHANNEL }]);
        keyed.keys = Some(vec!["liam".into()]);
        assert!(!can_in(Some(&liam), Some(&keyed), PERM_VIEW_CHANNEL, &roles));
        keyed.overrides = None;
        assert!(can_in(Some(&liam), Some(&keyed), PERM_VIEW_CHANNEL, &roles));
        // The staff never inherit a refusal of the members' line (M2).
        let mut quiet = room(None, &[]);
        quiet.overrides = Some(vec![crate::protocol::ChannelOverride { target_kind: "role".into(), target_id: "member".into(), allow: 0, deny: PERM_SEND_MESSAGES | PERM_CONNECT_SPEAK }]);
        assert!(can_in(Some(&nora), Some(&quiet), PERM_SEND_MESSAGES, &roles));
        assert!(can_in(Some(&nora), Some(&quiet), PERM_CONNECT_SPEAK, &roles));
        assert!(!can_in(Some(&liam), Some(&quiet), PERM_SEND_MESSAGES, &roles));
        // A room someone made: its maker says who comes in, its maker and their mods hold its keys; the hub's owner and
        // mods lead it, but neither (`shared/roles.test.ts`, same cases).
        let made = room(Some("liam"), &["tom"]);
        let tom = m("tom", serde_json::json!({}));
        assert!(may_change_access(Some(&liam), &made, &roles, AccessChange::Who));
        assert!(may_change_access(Some(&liam), &made, &roles, AccessChange::Key(0)));
        assert!(may_change_access(Some(&tom), &made, &roles, AccessChange::Key(i64::MIN)));
        assert!(!may_change_access(Some(&tom), &made, &roles, AccessChange::Who));
        assert!(!may_change_access(Some(&ayk), &made, &roles, AccessChange::Who));
        assert!(!may_change_access(Some(&ayk), &made, &roles, AccessChange::Key(0)));
        assert!(!may_change_access(Some(&nora), &made, &roles, AccessChange::Key(0)));
    }

    /// Same cases as `shared/roles.test.ts` « the « Accès » grid reads what each role, and the guests, may do ».
    #[test]
    fn access_grid_matches_shared_ts() {
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "position": 100, "perms": 4095, "isSystem": true },
            { "id": "admin", "name": "Admin", "color": "#B557FF", "position": 80, "perms": 4095, "isSystem": true },
            { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "badge": "MOD", "position": 60, "perms": 4093, "isSystem": true },
            { "id": "guild", "name": "Guilde", "color": "#1EFF00", "position": 30, "perms": 16 },
            { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "perms": 820, "isDefault": true, "isSystem": true },
        ])).unwrap();
        let cells = |c: &Channel, target: &str| ACCESS_PERMS.map(|bit| access_cell(c, &roles, target, bit));
        let open = room(None, &[]);
        assert_eq!(access_who(&open), "all");
        for target in ["member", "mod", "admin", "guild", GUEST_TARGET] {
            assert_eq!(cells(&open, target), [true; 4], "{target}");
        }
        let with = |extra: serde_json::Value| -> Channel {
            let mut v = serde_json::json!({ "id": "h", "name": "Hangout", "kind": "voice" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        let hangout = with(serde_json::json!({ "overrides": [{ "targetKind": "role", "targetId": "guest", "allow": 0, "deny": PERM_SEND_MESSAGES | PERM_STREAM_VIDEO }] }));
        assert_eq!(cells(&hangout, GUEST_TARGET), [true, false, true, false]);
        assert_eq!(cells(&hangout, "member"), [true; 4]);
        // « Rôles choisis » is a mode of the room (M1): nobody ticked sees it but the staff (M2), never a guest.
        let staff = with(serde_json::json!({ "access": "roles" }));
        assert_eq!(access_who(&staff), "roles");
        assert!(!cells(&staff, "member")[0]);
        assert!(!cells(&staff, "guild")[0]);
        assert_eq!(cells(&staff, "mod"), [true; 4]);
        assert!(!cells(&staff, GUEST_TARGET)[0]);
        let guild_room = with(serde_json::json!({ "access": "roles", "overrides": [{ "targetKind": "role", "targetId": "guild", "allow": PERM_VIEW_CHANNEL, "deny": 0 }] }));
        assert!(cells(&guild_room, "guild")[0]);
        let keyed = with(serde_json::json!({ "access": "key" }));
        assert_eq!(access_who(&keyed), "key");
        assert!(!cells(&keyed, "member")[0]);
        assert!(cells(&keyed, "mod")[0]);
        // A server from before `access` says a key with `closed`.
        assert_eq!(access_who(&with(serde_json::json!({ "closed": true }))), "key");
        let old_announcements = with(serde_json::json!({ "readonly": true }));
        assert!(!cells(&old_announcements, "member")[1]);
        assert!(cells(&old_announcements, "mod")[1]);
    }

    #[test]
    fn has_mod_role_distinguishes_mod_from_admin_and_custom_roles() {
        assert!(has_mod_role(&m("a", serde_json::json!({ "roleIds": ["mod"] }))));
        assert!(has_mod_role(&m("b", serde_json::json!({ "roleIds": ["admin", "mod"] }))));
        assert!(!has_mod_role(&m("c", serde_json::json!({ "roleIds": ["admin"], "mod": true }))));
        assert!(!has_mod_role(&m("d", serde_json::json!({ "roleIds": ["vip"] }))));
        assert!(has_mod_role(&m("e", serde_json::json!({ "mod": true }))));
        assert!(!has_mod_role(&m("f", serde_json::json!({}))));
    }

    #[test]
    fn place_admin_and_outranks_with_roles_match_server_contract() {
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "icon": "crown", "position": 100, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "admin", "name": "Admin", "color": "#B557FF", "icon": "shield", "position": 80, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "badge": "MOD", "position": 60, "hoist": true, "perms": 4092, "isSystem": true },
            { "id": "vip", "name": "VIP", "color": "#E6CC80", "position": 75, "hoist": false, "perms": 16 },
            { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": 16, "isDefault": true, "isSystem": true },
        ])).unwrap();
        let owner = m("o", serde_json::json!({ "admin": true }));
        let adm1 = m("a1", serde_json::json!({ "roleIds": ["admin"] }));
        let adm2 = m("a2", serde_json::json!({ "roleIds": ["admin"] }));
        let mod_u = m("m1", serde_json::json!({ "roleIds": ["mod"] }));
        let vip = m("v1", serde_json::json!({ "roleIds": ["vip"] }));
        let user = m("u1", serde_json::json!({}));
        let bot = m("bot-1", serde_json::json!({ "bot": true, "player": false }));
        let unowned = room(None, &[]);
        let owned = room(Some("u1"), &[]);

        assert!(is_place_admin(Some(&owner)));
        assert!(is_place_admin(Some(&adm1)));
        assert!(!is_place_admin(Some(&mod_u)));
        assert!(!is_place_admin(Some(&user)));

        assert!(owns_or_admin(Some(&unowned), Some(&adm1)));
        assert!(!owns_or_admin(Some(&unowned), Some(&mod_u)));
        assert!(!owns_or_admin(Some(&owned), Some(&adm1)));
        assert!(owns_or_admin(Some(&owned), Some(&owner)));
        assert!(owns_or_admin(Some(&owned), Some(&user)));

        assert!(outranks_with_roles(None, Some(&adm1), Some(&mod_u), &roles));
        assert!(outranks_with_roles(Some(&unowned), Some(&adm1), Some(&mod_u), &roles));
        assert!(!outranks_with_roles(None, Some(&adm1), Some(&adm2), &roles));
        assert!(!outranks_with_roles(None, Some(&adm1), Some(&owner), &roles));
        assert!(outranks_with_roles(None, Some(&owner), Some(&adm1), &roles));
        assert!(!outranks_with_roles(None, Some(&mod_u), Some(&adm1), &roles));
        assert!(!outranks_with_roles(None, Some(&vip), Some(&user), &roles));
        assert!(!outranks_with_roles(None, Some(&mod_u), Some(&bot), &roles));
        // The place's admin stands above a room's maker (20 Dec. 2026).
        assert!(outranks_with_roles(Some(&owned), Some(&adm1), Some(&user), &roles));
        assert!(!outranks_with_roles(Some(&owned), Some(&user), Some(&adm1), &roles));
    }

    #[test]
    fn can_assign_role_to_enforces_hierarchy_active_targets_and_self_safety() {
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "icon": "crown", "position": 100, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "admin", "name": "Admin", "color": "#B557FF", "icon": "shield", "position": 80, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "badge": "MOD", "position": 60, "hoist": true, "perms": 4093, "isSystem": true },
            { "id": "helper", "name": "Helper", "color": "#00CCFF", "position": 40, "hoist": false, "perms": 18 },
            { "id": "vip", "name": "VIP", "color": "#E6CC80", "badge": "VIP", "position": 20, "hoist": false, "perms": 48 },
            { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": 16, "isDefault": true, "isSystem": true },
        ])).unwrap();
        let owner = m("o", serde_json::json!({ "admin": true, "roleIds": ["owner"] }));
        let adm1 = m("a1", serde_json::json!({ "roleIds": ["admin"] }));
        let adm2 = m("a2", serde_json::json!({ "roleIds": ["admin"] }));
        let mod_u = m("m1", serde_json::json!({ "roleIds": ["mod"] }));
        let helper = m("h1", serde_json::json!({ "roleIds": ["helper"] }));
        let user = m("u1", serde_json::json!({}));
        let bot = m("b1", serde_json::json!({ "bot": true, "player": false }));
        let left = m("l1", serde_json::json!({ "left": true }));
        let banned = m("x1", serde_json::json!({ "banned": true }));

        assert!(can_assign_role_to(Some(&owner), &mod_u, &roles[1], &roles));
        assert!(can_assign_role_to(Some(&owner), &owner, &roles[4], &roles));
        assert!(!can_assign_role_to(Some(&owner), &user, &roles[0], &roles));
        assert!(!can_assign_role_to(Some(&owner), &user, &roles[5], &roles));
        assert!(!can_assign_role_to(Some(&owner), &bot, &roles[2], &roles));
        assert!(!can_assign_role_to(Some(&owner), &left, &roles[2], &roles));
        assert!(!can_assign_role_to(Some(&owner), &banned, &roles[2], &roles));
        let left_mod = m("lm2", serde_json::json!({ "left": true, "roleIds": ["mod"] }));
        let banned_adm = m("ba2", serde_json::json!({ "banned": true, "roleIds": ["admin"] }));
        assert!(can_assign_role_to(Some(&owner), &left_mod, &roles[2], &roles));
        assert!(can_assign_role_to(Some(&owner), &banned_adm, &roles[1], &roles));

        assert!(can_assign_role_to(Some(&adm1), &user, &roles[2], &roles));
        assert!(can_assign_role_to(Some(&adm1), &mod_u, &roles[4], &roles));
        assert!(!can_assign_role_to(Some(&adm1), &user, &roles[1], &roles));
        assert!(!can_assign_role_to(Some(&adm1), &owner, &roles[2], &roles));
        assert!(!can_assign_role_to(Some(&adm1), &adm2, &roles[2], &roles));
        assert!(can_assign_role_to(Some(&adm1), &adm1, &roles[4], &roles));

        assert!(!can_assign_role_to(Some(&mod_u), &user, &roles[4], &roles));
        assert!(!can_assign_role_to(Some(&user), &mod_u, &roles[4], &roles));
        assert!(!can_assign_role_to(None, &user, &roles[4], &roles));

        assert!(can_assign_role_to(Some(&helper), &user, &roles[4], &roles));
        assert!(!can_assign_role_to(Some(&helper), &mod_u, &roles[4], &roles));
        assert!(!can_assign_role_to(Some(&helper), &helper, &roles[3], &roles));
        assert!(!can_assign_role_to(Some(&helper), &helper, &roles[4], &roles));

        assert_eq!(toggled_role_ids(&m("lm", serde_json::json!({ "mod": true })), "admin"), vec!["mod", "admin"]);
        assert_eq!(toggled_role_ids(&m("am", serde_json::json!({ "roleIds": ["mod", "admin"] })), "admin"), vec!["mod"]);
    }

    #[test]
    fn ssot_capabilities_distinguish_text_lobby_from_permanent_voice_lobby_and_hub_admin_rename() {
        let roles: Vec<Role> = serde_json::from_value(serde_json::json!([
            { "id": "owner", "name": "Propriétaire", "color": "#FF8000", "icon": "crown", "position": 100, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "admin", "name": "Admin", "color": "#B557FF", "icon": "shield", "position": 80, "hoist": true, "perms": 4095, "isSystem": true },
            { "id": "mod", "name": "Modérateur", "color": "#2E90FF", "badge": "MOD", "position": 60, "hoist": true, "perms": 4093, "isSystem": true },
            { "id": "member", "name": "Membre", "color": "#FFFFFF", "position": 0, "hoist": false, "perms": 820, "isDefault": true, "isSystem": true },
        ])).unwrap();
        let voice_lobby: Channel = serde_json::from_value(serde_json::json!({ "id": "vl", "name": "Lobby", "kind": "voice" })).unwrap();
        let text_lobby: Channel = serde_json::from_value(serde_json::json!({ "id": "tl", "name": "Lobby", "kind": "text" })).unwrap();

        let hub_admin = m("a1", serde_json::json!({ "roleIds": ["admin"], "player": true }));
        let hub_mod = m("m1", serde_json::json!({ "roleIds": ["mod"], "mod": true, "player": true }));
        let regular = m("u1", serde_json::json!({ "player": true }));

        assert!(is_permanent_hub_lobby(&voice_lobby, true));
        assert!(!is_permanent_hub_lobby(&text_lobby, true));
        assert!(!is_permanent_hub_lobby(&voice_lobby, false));

        // Open hub Admin vs Mod place capabilities
        let admin_caps = compute_place_capabilities(Some(&hub_admin), true, false, false, &roles);
        let mod_caps = compute_place_capabilities(Some(&hub_mod), true, false, false, &roles);
        assert!(admin_caps.manage_server && admin_caps.manage_channels && admin_caps.rename_others && !admin_caps.set_others_mood);
        assert!(!mod_caps.manage_server && mod_caps.manage_channels && !mod_caps.rename_others && !mod_caps.set_others_mood);
        assert!(can_rename_other_member(Some(&hub_admin), Some(&regular), &admin_caps, &roles));
        assert!(!can_rename_other_member(Some(&hub_mod), Some(&regular), &mod_caps, &roles));
        assert!(can_edit_other_member_mood(Some(&hub_mod), Some(&regular), &mod_caps, &roles, false));
        assert!(!can_edit_other_member_mood(Some(&hub_mod), Some(&regular), &mod_caps, &roles, true));

        // Open hub Admin channel capabilities: text #Lobby editable/lockable/deletable (when >=2 text), voice Lobby permanent
        let v_caps = compute_channel_capabilities(Some(&hub_admin), &voice_lobby, true, false, false, 2, false, &roles, &admin_caps, None);
        assert!(v_caps.permanent_lobby && !v_caps.rename && !v_caps.delete && !v_caps.lock_with_key && !v_caps.manage_webhooks);
        let t_caps = compute_channel_capabilities(Some(&hub_admin), &text_lobby, true, false, false, 2, false, &roles, &admin_caps, None);
        assert!(!t_caps.permanent_lobby && t_caps.rename && t_caps.delete && t_caps.lock_with_key && t_caps.manage_webhooks);
        let t_last_caps = compute_channel_capabilities(Some(&hub_admin), &text_lobby, true, false, false, 1, false, &roles, &admin_caps, None);
        assert!(!t_last_caps.delete, "last text channel must never be deletable");

        // System Admin bypasses @member channel overrides (e.g. ATTACH_FILES / PIN_MESSAGES) on server channels,
        // can delete/manage member-owned rooms, and never touches rooms personally owned by Server Owner or peer Admin.
        let restricted: Channel = serde_json::from_value(serde_json::json!({
            "id": "r-rest", "name": "Restricted", "kind": "text",
            "overrides": [{ "targetKind": "role", "targetId": "member", "allow": 0, "deny": PERM_ATTACH_FILES | PERM_PIN_MESSAGES | PERM_MANAGE_MESSAGES }]
        })).unwrap();
        assert!(can_in(Some(&hub_admin), Some(&restricted), PERM_ATTACH_FILES, &roles));
        assert!(can_in(Some(&hub_admin), Some(&restricted), PERM_PIN_MESSAGES, &roles));
        assert!(can_in(Some(&hub_admin), Some(&restricted), PERM_MANAGE_MESSAGES, &roles));
        assert!(!can_in(Some(&regular), Some(&restricted), PERM_ATTACH_FILES, &roles));

        let member_room: Channel = serde_json::from_value(serde_json::json!({ "id": "mr", "name": "MemberRoom", "kind": "voice", "owner": "u1" })).unwrap();
        let owner_user = m("o1", serde_json::json!({ "admin": true, "roleIds": ["owner"], "player": true }));
        let owner_room: Channel = serde_json::from_value(serde_json::json!({ "id": "or", "name": "OwnerRoom", "kind": "voice", "owner": "o1" })).unwrap();
        let peer_admin = m("a2", serde_json::json!({ "roleIds": ["admin"], "player": true }));
        let peer_room: Channel = serde_json::from_value(serde_json::json!({ "id": "pr", "name": "PeerRoom", "kind": "voice", "owner": "a2" })).unwrap();
        let mr_caps = compute_channel_capabilities(Some(&hub_admin), &member_room, false, false, false, 2, false, &roles, &admin_caps, Some(&regular));
        assert!(mr_caps.delete && mr_caps.manage_room_mods);
        let or_caps = compute_channel_capabilities(Some(&hub_admin), &owner_room, false, false, false, 2, false, &roles, &admin_caps, Some(&owner_user));
        assert!(!or_caps.delete && !or_caps.manage_room_mods);
        let pr_caps = compute_channel_capabilities(Some(&hub_admin), &peer_room, false, false, false, 2, false, &roles, &admin_caps, Some(&peer_admin));
        assert!(!pr_caps.delete && !pr_caps.manage_room_mods);
    }
}
