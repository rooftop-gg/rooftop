//! One's own menu: the status, the notifications, the mood, and the ways out.

use gpui::{
    Context, Div, Focusable, FontWeight, SharedString, Stateful, div, prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    store::PresenceStatus,
    theme::ThemeTokens,
    ui::{RooftopApp, SettingsTab, styled_text_input},
};
use super::pieces::{Card, RowSpec, clips_row, menu_head, menu_row, menu_sep, settings_row};

pub(super) fn status(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let active_prof = app.active_profile_for_context();
    let avatar = app.profile_avatar_image(&active_prof);
    let mood_live = app.mood_input.read(cx).as_str().trim().to_string();
    let subtitle = active_prof
        .mood
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| (!mood_live.is_empty()).then(|| mood_live.clone()))
        .or_else(|| (!app.store.mood.trim().is_empty()).then(|| app.store.mood.clone()));
    let auto_badge = app.auto_away_active.then(|| ("Auto".to_string(), t.amber));
    card = card.child(menu_head(avatar, "user", active_prof.name, subtitle, auto_badge, t));
    for (id, st, label, about, dot) in [
        ("mst-online", PresenceStatus::Online, w.status_online(), None, t.green),
        ("mst-away", PresenceStatus::Away, w.status_away(), None, t.amber),
        ("mst-busy", PresenceStatus::Busy, w.status_busy(), Some(w.status_busy_about()), t.red),
        ("mst-invisible", PresenceStatus::Invisible, w.status_invisible(), Some(w.status_invisible_about()), t.t3),
    ] {
        card = card.child(status_item(app, id, st, label, about, dot, t, cx));
    }
    card = card
        .child(pause(app, w, t, cx))
        .child(mood(app, &mood_live, w, t, cx))
        .child(menu_sep(t))
        .child(clips_row(app, "mst-clips", w.t("Clips & Enregistrements", "Clips & Recordings"), t, cx));
    if app.is_platform_staff {
        card = card.child(menu_row(
            RowSpec::new("mst-admin", "Staff").ico("shield"),
            t,
            |this, _, _| {
                this.close_menu();
                this.open_team_page(None);
            },
            cx,
        ));
    }
    card = card
        .child(settings_row("mst-settings", w.profile_and_settings(), SettingsTab::Profile, t, cx))
        .child(menu_sep(t));
    card.child(menu_row(
        RowSpec::new("mst-logout", w.t("Se déconnecter", "Log out"))
            .ico("log-out")
            .danger(),
        t,
        |this, _, cx| {
            this.close_menu();
            this.request_sign_out(cx);
        },
        cx,
    ))
}

/// One of the four statuses.
#[allow(clippy::too_many_arguments)]
fn status_item(
    app: &RooftopApp,
    id: &'static str,
    st: PresenceStatus,
    label: &str,
    hint: Option<&str>,
    dot: u32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let active = app.store.status == st;
    let bg = if active { t.c(t.chosen) } else { rgba(0) };
    div()
        .id(id)
        .w_full()
        .px(px(10.))
        .py(px(6.))
        .rounded(px(9.))
        .bg(bg)
        .hover(move |s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .justify_between()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.set_presence_status(st);
            this.close_menu();
            cx.notify();
        }))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(9.))
                .child(
                    div()
                        .w(px(10.))
                        .h(px(10.))
                        .rounded_full()
                        .when(st != PresenceStatus::Invisible, |d| d.bg(t.c(dot)))
                        .when(st == PresenceStatus::Invisible, |d| {
                            d.border_2().border_color(t.c(t.t3))
                        })
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(st == PresenceStatus::Busy, |d| {
                            d.child(div().w(px(6.)).h(px(2.)).rounded_full().bg(rgb(0xFFFFFF)))
                        }),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(label.to_string()),
                        )
                        .when_some(hint, |col, h| {
                            col.child(
                                div()
                                    .text_size(crate::theme::fsz(10.5))
                                    .text_color(t.c(t.t3))
                                    .child(h.to_string()),
                            )
                        }),
                ),
        )
        .when(active, |r| r.child(icon("check", 13., t.c(t.accent_soft))))
}

/// Silences every notification for a while; the others still see one online.
fn pause(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let mute_rem = app
        .store
        .notify_mute_remaining_label(crate::ui::now_ms(), app.store.lang == Lang::En);
    let mut mute_row = div().w_full().flex().items_center().gap(px(4.));
    for (id, label, dur_ms) in [
        ("gm-15m", "15m", 15 * 60_000u64),
        ("gm-1h", "1h", 3_600_000u64),
        ("gm-2h", "2h", 2 * 3_600_000u64),
        ("gm-8h", "8h", 8 * 3_600_000u64),
        ("gm-inf", "∞", u64::MAX),
    ] {
        mute_row = mute_row.child(
            div()
                .id(id)
                .flex_1()
                .h(px(24.))
                .rounded(px(6.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .hover(|s| s.bg(t.c(t.s3)).border_color(t.c(t.accent)))
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.set_global_notify_mute(Some(dur_ms), cx);
                    this.close_menu();
                    cx.notify();
                }))
                .child(label),
        );
    }
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(5.))
        .pt(px(6.))
        .px(px(6.))
        .child(div().w_full().h(px(1.)).bg(t.hairline()))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(6.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(if mute_rem.is_some() { t.c(t.amber) } else { t.c(t.t3) })
                        .child(icon("bell-off", 12., if mute_rem.is_some() { t.c(t.amber) } else { t.c(t.t3) }))
                        .child(match &mute_rem {
                            Some(r) => format!("{} ({r})", w.t("Notifs coupées", "Notifs muted")),
                            None => w.t("Couper les notifications", "Mute notifications").to_string(),
                        }),
                )
                .when(mute_rem.is_some(), |r| {
                    r.child(
                        div()
                            .id("gm-clear")
                            .px(px(7.))
                            .py(px(2.))
                            .rounded(px(6.))
                            .bg(t.ca(t.amber, 0x24))
                            .hover(|s| s.bg(t.ca(t.amber, 0x38)))
                            .cursor_pointer()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.amber))
                            .on_click(cx.listener(|this, _, _, cx| {
                                cx.stop_propagation();
                                this.set_global_notify_mute(None, cx);
                                this.close_menu();
                                cx.notify();
                            }))
                            .child(w.t("Réactiver", "Unmute")),
                    )
                }),
        )
        .child(mute_row)
}

/// One's mood: a face, a few words, and how long they stay.
fn mood(
    app: &RooftopApp,
    mood_live: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let has_mood = !mood_live.is_empty()
        || !app.store.mood.trim().is_empty()
        || !app.store.mood_emoji.trim().is_empty();
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(5.))
        .pt(px(6.))
        .px(px(4.))
        .child(
            div()
                .w_full()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(
                    div()
                        .w(px(38.))
                        .flex_shrink_0()
                        .overflow_hidden()
                        .child(
                            styled_text_input(
                                "popover-mood-emoji",
                                app.mood_emoji_input.downgrade(),
                                "😊",
                                t.c(t.input_well),
                                t.c(t.accent),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .w_full()
                            .h(px(32.))
                            .px(px(6.))
                            .py(px(6.))
                            .rounded(px(8.)),
                        ),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .overflow_hidden()
                        .child(
                            styled_text_input(
                                "popover-mood-input",
                                app.mood_input.downgrade(),
                                w.mood_placeholder(),
                                t.c(t.input_well),
                                t.c(t.accent),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .w_full()
                            .min_w_0()
                            .h(px(32.))
                            .px_2()
                            .py(px(6.))
                            .rounded(px(8.)),
                        ),
                )
                .when(has_mood, |row| {
                    row.child(
                        div()
                            .id("popover-mood-clear")
                            .flex_shrink_0()
                            .w(px(28.))
                            .h(px(32.))
                            .rounded(px(8.))
                            .bg(t.c(t.s3))
                            .hover(|s| s.bg(t.c(t.s4)))
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                cx.stop_propagation();
                                this.mood_input.update(cx, |s, cx| s.emplace("", cx));
                                this.mood_emoji_input.update(cx, |s, cx| s.emplace("", cx));
                                this.mood_expiry_choice = "never".to_string();
                                this.save_mood(cx);
                                this.pending_focus = Some(this.mood_input.focus_handle(cx));
                                cx.notify();
                            }))
                            .child(icon("x", 12., t.c(t.t2))),
                    )
                })
                .child(
                    div()
                        .id("popover-mood-save")
                        .flex_shrink_0()
                        .w(px(32.))
                        .h(px(32.))
                        .rounded(px(8.))
                        .bg(t.c(t.accent))
                        .hover(|s| s.bg(t.c(t.main_hover)))
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.save_mood(cx);
                            this.close_menu();
                            cx.notify();
                        }))
                        .child(icon("check", 14., rgb(0xFFFFFF))),
                ),
        )
        .child(mood_end(app, w, t, cx))
}

/// When the mood goes by itself.
fn mood_end(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .w_full()
        .flex()
        .flex_wrap()
        .gap(px(4.))
        .children(
            [
                ("30m", "30m"),
                ("1h", "1h"),
                ("4h", "4h"),
                ("today", w.t("Auj.", "Today")),
                ("never", w.t("Jamais", "Never")),
            ]
            .into_iter()
            .map(|(key, lbl)| {
                let active_exp = app.mood_expiry_choice == key;
                div()
                    .id(SharedString::from(format!("popover-mood-exp-{key}")))
                    .px(px(6.))
                    .py(px(2.))
                    .rounded(px(6.))
                    .bg(if active_exp { t.c(t.chosen) } else { t.c(t.s2) })
                    .hover(|s| s.bg(t.c(t.s3)))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(if active_exp { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(if active_exp { t.c(t.t1) } else { t.c(t.t3) })
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.mood_expiry_choice = key.to_string();
                        cx.notify();
                    }))
                    .child(lbl.to_string())
            }),
        )
}
