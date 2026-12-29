//! The members of a server, by role, in their panel.
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

use super::*;

pub(crate) enum MemberPanelRow {
    Header {
        label: String,
        color: Option<Rgba>,
        first: bool,
    },
    Member {
        member: crate::protocol::Member,
        dimmed: bool,
    },
}

/// Cached member sidebar rows keyed by a deterministic zero-allocation fingerprint over all
/// inputs (members, roles, room bans, friends presence, self status, theme, language).
pub struct MembersPanelCache {
    pub(crate) fingerprint: u64,
    pub(crate) rows: std::rc::Rc<Vec<MemberPanelRow>>,
}

#[inline]
fn mix64(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

#[allow(clippy::too_many_arguments)]
fn members_panel_fingerprint_inputs(
    channel_id: &str,
    room_bans: &[String],
    t: ThemeTokens,
    lang: crate::i18n::Lang,
    trusted: bool,
    home_synced: bool,
    me: Option<&str>,
    status_str: &str,
    server_voice_here: Option<&str>,
    server_member_count: Option<u32>,
    is_connected: bool,
    members: &std::collections::HashMap<String, crate::protocol::Member>,
    roles: &[crate::protocol::Role],
    friends: &[crate::home::FriendPerson],
) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    channel_id.hash(&mut h);
    room_bans.hash(&mut h);
    t.is_light.hash(&mut h);
    t.s0.hash(&mut h);
    crate::i18n::active_code(lang).hash(&mut h);
    trusted.hash(&mut h);
    home_synced.hash(&mut h);
    me.hash(&mut h);
    status_str.hash(&mut h);
    server_voice_here.hash(&mut h);
    server_member_count.hash(&mut h);
    is_connected.hash(&mut h);

    roles.len().hash(&mut h);
    for r in roles {
        r.id.hash(&mut h);
        r.name.hash(&mut h);
        r.color.hash(&mut h);
        r.position.hash(&mut h);
        r.hoist.hash(&mut h);
        r.is_default.hash(&mut h);
    }

    if trusted {
        friends.len().hash(&mut h);
        for f in friends {
            f.id.hash(&mut h);
            f.name.hash(&mut h);
            f.official.hash(&mut h);
            f.online.hash(&mut h);
            f.status.hash(&mut h);
            f.room.hash(&mut h);
        }
    }

    // Order-independent hash over `members` so HashMap iteration order never causes churn.
    let mut mem_sum: u64 = 0;
    let mut mem_xor: u64 = 0;
    for m in members.values() {
        let mut mh = std::collections::hash_map::DefaultHasher::new();
        m.id.hash(&mut mh);
        m.name.hash(&mut mh);
        m.online.hash(&mut mh);
        m.status.hash(&mut mh);
        m.voice.as_ref().map(|v| v.channel.as_str()).hash(&mut mh);
        m.admin.hash(&mut mh);
        m.mod_role.hash(&mut mh);
        m.is_mod.hash(&mut mh);
        m.platform_owner.hash(&mut mh);
        m.role_ids.hash(&mut mh);
        m.color.hash(&mut mh);
        m.banned.hash(&mut mh);
        m.left.hash(&mut mh);
        m.bot.hash(&mut mh);
        m.mood.hash(&mut mh);
        m.avatar.hash(&mut mh);
        m.account_handle.hash(&mut mh);
        m.player.hash(&mut mh);
        m.early26.hash(&mut mh);
        m.o4b.hash(&mut mh);
        m.werewolf.hash(&mut mh);
        m.rooftop_team.hash(&mut mh);
        let v = mix64(mh.finish());
        mem_sum = mem_sum.wrapping_add(v);
        mem_xor ^= v.rotate_left(17);
    }
    members.len().hash(&mut h);
    mem_sum.hash(&mut h);
    mem_xor.hash(&mut h);
    h.finish()
}

fn members_panel_fingerprint(
    app: &RooftopApp,
    channel_id: &str,
    room_bans: &[String],
    t: ThemeTokens,
) -> u64 {
    members_panel_fingerprint_inputs(
        channel_id,
        room_bans,
        t,
        app.store.lang,
        app.is_trusted_rooftop_server(),
        app.home_synced && app.home_live,
        app.me.as_deref(),
        app.store.status.as_str(),
        app.server_voice_here(),
        app.server_info.as_ref().and_then(|i| i.members),
        app.conn_status == crate::net::ConnStatus::Online,
        &app.members,
        &app.roles,
        &app.friends,
    )
}

/// Returns cached `MemberPanelRow` list, rebuilding only when members, roles, bans, presence,
/// theme, or language actually changed.
pub(crate) fn cached_member_panel_rows(
    app: &mut RooftopApp,
    channel_id: &str,
    room_bans: &[String],
    t: ThemeTokens,
    w: Words,
) -> std::rc::Rc<Vec<MemberPanelRow>> {
    let fp = members_panel_fingerprint(app, channel_id, room_bans, t);
    if let Some(cache) = &app.members_panel_cache
        && cache.fingerprint == fp
    {
        return std::rc::Rc::clone(&cache.rows);
    }

    // Build an O(F) handle -> friend index once per rebuild instead of O(M * F) linear scans.
    let trusted = app.is_trusted_rooftop_server();
    let home_synced = app.home_synced && app.home_live;
    let friend_by_folded: HashMap<String, &crate::home::FriendPerson> = if trusted {
        let mut map = HashMap::with_capacity(app.friends.len());
        for f in &app.friends {
            if !f.official {
                map.entry(f.name.trim().to_lowercase()).or_insert(f);
            }
        }
        map
    } else {
        HashMap::new()
    };
    let me_id = app.me.as_deref();
    let self_status = app.store.status;
    let self_in_voice_here = app.server_voice_here().is_some();

    let server_member_count = app.server_info.as_ref().and_then(|i| i.members);
    let is_connected = app.conn_status == crate::net::ConnStatus::Online;

    let rows = std::rc::Rc::new(build_member_panel_rows_with_online(
        &app.members,
        &app.roles,
        room_bans,
        t,
        w,
        server_member_count,
        is_connected,
        |m| {
            if me_id == Some(m.id.as_str()) {
                return crate::ui::presence::ResolvedPresence::for_self(
                    self_status,
                    m.voice.is_some() || self_in_voice_here,
                )
                .online;
            }
            if m.bot == Some(true) {
                return crate::ui::presence::ResolvedPresence::bot(m.online, m.voice.is_some())
                    .online;
            }
            let friend = crate::ui::modals::verified_member_handle(m, trusted)
                .and_then(|handle| friend_by_folded.get(&handle.trim().to_lowercase()).copied());
            crate::ui::presence::resolve_person_presence(Some(m), friend, home_synced).online
        },
    ));
    app.members_panel_cache = Some(MembersPanelCache {
        fingerprint: fp,
        rows: std::rc::Rc::clone(&rows),
    });
    rows
}

#[cfg(test)]
pub(crate) fn build_member_panel_rows(
    members: &std::collections::HashMap<String, crate::protocol::Member>,
    roles: &[crate::protocol::Role],
    room_bans: &[String],
    t: ThemeTokens,
    w: Words,
) -> Vec<MemberPanelRow> {
    build_member_panel_rows_with_online(members, roles, room_bans, t, w, None, true, |m| {
        m.online || m.voice.is_some()
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_member_panel_rows_with_online(
    members: &std::collections::HashMap<String, crate::protocol::Member>,
    roles: &[crate::protocol::Role],
    room_bans: &[String],
    t: ThemeTokens,
    w: Words,
    server_member_count: Option<u32>,
    is_connected: bool,
    is_online: impl Fn(&crate::protocol::Member) -> bool,
) -> Vec<MemberPanelRow> {
    struct Entry<'a> {
        member: &'a crate::protocol::Member,
        role_pos: i64,
        role_id: String,
        name_lower: String,
    }
    let ban_set: HashSet<&str> = room_bans.iter().map(String::as_str).collect();
    let mut online_list: Vec<Entry<'_>> = Vec::new();
    let mut offline_list: Vec<Entry<'_>> = Vec::new();
    for m in members.values() {
        if m.banned == Some(true)
            || m.left == Some(true)
            || (!ban_set.is_empty() && ban_set.contains(m.id.as_str()))
        {
            continue;
        }
        let disp = crate::roles::member_display_role(Some(m), roles);
        let entry = Entry {
            member: m,
            role_pos: disp.position,
            role_id: disp.id,
            name_lower: m.name.to_lowercase(),
        };
        if is_online(m) {
            online_list.push(entry);
        } else {
            offline_list.push(entry);
        }
    }
    let is_light = t.is_light;
    let role_color = |rgb: u32, hex: &str| -> Rgba {
        if is_light {
            t.c(crate::profiles::adapt_text_color(Some(hex), true, Some(t.s0)))
        } else {
            t.c(rgb)
        }
    };
    online_list.sort_by(|a, b| {
        b.role_pos
            .cmp(&a.role_pos)
            .then_with(|| a.name_lower.cmp(&b.name_lower))
    });
    offline_list.sort_by(|a, b| {
        b.role_pos
            .cmp(&a.role_pos)
            .then_with(|| a.name_lower.cmp(&b.name_lower))
    });

    let mut groups: Vec<(String, Option<Rgba>, Vec<&crate::protocol::Member>, bool)> = Vec::new();
    let mut hoisted: Vec<&crate::protocol::Role> = roles
        .iter()
        .filter(|r| r.hoist && r.is_default != Some(true))
        .collect();
    hoisted.sort_by_key(|r| std::cmp::Reverse(r.position));
    let mut placed: HashSet<&str> = HashSet::new();
    for r in &hoisted {
        let items: Vec<&crate::protocol::Member> = online_list
            .iter()
            .filter(|e| {
                e.member.bot != Some(true)
                    && !placed.contains(e.member.id.as_str())
                    && e.role_id == r.id
            })
            .map(|e| e.member)
            .collect();
        if items.is_empty() {
            continue;
        }
        for m in &items {
            placed.insert(m.id.as_str());
        }
        let rgb = crate::roles::parse_hex_rgb(&r.color).unwrap_or(crate::roles::WOW_UNCOMMON);
        let label = crate::roles::role_display_name(r, w).to_uppercase();
        groups.push((label, Some(role_color(rgb, &r.color)), items, false));
    }
    let rest_online: Vec<&crate::protocol::Member> = online_list
        .iter()
        .filter(|e| e.member.bot != Some(true) && !placed.contains(e.member.id.as_str()))
        .map(|e| e.member)
        .collect();
    if !rest_online.is_empty() {
        groups.push((w.t("EN LIGNE", "ONLINE").to_string(), None, rest_online, false));
    }
    let online_bots: Vec<&crate::protocol::Member> = online_list
        .iter()
        .filter(|e| e.member.bot == Some(true) && !placed.contains(e.member.id.as_str()))
        .map(|e| e.member)
        .collect();
    if !online_bots.is_empty() {
        let bot_col = rgb(if is_light { 0x0E7490 } else { 0x67E8F9 });
        groups.push(("BOTS".to_string(), Some(bot_col), online_bots, false));
    }
    if !offline_list.is_empty() {
        let off: Vec<&crate::protocol::Member> = offline_list.iter().map(|e| e.member).collect();
        groups.push((w.t("HORS LIGNE", "OFFLINE").to_string(), None, off, true));
    }

    let loaded_active = online_list.len() + offline_list.len();
    let partial_offline_total = if !is_connected && room_bans.is_empty() {
        server_member_count
            .map(|n| n as usize)
            .filter(|&total| total > loaded_active)
            .map(|total| total.saturating_sub(online_list.len()))
    } else {
        None
    };

    let total_rows = groups.iter().map(|g| 1 + g.2.len()).sum();
    let mut rows = Vec::with_capacity(total_rows);
    for (gidx, (heading, head_col, items, dimmed)) in groups.into_iter().enumerate() {
        if items.is_empty() {
            continue;
        }
        let label = if dimmed && let Some(total_off) = partial_offline_total.filter(|&tot| tot > items.len()) {
            format!("{heading} · {} / {total_off}", items.len())
        } else {
            format!("{heading} · {}", items.len())
        };
        rows.push(MemberPanelRow::Header {
            label,
            color: head_col,
            first: gidx == 0,
        });
        for member in items {
            rows.push(MemberPanelRow::Member {
                member: member.clone(),
                dimmed,
            });
        }
    }
    rows
}

/// Collapsible 236px right-hand members sidebar (Online / Offline) for Option A spaces.
/// Virtualized with `uniform_list` so servers with 500+ members only render and fetch avatars for
/// rows inside the visible viewport.
pub fn render_members_panel(
    app: &mut RooftopApp,
    channel_id: &str,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let room_bans: Vec<String> = app
        .channels
        .iter()
        .find(|c| c.id == channel_id)
        .and_then(|c| c.bans.clone())
        .unwrap_or_default();
    let rows = cached_member_panel_rows(app, channel_id, &room_bans, t, w);
    let row_count = rows.len();
    let chan_id = channel_id.to_string();
    let is_light = t.is_light;
    let trusted_rooftop_server = app.is_trusted_rooftop_server();

    let list = gpui::uniform_list(
        "space-members-list",
        row_count,
        cx.processor(move |this, range: std::ops::Range<usize>, _window, cx| {
            let role_color = |rgb: u32, hex: &str| -> Rgba {
                if is_light {
                    t.c(crate::profiles::adapt_text_color(Some(hex), true, Some(t.s0)))
                } else {
                    t.c(rgb)
                }
            };
            let mut out = Vec::with_capacity(range.len());
            for ix in range {
                let Some(row) = rows.get(ix) else {
                    continue;
                };
                match row {
                    MemberPanelRow::Header {
                        label,
                        color,
                        first,
                    } => {
                        out.push(
                            div()
                                .id(SharedString::from(format!("mem-hdr-{ix}")))
                                .w_full()
                                .h(px(44.))
                                .px(px(8.))
                                .pb(if *first { px(8.) } else { px(6.) })
                                .flex()
                                .items_end()
                                .text_size(crate::theme::fsz(11.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(color.unwrap_or_else(|| t.c(t.t3)))
                                .child(label.clone())
                                .into_any_element(),
                        );
                    }
                    MemberPanelRow::Member { member, dimmed } => {
                        let m = member;
                        let dimmed = *dimmed;
                        let av = this.resolve_avatar(m.avatar.as_deref(), false, &m.name);
                        let disp = crate::roles::member_display_role(Some(m), &this.roles);
                        let name_col = if dimmed {
                            t.c(t.t2)
                        } else if disp.is_custom_or_staff || disp.id == "guest" {
                            role_color(disp.color_rgb, &disp.color_hex)
                        } else {
                            t.c(t.t1)
                        };
                        let voice_room_name = m.voice.as_ref().and_then(|v| {
                            this.channels
                                .iter()
                                .find(|c| c.id == v.channel)
                                .map(|c| c.name.clone())
                        });
                        let is_bot = m.bot == Some(true);
                        let (sub_text, sub_voice, sub_bot) = if let Some(rn) = voice_room_name {
                            (Some(format!("{} · {rn}", w.t("En vocal", "In voice"))), true, false)
                        } else if let Some(mood) = m.mood.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                            (Some(mood.to_string()), false, false)
                        } else if dimmed {
                            (Some(w.t("Hors ligne", "Offline").to_string()), false, false)
                        } else if is_bot {
                            (Some(w.t("Bot actif", "Bot active").to_string()), false, true)
                        } else {
                            (None, false, false)
                        };
                        let mid_l = m.id.clone();
                        let mid_r = m.id.clone();
                        let cid_r = chan_id.clone();
                        let has_early26 = !dimmed && m.early26 == Some(true);
                        let has_o4b = !dimmed && m.o4b == Some(true);
                        let has_werewolf = !dimmed && m.werewolf == Some(true);
                        let has_flip_badge = has_early26 || has_o4b || has_werewolf;
                        let is_badge_hovered = has_flip_badge
                            && this.hovered_member_badge.as_deref() == Some(m.id.as_str());
                        let mid_h = m.id.clone();
                        let early26_id = has_early26.then(|| {
                            SharedString::from(format!(
                                "early26-{}-{}",
                                if is_badge_hovered { "hover" } else { "idle" },
                                m.id
                            ))
                        });
                        let early26_img = if has_early26 {
                            if is_badge_hovered {
                                early26_hover_image().or_else(early26_front_image)
                            } else {
                                early26_front_image()
                            }
                        } else {
                            None
                        };
                        let o4b_id = has_o4b.then(|| {
                            SharedString::from(format!(
                                "o4b-{}-{}",
                                if is_badge_hovered { "hover" } else { "idle" },
                                m.id
                            ))
                        });
                        let o4b_img = if has_o4b {
                            if is_badge_hovered {
                                o4b_badge_hover_image().or_else(o4b_badge_front_image)
                            } else {
                                o4b_badge_front_image()
                            }
                        } else {
                            None
                        };
                        let wolf_id = has_werewolf.then(|| {
                            SharedString::from(format!(
                                "werewolf-{}-{}",
                                if is_badge_hovered { "hover" } else { "idle" },
                                m.id
                            ))
                        });
                        let wolf_img = if has_werewolf {
                            if is_badge_hovered {
                                werewolf_badge_hover_image().or_else(werewolf_badge_front_image)
                            } else {
                                werewolf_badge_front_image()
                            }
                        } else {
                            None
                        };
                        let st = if dimmed {
                            AvatarStatus::Offline
                        } else {
                            this.presence_for_member(&m).status
                        };
                        out.push(
                            div()
                                .id(SharedString::from(format!("mem-row-{}", m.id)))
                                .role(gpui::Role::Button)
                                .aria_label(m.name.clone())
                                .w_full()
                                .h(px(44.))
                                .px(px(8.))
                                .rounded(px(8.))
                                .when(dimmed, |el| el.opacity(0.48))
                                .hover(|s| s.bg(t.c(t.s2)).opacity(1.0))
                                .flex()
                                .items_center()
                                .gap(px(10.))
                                .cursor_pointer()
                                .when(has_flip_badge, |el| {
                                    el.on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                                        if *hovered {
                                            if this.hovered_member_badge.as_deref() != Some(mid_h.as_str()) {
                                                this.hovered_member_badge = Some(mid_h.clone());
                                                cx.notify();
                                            }
                                        } else if this.hovered_member_badge.as_deref() == Some(mid_h.as_str()) {
                                            this.hovered_member_badge = None;
                                            cx.notify();
                                        }
                                    }))
                                })
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(move |this, _ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.open_user_profile(Some(mid_l.clone()), None, cx);
                                    }),
                                )
                                .on_mouse_down(
                                    MouseButton::Right,
                                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                        cx.stop_propagation();
                                        this.open_menu_at(
                                            format!("member-{mid_r}"),
                                            MenuKind::Member {
                                                member_id: mid_r.clone(),
                                                channel_id: cid_r.clone(),
                                            },
                                            ev.position,
                                            false,
                                        );
                                        cx.notify();
                                    }),
                                )
                                .child(render_avatar(av, 32., st, false, false, t.c(t.s0), t))
                                .child(
                                    div()
                                        .min_w_0()
                                        .flex_1()
                                        .flex()
                                        .flex_col()
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .gap(px(5.))
                                                .child(
                                                    div()
                                                        .min_w_0()
                                                        .truncate()
                                                        .text_size(crate::theme::fsz(14.5))
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(name_col)
                                                        .child(m.name.clone()),
                                                )
                                                .when(is_bot, |el| {
                                                    el.child(
                                                        render_bot_badge(t)
                                                            .id(SharedString::from(format!("mp-bot-badge-{}", m.id)))
                                                            .role(gpui::Role::Label)
                                                            .aria_label(w.t(
                                                                "Compte bot automatisé",
                                                                "Automated bot account",
                                                            )),
                                                    )
                                                })
                                                .when(m.rooftop_team == Some(true) && trusted_rooftop_server, |el| {
                                                    el.child(
                                                        render_team_badge(w, t)
                                                            .id(SharedString::from(format!("mp-team-badge-{}", m.id)))
                                                            .role(gpui::Role::Label)
                                                            .aria_label(w.t(
                                                                "Membre vérifié de l'équipe Rooftop",
                                                                "Verified Rooftop team member",
                                                            ))
                                                            .tooltip(tooltip_pill(
                                                                w.t(
                                                                    "Membre vérifié de l'équipe Rooftop",
                                                                    "Verified Rooftop team member",
                                                                ),
                                                                t,
                                                            )),
                                                    )
                                                })
                                                .when(!dimmed && disp.icon == "crown", |el| {
                                                    el.child(icon(
                                                        "star",
                                                        11.,
                                                        role_color(disp.color_rgb, &disp.color_hex),
                                                    ))
                                                })
                                                .when(!dimmed && disp.icon == "shield", |el| {
                                                    el.child(icon(
                                                        "shield",
                                                        11.,
                                                        role_color(disp.color_rgb, &disp.color_hex),
                                                    ))
                                                })
                                                .when(!dimmed && disp.icon.is_empty() && !disp.badge.is_empty(), |el| {
                                                    let label = if disp.id == "guest" {
                                                        w.t("INVITÉ", "GUEST").to_string()
                                                    } else {
                                                        disp.badge.clone()
                                                    };
                                                    el.child(
                                                        div()
                                                            .px(px(4.))
                                                            .py(px(1.))
                                                            .rounded(px(4.))
                                                            .bg(t.ca(disp.color_rgb, 0x29))
                                                            .border_1()
                                                            .border_color(t.ca(disp.color_rgb, 0x55))
                                                            .text_size(crate::theme::fsz(9.0))
                                                            .font_weight(FontWeight::BOLD)
                                                            .text_color(role_color(
                                                                disp.color_rgb,
                                                                &disp.color_hex,
                                                            ))
                                                            .child(label),
                                                    )
                                                })
                                                .when_some(early26_img.zip(early26_id), |el, (im, badge_id)| {
                                                    el.child(
                                                        div()
                                                            .id(badge_id)
                                                            .w(px(18.))
                                                            .h(px(18.))
                                                            .flex_shrink_0()
                                                            .tooltip(tooltip_pill(
                                                                w.t(
                                                                    "Badge Early Adopter '26 : offert après 10 min en vocal à deux avant 2027 (Inventaire & Loots)",
                                                                    "Early Adopter '26 badge: earned after 10+ min in voice together before 2027 (Loot & Inventory)",
                                                                ),
                                                                t,
                                                            ))
                                                            .child(img(im).size_full()),
                                                    )
                                                })
                                                .when_some(o4b_img.zip(o4b_id), |el, (im, badge_id)| {
                                                    el.child(
                                                        div()
                                                            .id(badge_id)
                                                            .w(px(18.))
                                                            .h(px(18.))
                                                            .flex_shrink_0()
                                                            .tooltip(tooltip_pill(
                                                                w.t(
                                                                    "Badge collector Out 4 Blood (O4B)",
                                                                    "Out 4 Blood (O4B) collector badge",
                                                                ),
                                                                t,
                                                            ))
                                                            .child(img(im).size_full()),
                                                    )
                                                })
                                                .when_some(wolf_img.zip(wolf_id), |el, (im, badge_id)| {
                                                    el.child(
                                                        div()
                                                            .id(badge_id)
                                                            .w(px(18.))
                                                            .h(px(18.))
                                                            .flex_shrink_0()
                                                            .tooltip(tooltip_pill(
                                                                w.t(
                                                                    "Badge collector Werewolf",
                                                                    "Werewolf collector badge",
                                                                ),
                                                                t,
                                                            ))
                                                            .child(img(im).size_full()),
                                                    )
                                                }),
                                        )
                                        .when_some(sub_text, |col, stxt| {
                                            col.child(
                                                div()
                                                    .truncate()
                                                    .text_size(crate::theme::fsz(11.5))
                                                    .text_color(if sub_voice {
                                                        t.c(t.green)
                                                    } else if sub_bot {
                                                        rgb(if is_light { 0x0E7490 } else { 0x67E8F9 })
                                                    } else {
                                                        t.c(t.t3)
                                                    })
                                                    .child(stxt),
                                            )
                                        }),
                                )
                                .into_any_element(),
                        );
                    }
                }
            }
            out
        }),
    )
    .track_scroll(&app.members_scroll)
    .size_full();

    let rtl = crate::i18n::is_rtl(app.store.lang);
    let members_handle = app.members_scroll.0.borrow().base_handle.clone();

    div()
        .id("space-members-panel")
        .relative()
        .w(px(236.))
        .h_full()
        .flex_shrink_0()
        .bg(t.shell_panel_bg(t.s0))
        .when(!rtl, |el| el.border_l_1())
        .when(rtl, |el| el.border_r_1())
        .border_color(t.hairline())
        .px(px(10.))
        .py(px(8.))
        .flex()
        .flex_col()
        .on_hover(cx.listener(|this, hovered, _, cx| {
            this.set_scrollbar_container_hover("members", *hovered, cx);
        }))
        .child(list)
        .child(crate::ui::scrollbar::overlay_scrollbar(
            "members",
            members_handle,
            t,
            app,
            cx.entity().downgrade(),
        ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::Member;
    use crate::theme::PaletteId;

    fn sample_member(id: &str, name: &str, online: bool, bot: bool) -> Member {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "name": name,
            "admin": false,
            "online": online,
            "bot": bot,
        }))
        .expect("sample member")
    }

    #[test]
    fn bot_members_get_dedicated_status_and_panel_group() {
        assert_eq!(AvatarStatus::from_member(true, true, None), AvatarStatus::Bot);
        assert_eq!(AvatarStatus::from_member(true, true, Some("away")), AvatarStatus::Bot);
        assert_eq!(AvatarStatus::from_member(false, true, None), AvatarStatus::Offline);
        assert_eq!(AvatarStatus::from_member(true, false, Some("busy")), AvatarStatus::Busy);

        let mut members = std::collections::HashMap::new();
        members.insert("u1".into(), sample_member("u1", "Alice", true, false));
        members.insert("b1".into(), sample_member("b1", "ModBot", true, true));
        members.insert("b2".into(), sample_member("b2", "SleepBot", false, true));

        let rows = build_member_panel_rows(
            &members,
            &[],
            &[],
            ThemeTokens::for_palette(PaletteId::Obsidian),
            Words::new(crate::i18n::Lang::Fr),
        );
        let headers: Vec<&str> = rows
            .iter()
            .filter_map(|r| match r {
                MemberPanelRow::Header { label, .. } => Some(label.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(headers, vec!["EN LIGNE · 1", "BOTS · 1", "HORS LIGNE · 1"]);
    }

    #[test]
    fn members_panel_cache_reuses_rc_on_unchanged_state_and_invalidates_on_change() {
        let mut members = std::collections::HashMap::new();
        members.insert("u1".into(), sample_member("u1", "Alice", true, false));
        members.insert("u2".into(), sample_member("u2", "Bob", false, false));
        let roles: Vec<crate::protocol::Role> = Vec::new();
        let friends: Vec<crate::home::FriendPerson> = Vec::new();
        let t = ThemeTokens::for_palette(PaletteId::Obsidian);
        let lang = crate::i18n::Lang::Fr;
        let bans: Vec<String> = Vec::new();

        let fp1 = members_panel_fingerprint_inputs(
            "general",
            &bans,
            t,
            lang,
            true,
            false,
            Some("u1"),
            "online",
            None,
            Some(2),
            true,
            &members,
            &roles,
            &friends,
        );
        let fp1_repeat = members_panel_fingerprint_inputs(
            "general",
            &bans,
            t,
            lang,
            true,
            false,
            Some("u1"),
            "online",
            None,
            Some(2),
            true,
            &members,
            &roles,
            &friends,
        );
        assert_eq!(fp1, fp1_repeat, "identical member state must keep identical fingerprint");

        // Changing a single member's online flag must invalidate the cache fingerprint.
        members.get_mut("u2").unwrap().online = true;
        let fp2 = members_panel_fingerprint_inputs(
            "general",
            &bans,
            t,
            lang,
            true,
            false,
            Some("u1"),
            "online",
            None,
            Some(2),
            true,
            &members,
            &roles,
            &friends,
        );
        assert_ne!(fp1, fp2, "member presence change must invalidate panel cache");

        // Changing a member's name must invalidate the cache fingerprint.
        members.get_mut("u2").unwrap().name = "Bobby".into();
        let fp3 = members_panel_fingerprint_inputs(
            "general",
            &bans,
            t,
            lang,
            true,
            false,
            Some("u1"),
            "online",
            None,
            Some(2),
            true,
            &members,
            &roles,
            &friends,
        );
        assert_ne!(fp2, fp3, "member rename must invalidate panel cache");

        // Adding a room ban must invalidate the cache fingerprint.
        let bans2 = vec!["u2".to_string()];
        let fp4 = members_panel_fingerprint_inputs(
            "general",
            &bans2,
            t,
            lang,
            true,
            false,
            Some("u1"),
            "online",
            None,
            Some(2),
            true,
            &members,
            &roles,
            &friends,
        );
        assert_ne!(fp3, fp4, "room ban change must invalidate panel cache");
    }

    #[test]
    fn partial_cached_offline_header_shows_authoritative_server_total_while_connecting() {
        let mut members = std::collections::HashMap::new();
        members.insert("u1".into(), sample_member("u1", "Alice", true, false));
        for i in 0..499 {
            let id = format!("off-{i}");
            members.insert(id.clone(), sample_member(&id, &format!("User {i}"), false, false));
        }
        let roles: Vec<crate::protocol::Role> = Vec::new();
        let t = ThemeTokens::for_palette(PaletteId::Obsidian);
        let w = Words::new(crate::i18n::Lang::En);

        let connecting_rows = build_member_panel_rows_with_online(
            &members,
            &roles,
            &[],
            t,
            w,
            Some(823),
            false,
            |m| m.online,
        );
        let connecting_headers: Vec<String> = connecting_rows
            .iter()
            .filter_map(|r| match r {
                MemberPanelRow::Header { label, .. } => Some(label.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(connecting_headers, vec!["ONLINE · 1", "OFFLINE · 499 / 822"]);

        let connected_rows = build_member_panel_rows_with_online(
            &members,
            &roles,
            &[],
            t,
            w,
            Some(823),
            true,
            |m| m.online,
        );
        let connected_headers: Vec<String> = connected_rows
            .iter()
            .filter_map(|r| match r {
                MemberPanelRow::Header { label, .. } => Some(label.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(connected_headers, vec!["ONLINE · 1", "OFFLINE · 499"]);
    }
}
