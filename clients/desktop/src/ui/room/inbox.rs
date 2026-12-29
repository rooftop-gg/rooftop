//! The inbox popover.
use super::*;
use crate::ui::pieces::button::icon_button;

/// Unified Inbox & Personal Bookmarks floating popover anchored top-right.
pub fn render_inbox_popover(
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let w = Words::new(app.store.lang);
    let active_tab = app.inbox_tab;
    let (tab_unread, tab_mentions) = app.inbox_unread_counts();

    let tab_btn = |id: &'static str, tab: crate::ui::InboxTab, label: &'static str, badge: u32, is_mention: bool| {
        let on = active_tab == tab;
        div()
            .id(id)
            .px(px(9.))
            .py(px(5.))
            .rounded(px(7.))
            .bg(if on { t.c(t.s3) } else { rgba(0x00000000) })
            .hover(|s| s.bg(t.c(t.s2)))
            .cursor_pointer()
            .flex()
            .items_center()
            .gap(px(5.))
            .text_size(crate::theme::fsz(12.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(if on { t.c(t.t1) } else { t.c(t.t3) })
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.inbox_tab = tab;
                this.refresh_inbox_mentions();
                cx.notify();
            }))
            .child(label)
            .when(badge > 0, |el| {
                let txt = if badge > 99 { "99+".to_string() } else { badge.to_string() };
                el.child(
                    div()
                        .min_w(px(16.))
                        .h(px(15.))
                        .px(px(4.))
                        .rounded_full()
                        .bg(if is_mention { t.c(t.red) } else { t.ca(t.t1, 0x22) })
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(if is_mention { rgb(0xFFFFFF) } else { t.c(t.t1) })
                        .child(txt),
                )
            })
    };

    let mut head = div()
        .w_full()
        .px(px(10.))
        .py(px(8.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(tab_btn("inbox-tab-unread", crate::ui::InboxTab::Unread, w.t("Non lus", "Unread"), tab_unread, false))
                .child(tab_btn("inbox-tab-mentions", crate::ui::InboxTab::Mentions, w.t("Mentions", "Mentions"), tab_mentions, true))
                .child(tab_btn("inbox-tab-bookmarks", crate::ui::InboxTab::Bookmarks, w.t("Favoris", "Bookmarks"), 0, false)),
        );

    if active_tab == crate::ui::InboxTab::Unread {
        head = head.child(
            div()
                .id("inbox-mark-all-read")
                .px(px(8.))
                .py(px(4.))
                .rounded(px(6.))
                .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
                .cursor_pointer()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t3))
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.mark_all_server_channels_read(cx);
                }))
                .child(w.t("Tout marquer lu", "Mark all read")),
        );
    }

    let mut body = div()
        .id("inbox-body-scroll")
        .flex_1()
        .min_h(px(80.))
        .max_h(px(390.))
        .overflow_y_scroll()
        .p(px(6.))
        .flex()
        .flex_col()
        .gap(px(3.));

    match active_tab {
        crate::ui::InboxTab::Unread => {
            let mut count = 0usize;
            for (cid, name, u) in app.inbox_unread_channels() {
                count += 1;
                let row_id = SharedString::from(format!("inbox-u-ch-{cid}"));
                let badge = if u > 99 { "99+".to_string() } else { u.to_string() };
                body = body.child(
                    div()
                        .id(row_id)
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.peek_room(&cid);
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(format!("# {name}")),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.s3))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(badge),
                        ),
                );
            }
            for f in &app.friends {
                if f.unread == 0 {
                    continue;
                }
                count += 1;
                let fid = f.id.clone();
                let badge = if f.unread > 99 { "99+".to_string() } else { f.unread.to_string() };
                body = body.child(
                    div()
                        .id(SharedString::from(format!("inbox-u-dm-{}", f.id)))
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.open_dm(&fid);
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(format!("@ {}", crate::ui::friend_shown_name(f))),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.s3))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(badge),
                        ),
                );
            }
            let me_id = app.home_me.as_deref().unwrap_or("");
            for g in &app.dm_groups {
                if g.unread == 0 {
                    continue;
                }
                count += 1;
                let gid = g.id.clone();
                let label = g.display_name(me_id);
                let label = if label.is_empty() {
                    w.t("Groupe", "Group").to_string()
                } else {
                    label
                };
                let badge = if g.unread > 99 { "99+".to_string() } else { g.unread.to_string() };
                body = body.child(
                    div()
                        .id(SharedString::from(format!("inbox-u-grp-{}", g.id)))
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.open_dm(&gid);
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(label),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.s3))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(badge),
                        ),
                );
            }
            for ask in &app.friend_asks {
                count += 1;
                let ask_name = ask.name.clone();
                body = body.child(
                    div()
                        .id(SharedString::from(format!("inbox-u-ask-{}", ask.id)))
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.show_friends_tab();
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(ask_name),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.s3))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t2))
                                .child(w.t("Demande d'ami", "Friend request")),
                        ),
                );
            }
            if count == 0 {
                body = body.child(
                    div()
                        .py(px(24.))
                        .px(px(12.))
                        .text_center()
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.t3))
                        .child(w.t("Aucun message non lu", "All caught up!")),
                );
            }
        }
        crate::ui::InboxTab::Mentions => {
            let mut count = 0usize;
            let mut shown = std::collections::HashSet::new();
            for (room, name, msg) in app.recent_mentions() {
                count += 1;
                shown.insert(msg.channel.as_str());
                let target = room.to_string();
                let id = msg.id;
                let snippet = msg.text.split_whitespace().collect::<Vec<_>>().join(" ");
                body = body.child(
                    div()
                        .id(SharedString::from(format!("inbox-mention-{id}")))
                        .flex_none().w_full().px(px(10.)).py(px(8.)).rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2))).cursor_pointer()
                        .flex().flex_col().gap(px(3.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.open_message(&target, id);
                            cx.notify();
                        }))
                        .child(div().truncate().text_xs().font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1)).child(format!("{} · # {name}", msg.name)))
                        .child(div().truncate().text_xs().text_color(t.c(t.t2)).child(snippet)),
                );
            }
            for (cid, name, m) in app.inbox_mention_channels() {
                if shown.contains(cid.as_str()) { continue; }
                count += 1;
                let row_id = SharedString::from(format!("inbox-m-ch-{cid}"));
                let badge = if m > 99 { "@ 99+".to_string() } else { format!("@ {m}") };
                body = body.child(
                    div()
                        .id(row_id)
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.peek_room(&cid);
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(format!("# {name}")),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.red))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(0xFFFFFF))
                                .child(badge),
                        ),
                );
            }
            for (slug, name, url, m) in app.inbox_other_space_mentions() {
                count += 1;
                let badge = if m > 99 { "@ 99+".to_string() } else { format!("@ {m}") };
                let label = if name.trim().is_empty() { slug.clone() } else { name };
                body = body.child(
                    div()
                        .id(SharedString::from(format!("inbox-m-sp-{slug}")))
                        .w_full()
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.c(t.s2)))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.inbox_open = false;
                            this.open_space(url.clone());
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .child(icon(if slug == "hub" { "globe" } else { "users" }, 13., t.c(t.t3)))
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(crate::theme::fsz(12.5))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(t.c(t.t1))
                                        .child(label),
                                ),
                        )
                        .child(
                            div()
                                .px(px(6.))
                                .py(px(1.5))
                                .rounded_full()
                                .bg(t.c(t.red))
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(0xFFFFFF))
                                .child(badge),
                        ),
                );
            }
            if count == 0 {
                body = body.child(
                    div()
                        .py(px(24.))
                        .px(px(12.))
                        .text_center()
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.t3))
                        .child(w.t("Aucune mention récente", "No recent mentions")),
                );
            }
        }
        crate::ui::InboxTab::Bookmarks => {
            if app.store.bookmarks.is_empty() {
                body = body.child(
                    div()
                        .py(px(24.))
                        .px(px(14.))
                        .text_center()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "Aucun favori enregistré. Clic droit sur un message → Enregistrer dans les favoris.",
                            "No bookmarks yet. Right-click a message → Save bookmark.",
                        )),
                );
            } else {
                for (idx, bm) in app.store.bookmarks.iter().enumerate() {
                    let go_space = bm.space_base.clone();
                    let go_chan = bm.channel_id.clone();
                    let go_msg = bm.msg_id;
                    let go_dm = bm.is_dm;
                    let del_space = bm.space_base.clone();
                    let del_chan = bm.channel_id.clone();
                    let del_msg = bm.msg_id;
                    let chan_lbl = if bm.is_dm {
                        bm.channel_name.clone()
                    } else {
                        format!("# {}", bm.channel_name)
                    };
                    body = body.child(
                        div()
                            .w_full()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(
                                div()
                                    .id(SharedString::from(format!("inbox-bm-go-{idx}")))
                                    .flex_1()
                                    .min_w_0()
                                    .px(px(10.))
                                    .py(px(7.))
                                    .rounded(px(8.))
                                    .hover(|s| s.bg(t.c(t.s2)))
                                    .cursor_pointer()
                                    .flex()
                                    .flex_col()
                                    .gap(px(2.))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.inbox_open = false;
                                        if go_dm {
                                            this.jump_to_dm_message(&go_chan, go_msg);
                                        } else if go_space.is_empty()
                                            || this.active_server_url.eq_ignore_ascii_case(&go_space)
                                        {
                                            this.open_message(&go_chan, go_msg);
                                        } else {
                                            this.open_msg_toast_target(
                                                false,
                                                &go_chan,
                                                Some(&go_space),
                                                Some(go_msg),
                                            );
                                        }
                                        cx.notify();
                                    }))
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(6.))
                                            .child(
                                                div()
                                                    .text_size(crate::theme::fsz(12.))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(t.c(t.t1))
                                                    .child(bm.author.clone()),
                                            )
                                            .child(
                                                div()
                                                    .flex_1()
                                                    .min_w_0()
                                                    .truncate()
                                                    .text_size(crate::theme::fsz(11.))
                                                    .text_color(t.c(t.t3))
                                                    .child(chan_lbl),
                                            ),
                                    )
                                    .child(
                                        div()
                                            .w_full()
                                            .truncate()
                                            .text_size(crate::theme::fsz(12.))
                                            .text_color(t.c(t.t2))
                                            .child(bm.text.clone()),
                                    ),
                            )
                            .child(
                                icon_button(SharedString::from(format!("inbox-bm-del-{idx}")), 24., icon("x", 12., t.c(t.t3)), t.c(t.s3))
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Retirer", "Remove"))
                                    .flex_shrink_0()
                                    .rounded(px(6.))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.remove_bookmark(&del_space, &del_chan, del_msg, cx);
                                    })),
                            ),
                    );
                }
            }
        }
    }

    div()
        .id("inbox-backdrop")
        .occlude()
        .absolute()
        .inset_0()
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.inbox_open = false;
                cx.notify();
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.inbox_open = false;
                cx.notify();
            }),
        )
        .child(
            div()
                .id("inbox-popover")
                .occlude()
                .absolute()
                .top(px(44.))
                .right(px(14.))
                .w(px(368.))
                .rounded(px(12.))
                .bg(t.c(t.s1))
                .border_1()
                .border_color(t.hairline_strong())
                .shadow(vec![BoxShadow {
                    color: rgba(0x00000066).into(),
                    offset: point(px(0.), px(14.)),
                    blur_radius: px(32.),
                    spread_radius: px(0.),
                    inset: false,
                }])
                .overflow_hidden()
                .flex()
                .flex_col()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                .child(head)
                .child(body)
                .child(crate::ui::menu::track_overlay_cutout(
                    app.overlay_cutouts.clone(),
                    12.0,
                )),
        )
        .into_any_element()
}
