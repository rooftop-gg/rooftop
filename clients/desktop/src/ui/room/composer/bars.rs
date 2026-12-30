//! The bars above the field: a request, who types, a reply, a long message.
use super::*;
use crate::ui::pieces::button::icon_button;

/// A conversation one was asked to open: accept, ignore or block, in place of the box.
pub(in super::super) fn dm_request_bar(
    t: ThemeTokens,
    w: Words,
    composer_pad_x: Pixels,
    composer_pad_b: Pixels,
    narrow: bool,
    req: crate::home::DmRequest,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    if req.mode.as_deref() == Some("history") {
        return div().px(composer_pad_x).py(px(12.)).text_color(t.c(t.t2))
            .child(w.t("Historique en lecture seule", "Read-only history")).into_any_element();
    }
    let acc_id = req.from.clone();
    let ign_id = req.from.clone();
    let blk_id = req.from.clone();
    div()
        .px(composer_pad_x)
        .pb(composer_pad_b)
        .pt(px(8.))
        .border_t_1()
        .border_color(t.hairline())
        .bg(t.c(t.s1))
        .flex()
        .items_center()
        .justify_between()
        .when(narrow, |el| el.flex_wrap())
        .gap_3()
        .child(
            div()
                .text_size(crate::theme::fsz(12.5))
                .text_color(t.c(t.t2))
                .child(format!(
                    "{} {}",
                    req.name,
                    w.t(
                        "souhaite vous envoyer un message (aperçu sans accusé de lecture).",
                        "wants to message you (read-only preview).",
                    )
                )),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .id("dm-req-accept")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Accepter", "Accept"))
                        .px_3()
                        .h(px(30.))
                        .rounded(px(8.))
                        .bg(t.btn_pri_bg())
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(gpui::white())
                        .flex()
                        .items_center()
                        .cursor_pointer()
                        .hover(|s| s.opacity(0.9))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.dm_request_action(&acc_id, "accept");
                            cx.notify();
                        }))
                        .child(w.t("Accepter", "Accept")),
                )
                .child(
                    div()
                        .id("dm-req-ignore")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Ignorer", "Ignore"))
                        .px_3()
                        .h(px(30.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.t1))
                        .flex()
                        .items_center()
                        .cursor_pointer()
                        .hover(|s| s.bg(t.c(t.s3)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.dm_request_action(&ign_id, "ignore");
                            cx.notify();
                        }))
                        .child(w.t("Ignorer", "Ignore")),
                )
                .child(
                    div()
                        .id("dm-req-block")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Bloquer", "Block"))
                        .px_3()
                        .h(px(30.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.ca(t.red, 0x55))
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.red))
                        .flex()
                        .items_center()
                        .cursor_pointer()
                        .hover(|s| s.bg(t.ca(t.red, 0x22)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.dm_request_action(&blk_id, "block");
                            cx.notify();
                        }))
                        .child(w.t("Bloquer", "Block")),
                ),
        )
        .into_any_element()
}

/// Who is typing, over the box, with the three bouncing dots.
pub(in super::super) fn composer_typing_bar(
    app: &RooftopApp,
    t: ThemeTokens,
    col: gpui::Div,
    line: String,
) -> gpui::Div {
    let animate_dots = app.last_window_focused;
    let dot = |idx: usize| -> AnyElement {
        let base = div()
            .w(px(4.5))
            .h(px(4.5))
            .rounded_full()
            .bg(t.c(t.accent_soft))
            .relative();
        if animate_dots {
            base.with_animation(
                ("typing-dot", idx as u64),
                motion::anim_typing_loop(),
                move |el, phase| {
                    let (op, lift) = motion::typing_dot_state(phase, idx);
                    el.opacity(op).top(px(-lift))
                },
            )
            .into_any_element()
        } else {
            base.opacity(0.8).into_any_element()
        }
    };
    col.child(
        div()
            .px_2()
            .h(px(18.))
            .flex()
            .items_center()
            .gap(px(6.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(3.))
                    .child(dot(0))
                    .child(dot(1))
                    .child(dot(2)),
            )
            .child(
                div()
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.c(t.accent_soft))
                    .child(line),
            )
            .with_animation("typingbar-fade", motion::anim_menu_in(), |el, d| {
                el.opacity(d)
            }),
    )
}

/// The line one answers, over the box, with the cross that lets it go.
pub(in super::super) fn composer_reply_bar(
    at: &At,
    quiet: Option<bool>,
    t: ThemeTokens,
    w: Words,
    rname: String,
    col: gpui::Div,
    rtext: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let ping_name = rname.clone();
    let (at_ping, at_cancel) = (at.clone(), at.clone());
    col.child(
        div()
            .px(px(10.))
            .py(px(6.))
            .rounded(px(10.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.c(t.border))
            .border_l_2()
            .border_color(t.c(t.accent))
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(icon("reply", 13., t.c(t.accent_soft)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(format!("{} {rname}", w.t("Réponse à", "Replying to"))),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(crate::theme::fsz(12.))
                            .text_color(t.c(t.t3))
                            .child(rtext),
                    ),
            )
            // like a reply ping: on, the one answered is told as by an @mention; off, struck.
            .when_some(quiet, |row, quiet| {
                row.child(
                    div()
                        .id("reply-ping")
                        .flex_none()
                        .px(px(6.))
                        .h(px(22.))
                        .rounded(px(6.))
                        .hover(|s| s.bg(t.c(t.s3)))
                        .flex()
                        .items_center()
                        .cursor_pointer()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(if quiet { t.c(t.t3) } else { t.c(t.accent) })
                        .when(quiet, |el| el.line_through())
                        .tooltip(tooltip_pill(
                            if quiet {
                                w.t("Cette réponse ne le prévient pas. Clique pour le prévenir.", "This reply does not notify them. Click to notify them.")
                            } else {
                                w.t("Cette réponse le prévient, comme une @mention. Clique pour ne pas le prévenir.", "This reply notifies them, like an @mention. Click to not notify them.")
                            },
                            t,
                        ))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if let Some(wr) = this.writing_at_mut(&at_ping) {
                                wr.reply_quiet = wr.reply_quiet.map(|q| !q);
                            }
                            cx.notify();
                        }))
                        .child(format!("@ {} {ping_name}", w.t("prévenir", "notify"))),
                )
            })
            .child(
                icon_button("reply-cancel", 22., icon("x", 12., t.c(t.t3)), t.c(t.s3))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Annuler", "Cancel"))
                    .rounded(px(6.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(wr) = this.writing_at_mut(&at_cancel) {
                            wr.reply_to = None;
                        }
                        this.auto_focus_chat = Some(at_cancel.clone());
                        cx.notify();
                    })),
            ),
    )
}

/// « 5 546 / 4 000 » over the box, and the way to send it whole.
pub(in super::super) fn long_message_bar(
    at: &At,
    t: ThemeTokens,
    w: Words,
    typed_len: usize,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let at = at.clone();
    div()
        .w_full()
        .flex()
        .items_center()
        .justify_end()
        .gap(px(10.))
        .pb(px(4.))
        .text_size(crate::theme::fsz(12.))
        .child(
            div()
                .text_color(t.c(t.red))
                .font_weight(FontWeight::SEMIBOLD)
                .child(w.count_of(typed_len, crate::protocol::MESSAGE_MAX)),
        )
        .child(
            div()
                .id("chat-send-txt")
                .px_2()
                .py(px(2.))
                .rounded(px(6.))
                .bg(t.c(t.s3))
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .hover(|s| s.bg(t.c(t.s4)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_long_as_text_file(&at, cx);
                }))
                .child(w.t("Envoyer en fichier texte", "Send as a text file")),
        )
}
