use std::collections::HashSet;

use gpui::{
    AnimationExt, Context, Focusable, FontWeight, MouseButton, Rgba, SharedString, Window, div, img,
    prelude::*, px, rgb,
};

use crate::{
    assets::{
        brand_svg, early26_front_image, early26_hover_image, icon, o4b_badge_front_image,
        o4b_badge_hover_image, werewolf_badge_front_image, werewolf_badge_hover_image,
    },
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        ActiveView, LeftTab, RooftopApp,
        a11y::{self, TipButton},
        chrome::{AvatarStatus, render_avatar, render_bot_badge, render_official_avatar, render_official_badge, render_team_badge},
        menu::{MenuKind, new_anchor_slot, track_anchor_bounds},
        motion, styled_text_input, tooltip_pill,
    },
};

// The column's parts, one file per subject (they were here: what was private is pub(super)).
mod dock;
mod rows;
mod rooms;
mod rail;
mod members;
mod friends;
pub use self::{
    dock::*,
    rail::*,
    members::*,
};
pub(crate) use self::{
    rows::*,
    friends::*,
};
use self::{
    rooms::*,
};
use crate::ui::pieces::badge::caps_title;
use crate::ui::pieces::button::{Kind, icon_button, sign_button, text_button};

/// 240px MSN Contact Book sidebar matching `fr-hall-cold.png` and `fr-room.png` 1:1.
pub fn render_sidebar(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let win_active = window.is_window_active();
    let rooms_list = (app.left_tab == LeftTab::Rooms)
        .then(|| render_rooms_list(app, t, w, win_active, cx).into_any_element());

    // Messages sort: Recent (unread -> latest message -> presence) OR Presence (In voice -> Online -> Offline).
    // Official system accounts (e.g. Support Rooftop) are not friends: exclude from friend counts/groups and render
    // in a dedicated `SUPPORT` micro-section (top when unread > 0, bottom otherwise).
    let has_real_friends = app.friends.iter().any(|f| !f.official);
    let has_dm_entries = has_real_friends || !app.dm_groups.is_empty();
    let online_count = app
        .friends
        .iter()
        .filter(|f| !f.official && app.presence_for_friend(f).online)
        .count();
    let sort_mode = app.messages_sort;
    let query = app.hall_friend_search_input.read(cx).as_str().trim().to_lowercase();
    let mut friends: Vec<_> = app
        .friends
        .iter()
        .filter(|f| {
            !f.official
                && (!query.is_empty() || !app.is_dm_hidden(&f.id))
                && (query.is_empty()
                    || f.name.to_lowercase().contains(&query)
                    || super::friend_shown_name(f).to_lowercase().contains(&query))
        })
        .cloned()
        .collect();
    let support_entries: Vec<_> = app
        .friends
        .iter()
        .filter(|f| {
            f.official
                && (query.is_empty()
                    || f.name.to_lowercase().contains(&query)
                    || super::friend_shown_name(f).to_lowercase().contains(&query))
        })
        .cloned()
        .collect();
    let support_unread = support_entries.iter().any(|f| f.unread > 0);
    let last_map: std::collections::HashMap<String, u64> = if sort_mode == crate::ui::MessagesSort::Recent {
        let mut map: std::collections::HashMap<String, u64> = app
            .dm_notes
            .iter()
            .filter_map(|(k, v)| v.last().map(|n| (k.clone(), n.at)))
            .collect();
        for f in &app.friends {
            if f.last_at > 0 {
                map.entry(f.id.clone())
                    .and_modify(|at| *at = (*at).max(f.last_at))
                    .or_insert(f.last_at);
            }
        }
        for g in &app.dm_groups {
            if g.last_at > 0 {
                map.entry(g.id.clone())
                    .and_modify(|at| *at = (*at).max(g.last_at))
                    .or_insert(g.last_at);
            }
        }
        map
    } else {
        std::collections::HashMap::new()
    };
    match sort_mode {
        crate::ui::MessagesSort::Recent => {
            friends.sort_by_cached_key(|f| {
                let unread_bucket = if f.unread > 0 { 0u8 } else { 1u8 };
                let last_at = last_map.get(&f.id).copied().unwrap_or(0);
                (
                    unread_bucket,
                    std::cmp::Reverse(last_at),
                    friend_rank_with_presence(f, app.presence_for_friend(f)),
                )
            });
        }
        crate::ui::MessagesSort::Presence => {
            friends.sort_by_cached_key(|f| friend_rank_with_presence(f, app.presence_for_friend(f)));
        }
    }

    let mut scroll = div()
        .id("cb-scroll")
        .role(gpui::Role::List)
        .aria_label(w.t("Conversations privées", "Direct messages"))
        .size_full()
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .track_scroll(&app.friends_scroll)
        .p_2()
        .flex()
        .flex_col()
        .gap_3();

    // Dedicated SUPPORT micro-section: placed at top when Support Rooftop has unread replies.
    if !support_entries.is_empty() && support_unread {
        let mut support_sec = div()
            .id("cb-support")
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(
                caps_title("SUPPORT", t)
                    .px_1(),
            );
        for f in &support_entries {
            support_sec = support_sec.child(render_friend_row(app, f, t, w, cx));
        }
        scroll = scroll.child(support_sec);
    }

    // Section 1b: Incoming Message Requests (non-friends allowed by dm_privacy)
    for history in [false, true] {
        let rows: Vec<_> = app.dm_requests.iter().filter(|r| r.mode.is_some() == history).collect();
        if rows.is_empty() { continue; }
        let mut dm_req_sec = div().flex().flex_col().gap(px(4.)).child(
            div()
                .px_1()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(format!(
                    "{} ({})",
                    if history { w.t("Historique des MP", "DM history") } else { w.t("Demandes de messages", "Message requests") },
                    rows.len()
                )),
        );
        for req in rows.into_iter().cloned() {
            let from_id = req.from.clone();
            let active = matches!(&app.active_view, ActiveView::Dm { with } if with == &req.from);
            let req_av = app.resolve_avatar(req.avatar.as_deref(), true, &req.name);
            let preview_text = if req.mode.as_deref() == Some("history") {
                w.t("Lecture seule", "Read only").to_string()
            } else if req.preview.trim().is_empty() {
                w.t("Demande de message", "Message request").to_string()
            } else {
                req.preview.clone()
            };
            dm_req_sec = dm_req_sec.child(
                div()
                    .id(gpui::SharedString::from(format!("dmreq-{}", req.from)))
                    .px_2()
                    .py(px(6.))
                    .rounded(px(9.))
                    .bg(if active { t.c(t.s3) } else { t.c(t.s2) })
                    .border_1()
                    .border_color(if active { t.c(t.accent) } else { t.hairline() })
                    .cursor_pointer()
                    .hover(|s| s.bg(t.c(t.s3)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.open_dm_request(&from_id);
                        cx.notify();
                    }))
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .w(px(30.))
                            .h(px(30.))
                            .rounded_full()
                            .bg(t.c(t.s3))
                            .overflow_hidden()
                            .flex_shrink_0()
                            .when_some(req_av, |el, im| {
                                el.child(img(im).size_full().rounded_full())
                            }),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .min_w_0()
                            .flex_1()
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(14.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .truncate()
                                    .child(req.name),
                            )
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.5))
                                    .text_color(t.c(t.t3))
                                    .truncate()
                                    .child(preview_text),
                            ),
                    )
                    .when(req.unread > 0, |el| {
                        el.child(
                            div()
                                .px(px(6.))
                                .py(px(1.))
                                .rounded_full()
                                .bg(t.c(t.accent))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(gpui::white())
                                .child(if req.unread > 99 { "99+".to_string() } else { req.unread.to_string() }),
                        )
                    }),
            );
        }
        scroll = scroll.child(dm_req_sec);
    }

    // Section 2: Incoming Friend Requests (S11: grey t3 header, machined Accept + quiet x button)
    if !app.friend_asks.is_empty() {
        let mut req_sec = div().flex().flex_col().gap(px(6.)).child(
            div()
                .px_1()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(format!(
                    "{} · {}",
                    w.t("DEMANDES", "REQUESTS"),
                    app.friend_asks.len()
                )),
        );
        for req in app.friend_asks.clone() {
            let acc_id = req.id.clone();
            let ref_id = req.id.clone();
            let ctx_id = req.id.clone();
            let req_av = app.resolve_avatar(req.avatar.as_deref(), true, &req.name);
            req_sec = req_sec.child(
                div()
                    .p_2()
                    .rounded(px(10.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline())
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_at(
                                format!("fask-{}", ctx_id),
                                MenuKind::FriendAsk(ctx_id.clone()),
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .w(px(34.))
                                    .h(px(34.))
                                    .p(px(2.))
                                    .rounded_full()
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.green))
                                    .overflow_hidden()
                                    .when_some(req_av, |el, im| {
                                        el.child(img(im).size_full().rounded_full())
                                    }),
                            )
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .min_w_0()
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(14.))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t1))
                                            .child(req.name),
                                    )
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(12.))
                                            .text_color(t.c(t.t3))
                                            .child(w.t("Veut t'ajouter", "Wants to be friends")),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_1()
                            .child(
                                div()
                                    .id(gpui::SharedString::from(format!("acc-{acc_id}")))
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Accepter", "Accept"))
                                    .flex_1()
                                    .h(px(28.))
                                    .rounded(px(8.))
                                    .bg(t.btn_pri_bg())
                                    .shadow(t.btn_pri_shadow())
                                    .hover(|s| s.bg(t.btn_pri_hover_bg()))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .text_size(crate::theme::fsz(12.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.accept_friend(&acc_id);
                                        cx.notify();
                                    }))
                                    .child(w.t("Accepter", "Accept")),
                            )
                            .child(
                                icon_button(gpui::SharedString::from(format!("ref-{ref_id}")), 28., icon("x", 14., t.c(t.t2)), t.c(t.s3))
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Refuser", "Decline"))
                                    .rounded(px(8.))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.remove_friend(&ref_id);
                                        cx.notify();
                                    })),
                            ),
                    ),
            );
        }
        scroll = scroll.child(req_sec);
    }

    // Group DMs (`g:*`): merged into Recent messages or placed right below Pinned in Presence mode.
    let me_id = app.home_me.as_deref().unwrap_or("").to_string();
    let filtered_groups: Vec<_> = app
        .dm_groups
        .iter()
        .filter(|g| {
            query.is_empty()
                || g.display_name(&me_id).to_lowercase().contains(&query)
                || g.people.iter().any(|p| p.name.to_lowercase().contains(&query))
        })
        .cloned()
        .collect();

    // Section 3: AMIS EN LIGNE (`+` button in header)
    let mut friends_sec = div()
        .id("cb-friends")
        .role(gpui::Role::List)
        .aria_label(w.friends())
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .px_1()
            .child(
                div()
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t3))
                    .child(if app.home_synced {
                        format!("{} · {online_count} {}", w.friends().to_uppercase(), w.t("en ligne", "online"))
                    } else {
                        w.friends().to_uppercase()
                    }),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(2.))
                    .child(
                        icon_button("cb-new-group-btn", 24., icon("users", 14., t.c(t.t2)), t.c(t.s2))
                            .rounded(px(8.))
                            .transitions(motion::tr_btn)
                            .tip_button(w.t("Nouveau groupe", "New group"), t)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_create_group_modal(cx);
                            })),
                    )
                    .child(
                        icon_button("cb-add-friend-toggle", 24., icon(if app.add_friend_open { "x" } else { "user-plus" }, 14., t.c(t.t2)), t.c(t.s2))
                            .rounded(px(8.))
                            .transitions(motion::tr_btn)
                            .tip_button(w.add_friend(), t)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.add_friend_open = !this.add_friend_open;
                                if this.add_friend_open {
                                    this.pending_focus =
                                        Some(this.friend_add_input.focus_handle(cx));
                                }
                                cx.notify();
                            })),
                    ),
            ),
    );

    if has_dm_entries {
        let sort_pill = |id: &'static str, mode: crate::ui::MessagesSort, label: &'static str| {
            let active = sort_mode == mode;
            div()
                .id(id)
                .role(gpui::Role::Button)
                .aria_label(label)
                .aria_selected(active)
                .flex_1()
                .h(px(24.))
                .rounded(px(6.))
                .bg(if active { t.c(t.s3) } else { t.ca(t.s0, 0x00) })
                .hover(|s| if active { s } else { s.bg(t.c(t.s2)) })
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if active { t.c(t.t1) } else { t.c(t.t3) })
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.messages_sort = mode;
                    this.audio_shared.push_telemetry(
                        "feat_msg_sort",
                        match mode {
                            super::MessagesSort::Recent => "recent",
                            super::MessagesSort::Presence => "presence",
                        }
                        .to_string(),
                    );
                    cx.notify();
                }))
                .child(label)
        };
        friends_sec = friends_sec.child(
            div()
                .w_full()
                .p(px(2.))
                .rounded(px(8.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .gap(px(2.))
                .child(sort_pill("msg-sort-recent", crate::ui::MessagesSort::Recent, w.t("Récents", "Recent")))
                .child(sort_pill("msg-sort-presence", crate::ui::MessagesSort::Presence, w.t("En ligne", "Online"))),
        );
        friends_sec = friends_sec.child(
            div()
                .relative()
                .w_full()
                .child(
                    styled_text_input(
                        "cb-friend-search",
                        app.hall_friend_search_input.downgrade(),
                        w.t("Rechercher un ami", "Search a friend"),
                        t.c(t.input_well),
                        t.hairline(),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .w_full()
                    .h(px(32.))
                    .py(px(7.))
                    .pl(px(31.))
                    .pr_2()
                    .rounded(px(8.))
                    .text_size(crate::theme::fsz(12.5)),
                )
                .child(div().absolute().left(px(10.)).top(px(9.)).child(icon("search", 14., t.c(t.t3)))),
        );
    }

    if app.add_friend_open {
        friends_sec = friends_sec.child(
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .p_2()
                .rounded(px(10.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1()
                        .child(
                            styled_text_input(
                                "cb-add-friend-input",
                                app.friend_add_input.downgrade(),
                                w.friend_pseudo(),
                                t.c(t.input_well),
                                t.hairline_strong(),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .flex_1()
                            .h(px(28.))
                            .px_2()
                            .py(px(4.))
                            .rounded(px(7.)),
                        )
                        .child(
                            text_button("cb-add-friend-go", Kind::Primary, w.add_friend(), t)
                                .px(px(10.))
                                .h(px(28.))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.submit_add_friend(cx);
                                    cx.notify();
                                })),
                        ),
                )
                .child(
                    sign_button("cb-add-friend-copylink", Kind::Soft, icon("link", 12., t.c(t.t2)), w.copy_my_link(), t)
                        .w_full()
                        .h(px(28.))
                        .px_2()
                        .shadow(t.btn_soft_shadow())
                        .gap_1()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.copy_my_friend_link(cx);
                        })),
                ),
        );
    }

    if !has_dm_entries && app.friend_asked.is_empty() && !app.home_synced && !app.hydrated_from_cache {
        let mut skel = div().flex().flex_col().gap(px(4.));
        let widths: [(f32, f32); 5] = [
            (92.0, 58.0),
            (114.0, 74.0),
            (78.0, 50.0),
            (104.0, 66.0),
            (86.0, 54.0),
        ];
        for (idx, (nw, sw)) in widths.iter().enumerate() {
            let row = div()
                .min_h(px(44.))
                .px(px(8.))
                .py(px(6.))
                .rounded(px(8.))
                .flex()
                .items_center()
                .gap_2()
                .child(div().w(px(34.)).h(px(34.)).flex_shrink_0().rounded_full().bg(t.c(t.s3)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(6.))
                        .child(div().w(px(*nw)).h(px(11.)).rounded(px(5.)).bg(t.c(t.s4)))
                        .child(div().w(px(*sw)).h(px(9.)).rounded(px(4.)).bg(t.c(t.s3))),
                );
            if win_active {
                skel = skel.child(row.with_animation(
                    SharedString::from(format!("skel-friend-{idx}")),
                    motion::anim_live_pulse(),
                    |el, p| el.opacity(motion::pulse_wave(p, 0.42, 0.92)),
                ));
            } else {
                skel = skel.child(row.opacity(0.65));
            }
        }
        friends_sec = friends_sec.child(skel);
    } else if !has_dm_entries && app.friend_asked.is_empty() {
        friends_sec = friends_sec
            .child(
                div()
                    .px_1()
                    .py_1()
                    .text_xs()
                    .text_color(t.c(t.t3))
                    .child(w.add_friend_hint()),
            )
            .child(
                div()
                    .id("cb-copy-my-link")
                    .role(gpui::Role::Button)
                    .aria_label(w.copy_my_link())
                    .w_full()
                    .h(px(28.))
                    .rounded(px(8.))
                    .bg(t.btn_soft_bg())
                    .border_1()
                    .border_color(t.hairline_strong())
                    .shadow(t.btn_soft_shadow())
                    .hover(|s| s.bg(t.btn_soft_hover_bg()))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.copy_my_friend_link(cx);
                    }))
                    .child(w.copy_my_link()),
            );
    } else {
        if friends.is_empty() && filtered_groups.is_empty() && support_entries.is_empty() && !query.is_empty() {
            friends_sec = friends_sec.child(
                div()
                    .px_1()
                    .py_2()
                    .text_size(crate::theme::fsz(12.5))
                    .text_color(t.c(t.t3))
                    .child(w.t("Aucun ami avec ce nom", "No friend with that name")),
            );
        }
        let (pinned_friends, unpinned_friends): (Vec<_>, Vec<_>) = friends
            .iter()
            .cloned()
            .partition(|f| app.is_dm_pinned(&f.id));
        let (pinned_groups, unpinned_groups): (Vec<_>, Vec<_>) = filtered_groups
            .iter()
            .cloned()
            .partition(|g| app.is_dm_pinned(&g.id));
        let pinned_total = pinned_friends.len() + pinned_groups.len();
        if pinned_total > 0 {
            friends_sec = friends_sec.child(
                caps_title(format!("{} · {}", w.t("ÉPINGLÉS", "PINNED"), pinned_total), t)
                    .px_1()
                    .pt(px(4.))
                    .pb(px(2.)),
            );
            for g in &pinned_groups {
                friends_sec = friends_sec.child(render_group_row(app, g, t, w, cx));
            }
            for f in &pinned_friends {
                friends_sec = friends_sec.child(render_friend_row(app, f, t, w, cx));
            }
        }
        if sort_mode == crate::ui::MessagesSort::Presence {
            let friend_groups: Vec<u8> = unpinned_friends
                .iter()
                .map(|f| {
                    let p = app.presence_for_friend(f);
                    if p.online && p.in_voice { 0 } else if p.online { 1 } else { 2 }
                })
                .collect();
            let mut last_group: Option<u8> = None;
            let mut groups_rendered = false;
            for (idx, f) in unpinned_friends.iter().enumerate() {
                let g = friend_groups[idx];
                if g == 2 && !groups_rendered {
                    groups_rendered = true;
                    if !unpinned_groups.is_empty() {
                        friends_sec = friends_sec.child(
                            caps_title(format!("{} · {}", w.t("GROUPES", "GROUPS"), unpinned_groups.len()), t)
                                .px_1()
                                .pt(px(6.))
                                .pb(px(2.)),
                        );
                        for gr in &unpinned_groups {
                            friends_sec = friends_sec.child(render_group_row(app, gr, t, w, cx));
                        }
                    }
                }
                if last_group != Some(g) {
                    last_group = Some(g);
                    let cnt = friend_groups.iter().filter(|&&xg| xg == g).count();
                    let title = match g {
                        0 => w.t("EN VOCAL", "IN VOICE"),
                        1 => w.t("EN LIGNE", "ONLINE"),
                        _ => w.t("HORS LIGNE", "OFFLINE"),
                    };
                    friends_sec = friends_sec.child(
                        div()
                            .px_1()
                            .pt(px(6.))
                            .pb(px(2.))
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if g == 0 { t.c(t.green) } else { t.c(t.t3) })
                            .child(format!("{title} · {cnt}")),
                    );
                }
                friends_sec = friends_sec.child(render_friend_row(app, f, t, w, cx));
            }
            if !groups_rendered && !unpinned_groups.is_empty() {
                friends_sec = friends_sec.child(
                    caps_title(format!("{} · {}", w.t("GROUPES", "GROUPS"), unpinned_groups.len()), t)
                        .px_1()
                        .pt(px(6.))
                        .pb(px(2.)),
                );
                for gr in &unpinned_groups {
                    friends_sec = friends_sec.child(render_group_row(app, gr, t, w, cx));
                }
            }
        } else {
            // unified Recent Messages list: merge 1:1 DMs and Group DMs by recency.
            enum DmRecentEntry {
                Friend(crate::home::FriendPerson),
                Group(crate::home::DmGroup),
            }
            let mut merged: Vec<DmRecentEntry> = Vec::with_capacity(unpinned_friends.len() + unpinned_groups.len());
            for f in unpinned_friends {
                merged.push(DmRecentEntry::Friend(f));
            }
            for g in unpinned_groups {
                merged.push(DmRecentEntry::Group(g));
            }
            merged.sort_by_cached_key(|entry| match entry {
                DmRecentEntry::Friend(f) => {
                    let unread_bucket = if f.unread > 0 { 0u8 } else { 1u8 };
                    let last_at = last_map.get(&f.id).copied().unwrap_or(0);
                    (
                        unread_bucket,
                        std::cmp::Reverse(last_at),
                        friend_rank_with_presence(f, app.presence_for_friend(f)),
                    )
                }
                DmRecentEntry::Group(g) => {
                    let unread_bucket = if g.unread > 0 { 0u8 } else { 1u8 };
                    let last_at = last_map.get(&g.id).copied().unwrap_or(0);
                    let active_call = (app.active_voice_is_home
                        && app.active_voice_channel.as_deref() == Some(g.id.as_str()))
                        || app.home_calls.get(&g.id).is_some_and(|v| !v.is_empty());
                    let tier = if active_call { 0u8 } else { 1u8 };
                    (
                        unread_bucket,
                        std::cmp::Reverse(last_at),
                        (tier, 0u8, g.display_name(&me_id).to_lowercase()),
                    )
                }
            });
            for entry in &merged {
                match entry {
                    DmRecentEntry::Friend(f) => {
                        friends_sec = friends_sec.child(render_friend_row(app, f, t, w, cx));
                    }
                    DmRecentEntry::Group(g) => {
                        friends_sec = friends_sec.child(render_group_row(app, g, t, w, cx));
                    }
                }
            }
        }

        // Outgoing friend requests inline AFTER online list without extra header (S11)
        for req in app.friend_asked.clone() {
            let cancel_id = req.id.clone();
            let ctx_id = req.id.clone();
            let av = app.resolve_avatar(req.avatar.as_deref(), true, &req.name);
            friends_sec = friends_sec.child(
                div()
                    .id(SharedString::from(format!("cb-asked-{}", req.id)))
                    .min_h(px(44.))
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .hover(|s| s.bg(t.c(t.s2)))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_at(
                                format!("fasked-{}", ctx_id),
                                MenuKind::FriendAsked(ctx_id.clone()),
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .min_w_0()
                            .flex_1()
                            .child(
                                div()
                                    .w(px(34.))
                                    .h(px(34.))
                                    .rounded_full()
                                    .bg(t.c(t.s3))
                                    .overflow_hidden()
                                    .when_some(av, |el, im| {
                                        el.child(img(im).size_full().rounded_full())
                                    }),
                            )
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .min_w_0()
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(crate::theme::fsz(14.))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t2))
                                            .child(req.name),
                                    )
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(12.))
                                            .text_color(t.c(t.t3))
                                            .child(w.t("Demande envoyée", "Request sent")),
                                    ),
                            ),
                    )
                    .child(
                        icon_button(SharedString::from(format!("cb-asked-x-{cancel_id}")), 24., icon("x", 13., t.c(t.t3)), t.c(t.s3))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Annuler la demande", "Cancel request"))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.remove_friend(&cancel_id);
                                cx.notify();
                            })),
                    ),
            );
        }
    }
    let blocked_filtered: Vec<_> = app
        .blocked_users
        .iter()
        .filter(|u| {
            query.is_empty()
                || u.name.to_lowercase().contains(&query)
                || super::friend_shown_name(u).to_lowercase().contains(&query)
        })
        .cloned()
        .collect();
    if !blocked_filtered.is_empty() {
        let open_blocked = app.blocked_section_open || !query.is_empty();
        friends_sec = friends_sec.child(
            div()
                .id("cb-blocked-toggle")
                .px_1()
                .pt(px(8.))
                .pb(px(2.))
                .rounded(px(6.))
                .hover(|s| s.bg(t.c(t.s2)))
                .flex()
                .items_center()
                .justify_between()
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.blocked_section_open = !this.blocked_section_open;
                    cx.notify();
                }))
                .child(
                    caps_title(format!("{} · {}", w.t("BLOQUÉS", "BLOCKED"), blocked_filtered.len()), t),
                )
                .child(icon(
                    if open_blocked { "chevron-down" } else { "chevron-right" },
                    12.,
                    t.c(t.t3),
                )),
        );
        if open_blocked {
            for blk in blocked_filtered {
                let unblock_id = blk.id.clone();
                let av = app.resolve_avatar(blk.avatar.as_deref(), true, &blk.name);
                friends_sec = friends_sec.child(
                    div()
                        .id(SharedString::from(format!("cb-blk-{}", blk.id)))
                        .min_h(px(40.))
                        .px(px(8.))
                        .py(px(5.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .min_w_0()
                                .flex_1()
                                .child(
                                    div()
                                        .w(px(30.))
                                        .h(px(30.))
                                        .rounded_full()
                                        .bg(t.c(t.s3))
                                        .overflow_hidden()
                                        .when_some(av, |el, im| {
                                            el.child(img(im).size_full().rounded_full())
                                        }),
                                )
                                .child(
                                    div()
                                        .truncate()
                                        .text_size(crate::theme::fsz(12.5))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(t.c(t.t2))
                                        .child(blk.name),
                                ),
                        )
                        .child(
                            div()
                                .id(SharedString::from(format!("cb-blk-un-{unblock_id}")))
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Débloquer", "Unblock"))
                                .px(px(8.))
                                .py(px(4.))
                                .rounded(px(6.))
                                .bg(t.c(t.s3))
                                .hover(|s| s.bg(t.c(t.s4)))
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .cursor_pointer()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.send_block(&unblock_id, false);
                                    cx.notify();
                                }))
                                .child(w.t("Débloquer", "Unblock")),
                        ),
                );
            }
        }
    }
    scroll = scroll.child(friends_sec);

    // Dedicated SUPPORT micro-section: placed at bottom (below friends) when there are no unread replies.
    if !support_entries.is_empty() && !support_unread {
        let mut support_sec = div()
            .id("cb-support")
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(
                caps_title("SUPPORT", t)
                    .px_1(),
            );
        for f in &support_entries {
            support_sec = support_sec.child(render_friend_row(app, f, t, w, cx));
        }
        scroll = scroll.child(support_sec);
    }

    let scroll = match rooms_list {
        Some(list) => list,
        None => div()
            .id("friends-scroll-wrap")
            .relative()
            .flex_1()
            .min_h_0()
            .w_full()
            .flex()
            .flex_col()
            .overflow_hidden()
            .on_hover(cx.listener(|this, hovered, _, cx| {
                this.set_scrollbar_container_hover("friends", *hovered, cx);
            }))
            .child(scroll)
            .child(crate::ui::scrollbar::overlay_scrollbar(
                "friends",
                app.friends_scroll.clone(),
                t,
                app,
                cx.entity().downgrade(),
            ))
            .into_any_element(),
    };
    let rtl = crate::i18n::is_rtl(app.store.lang);
    let user_dock = render_user_dock(app, t, false, window, cx);
    div()
        .relative()
        .h_full()
        .w(px(264.))
        .flex_shrink_0()
        .bg(t.shell_panel_bg(t.s0))
        .when(!rtl, |el| el.border_r_1())
        .when(rtl, |el| el.border_l_1())
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .overflow_hidden()
        .child(
            div()
                .flex_1()
                .min_h_0()
                .w_full()
                .flex()
                .flex_col()
                .overflow_hidden()
                .child(scroll),
        )
        .child(user_dock)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::home::FriendPerson;

    fn friend(name: &str, online: bool, room: Option<&str>, unread: u32) -> FriendPerson {
        FriendPerson {
            profile_banner: None,
            id: name.to_lowercase(),
            name: name.into(),
            display_name: None,
            online,
            status: None,
            mood: None,
            mood_emoji: None,
            mood_until: None,
            color: None,
            avatar: None,
            room: room.map(str::to_string),
            base: None,
            unread,
            last_at: 0,
            blocked: false,
            official: false,
            rooftop_team: false,
            early26: false,
            o4b: false,
            werewolf: false,
        }
    }

    #[test]
    fn afk_voice_room_shows_the_struck_speaker() {
        assert_eq!(voice_room_icon(true), "volume-x");
        assert_eq!(voice_room_icon(false), "volume-2");
    }

    #[test]
    fn messages_list_in_voice_then_online_then_offline() {
        let mut list = vec![
            friend("Zoé", false, None, 3),
            friend("Lya", true, None, 1),
            friend("Kael", true, Some("Général"), 0),
            friend("Ayk", false, None, 0),
            friend("Mila", true, None, 0),
            friend("Bran", true, Some("Raid"), 0),
        ];
        list.sort_by_cached_key(friend_rank);
        let names: Vec<_> = list.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Bran", "Kael", "Lya", "Mila", "Ayk", "Zoé"]);
    }

    #[test]
    fn messages_recent_puts_unread_and_latest_messages_first() {
        let mut list = vec![
            friend("Ayk", true, None, 0),
            friend("Zoé", false, None, 2),
            friend("Lya", false, None, 0),
            friend("Kael", true, Some("Lobby"), 0),
            friend("Mila", true, None, 1),
        ];
        let times: std::collections::HashMap<&str, u64> = [
            ("zoé", 1000),
            ("mila", 2000),
            ("lya", 5000),
            ("ayk", 3000),
        ]
        .into_iter()
        .collect();
        list.sort_by_cached_key(|f| friend_recent_rank(f, times.get(f.id.as_str()).copied().unwrap_or(0)));
        let names: Vec<_> = list.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Mila", "Zoé", "Lya", "Ayk", "Kael"]);
    }

    #[test]
    fn occupant_streaming_badge_tracks_self_and_peers_without_cross_room_leak() {
        // Self in the same voice room trusts immediate local toggle over delayed echo.
        assert!(is_occupant_streaming(None, true, true, true, false));
        assert!(!is_occupant_streaming(Some(true), true, true, false, false));
        // Self in another room/server never leaks local `sharing_screen`.
        assert!(!is_occupant_streaming(None, true, false, true, false));
        // Peer in the same voice room reflects presence OR live track.
        assert!(is_occupant_streaming(Some(true), false, true, false, false));
        assert!(is_occupant_streaming(None, false, true, false, true));
        assert!(!is_occupant_streaming(Some(false), false, true, false, false));
        // Peer in another voice room reflects server presence only.
        assert!(is_occupant_streaming(Some(true), false, false, false, false));
        assert!(!is_occupant_streaming(None, false, false, false, true));
    }

    fn group(people: usize, unread: u32) -> crate::home::DmGroup {
        crate::home::DmGroup {
            id: "g1".into(),
            name: String::new(),
            icon: None,
            owner: None,
            people: (0..people)
                .map(|i| crate::home::DmGroupMember { id: format!("p{i}"), name: format!("P{i}"), avatar: None, rooftop_team: false })
                .collect(),
            unread,
            last_at: 0,
        }
    }

    /// Regression test: a group with no unread messages must not render its member count as a pill badge.
    #[test]
    fn a_group_line_shows_a_pill_only_for_unread_messages() {
        assert!(group_row_pills(&group(3, 0), true).is_empty(), "nothing written: no pill");
        assert!(group_row_pills(&group(5, 0), true).is_empty(), "nothing written: no pill");
        assert_eq!(group_row_pills(&group(5, 2), true), ["2"]);
        assert_eq!(group_row_pills(&group(3, 150), true), ["99+"]);
        assert!(group_row_pills(&group(5, 2), false).is_empty(), "badges turned off");
    }

    /// Regression test: a line written in a voice channel's chat you are not looking at lights it the way a
    /// text channel lights: name white and bold, the small bar on the left. Muted or badges off: nothing.
    #[test]
    fn a_voice_channel_with_unread_chat_lights_like_a_text_channel() {
        for voice in [false, true] {
            let new_line = room_row_mark_of(voice, false, false, true, true, 0);
            assert!(new_line.lit() && new_line.bar, "voice={voice}: lit with its bar");
            assert_eq!(new_line.name_weight(false), FontWeight::BOLD, "voice={voice}: bold name");
            let tagged = room_row_mark_of(voice, false, false, true, false, 2);
            assert!(tagged.bar && tagged.mentions == 2, "voice={voice}: a tag lights too");
            let looking = room_row_mark_of(voice, true, false, true, true, 2);
            assert!(!looking.lit() && !looking.bar, "voice={voice}: not the channel on screen");
            let muted = room_row_mark_of(voice, false, true, true, true, 2);
            assert!(!muted.lit() && !muted.bar, "voice={voice}: muted says nothing");
            let off = room_row_mark_of(voice, false, false, false, true, 2);
            assert!(!off.lit() && !off.bar, "voice={voice}: badges turned off");
            let quiet = room_row_mark_of(voice, false, false, true, false, 0);
            assert!(!quiet.bar && quiet.name_weight(false) == FontWeight::NORMAL, "voice={voice}: read channel uses uniform normal weight");
        }
        let t = crate::theme::ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian);
        assert_eq!(
            room_row_name_color(false, false, false, t),
            t.c(t.t3),
            "read channel (text or voice) must be grey (t3)"
        );
        assert_eq!(
            room_row_name_color(false, false, true, t),
            t.c(t.t1),
            "unread channel (text or voice) must be white (t1)"
        );
        assert_eq!(
            room_row_name_color(false, true, false, t),
            t.c(t.t1),
            "active channel must be white (t1)"
        );
        assert_eq!(
            room_row_name_color(true, false, false, t),
            t.c(t.green),
            "connected voice channel stays green"
        );
    }

    #[test]
    fn member_panel_rows_group_online_and_offline_and_skip_banned_or_left() {
        let mut members = std::collections::HashMap::new();
        for i in 0..500usize {
            let id = format!("m{i:03}");
            let m: crate::protocol::Member = serde_json::from_value(serde_json::json!({
                "id": id,
                "name": format!("User{i:03}"),
                "online": i < 20,
                "banned": i == 25,
                "left": i == 26,
            }))
            .expect("member fixture");
            members.insert(id, m);
        }
        let room_bans = vec!["m005".to_string(), "m030".to_string()];
        let rows = build_member_panel_rows(
            &members,
            &[],
            &room_bans,
            ThemeTokens::for_palette(crate::theme::PaletteId::Obsidian),
            Words::new(crate::i18n::Lang::En),
        );
        // 2 headers (ONLINE 19, OFFLINE 477) + 496 visible members (4 excluded: server banned, left, 2 room bans).
        assert_eq!(rows.len(), 498);
        match &rows[0] {
            MemberPanelRow::Header { label, first, .. } => {
                assert_eq!(label, "ONLINE · 19");
                assert!(*first);
            }
            _ => panic!("expected ONLINE header first"),
        }
        match &rows[20] {
            MemberPanelRow::Header { label, first, .. } => {
                assert_eq!(label, "OFFLINE · 477");
                assert!(!*first);
            }
            _ => panic!("expected OFFLINE header after 19 online members"),
        }
        assert!(
            !rows.iter().any(|r| matches!(r, MemberPanelRow::Member { member, .. } if member.id == "m005" || member.id == "m030")),
            "room-banned members must be excluded from the room's right members panel"
        );
    }
}
