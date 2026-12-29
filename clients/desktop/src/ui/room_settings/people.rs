//! The people of the room and their roles.
use super::*;

pub(super) fn render_people(
    app: &mut RooftopApp,
    ch: &Channel,
    caps: &ChannelCapabilities,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Option<gpui::AnyElement> {
    let w = Words::new(app.store.lang);
    let rows = member_rows(ch, &app.members, app.me.as_deref(), &app.roles);
    // Who leads the room sees whom it banned, and lets them back.
    let bans = if caps.moderate { banned_rows(ch, &app.members) } else { Vec::new() };
    if rows.is_empty() && bans.is_empty() {
        return None;
    }
    let mut out = Vec::new();
    for r in rows {
        let role = room_role_word(ch, &r, w);
        let mut sub = if r.here { format!("{role} · {}", w.t("En vocal", "In voice")) } else { role.to_string() };
        let paused = app.pause_of(ch, &r.id);
        if let Some(until) = paused {
            sub = format!("{sub} · {} {}", w.t("en pause", "paused"), roles::left_words(until.saturating_sub(crate::ui::now_ms()), w));
        }
        let name = if r.is_me { format!("{} ({})", r.name, w.t("Toi", "You")) } else { r.name.clone() };
        let mut acts = div().flex_none().flex().flex_wrap().items_center().gap_1();
        if paused.is_some() && r.can_ban {
            let (cid, mid) = (ch.id.clone(), r.id.clone());
            acts = acts.child(
                soft_btn(format!("rs-unpause-{}", r.id), t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.send_server_raw(ClientMessage::room("unpause", cid.clone(), mid.clone()));
                        cx.notify();
                    }))
                    .child(w.t("Lever la pause", "Lift pause")),
            );
        }
        if r.can_toggle_mod {
            let is_mod = r.role == RoomRole::Mod;
            let (cid, mid) = (ch.id.clone(), r.id.clone());
            acts = acts.child(
                soft_btn(format!("rs-mod-{}", r.id), t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.send_server_raw(ClientMessage::room(if is_mod { "unmod" } else { "mod" }, cid.clone(), mid.clone()));
                        cx.notify();
                    }))
                    .child(if is_mod { w.t("Retirer modo", "Remove mod") } else { w.t("Nommer modo", "Make mod") }),
            );
        }
        if r.can_transfer {
            let armed = app.room_cfg_transfer_armed.as_deref() == Some(r.id.as_str());
            let (cid, mid) = (ch.id.clone(), r.id.clone());
            let id = format!("rs-transfer-{}", r.id);
            acts = acts.child(
                if armed { danger_btn(id, true, t) } else { soft_btn(id, t) }
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.room_cfg_ban_armed = None;
                        if this.room_cfg_transfer_armed.as_deref() == Some(mid.as_str()) {
                            this.room_cfg_transfer_armed = None;
                            this.send_server_raw(ClientMessage::room("transfer", cid.clone(), mid.clone()));
                        } else {
                            this.room_cfg_transfer_armed = Some(mid.clone());
                        }
                        cx.notify();
                    }))
                    .child(if armed { w.t("Confirmer ?", "Confirm?") } else { w.t("Transférer", "Transfer") }),
            );
        }
        if r.can_ban && app.room_cfg_ban_armed.as_deref() == Some(r.id.as_str()) {
            // The first click asks: only out, or their last 24 hours too (`room` ban `purge`).
            for (purge, fr, en) in [(false, "Sûr ?", "Sure?"), (true, "Bannir et effacer 24 h", "Ban and wipe 24 h")] {
                let (cid, mid) = (ch.id.clone(), r.id.clone());
                acts = acts.child(
                    danger_btn(format!("rs-ban-{}-{purge}", r.id), !purge, t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.room_cfg_ban_armed = None;
                            this.ban_from_room(&cid, &mid, purge);
                            cx.notify();
                        }))
                        .child(w.t(fr, en)),
                );
            }
        } else if r.can_ban {
            let mid = r.id.clone();
            acts = acts.child(
                danger_btn(format!("rs-ban-{}", r.id), false, t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.room_cfg_transfer_armed = None;
                        this.room_cfg_ban_armed = Some(mid.clone());
                        cx.notify();
                    }))
                    .child(w.t("Bannir", "Ban")),
            );
        }
        out.push(
            line()
                .child(person(app, r.id.clone(), name, r.avatar.as_deref(), Some(sub), r.here, t))
                .child(acts)
                .into_any_element(),
        );
    }
    for (id, name, avatar) in bans {
        let (cid, mid) = (ch.id.clone(), id.clone());
        out.push(
            line()
                .child(person(app, id.clone(), name, avatar.as_deref(), Some(w.t("Banni", "Banned").to_string()), false, t))
                .child(
                    soft_btn(format!("rs-unban-{id}"), t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.send_server_raw(ClientMessage::room("unban", cid.clone(), mid.clone()));
                            cx.notify();
                        }))
                        .child(w.t("Débannir", "Unban")),
                )
                .into_any_element(),
        );
    }
    Some(part(w.t("Personnes", "People"), Vec::new(), t).child(lines(out, t)).into_any_element())
}
