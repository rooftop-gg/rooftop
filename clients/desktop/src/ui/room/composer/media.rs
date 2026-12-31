//! What stands at the right of the bar: the boards, the wizz, the voice message, and the box while it records.
use super::*;

/// The GIFs, the emoji and the sounds, three ways into one board; the wizz; the voice message. What is not offered there
/// leaves no hole.
pub(in super::super) fn composer_media_row(
    app: &RooftopApp,
    cc: &ComposerCtx,
    wr: &Writing,
    look: &BarButtons,
    wizz_cd: Option<u64>,
    show_sound: bool,
    show_wizz: bool,
    wizz_disabled: bool,
    wizz_tip: &'static str,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let ComposerCtx { w, t, is_dm, .. } = *cc;
    let at = &cc.at;
    let open_tab = match app.active_modal {
        Some(ModalKind::PickerBoard(tab)) if app.picker_for == *at && app.react_target.is_none() && !app.soundbox_opened_from_voice => Some(tab),
        _ => None,
    };
    let board = |id: &'static str, sign: &'static str, label: &'static str, tab: BoardTab, cx: &mut Context<RooftopApp>| {
        let at = at.clone();
        bar_button(id, sign, look.size, look.sign, open_tab == Some(tab), label, t)
            .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| this.toggle_board(&at, tab, ev.position(), cx)))
    };
    let has_draft_lang = app
        .thread_key_at(at)
        .and_then(|scope| app.draft_translate_lang_for(&scope))
        .is_some();
    let show_translate_btn = app.translate_available() && !has_draft_lang;
    let translate_open = app
        .open_menu
        .as_ref()
        .is_some_and(|m| m.kind == MenuKind::DraftTranslateLang(at.clone()));
    let boards = div()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(4.))
        .child(track_anchor_bounds(wr.boards_rect.clone()))
        .when(app.gifs_available(), |el| el.child(board("chat-gif-btn", "gif", "GIFs", BoardTab::Gifs, cx)))
        .child(board("chat-emoji-btn", "smile", w.t("Émoji", "Emoji"), BoardTab::Emoji, cx))
        .when(show_sound, |el| el.child(board("chat-sound-btn", "music", "Soundbox", BoardTab::Soundbox, cx)));
    let (btn_sz, ico_sz) = (look.size, look.sign);
    let mut media_row = div().flex_shrink_0().flex().items_center().gap(px(4.));
    if show_translate_btn {
        let tr_rect = new_anchor_slot();
        let tr_rect_left = tr_rect.clone();
        let tr_rect_right = tr_rect.clone();
        let (at_left, at_right) = (at.clone(), at.clone());
        media_row = media_row.child(
            bar_button(
                "chat-translate-btn",
                "globe",
                look.size,
                look.sign,
                translate_open,
                w.t("Traduire ma réponse", "Translate my reply"),
                t,
            )
            .relative()
            .child(track_anchor_bounds(tr_rect))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.translate_reply(&at_left, tr_rect_left.get(), ev.position, cx);
                    cx.notify();
                }),
            )
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_draft_translate_menu(&at_right, tr_rect_right.get(), ev.position, cx);
                    cx.notify();
                }),
            ),
        );
    }
    media_row = media_row.child(boards);
    if show_wizz {
        let id_for_wizz = cc.id_for_wizz.clone();
        media_row = media_row.child(
            div()
                .id("chat-wizz-btn")
                .group("chat-wizz-btn")
                .flex_shrink_0()
                .min_w(px(btn_sz))
                .h(px(btn_sz))
                .px(if wizz_cd.is_some() { px(6.) } else { px(0.) })
                .rounded(px(8.))
                .opacity(if wizz_disabled { 0.4 } else { 1.0 })
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .justify_center()
                .gap(px(3.))
                .tip_button(wizz_tip, t)
                .when(!wizz_disabled, |b| {
                    b.hover(|s| s.bg(t.c(t.s3)))
                        .active(|s| s.bg(t.c(t.s4)))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.send_wizz(&id_for_wizz, is_dm);
                            cx.notify();
                        }))
                })
                .child(
                    icon("zap", ico_sz, t.c(t.t2)).when(!wizz_disabled, |ic| {
                        ic.group_hover("chat-wizz-btn", |s| {
                            s.text_color(t.c(t.t1))
                        })
                    }),
                )
                .when_some(wizz_cd, |b, secs| {
                    b.child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .child(format!("{secs}s")),
                    )
                }),
        );
    }
    let at_note = at.clone();
    media_row.child(
        bar_button("chat-voice-note", "mic", 30., look.mic_sign, false, w.t("Message vocal", "Voice message"), t)
            .on_click(cx.listener(move |this, _, _, cx| this.start_voice_note(&at_note, cx))),
    )
}

/// The box while a voice message records: the red dot, its length, cancel and send.
pub(in super::super) fn voice_note_recording_box(
    t: ThemeTokens,
    w: Words,
    mut box_div: gpui::Stateful<gpui::Div>,
    rec: &crate::voice_note::VoiceNoteRecorder,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let elapsed_str = crate::voice_note::format_voice_duration(rec.elapsed_secs());
    box_div = box_div
        .flex()
        .items_center()
        .gap(px(8.))
        .py(px(6.))
        .px(px(10.))
        .child(div().w(px(9.)).h(px(9.)).rounded_full().bg(t.c(t.red)))
        .child(
            div()
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(elapsed_str),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(11.5))
                .text_color(t.c(t.t3))
                .child("/ 2:00"),
        )
        .child(div().flex_1())
        .child(
            div()
                .id("vn-cancel")
                .role(gpui::Role::Button)
                .aria_label(w.t("Annuler", "Cancel"))
                .px(px(10.))
                .py(px(5.))
                .rounded(px(7.))
                .bg(t.c(t.s3))
                .hover(|s| s.bg(t.c(t.s4)))
                .cursor_pointer()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t2))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.cancel_voice_note(cx);
                }))
                .child(w.t("Annuler", "Cancel")),
        )
        .child(
            div()
                .id("vn-send")
                .role(gpui::Role::Button)
                .aria_label(w.t("Envoyer", "Send"))
                .px(px(11.))
                .py(px(5.))
                .rounded(px(7.))
                .bg(t.c(t.accent))
                .hover(|s| s.opacity(0.9))
                .cursor_pointer()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.send_voice_note(cx);
                }))
                .child(w.t("Envoyer", "Send")),
        );
    box_div
}
