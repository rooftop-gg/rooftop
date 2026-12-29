//! Beside the settings: the search, the six sections, and a few ways out.

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        RooftopApp, SettingsTab, motion, pieces::settings::hint,
        settings::search::settings_query_tokens,
    },
};
use crate::ui::pieces::badge::caps_title;

/// How many cards of each section the search keeps, in the order of the page.
pub(super) type Found = [usize; 6];

const SECTIONS: [(&str, SettingsTab, &str, u32); 6] = [
    ("stab-profile", SettingsTab::Profile, "user", 0x6554FA),
    ("stab-audio", SettingsTab::AudioVideo, "mic", 0x16A34A),
    ("stab-notifs", SettingsTab::Notifications, "bell", 0xF43F5E),
    ("stab-appear", SettingsTab::Appearance, "palette", 0xD97706),
    ("stab-agent", SettingsTab::Agent, "bot", 0x0EA5E9),
    ("stab-account", SettingsTab::Account, "lock", 0x6366F1),
];

/// A bar at the top of a narrow window, a column on the left of a wide one.
pub(super) fn nav(
    app: &RooftopApp,
    query: &str,
    found: Found,
    win_w: f32,
    narrow: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let names = [
        w.sec_profile(),
        w.sec_audio_video(),
        w.sec_notifications(),
        w.sec_appearance(),
        w.sec_agent(),
        w.sec_account(),
    ];
    let searching = !settings_query_tokens(query).is_empty();
    let items: Vec<_> = (0..SECTIONS.len())
        .map(|i| section(app, SECTIONS[i], names[i], searching, found[i], narrow, t, cx))
        .collect();
    if narrow { top_bar(app, items, w, t, cx) } else { side_column(app, items, win_w, w, t, cx) }
}

fn top_bar(
    app: &RooftopApp,
    items: Vec<Stateful<Div>>,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    div()
        .w_full()
        .px_3()
        .pt_2()
        .pb_2()
        .bg(t.shell_panel_bg(t.s0))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(back(w, t, cx))
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.settings()),
                ),
        )
        .child(
            div()
                .flex()
                .flex_wrap()
                .gap(px(5.))
                .children(items)
                .when(app.is_platform_staff, |row| {
                    row.child(
                        div()
                            .id("stab-admin-open")
                            .min_h(px(32.))
                            .py(px(5.))
                            .px(px(10.))
                            .gap(px(6.))
                            .rounded(px(9.))
                            .bg(t.ca(t.accent, 0x1A))
                            .border_1()
                            .border_color(t.ca(t.accent, 0x44))
                            .hover(|s| s.bg(t.ca(t.accent, 0x2A)))
                            .flex()
                            .items_center()
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_team_page(None);
                                cx.notify();
                            }))
                            .child(icon("shield", 13., t.c(t.accent)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(13.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.accent))
                                    .child("Admin"),
                            ),
                    )
                })
        )
}

fn side_column(
    app: &RooftopApp,
    items: Vec<Stateful<Div>>,
    win_w: f32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let scale = app.store.font_scale();
    let min_col = (224.0 * scale).min(win_w * 0.34);
    let max_col = (272.0 * scale).min(340.0).min(win_w * 0.36).max(min_col);
    div()
        .w(px((win_w * 0.22).clamp(min_col, max_col)))
        .flex_shrink_0()
        .h_full()
        .px_4()
        .py_5()
        .bg(t.shell_panel_bg(t.s0))
        .flex()
        .flex_col()
        .gap_4()
        .child(back(w, t, cx).self_start())
        .child(
            div()
                .pt_1()
                .px_2()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(
                    div()
                        .text_lg()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Profil & réglages", "Profile & settings")),
                )
                .child(hint(w.applies_now(), t)),
        )
        .child(
            div()
                .id("settings-nav-list")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap(px(4.))
                .children(items)
                .when(app.is_platform_staff, |col| {
                    col.child(
                        div()
                            .id("stab-admin-open")
                            .mt_2()
                            .w_full()
                            .min_h(px(42.))
                            .py(px(8.))
                            .px_2p5()
                            .gap_3()
                            .flex_shrink_0()
                            .rounded(px(10.))
                            .bg(t.ca(t.accent, 0x16))
                            .border_1()
                            .border_color(t.ca(t.accent, 0x44))
                            .hover(|s| s.bg(t.ca(t.accent, 0x26)))
                            .transitions(motion::tr_row)
                            .flex()
                            .items_center()
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.open_team_page(None);
                                cx.notify();
                            }))
                            .child(
                                div()
                                    .w(px(26.))
                                    .h(px(26.))
                                    .flex_shrink_0()
                                    .rounded(px(7.))
                                    .bg(t.c(t.accent))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .child(icon("shield", 13., rgb(0xFFFFFF))),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(crate::theme::fsz(13.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t1))
                                    .child("Administration"),
                            ),
                    )
                }),
        )
        .child(footer(app, w, t, cx))
}

/// A way to one section: while searching, with how many of its cards match.
#[allow(clippy::too_many_arguments)]
fn section(
    app: &RooftopApp,
    (id, tab, ico, colour): (&'static str, SettingsTab, &'static str, u32),
    label: &'static str,
    searching: bool,
    found: usize,
    narrow: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let active = !searching && app.settings_tab == tab;
    let dimmed = searching && found == 0;
    div()
        .id(id)
        .role(gpui::Role::Tab)
        .aria_label(label)
        .flex_shrink_0()
        .when(!narrow, |d| d.w_full().min_h(px(42.)).px_2p5().py(px(8.)).gap_3())
        .when(narrow, |d| d.min_h(px(34.)).px(px(10.)).py(px(5.)).gap(px(7.)))
        .rounded(px(10.))
        .border_1()
        .border_color(if active { t.hairline_strong() } else { rgba(0) })
        .bg(if active { t.c(t.chosen) } else { rgba(0) })
        .when(dimmed, |d| d.opacity(0.42))
        .hover(|s| s.bg(if active { t.c(t.chosen) } else { t.c(t.s2) }))
        .transitions(motion::tr_row)
        .flex()
        .items_center()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.in_dev_menu_open = false;
            this.out_dev_menu_open = false;
            if !this.settings_search_input.read(cx).as_str().is_empty() {
                this.settings_search_input.update(cx, |s, cx| s.emplace("", cx));
            }
            this.scroll_settings_to(tab);
            if tab == SettingsTab::AudioVideo {
                this.refresh_audio_devices();
            }
            if tab == SettingsTab::Account {
                this.fetch_devices_and_updates(cx);
            }
            cx.notify();
        }))
        .child(
            div()
                .w(px(26.))
                .h(px(26.))
                .rounded(px(7.))
                .bg(rgb(colour))
                .border_1()
                .border_color(rgba(0xFFFFFF26))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(icon(ico, 13., rgb(0xFFFFFF))),
        )
        .child(
            div()
                .when(!narrow, |d| d.flex_1().min_w_0())
                .text_size(crate::theme::fsz(13.5))
                .line_height(gpui::relative(1.25))
                .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                .text_color(if active { t.c(t.t1) } else { t.c(t.t2) })
                .child(label),
        )
        .when(searching && found > 0, |row| {
            row.child(
                div()
                    .px(px(7.))
                    .py(px(1.))
                    .rounded_full()
                    .bg(t.ca(t.accent, 0x22))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(format!("{found}")),
            )
        })
}

fn back(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    div()
        .id("settings-back")
        .px_2()
        .py_1()
        .rounded(px(7.))
        .hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1)))
        .flex()
        .items_center()
        .gap_2()
        .text_xs()
        .font_weight(FontWeight::MEDIUM)
        .text_color(t.c(t.t2))
        .cursor_pointer()
        .on_click(cx.listener(|this, _, _, cx| {
            this.leave_settings_if_needed();
            cx.notify();
        }))
        .child(icon("arrow-left", 14., t.c(t.t2)))
        .child(w.back())
}

/// At the bottom of the column: one's friend link, writing to us, what's new. Signing out is in the account.
fn footer(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let news_unread = app.has_unread_whats_new();
    div()
        .pt_3()
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            link("settings-nav-copy-link", "link", w.t("Copier mon lien d'ami", "Copy my friend link"), t).on_click(cx.listener(|this, _, _, cx| {
                this.copy_my_friend_link(cx);
                cx.notify();
            })),
        )
        .child(
            link("settings-nav-feedback", "message-square", w.feedback(), t).on_click(cx.listener(|this, _, window, cx| {
                this.open_feedback_modal(window, cx);
            })),
        )
        .child(
            div()
                .id("settings-nav-whatsnew")
                .w_full()
                .min_h(px(32.))
                .py(px(6.))
                .px(px(10.))
                .gap(px(8.))
                .rounded(px(8.))
                .hover(|s| s.bg(t.c(t.s2)))
                .transitions(motion::tr_row)
                .flex()
                .items_center()
                .justify_between()
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::MEDIUM)
                .text_color(if news_unread { t.c(t.t1) } else { t.c(t.t2) })
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.open_whats_new();
                    cx.notify();
                }))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(div().flex_shrink_0().child(icon("sparkles", 13., if news_unread { t.c(t.green) } else { t.c(t.t3) })))
                        .child(div().flex_1().min_w_0().child(w.whats_new())),
                )
                .child(
                    caps_title(format!("{}", crate::version::app_version()), t)
                        .flex_shrink_0()
                        .px(px(6.))
                        .py(px(1.))
                        .rounded(px(5.))
                        .bg(t.c(t.s2)),
                ),
        )
}

fn link(id: &'static str, ico: &'static str, label: &'static str, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .w_full()
        .min_h(px(32.))
        .py(px(6.))
        .px(px(10.))
        .rounded(px(8.))
        .hover(move |s| s.bg(t.c(t.s2)))
        .transitions(motion::tr_row)
        .flex()
        .items_center()
        .gap(px(8.))
        .text_size(crate::theme::fsz(12.5))
        .font_weight(FontWeight::MEDIUM)
        .text_color(t.c(t.t2))
        .cursor_pointer()
        .child(div().flex_shrink_0().child(icon(ico, 13., t.c(t.t3))))
        .child(div().flex_1().min_w_0().child(label))
}
