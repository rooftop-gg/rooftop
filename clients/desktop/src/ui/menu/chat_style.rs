//! Writing Style v2 popover opened from the composer `+` menu.
//! Sticky live preview + non-destructive Pause + header Reader toggle + shared 4-tab studio controls.

use gpui::{Context, Div, FontWeight, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    profiles::{ChatFont, ChatStyle, ChatStyleView, Profile, adapt_text_color, parse_hex},
    theme::ThemeTokens,
    ui::{
        At, RooftopApp, SettingsTab, chrome::Avatar,
        settings::{
            profile::style::{studio_controls, undo_style},
            styled_preview::build_styled_preview_text,
        },
    },
};
use super::pieces::Card;

struct Look {
    prof: Profile,
    style: ChatStyle,
    ring: u32,
    accent: u32,
}

pub(super) fn chat_style(
    app: &RooftopApp,
    card: Card,
    at: &At,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let prof = app.active_profile_for_context();
    let l = Look {
        style: app.effective_composer_style().unwrap_or_default(),
        ring: parse_hex(&prof.color).unwrap_or(t.accent),
        accent: adapt_text_color(Some(&prof.color), t.is_light, Some(t.s1)),
        prof,
    };
    card.child(
        div()
            .p(px(11.))
            .flex()
            .flex_col()
            .gap(px(9.))
            .child(title(app, &l, w, t, cx))
            .when(app.style_editor_reader_open, |el| el.child(reader_display(app, &l, w, t, cx)))
            .child(preview(app, at, &l, w, t, cx))
            .child(studio_controls("mcs", app, &l.prof, &l.style, l.accent, w, t, cx))
            .child(footer(w, t, cx)),
    )
}

fn title(app: &RooftopApp, l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let paused = l.style.paused == Some(true);
    let has_saved = l.style.has_saved_style();
    let has_undo = !app.style_editor_undo.is_empty();
    let reader_open = app.style_editor_reader_open;
    let pid_u = l.prof.id.clone();

    let mut actions = div().flex().items_center().gap(px(5.));
    if has_undo {
        actions = actions.child(
            div()
                .id("mcs-undo")
                .px(px(7.))
                .py(px(3.))
                .rounded(px(6.))
                .bg(t.c(t.s2))
                .hover(|s| s.bg(t.c(t.s3)))
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    undo_style(this, &pid_u, cx);
                }))
                .child("↶"),
        );
    }
    actions = actions.child(
        div()
            .id("mcs-reader-toggle")
            .px(px(7.))
            .py(px(3.))
            .rounded(px(6.))
            .bg(if reader_open { t.ca(l.accent, 0x2A) } else { t.c(t.s2) })
            .border_1()
            .border_color(if reader_open { t.c(l.accent) } else { t.c(t.border) })
            .flex()
            .items_center()
            .gap(px(4.))
            .text_size(crate::theme::fsz(11.))
            .text_color(t.c(t.t2))
            .cursor_pointer()
            .on_click(cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.style_editor_reader_open = !this.style_editor_reader_open;
                cx.notify();
            }))
            .child(icon("eye", 11., t.c(t.t2)))
            .child(w.t("Lecture", "View")),
    );
    if has_saved {
        actions = actions.child(
            div()
                .id("mcs-pause")
                .px(px(8.))
                .py(px(3.))
                .rounded(px(6.))
                .bg(if paused { t.ca(l.accent, 0x2A) } else { t.c(t.s2) })
                .border_1()
                .border_color(if paused { t.c(l.accent) } else { t.c(t.border) })
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.toggle_pause_writing_style();
                    cx.notify();
                }))
                .child(if paused { w.t("Reprendre", "Resume") } else { w.t("Pause", "Pause") }),
        );
    }

    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(div().w(px(7.)).h(px(7.)).rounded_full().bg(if paused { t.c(t.t3) } else { t.c(t.green) }))
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Style d'écriture", "Writing style")),
                ),
        )
        .child(actions)
}

fn preview(app: &RooftopApp, at: &At, l: &Look, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let typed_raw = app.writing_at(at).map(|wr| wr.input.read(cx).as_str().trim().to_string()).unwrap_or_default();
    let preview_txt = if typed_raw.is_empty() {
        w.t("On lance une game ce soir ?", "Ready for a match tonight?").to_string()
    } else {
        typed_raw.chars().take(72).collect()
    };
    let name_colour = crate::profiles::readable_on(Some(&l.prof.color), t.is_light, &crate::profiles::chat_text_surfaces(&t, None));
    let font = if l.style.paused == Some(true) {
        ChatFont::Modern
    } else {
        l.style.font.unwrap_or(ChatFont::Modern)
    };
    let words = build_styled_preview_text(&preview_txt, &l.prof.color, &l.style, t);
    div()
        .p(px(7.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border_subtle))
        .child(
            div()
                .px(px(6.))
                .py(px(4.))
                .flex()
                .items_start()
                .gap(px(8.))
                .child(
                    Avatar::user(app.profile_avatar_state(&l.prof), 26.)
                        .border(2.0, t.ca(l.ring, 0xCC))
                        .render(t),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(12.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(name_colour))
                                        .child(l.prof.name.clone()),
                                )
                                .when(l.style.paused == Some(true), |r| {
                                    r.child(
                                        div()
                                            .text_size(crate::theme::fsz(10.))
                                            .text_color(t.c(t.t3))
                                            .child(w.t("En pause", "Paused")),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .w_full()
                                .min_w_0()
                                .text_size(crate::theme::fsz(13.))
                                .text_color(t.c(t.t1))
                                .when_some(font.gpui_font(FontWeight::NORMAL, w.lang), |d, f| d.font(f))
                                .child(words),
                        ),
                ),
        )
}

fn reader_display(
    app: &RooftopApp,
    l: &Look,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = w.lang == Lang::En;
    let current = app.store.chat_style_view;
    let seg = |id: &'static str, view: ChatStyleView| {
        let on = current == view;
        div()
            .id(id)
            .flex_1()
            .min_h(px(26.))
            .px(px(6.))
            .py(px(4.))
            .rounded(px(7.))
            .bg(if on { t.ca(l.accent, 0x26) } else { t.c(t.s2) })
            .border_1()
            .border_color(if on { t.c(l.accent) } else { t.c(t.border) })
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(11.5))
            .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
            .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.store.chat_style_view = view;
                this.store.save();
                this.chat_list_remeasure = true;
                cx.notify();
            }))
            .child(view.label(is_en))
    };
    div()
        .p(px(8.))
        .rounded(px(9.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.ca(l.accent, 0x55))
        .flex()
        .flex_col()
        .gap(px(5.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(w.t("STYLES DES AUTRES", "OTHERS' STYLES")),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.))
                        .text_color(t.c(t.t3))
                        .child(w.t("Lecture seule", "Your view only")),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(5.))
                .child(seg("mcs-view-full", ChatStyleView::Full))
                .child(seg("mcs-view-subtle", ChatStyleView::Subtle))
                .child(seg("mcs-view-sober", ChatStyleView::Sober)),
        )
}

fn footer(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .pt(px(5.))
        .border_t_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(6.))
        .child(
            div()
                .text_size(crate::theme::fsz(10.5))
                .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                .text_color(t.c(t.t3))
                .child(w.t("*action* · (( hrp ))", "*action* · (( ooc ))")),
        )
        .child(
            div()
                .id("mcs-studio")
                .px(px(9.))
                .py(px(4.))
                .rounded(px(7.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.accent_soft)))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    let cur_id = this.active_profile_for_context().id;
                    this.load_editing_profile_inputs(&cur_id, cx);
                    this.open_settings(SettingsTab::Profile);
                    this.close_menu();
                    cx.notify();
                }))
                .child(w.t("Profil ›", "Profile ›")),
        )
}
