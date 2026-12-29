//! Who may come in, and what each role does there.
use super::*;

/// The same as the site's: who comes in (the whole server, the roles ticked in « Voir », or whoever has its
/// key), then one line per role of the server, four boxes each.
pub(super) fn render_access(app: &mut RooftopApp, ch: &Channel, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> gpui::AnyElement {
    let w = Words::new(app.store.lang);
    let who = roles::access_who(ch);
    let ch_caps = app.channel_caps(ch);
    let sets_who = ch_caps.change_access_mode;
    let mut col = div().flex_none().flex().flex_col().gap_3();

    let mut seg = seg_row(t);
    for (id, ico, fr, en) in [("all", "users", "Tout le serveur", "The whole server"), ("roles", "shield", "Rôles choisis", "Chosen roles"), ("key", "lock", "Sur clé", "On a key")] {
        let on = who == id;
        let disabled = if id == "key" { !ch_caps.lock_with_key } else { !sets_who };
        let cid = ch.id.clone();
        seg = seg.child(
            seg_btn(format!("rs-access-{id}"), on, t)
                .when(disabled, |el| el.opacity(0.45))
                .when(!disabled, |el| {
                    el.on_click(cx.listener(move |this, _, _, cx| {
                        if !on {
                            if let Some(local_ch) = this.channels.iter_mut().find(|c| c.id == cid) {
                                local_ch.access = Some(id.to_string());
                                local_ch.closed = Some(id == "key");
                            }
                            this.send_server_raw(ClientMessage::role_access(cid.clone(), id));
                        }
                        cx.notify();
                    }))
                })
                .child(icon(ico, 12., if on { t.c(t.t1) } else { t.c(t.t3) }))
                .child(w.t(fr, en)),
        );
    }
    let who_hint = match who {
        "roles" => w.t(
            "Privé : seuls les rôles cochés dans Voir (et le staff) voient ce salon.",
            "Private: only roles checked under See (and staff) can see this channel.",
        ),
        "key" => w.t(
            "Privé : accessible uniquement avec le lien clé ou un rôle coché dans Voir.",
            "Private: only reachable with the key link or a role checked under See.",
        ),
        _ => w.t(
            "Ouvert à tout le serveur, sauf les rôles décochés dans Voir.",
            "Open to the whole server, except roles unchecked under See.",
        ),
    };
    col = col.child(
        div()
            .flex()
            .flex_col()
            .gap_2()
            .child(heading(w.t("Qui entre ici", "Who comes in"), t))
            .child(seg)
            .child(div().text_xs().text_color(t.c(t.t3)).child(who_hint)),
    );

    // On a key: who has it (one click takes it back), and a new link when the old one went too far.
    if who == "key" && sets_who {
        let mut chips = div().flex_1().min_w_0().flex().flex_wrap().gap(px(5.));
        let mut any = false;
        let mut gifts = div().flex().flex_wrap().gap_2();
        let mut can_give = false;
        let trusted = app.is_trusted_rooftop_server();
        let friends: std::collections::HashSet<_> = app.friends.iter().map(|f| f.name.to_lowercase()).collect();
        for (mid, m) in &app.members {
            if ch.owner.as_deref() == Some(mid.as_str()) { continue; }
            let held = ch.keys.as_ref().is_some_and(|ids| ids.contains(mid));
            let label = if held {
                any = true;
                format!("{} ×", m.name)
            } else {
                let Some(handle) = crate::ui::modals::verified_member_handle(m, trusted) else { continue };
                if !friends.contains(&handle.to_lowercase()) || m.banned == Some(true) || m.left == Some(true)
                    || ch.bans.as_ref().is_some_and(|ids| ids.contains(mid)) || app.me.as_ref() == Some(mid) {
                    continue;
                }
                can_give = true;
                format!("+ @{handle}")
            };
            let (cid, target) = (ch.id.clone(), mid.clone());
            let chip = div()
                    .id(SharedString::from(format!("rs-key-{mid}")))
                    .role(gpui::Role::Button).aria_label(label.clone())
                    .px(px(9.))
                    .py(px(3.))
                    .rounded_full()
                    .bg(t.c(t.s3))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.send_server_raw(ClientMessage::Roomcfg {
                            channel: cid.clone(),
                            closed: None,
                            grant: (!held).then(|| target.clone()),
                            revoke: held.then(|| target.clone()),
                            rotate_key: None,
                            readonly: None,
                            no_invite: None,
                            mute_on_join: None,
                            mic_locked: None,
                            mod_kick_only: None,
                            bitrate: None,
                            pin: None,
                            unpin: None,
                            image: None,
                            bg: None,
                            banner: None,
                        });
                        cx.notify();
                    }))
                    .child(label);
            if held { chips = chips.child(chip); } else { gifts = gifts.child(chip); }
        }
        if can_give {
            col = col.child(heading(w.t("Offrir une clé", "Give a key"), t)).child(gifts);
        }
        if !any {
            chips = chips.child(div().text_xs().text_color(t.c(t.t3)).child(w.t("Personne n'a encore la clé.", "Nobody has the key yet.")));
        }
        let cid_rot = ch.id.clone();
        col = col.child(
            div().flex().items_center().gap_3().child(chips).child(
                soft_btn("rs-rotate-key", t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.send_server_raw(ClientMessage::Roomcfg {
                            channel: cid_rot.clone(),
                            closed: None,
                            grant: None,
                            revoke: None,
                            rotate_key: Some(true),
                            readonly: None,
                            no_invite: None,
                            mute_on_join: None,
                            mic_locked: None,
                            mod_kick_only: None,
                            bitrate: None,
                            pin: None,
                            unpin: None,
                            image: None,
                            bg: None,
                            banner: None,
                        });
                        cx.notify();
                    }))
                    .child(w.t("Nouveau lien", "New link")),
            ),
        );
    }

    // « Qui peut », and the way to the server's roles, where one is made.
    let manage_roles = app.place_caps().manage_roles;
    col = col.child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .pt(px(4.))
            .child(heading(w.t("Qui peut", "Who may"), t))
            .when(manage_roles, |el| {
                el.child(
                    div()
                        .id("rs-access-roles")
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.accent))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| this.open_roles(cx)))
                        .child(w.t("Gérer les rôles", "Manage roles")),
                )
            }),
    );

    let voice = ch.kind == "voice";
    let cols: Vec<(u32, &'static str)> = [
        (roles::PERM_VIEW_CHANNEL, w.t("Voir", "See")),
        (roles::PERM_SEND_MESSAGES, w.t("Écrire", "Write")),
        (roles::PERM_CONNECT_SPEAK, w.t("Parler", "Speak")),
        (roles::PERM_STREAM_VIDEO, w.t("Partager l'écran", "Share screen")),
    ]
    .into_iter()
    .filter(|(bit, _)| voice || *bit == roles::PERM_VIEW_CHANNEL || *bit == roles::PERM_SEND_MESSAGES)
    .collect();
    const CELL_W: f32 = 64.;
    let mut head_row = div().flex().items_end().pb(px(6.)).border_b_1().border_color(t.hairline()).child(div().flex_1());
    for (_, label) in &cols {
        head_row = head_row.child(div().w(px(CELL_W)).flex_none().flex().justify_center().text_size(crate::theme::fsz(10.5)).text_color(t.c(t.t3)).child(*label));
    }
    let mut grid = div().flex().flex_col().child(head_row);
    let me = app.my_member();
    let mut sorted = app.roles.iter().filter(|r| r.id != "owner").cloned().collect::<Vec<_>>();
    sorted.sort_by_key(|r| std::cmp::Reverse(r.position));
    let lines: Vec<(String, String, u32, Option<String>)> = sorted
        .iter()
        .map(|r| (r.id.clone(), roles::role_display_name(r, w).to_string(), roles::parse_hex_rgb(&r.color).unwrap_or(0xFFFFFF), r.badge.clone().filter(|b| !b.is_empty())))
        .collect();
    for (rid, name, color, badge) in lines {
        let mut name_cell = div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .gap_2()
            .child(div().flex_none().w(px(7.)).h(px(7.)).rounded_full().bg(rgb(color)))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_sm()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(name),
            );
        if let Some(b) = badge {
            name_cell = name_cell.child(
                div()
                    .flex_none()
                    .px(px(5.))
                    .rounded(px(4.))
                    .bg(rgba((color << 8) | 0x28))
                    .text_size(crate::theme::fsz(9.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(color))
                    .child(b),
            );
        }
        let mut row = div().flex().items_center().h(px(40.)).child(name_cell);
        for (bit, _) in &cols {
            let bit = *bit;
            let on = roles::access_cell(ch, &app.roles, &rid, bit);
            let disabled = !roles::may_change_access(me, ch, &app.roles, roles::AccessChange::Bits(roles::AccessTarget::Role(&rid), bit));
            let (cid, target) = (ch.id.clone(), rid.clone());
            row = row.child(
                div().w(px(CELL_W)).flex_none().flex().justify_center().child(
                    div()
                        .id(SharedString::from(format!("rs-cell-{rid}-{bit}")))
                        .w(px(26.))
                        .h(px(26.))
                        .rounded(px(7.))
                        .border_1()
                        .border_color(if on { t.ca(t.green, 0x66) } else { t.ca(t.red, 0x66) })
                        .bg(if on { t.ca(t.green, 0x22) } else { t.ca(t.red, 0x22) })
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(disabled, |el| el.opacity(0.45))
                        .when(!disabled, |el| {
                            el.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| {
                                let next_on = !on;
                                apply_optimistic_role_cell(&mut this.channels, &this.roles, &cid, &target, bit, next_on);
                                this.send_server_raw(ClientMessage::role_cell(cid.clone(), target.clone(), bit, next_on));
                                cx.notify();
                            }))
                        })
                        .child(icon(if on { "check" } else { "x" }, 13., if on { t.c(t.green) } else { t.c(t.red_hi) })),
                ),
            );
        }
        grid = grid.child(row);
    }
    col.child(grid).into_any_element()
}

/// Optimistically update the local channel's overrides to match `server/place/messages/roles.ts`
/// so toggling a role permission box reflects instantly (`0 ms` perceived latency) before the
/// authoritative server `channels` broadcast reconciles it.
fn apply_optimistic_role_cell(
    channels: &mut [Channel],
    roles_list: &[crate::protocol::Role],
    channel_id: &str,
    target: &str,
    bit: u32,
    next_on: bool,
) {
    let Some(ch) = channels.iter_mut().find(|c| c.id == channel_id) else {
        return;
    };
    let set_bit = |overrides: &mut Vec<crate::protocol::ChannelOverride>,
                   role_id: &str,
                   state: Option<bool>,
                   which: u32| {
        if let Some(pos) = overrides
            .iter()
            .position(|o| o.target_kind == "role" && o.target_id == role_id)
        {
            let ov = &mut overrides[pos];
            ov.allow = (ov.allow & !which) | if state == Some(true) { which } else { 0 };
            ov.deny = (ov.deny & !which) | if state == Some(false) { which } else { 0 };
            if ov.allow == 0 && ov.deny == 0 {
                overrides.remove(pos);
            }
        } else if let Some(val) = state {
            overrides.push(crate::protocol::ChannelOverride {
                target_kind: "role".to_string(),
                target_id: role_id.to_string(),
                allow: if val { which } else { 0 },
                deny: if !val { which } else { 0 },
            });
        }
    };
    let mut ovs = ch.overrides.clone().unwrap_or_default();
    if bit == roles::PERM_SEND_MESSAGES && ch.readonly == Some(true) {
        ch.readonly = Some(false);
        for line in ["member", roles::GUEST_TARGET] {
            let has_explicit = ovs
                .iter()
                .find(|o| o.target_kind == "role" && o.target_id == line)
                .is_some_and(|o| ((o.allow | o.deny) & roles::PERM_SEND_MESSAGES) != 0);
            if !has_explicit {
                set_bit(&mut ovs, line, Some(false), roles::PERM_SEND_MESSAGES);
            }
        }
    }
    set_bit(&mut ovs, target, None, bit);
    ch.overrides = (!ovs.is_empty()).then_some(ovs.clone());
    let as_it_comes = roles::access_cell(ch, roles_list, target, bit);
    if as_it_comes != next_on {
        set_bit(&mut ovs, target, Some(next_on), bit);
        ch.overrides = (!ovs.is_empty()).then_some(ovs);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optimistic_role_cell_toggles_view_in_roles_mode_instantly() {
        let ch: Channel = serde_json::from_value(serde_json::json!({
            "id": "c1",
            "name": "secret",
            "kind": "text",
            "position": 0,
            "access": "roles"
        }))
        .expect("channel json");
        let mut channels = vec![ch];
        let roles_list = vec![crate::protocol::Role {
            id: "member".into(),
            name: "Membre".into(),
            color: "#FFFFFF".into(),
            badge: None,
            icon: None,
            position: 10,
            hoist: false,
            perms: roles::PERM_VIEW_CHANNEL | roles::PERM_SEND_MESSAGES,
            is_default: Some(true),
            is_system: None,
        }];
        assert!(!roles::access_cell(&channels[0], &roles_list, "member", roles::PERM_VIEW_CHANNEL));
        apply_optimistic_role_cell(&mut channels, &roles_list, "c1", "member", roles::PERM_VIEW_CHANNEL, true);
        assert!(roles::access_cell(&channels[0], &roles_list, "member", roles::PERM_VIEW_CHANNEL));
        apply_optimistic_role_cell(&mut channels, &roles_list, "c1", "member", roles::PERM_VIEW_CHANNEL, false);
        assert!(!roles::access_cell(&channels[0], &roles_list, "member", roles::PERM_VIEW_CHANNEL));
    }
}
