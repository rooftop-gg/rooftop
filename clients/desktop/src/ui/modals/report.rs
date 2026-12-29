//! Reporting someone, or one of their messages.

use gpui::{Context, FontWeight, SharedString, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::{REPORT_DETAIL_MAX, REPORT_DETAIL_MIN},
    theme::ThemeTokens,
    ui::{ModalKind, RooftopApp, styled_text_input},
};
use crate::ui::pieces::modal::modal_box;
use crate::ui::pieces::button::icon_button;

pub(super) fn render_report_modal(
    app: &RooftopApp,
    account_id: &str,
    target_name: &str,
    message_id: Option<u64>,
    selected_reason: &str,
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let reasons: &[(&str, &str, &str)] = &[
        ("spam", "Spam ou arnaque", "Spam or scam"),
        ("hate", "Harcèlement ou haine", "Harassment or hate"),
        ("sexual", "Contenu inapproprié", "Inappropriate content"),
        ("violence", "Violence ou menaces", "Violence or threats"),
        ("child", "Danger pour un mineur", "Child safety"),
        ("other", "Autre problème", "Other issue"),
    ];

    let mut list = div().flex().flex_col().gap(px(6.));
    for &(code, fr, en) in reasons {
        let active = selected_reason == code;
        let aid = account_id.to_string();
        let tname = target_name.to_string();
        let code_owned = code.to_string();
        list = list.child(
            div()
                .id(SharedString::from(format!("rep-reason-{code}")))
                .px_3()
                .py(px(9.))
                .rounded(px(10.))
                .bg(if active { t.ca(t.red, 0x1E) } else { t.c(t.s2) })
                .border_1()
                .border_color(if active { t.c(t.red) } else { t.c(t.border) })
                .hover(|s| s.bg(if active { t.ca(t.red, 0x26) } else { t.c(t.s3) }))
                .flex()
                .items_center()
                .gap(px(10.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.active_modal = Some(ModalKind::Report {
                        account_id: aid.clone(),
                        target_name: tname.clone(),
                        message_id,
                        reason: code_owned.clone(),
                    });
                    cx.notify();
                }))
                .child(
                    div()
                        .w(px(16.))
                        .h(px(16.))
                        .rounded_full()
                        .border_1()
                        .border_color(if active { t.c(t.red) } else { t.c(t.t3) })
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(active, |dot| {
                            dot.child(div().w(px(8.)).h(px(8.)).rounded_full().bg(t.c(t.red)))
                        }),
                )
                .child(
                    div()
                        .text_xs()
                        .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::NORMAL })
                        .text_color(t.c(t.t1))
                        .child(w.t(fr, en)),
                ),
        );
    }

    let needs_detail = message_id.is_none();
    let raw_detail = app.report_detail_input.read(cx).as_str().to_string();
    let clean_detail: String = raw_detail
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(REPORT_DETAIL_MAX)
        .collect();
    let detail_len = clean_detail.chars().count();
    let submitting = app.report_submitting;
    let can_submit = !submitting && (!needs_detail || detail_len >= REPORT_DETAIL_MIN);
    let detail_counter_col = if detail_len > 0 && detail_len < REPORT_DETAIL_MIN {
        t.c(t.amber)
    } else {
        t.c(t.t3)
    };

    let aid_submit = account_id.to_string();
    let reason_submit = selected_reason.to_string();
    let detail_submit = if needs_detail { Some(clean_detail) } else { None };
    let subtitle = if message_id.is_some() {
        w.t(
            "Choisis la raison du signalement de ce message avant envoi à la modération.",
            "Choose a reason for reporting this message before sending it to moderation.",
        )
    } else {
        w.t(
            "Choisis la raison et précise brièvement ce qui s'est passé avant envoi à la modération.",
            "Choose a reason and briefly explain what happened before sending to moderation.",
        )
    };

    modal_box(430., max_w, t)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(icon("flag", 16., t.c(t.red_hi)))
                        .child(
                            div()
                                .text_base()
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(format!("{} {target_name}", w.t("Signaler", "Report"))),
                        ),
                )
                .child(
                    icon_button("rep-close-x", 28., icon("x", 14., t.c(t.t2)), t.c(t.s2))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Fermer", "Close"))
                        .rounded(px(8.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.report_submitting = false;
                            this.close_active_modal(cx);
                        })),
                ),
        )
        .child(div().text_xs().text_color(t.c(t.t2)).child(subtitle))
        .child(list)
        .when(needs_detail, |box_el| {
            box_el.child(
                div()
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
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .child(w.t("Que s'est-il passé ?", "What happened?")),
                            )
                            .child(
                                div()
                                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                                    .text_size(crate::theme::fsz(10.5))
                                    .text_color(detail_counter_col)
                                    .child(format!("{detail_len}/{REPORT_DETAIL_MAX}")),
                            ),
                    )
                    .child(
                        styled_text_input(
                            "rep-detail-in",
                            app.report_detail_input.downgrade(),
                            w.t(
                                "Explique brièvement (5 car. min)…",
                                "Briefly explain why (5 chars min)…",
                            ),
                            t.c(t.input_well),
                            t.hairline_strong(),
                            t.c(t.t1),
                            t.c(t.t3),
                        )
                        .w_full()
                        .rounded(px(9.)),
                    )
                    .when(detail_len < REPORT_DETAIL_MIN, |hint_box| {
                        hint_box.child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(w.t(
                                    "Précise brièvement la raison (5 caractères minimum).",
                                    "Please add a brief reason (5 characters minimum).",
                                )),
                        )
                    }),
            )
        })
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(7.))
                .px(px(10.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(t.ca(t.amber, 0x16))
                .border_1()
                .border_color(t.ca(t.amber, 0x45))
                .child(icon("alert-triangle", 13., t.c(t.amber)))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.))
                        .text_color(t.c(t.t2))
                        .child(w.t(
                            "Les faux signalements abusifs entraînent la suspension du compte.",
                            "False or abusive reports lead to account suspension.",
                        )),
                ),
        )
        .child(
            div()
                .pt_2()
                .flex()
                .justify_end()
                .gap_2()
                .child(
                    div()
                        .id("rep-cancel")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Annuler", "Cancel"))
                        .px_3()
                        .py_2()
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .hover(|s| s.bg(t.c(t.s3)))
                        .text_xs()
                        .text_color(t.c(t.t2))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.report_submitting = false;
                            this.close_active_modal(cx);
                        }))
                        .child(w.t("Annuler", "Cancel")),
                )
                .child(
                    div()
                        .id("rep-submit")
                        .aria_disabled(!can_submit)
                        .role(gpui::Role::Button)
                        .aria_label(if submitting {
                        w.t("Envoi…", "Sending…")
                    } else {
                        w.t("Envoyer le signalement", "Send report")
                    })
                        .px_4()
                        .py_2()
                        .rounded(px(8.))
                        .bg(t.c(t.red))
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .when(can_submit, |btn| {
                            btn.hover(|s| s.opacity(0.92))
                                .cursor_pointer()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.submit_report(
                                        &aid_submit,
                                        message_id,
                                        &reason_submit,
                                        detail_submit.clone(),
                                        cx,
                                    );
                                    cx.notify();
                                }))
                        })
                        .when(!can_submit, |btn| btn.opacity(0.45))
                        .child(if submitting {
                            w.t("Envoi…", "Sending…")
                        } else {
                            w.t("Envoyer le signalement", "Send report")
                        }),
                ),
        )
}
