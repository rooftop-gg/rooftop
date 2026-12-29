//! The media row: voice notes, translating a draft.
use super::*;
use crate::ui::pieces::button::icon_button;

/// The buttons beside the box: translate, emoji, GIF, sound, wizz.
pub(in super::super) fn composer_media_row(
    app: &RooftopApp,
    rc: &RoomCtx,
    id_for_wizz: String,
    wizz_cd: Option<u64>,
    show_sound: bool,
    show_wizz: bool,
    wizz_disabled: bool,
    wizz_tip: &'static str,
    show_translate: bool,
    draft_lang: Option<&'static str>,
    tr_menu_on: bool,
    btn_sz: f32,
    ico_sz: f32,
    gif_on: bool,
    emoji_on: bool,
    sound_on: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let RoomCtx { w, t, is_dm, .. } = *rc;
    let mut media_row = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(4.));
    if show_translate {
        let tr_rect = new_anchor_slot();
        let tr_rect_l = tr_rect.clone();
        let tr_rect_r = tr_rect.clone();
        let tr_busy = app.draft_translating;
        let tr_active = tr_menu_on || draft_lang.is_some();
        let tr_tip = match draft_lang.and_then(crate::translate::translate_lang_info) {
            Some(info) => {
                if app.store.lang == crate::i18n::Lang::En {
                    format!("Translate to {} (right-click: change)", info.native)
                } else {
                    format!("Traduire en {} (clic droit : changer)", info.native)
                }
            }
            None => w.t("Traduire ma réponse…", "Translate my reply…").to_string(),
        };
        let tr_aria = tr_tip.clone();
        let has_lang = draft_lang.is_some();
        media_row = media_row.child(draft_translate_button(
            draft_lang,
            tr_menu_on,
            btn_sz,
            ico_sz,
            t,
            tr_rect,
            tr_rect_l,
            tr_rect_r,
            tr_busy,
            tr_active,
            tr_tip,
            tr_aria,
            has_lang,
            cx,
        ));
    }
    let gifs_allowed = is_dm || app.server_info.as_ref().map_or(true, |i| i.gifs);
    if gifs_allowed {
        media_row = media_row.child(
            icon_button("chat-gif-btn", btn_sz, icon("gif", ico_sz, if gif_on { t.c(t.t1) } else { t.c(t.t2) }).group_hover("chat-gif-btn", |s| s.text_color(t.c(t.t1))), t.c(t.s3))
                .group("chat-gif-btn")
                .flex_shrink_0()
                .rounded(px(8.))
                .when(gif_on, |b| b.bg(t.c(t.s4)))
                .active(|s| s.bg(t.c(t.s4)))
                .transitions(motion::tr_btn)
                .tip_button("GIFs", t)
                .on_click(cx.listener(|this, ev: &gpui::ClickEvent, _, cx| {
                    if matches!(
                        this.active_modal,
                        Some(ModalKind::PickerBoard(BoardTab::Gifs))
                    ) && this.react_target.is_none()
                    {
                        this.close_active_modal(cx);
                    } else {
                        this.react_target = None;
                        this.open_picker_board_at(BoardTab::Gifs, Some(ev.position()), cx);
                    }
                })),
        );
    }
    media_row = media_row
        .child(
            icon_button("chat-emoji-btn", btn_sz, icon("smile", ico_sz, if emoji_on { t.c(t.t1) } else { t.c(t.t2) }).group_hover("chat-emoji-btn", |s| s.text_color(t.c(t.t1))), t.c(t.s3))
                .group("chat-emoji-btn")
                .flex_shrink_0()
                .rounded(px(8.))
                .when(emoji_on, |b| b.bg(t.c(t.s4)))
                .active(|s| s.bg(t.c(t.s4)))
                .transitions(motion::tr_btn)
                .tip_button(w.t("Émoji", "Emoji"), t)
                .on_click(cx.listener(|this, ev: &gpui::ClickEvent, _, cx| {
                    if matches!(
                        this.active_modal,
                        Some(ModalKind::PickerBoard(BoardTab::Emoji))
                    ) && this.react_target.is_none()
                    {
                        this.close_active_modal(cx);
                    } else {
                        this.react_target = None;
                        this.open_picker_board_at(BoardTab::Emoji, Some(ev.position()), cx);
                    }
                })),
        );
    if show_sound {
        media_row = media_row.child(
            icon_button("chat-sound-btn", btn_sz, icon("music", ico_sz, if sound_on { t.c(t.t1) } else { t.c(t.t2) }).group_hover("chat-sound-btn", |s| s.text_color(t.c(t.t1))), t.c(t.s3))
                .group("chat-sound-btn")
                .flex_shrink_0()
                .rounded(px(8.))
                .when(sound_on, |b| b.bg(t.c(t.s4)))
                .active(|s| s.bg(t.c(t.s4)))
                .transitions(motion::tr_btn)
                .tip_button("Soundbox", t)
                .on_click(cx.listener(|this, ev: &gpui::ClickEvent, _, cx| {
                    if matches!(
                        this.active_modal,
                        Some(ModalKind::PickerBoard(BoardTab::Soundbox))
                    ) {
                        this.close_active_modal(cx);
                    } else {
                        this.open_picker_board_at(BoardTab::Soundbox, Some(ev.position()), cx);
                    }
                })),
        );
    }
    if show_wizz {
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
    media_row
}

/// The box while a voice message records: the red dot, its length, cancel and send.
pub(in super::super) fn voice_note_recording_box(
    target_id: &String,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    mut box_div: gpui::Stateful<gpui::Div>,
    rec: &crate::voice_note::VoiceNoteRecorder,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let elapsed_str = crate::voice_note::format_voice_duration(rec.elapsed_secs());
    let send_target = target_id.clone();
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
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_voice_note(&send_target, is_dm, cx);
                }))
                .child(w.t("Envoyer", "Send")),
        );
    box_div
}

/// The button that translates one's reply, and the menu of its languages.
pub(in super::super) fn draft_translate_button(
    draft_lang: Option<&'static str>,
    tr_menu_on: bool,
    btn_sz: f32,
    ico_sz: f32,
    t: ThemeTokens,
    tr_rect: crate::ui::menu::AnchorBoundsSlot,
    tr_rect_l: crate::ui::menu::AnchorBoundsSlot,
    tr_rect_r: crate::ui::menu::AnchorBoundsSlot,
    tr_busy: bool,
    tr_active: bool,
    tr_tip: String,
    tr_aria: String,
    has_lang: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id("chat-translate-btn")
        .group("chat-translate-btn")
        .role(gpui::Role::Button)
        .aria_label(tr_aria)
        .relative()
        .flex_shrink_0()
        .min_w(px(btn_sz))
        .h(px(btn_sz))
        .px(if has_lang { px(6.) } else { px(0.) })
        .rounded(px(8.))
        .when(tr_menu_on, |b| b.bg(t.c(t.s4)))
        .when(!tr_menu_on && has_lang, |b| b.bg(t.ca(t.accent, 0x22)))
        .when(tr_busy, |b| b.opacity(0.55))
        .hover(|s| s.bg(t.c(t.s3)))
        .active(|s| s.bg(t.c(t.s4)))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .gap(px(4.))
        .cursor_pointer()
        .tooltip(tooltip_pill(tr_tip, t))
        .child(track_anchor_bounds(tr_rect))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                let has_text = !this.chat_input.read(cx).as_str().trim().is_empty();
                if has_lang && has_text && !this.draft_translating {
                    this.request_translate_draft(None, cx);
                } else if !this.draft_is_sealed() {
                    this.translate_lang_search_input.update(cx, |s, cx| s.emplace("", cx));
                    this.open_menu_from(
                        "draft-translate",
                        MenuKind::DraftTranslateLang,
                        tr_rect_l.get(),
                        ev.position,
                        true,
                    );
                    if this.open_menu.is_some() {
                        this.pending_focus = Some(this.translate_lang_search_input.focus_handle(cx));
                    }
                }
                cx.notify();
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                if this.draft_is_sealed() {
                    cx.notify();
                    return;
                }
                this.translate_lang_search_input.update(cx, |s, cx| s.emplace("", cx));
                this.open_menu_from(
                    "draft-translate",
                    MenuKind::DraftTranslateLang,
                    tr_rect_r.get(),
                    ev.position,
                    true,
                );
                if this.open_menu.is_some() {
                    this.pending_focus = Some(this.translate_lang_search_input.focus_handle(cx));
                }
                cx.notify();
            }),
        )
        .child(
            icon(
                "globe",
                ico_sz - 1.0,
                if tr_active { t.c(t.accent_soft) } else { t.c(t.t2) },
            )
            .group_hover("chat-translate-btn", |s| s.text_color(t.c(t.t1))),
        )
        .when_some(draft_lang, |b, code| {
            b.child(
                div()
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(code.to_ascii_uppercase()),
            )
        })
}
