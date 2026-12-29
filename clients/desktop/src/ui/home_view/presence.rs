//! Who is around: the rail of friends present, the nudge to call one.
use super::*;
use crate::ui::a11y::TipButton;
use crate::ui::pieces::badge::caps_title;
use crate::ui::pieces::button::{Kind, icon_button, sign_button};

/// Zone 1: Segmented horizontal Presence Rail — Option C:
/// Group 1 (`EN VOCAL · n`): distinct horizontal green-tinted voice capsules -> 1-click joins their room.
/// Group 2 (`EN LIGNE · n`): clean circular avatars (no green ring, neutral border + presence dot) -> 1-click opens DM, plus `+ Inviter`.
pub(super) fn render_presence_rail(
    app: &RooftopApp,
    default_base: &str,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let mut in_voice: Vec<&FriendPerson> = app
        .friends
        .iter()
        .filter(|f| {
            !is_system_friend(f)
                && f.room.as_deref().is_some_and(|r| !r.trim().is_empty())
        })
        .collect();
    in_voice.sort_by_key(|f| super::super::friend_shown_name(f).to_lowercase());

    let mut online: Vec<&FriendPerson> = app
        .friends
        .iter()
        .filter(|f| {
            !is_system_friend(f)
                && f.online
                && f.room.as_deref().is_none_or(|r| r.trim().is_empty())
        })
        .collect();
    online.sort_by_key(|f| super::super::friend_shown_name(f).to_lowercase());

    let mut offline: Vec<&FriendPerson> = app
        .friends
        .iter()
        .filter(|f| {
            !is_system_friend(f)
                && !f.online
                && f.room.as_deref().is_none_or(|r| r.trim().is_empty())
        })
        .collect();
    offline.sort_by_key(|f| super::super::friend_shown_name(f).to_lowercase());

    let has_voice = !in_voice.is_empty();
    let has_online = !online.is_empty();
    let has_offline = !offline.is_empty();

    let mut rail = div()
        .id("presence-rail")
        .flex_1()
        .min_w_0()
        .track_scroll(&app.presence_scroll)
        .overflow_x_scroll()
        .flex()
        .items_stretch()
        .gap(px(12.));

    // Group 1: `EN VOCAL · {n}` — distinct horizontal green-tinted capsule cards (1-click joins their room)
    if has_voice {
        let mut voice_row = div().flex().items_center().gap(px(10.));
        for f in &in_voice {
            let room_name = f.room.clone().unwrap_or_default();
            let base = f
                .base
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| default_base.to_string());
            let shown = super::super::friend_shown_name(f);
            let av = app.resolve_avatar_state(f.avatar.as_deref(), None, true, shown);
            let tip = if app.store.lang == crate::i18n::Lang::En {
                format!("Join {shown} in {room_name}")
            } else {
                format!("Rejoindre {shown} dans {room_name}")
            };
            let room_short = room_name.clone();
            voice_row = voice_row.child(
                div()
                    .id(SharedString::from(format!("pr-v-{}", f.id)))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .px(px(10.))
                    .py(px(6.))
                    .rounded(px(14.))
                    .bg(t.ca(t.green, 0x16))
                    .border_1()
                    .border_color(t.ca(t.green, 0x55))
                    .hover(|s| s.bg(t.ca(t.green, 0x24)))
                    .transitions(motion::tr_btn)
                    .cursor_pointer()
                    .tip_button(tip, t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.join_voice_in(&base, PendingVoice::Name(room_name.clone()));
                        cx.notify();
                    }))
                    .child(
                        div()
                            .flex_shrink_0()
                            .p(px(2.))
                            .rounded_full()
                            .border_2()
                            .border_color(t.c(t.green))
                            .child(crate::ui::chrome::Avatar::user(av, 38.).borderless().render(t)),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .justify_center()
                            .gap(px(2.))
                            .min_w_0()
                            .child(
                                div()
                                    .max_w(px(130.))
                                    .truncate()
                                    .text_size(crate::theme::fsz(12.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child(shown.to_string()),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(4.))
                                    .child(icon("volume-2", 11., t.c(t.green)))
                                    .child(
                                        div()
                                            .max_w(px(130.))
                                            .truncate()
                                            .text_size(crate::theme::fsz(11.))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(t.c(t.green))
                                            .child(room_short),
                                    ),
                            ),
                    ),
            );
        }

        rail = rail.child(
            div()
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap(px(7.))
                .child(
                    div()
                        .h(px(14.))
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .child(icon("volume-2", 10., t.c(t.green)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.green))
                                .child(format!("{} · {}", w.t("EN VOCAL", "IN VOICE"), in_voice.len())),
                        ),
                )
                .child(voice_row),
        );
    }

    // Vertical hairline divider between Group 1 and Group 2 when both groups are non-empty
    if has_voice && has_online {
        rail = rail.child(
            div()
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap(px(7.))
                .child(div().h(px(14.)))
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .items_center()
                        .child(div().w(px(1.)).h(px(44.)).bg(t.c(t.border)).mx(px(4.))),
                ),
        );
    }

    // Group 2: `EN LIGNE · {n}` (or just `+ Inviter` if 0 idle online friends)
    let mut online_row = div().flex().items_start().gap(px(12.));

    for f in &online {
        let fid = f.id.clone();
        let unread = f.unread;
        let shown = super::super::friend_shown_name(f);
        let av = app.resolve_avatar(f.avatar.as_deref(), true, shown);
        let st = app.presence_for_friend(f).status;
        let tip = f
            .mood
            .as_deref()
            .filter(|m| !m.trim().is_empty())
            .map(|m| format!("{shown} · {m}"))
            .unwrap_or_else(|| shown.to_string());
        online_row = online_row.child(
            div()
                .id(SharedString::from(format!("pr-o-{}", f.id)))
                .flex_shrink_0()
                .w(px(64.))
                .flex()
                .flex_col()
                .items_center()
                .gap(px(5.))
                .cursor_pointer()
                .tooltip(super::super::tooltip_pill(tip, t))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.open_dm(&fid);
                    cx.notify();
                }))
                .child(
                    div()
                        .relative()
                        .child(render_avatar(av, 46., st, false, false, t.c(t.s0), t))
                        .when(unread > 0, |el| {
                            el.child(
                                div()
                                    .absolute()
                                    .top(px(-2.))
                                    .right(px(-2.))
                                    .min_w(px(18.))
                                    .h(px(18.))
                                    .px(px(4.))
                                    .rounded_full()
                                    .bg(t.c(t.red))
                                    .border_2()
                                    .border_color(t.c(t.s0))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .text_size(crate::theme::fsz(10.))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .child(if unread > 99 { "99+".to_string() } else { unread.to_string() }),
                            )
                        }),
                )
                .child(
                    div()
                        .max_w(px(62.))
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t2))
                        .child(shown.to_string()),
                ),
        );
    }

    // Trailing circular "+ Inviter" tile on the rail
    online_row = online_row.child(
        div()
            .id("pr-invite")
            .flex_shrink_0()
            .w(px(64.))
            .flex()
            .flex_col()
            .items_center()
            .gap(px(5.))
            .cursor_pointer()
            .tip_button(w.t("Copier ton lien d'ami", "Copy your friend link"), t)
            .on_click(cx.listener(|this, _, _, cx| {
                this.copy_my_friend_link(cx);
                cx.notify();
            }))
            .child(
                div()
                    .w(px(46.))
                    .h(px(46.))
                    .rounded_full()
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .hover(|s| s.bg(t.c(t.s2)))
                    .transitions(motion::tr_btn)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon("user-plus", 17., t.c(t.t2))),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.c(t.t3))
                    .child(w.t("Inviter", "Invite")),
            ),
    );

    let mut online_group = div().flex_shrink_0().flex().flex_col().gap(px(7.));
    if has_online {
        online_group = online_group.child(
            caps_title(format!("{} · {}", w.t("EN LIGNE", "ONLINE"), online.len()), t)
                .h(px(14.))
                .flex()
                .items_center(),
        );
    } else if has_voice {
        // Keep vertical alignment with Group 1 when only `+ Inviter` is shown next to voice capsules
        online_group = online_group.child(div().h(px(14.)));
    }
    online_group = online_group.child(online_row);

    rail = rail.child(online_group);

    // Group 3: `HORS LIGNE · {n}` directly in the top Presence Rail (matching the web home)
    // so offline friends stay reachable at the top without scrolling past all rooms.
    if has_offline {
        rail = rail.child(
            div()
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap(px(7.))
                .child(div().h(px(14.)))
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .items_center()
                        .child(div().w(px(1.)).h(px(44.)).bg(t.c(t.border)).mx(px(4.))),
                ),
        );

        let mut offline_row = div().flex().items_start().gap(px(10.));
        for f in &offline {
            let fid = f.id.clone();
            let unread = f.unread;
            let shown = super::super::friend_shown_name(f);
            let av = app.resolve_avatar_state(f.avatar.as_deref(), None, true, shown);
            offline_row = offline_row.child(
                div()
                    .id(SharedString::from(format!("home-off-{}", f.id)))
                    .flex_shrink_0()
                    .w(px(56.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(5.))
                    .opacity(0.62)
                    .hover(|s| s.opacity(1.0))
                    .transitions(motion::tr_btn)
                    .cursor_pointer()
                    .tooltip(super::super::tooltip_pill(shown.to_string(), t))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.open_dm(&fid);
                        cx.notify();
                    }))
                    .child(
                        div()
                            .h(px(46.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(
                                div()
                                    .relative()
                                    .child(
                                        crate::ui::chrome::Avatar::user(av, 38.)
                                            .status(AvatarStatus::Offline, t.c(t.s0))
                                            .render(t),
                                    )
                                    .when(unread > 0, |el| {
                                        el.child(
                                            div()
                                                .absolute()
                                                .top(px(-2.))
                                                .right(px(-2.))
                                                .min_w(px(18.))
                                                .h(px(18.))
                                                .px(px(4.))
                                                .rounded_full()
                                                .bg(t.c(t.red))
                                                .border_2()
                                                .border_color(t.c(t.s0))
                                                .flex()
                                                .items_center()
                                                .justify_center()
                                                .text_size(crate::theme::fsz(10.))
                                                .font_weight(FontWeight::BOLD)
                                                .text_color(rgb(0xFFFFFF))
                                                .child(if unread > 99 {
                                                    "99+".to_string()
                                                } else {
                                                    unread.to_string()
                                                }),
                                        )
                                    }),
                            ),
                    )
                    .child(
                        div()
                            .max_w(px(54.))
                            .truncate()
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(t.c(t.t3))
                            .child(shown.to_string()),
                    ),
            );
        }

        rail = rail.child(
            div()
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap(px(7.))
                .child(
                    caps_title(format!("{} · {}", w.t("HORS LIGNE", "OFFLINE"), offline.len()), t)
                        .h(px(14.))
                        .flex()
                        .items_center()
                        .opacity(0.8),
                )
                .child(offline_row),
        );
    }

    let scroll = app.presence_scroll.clone();
    let arrows = app.presence_arrows;
    let entity = cx.entity().downgrade();
    let mut row = div().relative().w_full().flex().items_center();
    if arrows.0 || arrows.1 {
        row = row.child(rail_arrow(false, arrows.0, w, t, cx));
    }
    row = row.child(rail);
    if arrows.0 || arrows.1 {
        row = row.child(rail_arrow(true, arrows.1, w, t, cx));
    }
    // Check after layout as the window, the friends or the wheel offset can change.
    row.child(gpui::canvas(
        |_, _, _| (),
        move |_, _, _, cx| {
            let new = rail_arrows(&scroll, arrows.0 || arrows.1);
            if new != arrows {
                cx.defer(move |cx| {
                    let _ = entity.update(cx, |this, cx| {
                        this.presence_arrows = new;
                        cx.notify();
                    });
                });
            }
        },
    ).absolute().inset_0()).into_any_element()
}

fn rail_arrows(scroll: &gpui::ScrollHandle, visible: bool) -> (bool, bool) {
    // Account for both buttons before deciding whether the unadorned rail fits.
    if f32::from(scroll.max_offset().x) <= if visible { 64.5 } else { 0.5 } {
        return (false, false);
    }
    let x = -f32::from(scroll.offset().x);
    (x > 0.5, x + 0.5 < f32::from(scroll.max_offset().x))
}

fn rail_arrow(next: bool, enabled: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    if !enabled {
        return div().w(px(32.)).flex_shrink_0().into_any_element();
    }
    let (name, label) = if next {
        ("arrow-right", w.t("Amis suivants", "Next friends"))
    } else {
        ("arrow-left", w.t("Amis précédents", "Previous friends"))
    };
    icon_button(name, 32., icon(name, 16., t.c(t.t1)), t.c(t.accent))
        .flex_shrink_0()
        .rounded_full()
        .bg(t.c(t.s2))
        .tip_button(label, t)
        .on_click(cx.listener(move |this, _, _, cx| {
            let scroll = &this.presence_scroll;
            let x = rail_page(-f32::from(scroll.offset().x), scroll.bounds().size.width.into(),
                scroll.max_offset().x.into(), next);
            scroll.set_offset(gpui::point(px(-x), px(0.)));
            cx.notify();
        }))
        .into_any_element()
}

fn rail_page(x: f32, width: f32, max: f32, next: bool) -> f32 {
    let step = (width - 74.).max(74.);
    (x + if next { step } else { -step }).clamp(0., max)
}

#[test]
fn rail_keeps_one_friend_in_view_and_stops_at_both_ends() {
    assert_eq!(rail_page(0., 370., 600., true), 296.);
    assert_eq!(rail_page(500., 370., 600., true), 600.);
    assert_eq!(rail_page(40., 370., 600., false), 0.);
    assert_eq!(rail_page(0., 370., 0., true), 0.);
}

/// Compact inline proposal strip shown when user is NOT in voice, another live Hero room exists,
/// AND the user has idle online friends available to start a room with.
pub(super) fn render_avail_friends_nudge(
    app: &RooftopApp,
    avail_friends: &[&FriendPerson],
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let mut stack = div().flex().items_center();
    for (i, f) in avail_friends.iter().take(4).enumerate() {
        let av = app.resolve_avatar(f.avatar.as_deref(), true, super::super::friend_shown_name(f));
        let mut fc = div()
            .rounded_full()
            .border_2()
            .border_color(t.c(t.s1))
            .child(render_avatar(av, 28., app.presence_for_friend(f).status, false, false, t.c(t.s1), t));
        if i > 0 {
            fc = fc.ml(px(-8.));
        }
        stack = stack.child(fc);
    }
    let names: Vec<String> = avail_friends
        .iter()
        .take(3)
        .map(|f| super::super::friend_shown_name(f).to_string())
        .collect();
    let line = if avail_friends.len() == 1 {
        if app.store.lang == crate::i18n::Lang::En {
            format!("{} is free: start a room together?", names[0])
        } else {
            format!("{} est dispo : lancer un salon ensemble ?", names[0])
        }
    } else {
        let who = names_list(&names, w);
        if app.store.lang == crate::i18n::Lang::En {
            format!("{who} are free: start a room together?")
        } else {
            format!("{who} sont dispo : lancer un salon ensemble ?")
        }
    };
    let quick_name = if avail_friends.len() == 1 {
        if app.store.lang == crate::i18n::Lang::En {
            format!("Room with {}", names[0])
        } else {
            format!("Salon avec {}", names[0])
        }
    } else {
        w.t("Salon entre amis", "Friends room").to_string()
    };

    div()
        .id("home-avail-nudge")
        .w_full()
        .px(px(16.))
        .py(px(12.))
        .rounded(px(14.))
        .bg(t.shell_header_bg(t.s1))
        .border_1()
        .border_color(t.ca(t.accent, 0x40))
        .flex()
        .items_center()
        .justify_between()
        .flex_wrap()
        .gap(px(12.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .child(stack)
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .child(line),
                ),
        )
        .child(
            sign_button("home-avail-nudge-go", Kind::Accent, icon("plus", 13., rgb(0xFFFFFF)), w.t("Lancer un salon", "Start a room"), t)
                .h(px(32.))
                .px(px(13.))
                .rounded(px(9.))
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.5))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.create_quick_room(&quick_name, None, cx);
                })),
        )
        .into_any_element()
}
