//! Friends and groups in the column: their order, their faces, their rows.
use super::*;
use crate::ui::pieces::badge::count_badge;

/// The first line of the last private message of the conversation `id`, as its row shows it.
fn last_note_preview(app: &RooftopApp, id: &str, w: Words) -> Option<String> {
    app.dm_notes.get(id).and_then(|notes| notes.last()).map(|n| {
        let text = if !n.text.trim().is_empty() {
            n.text.trim().lines().next().unwrap_or_default().to_string()
        } else if n.files.as_ref().is_some_and(|fs| !fs.is_empty()) {
            w.t("Fichier", "File").to_string()
        } else {
            String::new()
        };
        if !text.is_empty() && app.home_me.as_deref() == Some(n.from.as_str()) {
            format!("{} {text}", w.t("Toi :", "You:"))
        } else {
            text
        }
    })
}

/// Sort key of the Messages list using canonical reconciled presence: in voice, then online
/// (by status), then offline; by name inside each.
pub(super) fn friend_rank_with_presence(
    f: &crate::home::FriendPerson,
    presence: crate::ui::presence::ResolvedPresence,
) -> (u8, u8, String) {
    let group = if presence.online && presence.in_voice {
        0
    } else if presence.online {
        1
    } else {
        2
    };
    let status = match presence.status {
        AvatarStatus::Away => 1,
        AvatarStatus::Busy => 2,
        _ => 0,
    };
    (group, status, super::super::friend_shown_name(f).to_lowercase())
}

#[cfg(test)]
pub(super) fn friend_rank(f: &crate::home::FriendPerson) -> (u8, u8, String) {
    friend_rank_with_presence(
        f,
        crate::ui::presence::resolve_person_presence(None, Some(f), true),
    )
}

#[cfg(test)]
pub(super) fn friend_recent_rank(f: &crate::home::FriendPerson, last_at: u64) -> (u8, std::cmp::Reverse<u64>, (u8, u8, String)) {
    let unread_bucket = if f.unread > 0 { 0 } else { 1 };
    (unread_bucket, std::cmp::Reverse(last_at), friend_rank(f))
}

pub(crate) fn render_group_avatar(
    app: &mut RooftopApp,
    g: &crate::home::DmGroup,
    size: f32,
    ring_bg: Rgba,
    t: ThemeTokens,
) -> gpui::AnyElement {
    if let Some(ref ic) = g.icon.as_deref().filter(|s| !s.trim().is_empty()) {
        // Custom emoji or uploaded image / preset avatar
        let looks_like_id = ic.len() == 32 && ic.chars().all(|c| c.is_ascii_hexdigit())
            || ic.starts_with("preset:");
        if looks_like_id {
            let av = app.resolve_avatar_state(Some(ic), None, true, &g.name);
            return crate::ui::chrome::Avatar::user(av, size)
                .border(1., t.ca(t.t1, 0x1E))
                .render(t);
        }
        return div()
            .w(px(size))
            .h(px(size))
            .flex_shrink_0()
            .rounded_full()
            .bg(t.ca(t.accent, 0x22))
            .border_1()
            .border_color(t.ca(t.accent, 0x44))
            .flex()
            .items_center()
            .justify_center()
            .text_size(px((size * 0.52).max(13.)))
            .child(ic.to_string())
            .into_any_element();
    }
    let me = app.home_me.as_deref().unwrap_or("");
    let others: Vec<_> = g.people.iter().filter(|p| p.id != me).take(2).collect();
    if others.len() >= 2 {
        let sub = (size * 0.68).round();
        let av0 = app.resolve_avatar_state(others[0].avatar.as_deref(), None, true, &others[0].name);
        let av1 = app.resolve_avatar_state(others[1].avatar.as_deref(), None, true, &others[1].name);
        return div()
            .relative()
            .w(px(size))
            .h(px(size))
            .flex_shrink_0()
            .child(
                div()
                    .absolute()
                    .top_0()
                    .left_0()
                    .child(crate::ui::chrome::Avatar::user(av0, sub).render(t)),
            )
            .child(
                div()
                    .absolute()
                    .bottom_0()
                    .right_0()
                    .rounded_full()
                    .border_2()
                    .border_color(ring_bg)
                    .child(crate::ui::chrome::Avatar::user(av1, sub).borderless().render(t)),
            )
            .into_any_element();
    }
    div()
        .w(px(size))
        .h(px(size))
        .flex_shrink_0()
        .rounded_full()
        .bg(t.ca(t.accent, 0x22))
        .border_1()
        .border_color(t.ca(t.accent, 0x44))
        .flex()
        .items_center()
        .justify_center()
        .child(icon("users", (size * 0.48).max(14.), t.c(t.accent_soft)))
        .into_any_element()
}

pub(super) fn render_group_row(
    app: &mut RooftopApp,
    g: &crate::home::DmGroup,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let gid = g.id.clone();
    let me_id = app.home_me.as_deref().unwrap_or("");
    let active = matches!(&app.active_view, ActiveView::Dm { with } if with == &g.id);
    let in_call = app.active_voice_is_home && app.active_voice_channel.as_deref() == Some(g.id.as_str());
    let call_count = app.home_calls.get(&g.id).map(|v| v.len()).unwrap_or(0);
    let title = g.display_name(me_id);
    let count = g.people.len();
    let muted = app.is_dm_muted(&g.id);
    let pills = group_row_pills(g, app.store.notify_badges && !muted);
    let sub = if in_call {
        match app.dm_call_timer_label(&g.id) {
            Some(timer) => format!("{} · {timer}", w.t("En appel", "In call")),
            None => w.t("En appel", "In call").to_string(),
        }
    } else if call_count > 0 {
        match app.dm_call_timer_label(&g.id) {
            Some(timer) => format!("{} · {call_count} · {timer}", w.t("Appel en cours", "Active call")),
            None => format!("{} · {call_count}", w.t("Appel en cours", "Active call")),
        }
    } else {
        format!("{count} {}", w.t("membres", "members"))
    };
    let last = last_note_preview(app, &g.id, w);
    let ring_bg = if active { t.c(t.s2) } else { t.c(t.s1) };
    let av = render_group_avatar(app, g, 34., ring_bg, t);
    div()
        .id(SharedString::from(format!("cb-g-{}", g.id)))
        .role(gpui::Role::ListItem)
        .aria_label(title.clone())
        .aria_selected(active)
        .min_h(px(44.))
        .px(px(8.))
        .py(px(6.))
        .rounded(px(8.))
        .when(active, |el| el.bg(t.c(t.s2)))
        .hover(|s| s.bg(t.c(t.s2)))
        .flex()
        .items_center()
        .gap_2()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.open_dm(&gid);
            cx.notify();
        }))
        .child(av)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .child(
                    div()
                        .min_w_0()
                        .text_size(crate::theme::fsz(14.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .truncate()
                        .child(title),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .text_size(crate::theme::fsz(12.))
                        .text_color(if in_call || call_count > 0 {
                            t.c(t.green)
                        } else {
                            t.c(t.t3)
                        })
                        .when(in_call || call_count > 0, |el| {
                            el.child(icon("audio-lines", 11., t.c(t.green)))
                        })
                        .child(div().min_w_0().truncate().child(sub)),
                )
                .when_some(last.filter(|l| !l.is_empty()), |col, l| {
                    col.child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t3))
                            .child(l),
                    )
                }),
        )
        .children(pills.into_iter().map(|pill| {
            count_badge(pill, t)
                    .flex_shrink_0()
        }))
}

/// The pills at the end of a group's line in Messages show only unread counts, as on a friend's line,
/// so member counts are never mistaken for unread notifications. How many people are in the group is
/// shown once in the subtitle below its name.
pub(super) fn group_row_pills(g: &crate::home::DmGroup, badges_on: bool) -> Vec<String> {
    match if badges_on { g.unread } else { 0 } {
        0 => Vec::new(),
        n if n > 99 => vec!["99+".to_string()],
        n => vec![n.to_string()],
    }
}

pub(super) fn render_friend_row(
    app: &RooftopApp,
    f: &crate::home::FriendPerson,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let fid = f.id.clone();
    let fid_ctx = f.id.clone();
    let active = matches!(&app.active_view, ActiveView::Dm { with } if with == &f.id);
    let typing_here = !app.typing_names_for(&f.id).is_empty();
    let presence = app.presence_for_friend(f);
    let st = presence.status;
    let in_call = !f.official && app.active_voice_is_home && app.active_voice_channel.as_deref() == Some(f.id.as_str());
    let in_voice = !f.official && presence.online && f.room.is_some();
    let friend_mood_text = {
        let em = f.mood_emoji.as_deref().map(str::trim).unwrap_or("");
        let mo = f.mood.as_deref().map(str::trim).unwrap_or("");
        match (em.is_empty(), mo.is_empty()) {
            (false, false) => Some(format!("{em} {mo}")),
            (false, true) => Some(em.to_string()),
            (true, false) => Some(mo.to_string()),
            (true, true) => None,
        }
    };
    let sub = if typing_here {
        w.t("écrit…", "typing…").to_string()
    } else if f.official {
        w.t("Support officiel", "Official support").to_string()
    } else if in_call {
        match app.dm_call_timer_label(&f.id) {
            Some(timer) => format!("{} · {timer}", w.t("En appel", "In call")),
            None => w.t("En appel avec toi", "In call with you").to_string(),
        }
    } else if !presence.online {
        presence.label(app.store.status, w).to_string()
    } else if let Some(r) = f.room.as_deref() {
        format!("{} · {r}", w.t("En vocal", "In voice"))
    } else if matches!(st, AvatarStatus::Away | AvatarStatus::Busy) {
        presence.label(app.store.status, w).to_string()
    } else if let Some(m) = friend_mood_text {
        m
    } else {
        presence.label(app.store.status, w).to_string()
    };
    let last = last_note_preview(app, &f.id, w);
    let shown_name = super::super::friend_shown_name(f);
    let av = app.resolve_avatar(f.avatar.as_deref(), true, shown_name);
    let unread = if app.store.notify_badges { f.unread } else { 0 };
    let unread_txt = if unread > 99 { "99+".to_string() } else { unread.to_string() };
    let mut row_label = format!("{shown_name}, {sub}");
    if unread > 0 {
        row_label.push_str(&format!(", {unread} {}", w.t("non lus", "unread")));
    }
    let join_voice_target: Option<(String, String)> = if presence.online && !in_call && !f.official {
        f.room.as_deref().map(str::trim).filter(|r| !r.is_empty()).map(|room_name| {
            let base = f
                .base
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| app.place_url.lock().clone());
            (base, room_name.to_string())
        })
    } else {
        None
    };
    div()
        .id(SharedString::from(format!("cb-f-{}", f.id)))
        .role(gpui::Role::ListItem)
        .aria_label(row_label)
        .aria_selected(active)
        .min_h(px(44.))
        .px(px(8.))
        .py(px(6.))
        .rounded(px(8.))
        .when(active, |el| el.bg(t.c(t.s2)))
        // Offline friends in grey, at the bottom (official support stays crisp).
        .when(!presence.online && !f.official && !active, |el| el.opacity(0.6))
        .hover(|s| s.bg(t.c(t.s2)))
        .flex()
        .items_center()
        .gap_2()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.open_dm(&fid);
            cx.notify();
        }))
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("friend-{fid_ctx}"),
                    MenuKind::Friend(fid_ctx.clone()),
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .child(if f.official {
            render_official_avatar(34., t)
        } else {
            render_avatar(
                av,
                34.,
                st,
                true,
                true,
                if active { t.c(t.s2) } else { t.c(t.s1) },
                t,
            )
        })
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .min_w_0()
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(14.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(if presence.online || f.official { t.c(t.t1) } else { t.c(t.t3) })
                                .child(shown_name.to_string()),
                        )
                        .when(f.official, |el| el.child(render_official_badge(w, t)))
                        .when(!f.official && f.rooftop_team, |el| el.child(render_team_badge(w, t)))
                        .when(!f.official && app.is_dm_pinned(&f.id), |el| {
                            el.child(icon("pin", 11., t.c(t.t3)))
                        })
                        .when(!f.official && app.is_dm_muted(&f.id), |el| {
                            el.child(icon("bell-off", 11., t.c(t.t3)))
                        }),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .min_w_0()
                        .when(in_voice || in_call, |el| {
                            el.child(icon(if in_call { "phone" } else { "volume-2" }, 11., t.c(t.green)))
                        })
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.))
                                .font_weight(if typing_here { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                                .text_color(if typing_here {
                                    t.c(t.accent_soft)
                                } else if in_voice || in_call {
                                    t.c(t.green)
                                } else {
                                    t.c(t.t3)
                                })
                                .child(sub),
                        ),
                )
                .when_some(last.filter(|l| !l.is_empty()), |col, l| {
                    col.child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t3))
                            .child(l),
                    )
                }),
        )
        .when_some(join_voice_target, |row, (join_base, join_room)| {
            let fid_join = f.id.clone();
            row.child(
                div()
                    .id(SharedString::from(format!("cb-f-join-{fid_join}")))
                    .h(px(24.))
                    .px(px(8.))
                    .rounded(px(7.))
                    .bg(t.ca(t.green, 0x22))
                    .border_1()
                    .border_color(t.ca(t.green, 0x66))
                    .hover(|s| s.bg(t.ca(t.green, 0x38)))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .cursor_pointer()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.green))
                    .tooltip(tooltip_pill(
                        format!("{} · {join_room}", w.t("Rejoindre en vocal", "Join voice")),
                        t,
                    ))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.join_voice_in(&join_base, crate::ui::PendingVoice::Name(join_room.clone()));
                        cx.notify();
                    }))
                    .child(icon("audio-lines", 11., t.c(t.green)))
                    .child(w.t("Rejoindre", "Join")),
            )
        })
        .when(unread > 0, |row| {
            row.child(
                count_badge(unread_txt, t)
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD),
            )
        })
}
