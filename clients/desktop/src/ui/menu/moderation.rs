//! Leading people: moving, muting, pausing, putting out, naming mods, giving roles.

use gpui::{AnyElement, Context, FontWeight, SharedString, div, prelude::*, px, rgb};

use crate::{
    i18n::Words,
    protocol::{Channel, ClientMessage, Member, Role},
    theme::ThemeTokens,
    ui::RooftopApp,
};
use super::{
    MenuSub, OpenMenu, person::{edit_profile, inspect},
    pieces::{Card, RowSpec, menu_row, menu_sec, menu_sep, menu_sub_row},
};

/// Whether they were named mod of this very room.
pub(super) fn is_mod_of(room: &Channel, m: &Member) -> bool {
    room.mods.as_ref().is_some_and(|v| v.contains(&m.id))
}

/// Something one does to them in a room, at one click.
pub(super) fn act(
    spec: RowSpec<'_>,
    op: &'static str,
    channel: &str,
    member: &str,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let (channel, member) = (channel.to_string(), member.to_string());
    menu_row(
        spec,
        t,
        move |this, _, _| {
            this.send_server_raw(ClientMessage::room(op, channel.clone(), member.clone()));
            this.close_menu();
        },
        cx,
    )
}

/// Whether `me` may ban `target` from the server itself (private server or shared hub),
/// matching `server/place/messages/moderation.ts` (`moderate` `op: 'ban'`).
#[cfg(test)]
pub(crate) fn can_server_ban_member(
    me: Option<&Member>,
    target: &Member,
    roles: &[crate::protocol::Role],
    is_self_owner: bool,
) -> bool {
    if target.bot == Some(true) || target.banned == Some(true) {
        return false;
    }
    let has_ban_perm = is_self_owner
        || me.is_some_and(|m| m.admin)
        || crate::roles::can_in(me, None, crate::roles::PERM_TIMEOUT_BAN, roles);
    has_ban_perm && crate::roles::outranks_with_roles(None, me, Some(target), roles)
}

/// What I may do to them: in the room, then in the whole place. Nothing at all for most people.
#[allow(clippy::too_many_arguments)]
pub(super) fn moderation(
    app: &RooftopApp,
    mut card: Card,
    m: &Member,
    room: Option<&Channel>,
    channel_id: &str,
    voice_kick_shown: bool,
    menu: &OpenMenu,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let p_caps = app.place_caps();
    let is_bot = m.bot == Some(true);
    let can_rename = app.can_rename_member(m);
    let can_set_mood = app.can_set_member_mood(m);
    let can_clear_mood_only = !can_rename
        && !can_set_mood
        && app.can_clear_member_mood(m)
        && app.member_mood(m).is_some();
    let can_admin_edit = can_rename || can_set_mood || can_clear_mood_only;
    // Only a room's owner names its mods, never on ownerless rooms (`ChannelCapabilities.manage_room_mods`).
    let my_room = room.filter(|c| {
        c.owner.as_deref().is_some_and(|o| o != m.id.as_str())
            && !is_bot
            && app.channel_caps(c).manage_room_mods
    });
    // Roles submenu: shown strictly when the actor can assign/revoke at least one role on this member.
    let assignable_roles = assignable_roles_for(app, m);
    let has_roles_sub = !assignable_roles.is_empty();
    let roles_sub_handles_mod = assignable_roles.iter().any(|r| r.id == "mod");
    // Legacy server-wide mod toggle: hidden once the unified Roles submenu exposes Moderator (avoids duplicate row).
    let can_toggle_server_mod = !is_bot && p_caps.manage_roles && app.outranks_in(None, m) && !roles_sub_handles_mod;
    let can_transfer_owner = p_caps.transfer_server
        && !m.admin
        && !is_bot
        && m.left != Some(true)
        && m.banned != Some(true)
        && m.player == Some(true);
    let can_server_ban = p_caps.ban_members && !is_bot && m.banned != Some(true) && app.outranks_in(None, m);
    let me_mem = app.my_member();
    let led_room = room.filter(|c| {
        app.outranks_in(Some(c), m)
            && (crate::roles::can_in(me_mem, Some(c), crate::roles::PERM_MODERATE_VOICE, &app.roles)
                || crate::roles::can_in(me_mem, Some(c), crate::roles::PERM_TIMEOUT, &app.roles)
                || crate::roles::can_in(me_mem, Some(c), crate::roles::PERM_TIMEOUT_BAN, &app.roles))
    });
    if can_admin_edit
        || has_roles_sub
        || led_room.is_some()
        || my_room.is_some()
        || can_toggle_server_mod
        || can_transfer_owner
        || can_server_ban
        || app.is_platform_staff
    {
        card = card.child(menu_sep(t)).child(menu_sec(w.t("Modération", "Moderation"), t));
    }
    if app.is_platform_staff {
        card = card.child(inspect("mm-admin-inspect", &m.name, w, t, cx));
    }
    if has_roles_sub {
        let mut spec = RowSpec::new("mm-roles", w.t("Rôles", "Roles")).ico("shield");
        let cur_ids = effective_pending_role_ids(m, app.pending_role_assign.as_ref(), std::time::Instant::now());
        if let Some(summary) = member_roles_summary_for_ids(&cur_ids, &app.roles, w) {
            spec = spec.badge(summary);
        }
        card = card.child(menu_sub_row(app, spec, MenuSub::Roles(m.id.clone()), t, cx));
    }
    if can_clear_mood_only {
        let mid_clr = m.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mm-clear-phrase", w.t("Effacer la phrase", "Clear phrase")).ico("trash-2"),
            t,
            move |this, _, _| {
                if let Some(cur) = this.members.get(&mid_clr).cloned() {
                    this.member_edit_saving = Some((
                        cur.id.clone(),
                        cur.name.clone(),
                        String::new(),
                        std::time::Instant::now(),
                    ));
                }
                this.send_server_raw(ClientMessage::SetMood {
                    member: mid_clr.clone(),
                    mood: String::new(),
                });
                this.close_menu();
            },
            cx,
        ));
    } else if can_admin_edit {
        card = card.child(edit_profile("mm-edit-profile", &m.id, can_set_mood, w, t, cx));
    }
    if let Some(room) = led_room {
        card = in_room(app, card, m, room, channel_id, voice_kick_shown, w, t, cx);
    }
    if let Some(room) = my_room {
        let (op, label) = if is_mod_of(room, m) {
            ("unmod", w.t("Retirer modo du salon", "Remove room mod"))
        } else {
            ("mod", w.t("Nommer modo du salon", "Make room mod"))
        };
        let spec = RowSpec::new("mm-toggle-room-mod", label).ico("shield");
        card = card.child(act(spec, op, &room.id, &m.id, t, cx));
    }
    if can_toggle_server_mod {
        let (op, label) = if crate::roles::has_mod_role(m) {
            ("unmod", w.t("Retirer modo", "Remove mod"))
        } else {
            ("mod", w.t("Nommer modo", "Make mod"))
        };
        let mid_mod = m.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mm-toggle-mod", label).ico("shield"),
            t,
            move |this, _, _| {
                this.send_server_raw(ClientMessage::Moderate {
                    op: op.into(),
                    member: mid_mod.clone(),
                    note: None,
                });
                this.close_menu();
            },
            cx,
        ));
    }
    if can_transfer_owner {
        let mid_tr = m.id.clone();
        card = card.child(menu_row(
            RowSpec::new("mm-transfer-owner", w.t("Transférer la propriété", "Transfer ownership"))
                .ico("crown")
                .danger(),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.request_transfer_owner(&mid_tr, cx);
            },
            cx,
        ));
    }
    if can_server_ban {
        let mid_ban = m.id.clone();
        let armed_ban = menu.armed("sban");
        card = card.child(menu_row(
            RowSpec::new(
                "mm-sban",
                if armed_ban {
                    w.t("Confirmer ? Bannir", "Sure? Ban")
                } else {
                    w.t("Bannir du serveur", "Ban from the server")
                },
            )
            .ico("ban")
            .danger()
            .sure(armed_ban),
            t,
            move |this, _, _| {
                if this.arm_or_confirm_menu("sban") {
                    this.send_server_raw(ClientMessage::Moderate {
                        op: "ban".into(),
                        member: mid_ban.clone(),
                        note: None,
                    });
                    this.close_menu();
                }
            },
            cx,
        ));
    }
    card
}

/// In a room I lead: moving, muting, pausing, putting them out.
#[allow(clippy::too_many_arguments)]
fn in_room(
    app: &RooftopApp,
    mut card: Card,
    m: &Member,
    room: &Channel,
    channel_id: &str,
    voice_kick_shown: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let sub = |spec: RowSpec<'_>, to: MenuSub, cx: &mut Context<RooftopApp>| {
        menu_sub_row(app, spec, to, t, cx)
    };
    let me_mem = app.my_member();
    let can_voice = crate::roles::can_in(me_mem, Some(room), crate::roles::PERM_MODERATE_VOICE, &app.roles);
    let can_timeout = crate::roles::can_in(me_mem, Some(room), crate::roles::PERM_TIMEOUT, &app.roles);
    let can_ban = crate::roles::can_in(me_mem, Some(room), crate::roles::PERM_TIMEOUT_BAN, &app.roles);
    let (channel, member) = (channel_id.to_string(), m.id.clone());
    if can_voice && m.voice.is_some() {
        let spec = RowSpec::new("mm-move", w.t("Déplacer dans un salon", "Move to room")).ico("arrow-right");
        card = card.child(sub(spec, MenuSub::MoveMember(member.clone()), cx));
    }

    // « Rendre le micro » for a mic a mod cut (in the room or gone from it); « Couper » for one in the room.
    let in_this_room = m.voice.as_ref().is_some_and(|v| v.channel == channel_id);
    let muted_now = room.hushed.as_ref().is_some_and(|h| h.contains(&m.id));
    if can_voice && (in_this_room || muted_now) {
        let (spec, op) = if muted_now {
            (RowSpec::new("mm-runmute", w.t("Rendre le micro", "Give the mic back")).ico("mic"), "unmute")
        } else {
            (RowSpec::new("mm-rmute", w.t("Couper son micro", "Mute their mic")).ico("mic-off"), "mute")
        };
        card = card.child(act(spec, op, channel_id, &m.id, t, cx));
    }
    let deaf_now = room.server_deafened.as_ref().is_some_and(|d| d.contains(&m.id));
    if can_voice && (in_this_room || deaf_now) {
        let (spec, op) = if deaf_now {
            let label = w.t("Rétablir le son (serveur)", "Server undeafen");
            (RowSpec::new("mm-rundeafen", label).ico("headphones"), "undeafen")
        } else {
            let label = w.t("Rendre sourd (serveur)", "Server deafen");
            (RowSpec::new("mm-rdeafen", label).ico("headphone-off"), "deafen")
        };
        card = card.child(act(spec, op, channel_id, &m.id, t, cx));
    }

    if can_timeout {
        card = card.child(match app.pause_of(room, &m.id) {
            Some(until) => {
                let left = crate::roles::left_words(until.saturating_sub(crate::ui::now_ms()), w);
                let label = format!("{} ({left})", w.t("Lever la pause", "Lift the pause"));
                act(RowSpec::new("mm-unpause", label).ico("clock"), "unpause", channel_id, &m.id, t, cx)
            }
            None => {
                let to = MenuSub::Pause { channel: channel.clone(), member: member.clone() };
                sub(RowSpec::new("mm-pause", w.t("Mettre en pause", "Pause")).ico("clock"), to, cx)
            }
        });
    }
    if can_voice && !voice_kick_shown && in_this_room {
        let spec = RowSpec::new("mm-rkick", w.t("Exclure du salon", "Kick from room"));
        card = card.child(act(spec.ico("user-x").danger(), "kick", channel_id, &m.id, t, cx));
    }
    if can_ban {
        let spec = RowSpec::new("mm-rban", w.t("Bannir du salon", "Ban from room")).ico("ban").danger();
        card = card.child(sub(spec, MenuSub::BanRoom { channel, member }, cx));
    }
    card
}

/// Roles the current user may assign or revoke on `m`, sorted highest rank first.
pub(crate) fn assignable_roles_for<'a>(app: &'a RooftopApp, m: &Member) -> Vec<&'a Role> {
    let mut list: Vec<&Role> = app
        .roles
        .iter()
        .filter(|r| crate::roles::can_assign_role_to(app.my_member(), m, r, &app.roles))
        .collect();
    list.sort_by(|a, b| b.position.cmp(&a.position).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    list
}

/// Compact summary badge for the `Roles ›` row (highest assigned role, plus `+N` if multiple).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn member_roles_summary(m: &Member, roles: &[Role], w: Words) -> Option<String> {
    let cur_ids = effective_pending_role_ids(m, None, std::time::Instant::now());
    member_roles_summary_for_ids(&cur_ids, roles, w)
}

fn member_roles_summary_for_ids(cur_ids: &[String], roles: &[Role], w: Words) -> Option<String> {
    let mut held: Vec<&Role> = roles
        .iter()
        .filter(|r| r.is_default != Some(true) && r.id != "owner" && cur_ids.iter().any(|id| id == &r.id))
        .collect();
    if held.is_empty() {
        return None;
    }
    held.sort_by(|a, b| b.position.cmp(&a.position).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let top = crate::roles::role_display_name(held[0], w);
    if held.len() == 1 {
        Some(top.to_string())
    } else {
        Some(format!("{top} +{}", held.len() - 1))
    }
}

/// Base explicit role list for a member, using any active in-flight pending toggle so rapid clicks compose cleanly.
pub(crate) fn effective_pending_role_ids(
    m: &Member,
    pending: Option<&(String, Vec<String>, u32, std::time::Instant)>,
    now: std::time::Instant,
) -> Vec<String> {
    if let Some((pid, ids, _, at)) = pending
        && pid == &m.id
        && now.saturating_duration_since(*at) < std::time::Duration::from_secs(5)
    {
        return ids.clone();
    }
    match m.role_ids.as_deref() {
        Some(ids) if !ids.is_empty() => ids.to_vec(),
        _ if m.is_mod == Some(true) || m.mod_role == Some(true) => vec!["mod".into()],
        _ => Vec::new(),
    }
}

/// Applies one role toggle on top of `pending` (or the member's confirmed roles) and bumps the in-flight counter.
pub(crate) fn compose_role_toggle(
    m: &Member,
    role_id: &str,
    pending: &mut Option<(String, Vec<String>, u32, std::time::Instant)>,
    now: std::time::Instant,
) -> Vec<String> {
    let mut next = effective_pending_role_ids(m, pending.as_ref(), now);
    if let Some(pos) = next.iter().position(|id| id == role_id) {
        next.remove(pos);
    } else {
        next.push(role_id.to_string());
    }
    let prev_flight = match pending.as_ref() {
        Some((pid, _, n, at)) if pid == &m.id && now.saturating_duration_since(*at) < std::time::Duration::from_secs(5) => *n,
        _ => 0,
    };
    *pending = Some((m.id.clone(), next.clone(), prev_flight.saturating_add(1), now));
    next
}

/// Cascading side-flyout submenu for toggling a member's roles (stays open on click).
pub(super) fn roles_sub(
    app: &RooftopApp,
    mut card: Card,
    member_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let Some(m) = app.members.get(member_id) else {
        return card.child(
            div()
                .px(px(10.))
                .py(px(8.))
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t("Aucun rôle modifiable.", "No assignable roles.")),
        );
    };
    let assignable = assignable_roles_for(app, m);
    if assignable.is_empty() {
        return card.child(
            div()
                .px(px(10.))
                .py(px(8.))
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t("Aucun rôle modifiable.", "No assignable roles.")),
        );
    }
    let cur_ids = effective_pending_role_ids(m, app.pending_role_assign.as_ref(), std::time::Instant::now());
    for r in assignable {
        let has = cur_ids.contains(&r.id);
        let role_rgb = crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON);
        let mid_a = m.id.clone();
        let rid_a = r.id.clone();
        let role_name = crate::roles::role_display_name(r, w).to_string();
        let mut left = div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .gap(px(8.))
            .child(div().flex_none().w(px(8.)).h(px(8.)).rounded_full().bg(t.c(role_rgb)))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_size(crate::theme::fsz(12.5))
                    .font_weight(if has { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(if has { t.c(t.t1) } else { t.c(t.t2) })
                    .child(role_name.clone()),
            );
        if let Some(badge) = r.badge.as_deref().filter(|b| !b.is_empty()) {
            left = left.child(
                div()
                    .flex_none()
                    .px(px(5.))
                    .py(px(1.))
                    .rounded(px(4.))
                    .bg(t.ca(role_rgb, 0x22))
                    .text_size(crate::theme::fsz(9.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(role_rgb))
                    .child(badge.to_string()),
            );
        }
        let switch = div()
            .flex_none()
            .w(px(32.))
            .h(px(18.))
            .p(px(2.))
            .rounded_full()
            .bg(if has { t.c(role_rgb) } else { t.c(t.s3) })
            .border_1()
            .border_color(if has { t.ca(role_rgb, 0x99) } else { t.hairline_strong() })
            .flex()
            .items_center()
            .when(has, |el| el.justify_end())
            .child(div().w(px(12.)).h(px(12.)).rounded_full().bg(rgb(0xFFFFFF)));
        card = card.child(
            div()
                .id(SharedString::from(format!("mm-role-{}-{}", m.id, r.id)))
                .role(gpui::Role::CheckBox)
                .aria_label(format!("{} · {role_name}", m.name))
                .aria_toggled(if has { gpui::Toggled::True } else { gpui::Toggled::False })
                .w_full()
                .px(px(10.))
                .py(px(7.))
                .rounded(px(8.))
                .when(has, |el| el.bg(t.ca(role_rgb, 0x16)))
                .hover(move |s| s.bg(if has { t.ca(role_rgb, 0x24) } else { t.c(t.s3) }))
                .flex()
                .items_center()
                .justify_between()
                .gap(px(10.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    let Some(cur_m) = this.members.get(&mid_a).cloned() else { return };
                    let Some(cur_r) = this.roles.iter().find(|x| x.id == rid_a).cloned() else { return };
                    if crate::roles::can_assign_role_to(this.my_member(), &cur_m, &cur_r, &this.roles) {
                        let next_ids = compose_role_toggle(&cur_m, &rid_a, &mut this.pending_role_assign, std::time::Instant::now());
                        this.send_server_raw(ClientMessage::role_assign(mid_a.clone(), next_ids));
                    }
                    cx.notify();
                }))
                .child(left)
                .child(switch),
        );
    }
    if app.place_caps().manage_roles {
        card = card.child(menu_sep(t)).child(menu_row(
            RowSpec::new("mm-roles-manage", w.t("Gérer les rôles…", "Manage roles…")).ico("settings"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.open_roles(cx);
            },
            cx,
        ));
    }
    card
}

/// The rooms I may move them to.
pub(super) fn move_to(
    app: &RooftopApp,
    mut card: Card,
    member_id: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let who = app.members.get(member_id);
    let here = who.and_then(|m| m.voice.as_ref()).map(|v| v.channel.as_str());
    let rooms: Vec<&Channel> = app
        .channels
        .iter()
        .filter(|c| c.kind == "voice" && here != Some(c.id.as_str()))
        .filter(|c| who.is_none_or(|m| app.outranks_in(Some(c), m)))
        .collect();
    if rooms.is_empty() {
        return card.child(
            div()
                .px(px(10.))
                .py(px(6.))
                .text_size(crate::theme::fsz(12.))
                .text_color(t.c(t.t3))
                .child(w.t("Aucun autre salon disponible", "No other voice room available")),
        );
    }
    for ch in rooms {
        let (mid, cid) = (member_id.to_string(), ch.id.clone());
        let label = ch.name.clone();
        card = card.child(menu_row(
            RowSpec::new(format!("msub-mv-{cid}"), label).ico("volume-2"),
            t,
            move |this, _, _| {
                this.send_server_raw(ClientMessage::Move { member: mid.clone(), channel: cid.clone() });
                this.close_menu();
            },
            cx,
        ));
    }
    card
}

/// For how long they may not talk in this room.
pub(super) fn pause_for(
    mut card: Card,
    channel: &str,
    member: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    for minutes in crate::roles::PAUSE_MINUTES {
        let (cid, mid) = (channel.to_string(), member.to_string());
        card = card.child(menu_row(
            RowSpec::new(format!("msub-pause-{minutes}"), crate::roles::pause_word(minutes, w)).ico("clock"),
            t,
            move |this, _, _| {
                this.pause_member(&cid, &mid, minutes);
                this.close_menu();
            },
            cx,
        ));
    }
    card
}

/// Banning from a room, their last messages kept or wiped.
pub(super) fn ban_from(
    mut card: Card,
    channel: &str,
    member: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    for (purge, id, ico, label) in [
        (false, "msub-ban", "ban", w.t("Bannir", "Ban")),
        (
            true,
            "msub-ban-purge",
            "trash-2",
            w.t("Bannir et effacer ses messages des 24 dernières heures", "Ban and wipe their last 24 hours"),
        ),
    ] {
        let (cid, mid) = (channel.to_string(), member.to_string());
        card = card.child(menu_row(
            RowSpec::new(id, label).ico(ico).danger(),
            t,
            move |this, _, _| {
                this.ban_from_room(&cid, &mid, purge);
                this.close_menu();
            },
            cx,
        ));
    }
    card
}

#[cfg(test)]
mod tests {
    use super::can_server_ban_member;
    use crate::{
        protocol::{Member, Role},
        roles::{PERM_MODERATE_VOICE, PERM_TIMEOUT_BAN},
    };

    fn member(id: &str, admin: bool, is_mod: bool, role_ids: &[&str]) -> Member {
        let mut v = serde_json::json!({
            "id": id,
            "name": id,
            "admin": admin,
            "mod": is_mod,
            "player": true,
        });
        if !role_ids.is_empty() {
            v["roleIds"] = serde_json::json!(role_ids);
        }
        serde_json::from_value(v).unwrap()
    }

    fn hub_roles() -> Vec<Role> {
        vec![
            Role { id: "owner".into(), name: "Owner".into(), color: "#FF8000".into(), badge: None, icon: None, position: 100, hoist: true, perms: 4095, is_default: Some(false), is_system: Some(true) },
            Role { id: "admin".into(), name: "Admin".into(), color: "#B557FF".into(), badge: None, icon: None, position: 80, hoist: true, perms: 4095, is_default: Some(false), is_system: Some(true) },
            Role { id: "mod".into(), name: "Mod".into(), color: "#2E90FF".into(), badge: None, icon: None, position: 60, hoist: true, perms: 4093, is_default: Some(false), is_system: Some(true) },
            Role { id: "voice_only".into(), name: "Voice".into(), color: "#22C55E".into(), badge: None, icon: None, position: 30, hoist: false, perms: PERM_MODERATE_VOICE, is_default: Some(false), is_system: Some(false) },
            Role { id: "ban_role".into(), name: "Guard".into(), color: "#EF4444".into(), badge: None, icon: None, position: 40, hoist: false, perms: PERM_TIMEOUT_BAN, is_default: Some(false), is_system: Some(false) },
            Role { id: "member".into(), name: "Member".into(), color: "#FFFFFF".into(), badge: None, icon: None, position: 0, hoist: false, perms: 820, is_default: Some(true), is_system: Some(true) },
        ]
    }

    #[test]
    fn hub_mods_and_ban_roles_can_server_ban_members_below_them() {
        let roles = hub_roles();
        let owner = member("ayk", true, false, &["owner"]);
        let mod_a = member("castella", false, true, &["mod"]);
        let mod_b = member("capponuts", false, true, &["mod"]);
        let voice_only = member("dj", false, false, &["voice_only"]);
        let guard = member("guard", false, false, &["ban_role"]);
        let troll = member("troll", false, false, &[]);
        let mut already_banned = member("gone", false, false, &[]);
        already_banned.banned = Some(true);
        let mut bot = member("bot:mod", false, true, &[]);
        bot.bot = Some(true);

        // Hub mod can ban regular members, never owner, peer mod, bot, or already-banned.
        assert!(can_server_ban_member(Some(&mod_a), &troll, &roles, false));
        assert!(!can_server_ban_member(Some(&mod_a), &owner, &roles, false));
        assert!(!can_server_ban_member(Some(&mod_a), &mod_b, &roles, false));
        assert!(!can_server_ban_member(Some(&mod_a), &already_banned, &roles, false));
        assert!(!can_server_ban_member(Some(&mod_a), &bot, &roles, false));

        // Voice-only role lacks TIMEOUT_BAN; custom ban role has TIMEOUT_BAN.
        assert!(!can_server_ban_member(Some(&voice_only), &troll, &roles, false));
        assert!(can_server_ban_member(Some(&guard), &troll, &roles, false));

        // Owner can ban mods and members, never self or bots.
        assert!(can_server_ban_member(Some(&owner), &mod_a, &roles, true));
        assert!(can_server_ban_member(Some(&owner), &troll, &roles, true));
        assert!(!can_server_ban_member(Some(&owner), &owner, &roles, true));
        assert!(!can_server_ban_member(Some(&owner), &bot, &roles, true));
    }

    #[test]
    fn member_roles_summary_formats_highest_role_and_extra_count() {
        let roles = hub_roles();
        let w = crate::i18n::Words::new(crate::i18n::Lang::Fr);
        let plain = member("u", false, false, &[]);
        let owner_only = member("o", true, false, &["owner"]);
        let legacy_mod = member("lm", false, true, &[]);
        let admin_and_mod = member("am", false, true, &["mod", "admin"]);

        assert_eq!(super::member_roles_summary(&plain, &roles, w), None);
        assert_eq!(super::member_roles_summary(&owner_only, &roles, w), None);
        assert_eq!(super::member_roles_summary(&legacy_mod, &roles, w).as_deref(), Some("Mod"));
        assert_eq!(super::member_roles_summary(&admin_and_mod, &roles, w).as_deref(), Some("Admin +1"));
    }

    #[test]
    fn rapid_role_toggles_compose_without_losing_updates() {
        let now = std::time::Instant::now();
        let castella = member("c1", false, true, &["mod"]);
        let mut pending = None;
        let first = super::compose_role_toggle(&castella, "admin", &mut pending, now);
        assert_eq!(first, vec!["mod", "admin"]);
        // Second click before server echoes first toggle keeps Admin while toggling Mod off.
        let second = super::compose_role_toggle(&castella, "mod", &mut pending, now);
        assert_eq!(second, vec!["admin"]);
        assert_eq!(pending.as_ref().map(|p| p.2), Some(2));
        assert_eq!(super::effective_pending_role_ids(&castella, pending.as_ref(), now), vec!["admin"]);
    }
}
