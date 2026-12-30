//! A line's frame: its author, what it answers or forwards, its thread, its edit field.
use super::*;

/// The author's name, badges and time over the first line of a group.
pub(in super::super) fn add_author_header(
    app: &RooftopApp,
    m: &UnifiedMsg,
    hhmm: &String,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    target_id: &String,
    mid: u64,
    mut body_col: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let author_has_member = !is_dm && app.members.contains_key(&m.author_id);
    let author_mid_l = m.author_id.clone();
    let author_mid_r = m.author_id.clone();
    let author_cid_r = target_id.clone();
    let author_el = div()
        .id(SharedString::from(format!("msg-author-{mid}")))
        .text_size(crate::theme::fsz(13.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(m.author_color)
        .when(author_has_member, |el| {
            el.cursor_pointer()
                .hover(|s| s.underline())
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_user_profile(Some(author_mid_l.clone()), None, cx);
                    }),
                )
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_at(
                            format!("member-{author_mid_r}"),
                            MenuKind::Member {
                                member_id: author_mid_r.clone(),
                                channel_id: author_cid_r.clone(),
                            },
                            ev.position,
                            false,
                        );
                        cx.notify();
                    }),
                )
        })
        .child(m.author_name.clone());
    let hook_col = m.webhook.as_ref().map(|wh| {
        wh.color
            .as_deref()
            .and_then(|s| u32::from_str_radix(s.trim().trim_start_matches('#'), 16).ok())
            .unwrap_or(t.accent)
    });
    let alt_handle = m
        .persona
        .as_ref()
        .and_then(|p| p.handle.as_deref())
        .filter(|h| !h.trim().is_empty() && !h.eq_ignore_ascii_case(&m.author_name))
        .map(|h| format!("@{h}"));
    body_col = body_col.child(
        div()
            .flex()
            .items_center()
            .gap(px(7.))
            .child(author_el)
            .when(m.is_official, |r| r.child(render_official_badge(w, t)))
            .when(!m.is_official && m.is_bot, |r| r.child(render_bot_badge(t)))
            .when(!m.is_official && m.is_rooftop_team, |r| {
                r.child(render_team_badge(w, t))
            })
            .when_some(hook_col, |r, col| {
                r.child(
                    div()
                        .px(px(5.))
                        .py(px(1.))
                        .rounded(px(4.))
                        .bg(t.ca(col, 0x22))
                        .border_1()
                        .border_color(t.ca(col, 0x55))
                        .text_size(crate::theme::fsz(9.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(col))
                        .child("WEBHOOK"),
                )
            })
            .when_some(alt_handle, |r, h| {
                r.child(
                    div()
                        .px(px(5.))
                        .py(px(1.))
                        .rounded(px(5.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(h),
                )
            })
            .when(m.at > 0, |r| {
                r.child(
                    div()
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.t3))
                        .child(hhmm.clone()),
                )
            })
            .when(m.edited, |r| {
                r.child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.ca(t.t3, 0xB0))
                        .child(w.t("(modifié)", "(edited)")),
                )
            }),
    );
    body_col
}

/// The field in place of a line's words while one changes them: Enter saves, Escape leaves.
/// Uses the isolated `ChatInputView` (`msg_edit_view`) with a persistent `ScrollHandle` so
/// keystrokes never rebuild the whole message list or oscillate scroll on long multiline edits.
pub(in super::super) fn message_edit_field(
    at: &At,
    wr: &Writing,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let (at_up, at_cancel, at_save) = (at.clone(), at.clone(), at.clone());
    div()
        .id("msg-edit-box")
        .role(gpui::Role::Region)
        .aria_label(w.t("Modification du message", "Message edit"))
        .mt(px(2.))
        .flex()
        .flex_col()
        .gap(px(4.))
        .on_mouse_down(MouseButton::Left, |_, _, cx| {
            cx.stop_propagation();
        })
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(move |this, _, _, cx| {
                let stirs = this.writing_at(&at_up).is_some_and(|wr| {
                    let txt = wr.edit_input.read(cx).as_str();
                    wr.mention_was_open || txt.contains('@') || txt.contains('#') || txt.contains(':')
                });
                if stirs {
                    cx.notify();
                }
            }),
        )
        .child(
            div()
                .relative()
                .w_full()
                .min_w_0()
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(t.c(t.accent))
                .child(wr.edit_view.clone())
                .child(track_anchor_bounds(wr.edit_rect.clone())),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t3))
                .child(w.t("Échap pour", "Escape to"))
                .child(
                    div()
                        .id("msg-edit-cancel")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Annuler la modification", "Cancel edit"))
                        .text_color(t.c(t.accent_soft))
                        .cursor_pointer()
                        .hover(|s| s.text_color(t.c(t.t1)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.cancel_msg_edit(&at_cancel);
                            cx.notify();
                        }))
                        .child(w.t("annuler", "cancel")),
                )
                .child(w.t("· Entrée pour", "· Enter to"))
                .child(
                    div()
                        .id("msg-edit-save")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Enregistrer la modification", "Save edit"))
                        .text_color(t.c(t.accent_soft))
                        .cursor_pointer()
                        .hover(|s| s.text_color(t.c(t.t1)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.save_msg_edit(&at_save, cx);
                            cx.notify();
                        }))
                        .child(w.t("enregistrer", "save")),
                ),
        )
}


/// The line answered, over the answer, with its L-shaped spine; a click leads to it.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn add_reply_reference(
    app: &mut RooftopApp,
    c: &ChatCtx,
    t: ThemeTokens,
    w: Words,
    mid: u64,
    mut msg_row: gpui::Stateful<gpui::Div>,
    r: &ReplyRef,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let ref_target_id = r.id;
    let gone = r.gone == Some(true);
    let snip: String = resolve_reply_text(r, &c.unified).chars().take(72).collect();
    let thumb_el = (!gone)
        .then(|| resolve_reply_image_id(r, &c.unified))
        .flatten()
        .map(|fid| render_reply_thumb(app, false, fid, 18., t));
    let snip_el = render_reply_snippet(
        mid,
        &snip,
        gone,
        12.,
        &c.my_aliases,
        &c.known_mention_names,
        t,
        w,
        cx,
    );
    msg_row = msg_row.child(
        div()
            .id(SharedString::from(format!("repref-{mid}")))
            .pl(px(16.))
            .pr(px(6.))
            .h(px(22.))
            .rounded(px(6.))
            .flex()
            .items_center()
            .gap(px(6.))
            .when(!gone, |el| {
                el.cursor_pointer()
                    .hover(|s| s.bg(t.ca(t.s3, 0x99)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.jump_to_chat_message(ref_target_id);
                        cx.notify();
                    }))
            })
            // L-shaped connector spine matching Electron `.replyref::before`
            .child(
                div()
                    .flex_shrink_0()
                    .w(px(16.))
                    .h(px(10.))
                    .mt(px(6.))
                    .border_l_2()
                    .border_t_2()
                    .border_color(t.c(t.s4))
                    .rounded_tl(px(6.)),
            )
            .child(icon("reply", 11., t.c(t.accent_soft)))
            .child(
                div()
                    .flex_shrink_0()
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t2))
                    .child(r.name.clone()),
            )
            .when_some(thumb_el, |el, th| el.child(th))
            .child(snip_el),
    );
    msg_row
}
