//! The preview above the style: one's tile in a room, and two messages.

use gpui::{Div, FontWeight, div, prelude::*, px};

use crate::{
    i18n::{Lang, Words},
    profiles::{ChatFont, ChatStyle, Profile, adapt_text_color},
    theme::{BannerAmbiance, ThemeTokens},
    ui::{RooftopApp, settings::styled_preview::build_styled_preview_text},
};

pub(super) fn live_preview(
    app: &RooftopApp,
    editing: &Profile,
    shown_amb: BannerAmbiance,
    edit_style: &ChatStyle,
    w: Words,
    t: ThemeTokens,
) -> Div {
    let is_en = app.store.lang == Lang::En;
    let real_handle = app.account_handle();
    let av = app.profile_avatar_state(editing);
    let cur_font = edit_style.font.unwrap_or(ChatFont::Modern);

    let preview_sample_1 = if is_en {
        "Hold the line! *checks radar* (( brb ))"
    } else {
        "On tient la ligne ! *vérifie le radar* (( hrp ))"
    };
    let preview_sample_2 = if is_en { "lol let's go!" } else { "mdr let's go !" };
    let preview_primary_hex = shown_amb.code();
    let preview_name_hex = crate::profiles::readable_on(Some(&preview_primary_hex), t.is_light, &crate::profiles::chat_text_surfaces(&t, None));
    let preview_styled_1 = build_styled_preview_text(
        preview_sample_1,
        &preview_primary_hex,
        &edit_style,
        t,
    );
    let preview_styled_2 = build_styled_preview_text(
        preview_sample_2,
        &preview_primary_hex,
        &edit_style,
        t,
    );
    let voice_preview_name_hex = adapt_text_color(Some(&preview_primary_hex), t.is_light, Some(t.s0));
    let voice_preview_phrase = editing
        .mood
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| Some(w.preview_speaking().to_string()));
    let live_voice_tile = div()
        .w(px(136.))
        .flex_shrink_0()
        .p(px(9.))
        .rounded(px(11.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap(px(5.))
        .child(
            div()
                .w_full()
                .text_size(crate::theme::fsz(9.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(w.t("APERÇU EN SALON", "ROOM PREVIEW")),
        )
        .child(
            crate::ui::chrome::Avatar::user(av.clone(), 42.)
                .border(2., t.ca(shown_amb.0, 0xCC))
                .render(t),
        )
        .child(
            div()
                .max_w_full()
                .truncate()
                .text_xs()
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(voice_preview_name_hex))
                .child(editing.name.clone()),
        )
        .when_some(voice_preview_phrase, |col, phr| {
            col.child(
                div()
                    .max_w_full()
                    .truncate()
                    .text_size(crate::theme::fsz(10.))
                    .text_color(t.c(t.t3))
                    .child(phr),
            )
        });

    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .flex()
                .items_stretch()
                .gap(px(8.))
                .child(live_voice_tile)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .p(px(10.))
                        .rounded(px(11.))
                        .bg(t.c(t.s0))
                        .border_1()
                        .border_color(t.c(t.border_subtle))
                        .flex()
                        .flex_col()
                        .gap(px(0.))
                        .child(
                            div()
                                .px(px(8.))
                                .py(px(6.))
                                .flex()
                                .items_start()
                                .gap(px(10.))
                                .child(
                                    crate::ui::chrome::Avatar::user(av.clone(), 34.)
                                        .border(2., t.ca(shown_amb.0, 0xCC))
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
                                                .gap(px(6.))
                                                .child(
                                                    div()
                                                        .text_size(crate::theme::fsz(13.))
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(t.c(preview_name_hex))
                                                        .child(editing.name.clone()),
                                                )
                                                .when(!editing.name.eq_ignore_ascii_case(&real_handle), |r| {
                                                    r.child(
                                                        div()
                                                            .px(px(5.))
                                                            .py(px(1.))
                                                            .rounded(px(5.))
                                                            .bg(t.c(t.s2))
                                                            .text_size(crate::theme::fsz(10.))
                                                            .text_color(t.c(t.t3))
                                                            .child(format!("@{real_handle}")),
                                                    )
                                                })
                                                .child(div().text_size(crate::theme::fsz(10.5)).text_color(t.c(t.t3)).child("21:42")),
                                        )
                                        .child(
                                            div()
                                                .w_full()
                                                .min_w_0()
                                                .text_size(crate::theme::fsz(13.5))
                                                .text_color(t.c(t.t1))
                                                .when_some(cur_font.gpui_font(FontWeight::NORMAL, w.lang), |d, f| d.font(f))
                                                .child(preview_styled_1),
                                        ),
                                ),
                        )
                        .child(
                            div()
                                .px(px(8.))
                                .py(px(3.))
                                .flex()
                                .items_baseline()
                                .gap(px(10.))
                                .child(
                                    div()
                                        .flex_shrink_0()
                                        .w(px(34.))
                                        .flex()
                                        .justify_end()
                                        .text_size(crate::theme::fsz(10.))
                                        .text_color(t.ca(t.t3, 0x60))
                                        .child("21:42"),
                                )
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .text_size(crate::theme::fsz(13.5))
                                        .text_color(t.c(t.t1))
                                        .when_some(cur_font.gpui_font(FontWeight::NORMAL, w.lang), |d, f| d.font(f))
                        .child(preview_styled_2),
                ),
        ),
                ),
        )
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(px(6.))
                .child(
                    div()
                        .px(px(7.))
                        .py(px(2.))
                        .rounded(px(5.))
                        .bg(t.c(t.s0))
                        .border_1()
                        .border_color(t.c(t.border_subtle))
                        .text_size(crate::theme::fsz(10.5))
                        .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                        .text_color(t.c(t.t2))
                        .child("*action*"),
                )
                .child(
                    div()
                        .px(px(7.))
                        .py(px(2.))
                        .rounded(px(5.))
                        .bg(t.c(t.s0))
                        .border_1()
                        .border_color(t.c(t.border_subtle))
                        .text_size(crate::theme::fsz(10.5))
                        .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                        .text_color(t.c(t.t2))
                        .child(w.t("(( hrp ))", "(( ooc ))")),
                ),
        )
}
