//! The bottom of a room's or a conversation's text: the box one writes in, or why one cannot write here.
use super::*;

// One file per subject (they were here: what was private is pub(super)).
mod suggestions;
mod files;
mod media;
mod bars;
pub(super) use self::{
    suggestions::*,
    files::*,
    media::*,
    bars::*,
};
use crate::ui::pieces::button::icon_button;

/// Under this width of the bar, its field takes the whole first line and the buttons go below; from it on, one line.
/// The site has the same (`chat/composer.css`).
const ONE_LINE_W: f32 = 560.;

/// What the bottom of a text needs to draw itself: the same bar in Messages, a room, a call and a bubble.
pub(super) struct ComposerCtx {
    pub at: At,
    pub is_dm: bool,
    pub target_id: String,
    pub text_channel_id: String,
    pub id_for_wizz: String,
    pub w: Words,
    pub t: ThemeTokens,
    pub is_universal_lobby: bool,
    pub show_sound: bool,
    pub show_wizz: bool,
    /// The bar itself, its border included: it alone says how the bar stands.
    pub bar_w: f32,
    pub pad_x: Pixels,
    pub pad_b: Pixels,
    /// Kept to a reading column in the middle of a wide window.
    pub centred: bool,
    /// Whom one writes to, said in the empty field of a bubble: several can be open.
    pub to: Option<String>,
}

impl ComposerCtx {
    fn stacked(&self) -> bool {
        self.bar_w < ONE_LINE_W
    }
}

/// The bottom of the text: the box one writes in with its buttons (or why one cannot write),
/// plus an optional floating autocomplete overlay (`@mention`, `#channel`, `:emoji:`) mounted
/// over the message scroll area so opening suggestions never resizes or shifts the chat list.
pub(super) fn render_composer(
    app: &mut RooftopApp,
    cc: &ComposerCtx,
    may_write: bool,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> (AnyElement, Option<AnyElement>) {
    let ComposerCtx { is_dm, w, t, show_wizz, show_sound, pad_x: composer_pad_x, pad_b: composer_pad_b, .. } = *cc;
    let (at, target_id, text_channel_id) = (&cc.at, &cc.target_id, &cc.text_channel_id);
    let typing_key = if is_dm { target_id } else { text_channel_id };
    let typers = app.typing_names_for(typing_key);
    let typing_line = match typers.len() {
        0 => None,
        1 => Some(format!("{} {}…", typers[0], w.t("écrit", "is typing"))),
        2 => Some(format!(
            "{} {} {} {}…",
            typers[0],
            w.t("et", "and"),
            typers[1],
            w.t("écrivent", "are typing")
        )),
        _ => Some(w.t("Plusieurs personnes écrivent…", "Several people are typing…").to_string()),
    };

    // `@mention`, `#channel`, and `:shortcode:` live autocomplete popup (supports both composer and inline message edit)
    let suggestions_for_edit = app.suggestion_field(at, window, cx).is_some_and(|(_, for_edit)| for_edit);
    let (mention_at, mention_candidates) = if may_write {
        app.active_mention_candidates(at, window, cx)
    } else {
        (None, Vec::new())
    };
    let mention_open = mention_at.is_some() && !mention_candidates.is_empty();
    let (channel_at, channel_candidates) = if may_write && !mention_open {
        app.active_channel_candidates(at, window, cx)
    } else {
        (None, Vec::new())
    };
    let channel_open = channel_at.is_some() && !channel_candidates.is_empty();
    let (emoji_at, emoji_suggestions) = if may_write && !mention_open && !channel_open {
        app.active_emoji_suggestions(at, window, cx)
    } else {
        (None, Vec::new())
    };
    let emoji_open = emoji_at.is_some() && !emoji_suggestions.is_empty();
    let list_open = mention_open || channel_open || emoji_open;
    let font_scale = app.store.font_scale();
    let mut mention_index = 0;
    if let Some(wr) = app.writing_at_mut(at) {
        wr.mention_was_open = list_open;
        mention_index = wr.mention_index;
        if wr.editing.is_some() {
            let edit_focused = wr.edit_input.focus_handle(cx).is_focused(window);
            let win_active = window.is_window_active();
            wr.edit_view.update(cx, |view, cx| {
                view.sync(
                    w.t("Modifier le message", "Edit message"),
                    font_scale,
                    suggestions_for_edit && list_open,
                    edit_focused,
                    win_active,
                    t.c(t.t1),
                    t.c(t.t3),
                    t.ca(t.accent, 0x55),
                    cx,
                );
            });
        }
    }
    let mention_pick = if mention_open {
        mention_index.min(mention_candidates.len() - 1)
    } else if channel_open {
        mention_index.min(channel_candidates.len() - 1)
    } else if emoji_open {
        mention_index.min(emoji_suggestions.len() - 1)
    } else {
        0
    };

    let wizz_key = RooftopApp::translate_scope_key(is_dm, target_id);
    let wizz_cd = app.wizz_cooldown_secs(&wizz_key);
    let (wizz_tip, wizz_ready) = if is_dm { app.wizz_state(target_id, w) } else { (w.t("Envoyer un wizz", "Send a nudge"), wizz_cd.is_none()) };
    let wizz_disabled = !wizz_ready;

    // Paused here: one reads, neither writes nor talks, until it lifts itself.
    let paused_left = if is_dm { None } else { app.my_pause_left(target_id) };
    let pending_dm_req = if is_dm {
        app.dm_requests.iter().find(|r| r.from == *target_id && r.mode.as_deref() != Some("compose")).cloned()
    } else {
        None
    };
    let mut suggestion_overlay: Option<AnyElement> = None;
    let composer: AnyElement = if let Some(req) = pending_dm_req {
        dm_request_bar(t, w, composer_pad_x, composer_pad_b, cc.stacked(), req, cx)
    } else if let Some(left) = paused_left {
        div()
            .px(composer_pad_x)
            .pb(composer_pad_b)
            .pt(px(6.))
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .text_color(t.c(t.t3))
            .child(icon("clock", 13., t.c(t.t3)))
            .child({
                // How long, and until when: « encore 59 min, jusqu'à 00:56 », as on the web.
                let left_ms = left.as_millis() as u64;
                let end = local_date_and_hhmm(crate::ui::now_ms() + left_ms).map(|(_, hm)| hm).unwrap_or_default();
                format!(
                    "{} {}{}.",
                    w.t("Tu es en pause dans ce salon : encore", "You are paused in this room for"),
                    crate::roles::left_words(left_ms, w),
                    if end.is_empty() { String::new() } else { format!("{}{end}", w.t(", jusqu'à ", ", until ")) }
                )
            })
            .into_any_element()
    } else if !may_write {
        div()
            .px(composer_pad_x)
            .pb(composer_pad_b)
            .pt(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .text_color(t.c(t.t3))
            .child(w.t(
                "Ce salon est en lecture seule (annonces).",
                "This room is read-only (announcements).",
            ))
            .into_any_element()
    } else {
        // Floating autocomplete popup (`@mention`, `#channel`, `:emoji:`):
        // mounted as an absolute overlay over the chat list so opening/filtering/closing
        // suggestions NEVER resizes the message list or jumps the inline edit box.
        let popup_box: Option<AnyElement> = if let Some(at_tok) = mention_at {
            Some(
                mention_suggestions_box(
                    at,
                    app,
                    t,
                    w,
                    mention_candidates,
                    mention_pick,
                    at_tok,
                    suggestions_for_edit,
                    cx,
                )
                .into_any_element(),
            )
        } else if let (true, Some(ch_at_tok)) = (channel_open, channel_at) {
            Some(
                channel_suggestions_box(
                    at,
                    t,
                    w,
                    channel_candidates,
                    mention_pick,
                    ch_at_tok,
                    suggestions_for_edit,
                    cx,
                )
                .into_any_element(),
            )
        } else if emoji_open {
            let sc_match = emoji_at.unwrap();
            Some(
                emoji_suggestions_box(
                    at,
                    app,
                    t,
                    w,
                    emoji_suggestions,
                    mention_pick,
                    sc_match,
                    suggestions_for_edit,
                    cx,
                )
                .into_any_element(),
            )
        } else {
            None
        };
        if let Some(pop) = popup_box {
            let overlay = if suggestions_for_edit {
                if let (Some(eb), Some(cb)) = (app.writing_at(at).and_then(|wr| wr.prev_edit_rect), app.lines_rect_at(at)) {
                    let cb_w = f32::from(cb.size.width).max(200.0);
                    let cb_h = f32::from(cb.size.height).max(160.0);
                    let space_above = (f32::from(eb.origin.y - cb.origin.y) - 10.0).max(0.0);
                    let space_below =
                        (f32::from(cb.origin.y + cb.size.height - (eb.origin.y + eb.size.height)) - 30.0)
                            .max(0.0);
                    let open_above = space_above >= 220.0 || space_above >= space_below;
                    let max_h = if open_above { space_above } else { space_below }
                        .clamp(110.0, 320.0);
                    let pop_w = f32::from(eb.size.width)
                        .clamp(260.0, 420.0)
                        .min((cb_w - 16.0).max(200.0));
                    let rel_left = f32::from(eb.origin.x - cb.origin.x)
                        .clamp(8.0, (cb_w - pop_w - 8.0).max(8.0));
                    let mut wrap = div()
                        .id("chat-suggest-overlay")
                        .absolute()
                        .left(px(rel_left))
                        .w(px(pop_w))
                        .max_h(px(max_h))
                        .overflow_y_scroll()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                            cx.stop_propagation();
                        })
                        .child(pop);
                    if open_above {
                        let from_bottom =
                            (f32::from(cb.origin.y + cb.size.height - eb.origin.y) + 6.0)
                                .clamp(4.0, (cb_h - 40.0).max(4.0));
                        wrap = wrap.bottom(px(from_bottom));
                    } else {
                        let from_top =
                            (f32::from(eb.origin.y + eb.size.height - cb.origin.y) + 26.0)
                                .clamp(4.0, (cb_h - 40.0).max(4.0));
                        wrap = wrap.top(px(from_top));
                    }
                    wrap.into_any_element()
                } else {
                    div()
                        .id("chat-suggest-overlay")
                        .absolute()
                        .bottom(px(4.))
                        .left(composer_pad_x)
                        .right(composer_pad_x)
                        .max_h(px(320.))
                        .overflow_y_scroll()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                            cx.stop_propagation();
                        })
                        .child(pop)
                        .into_any_element()
                }
            } else if cc.centred {
                div()
                    .id("chat-suggest-overlay")
                    .absolute()
                    .bottom(px(4.))
                    .left(composer_pad_x)
                    .right(composer_pad_x)
                    .max_h(px(320.))
                    .overflow_y_scroll()
                    .flex()
                    .justify_center()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                        cx.stop_propagation();
                    })
                    .child(div().w_full().max_w(px(DM_READING_COLUMN_MAX_W)).child(pop))
                    .into_any_element()
            } else {
                div()
                    .id("chat-suggest-overlay")
                    .absolute()
                    .bottom(px(4.))
                    .left(composer_pad_x)
                    .right(composer_pad_x)
                    .max_h(px(320.))
                    .overflow_y_scroll()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                        cx.stop_propagation();
                    })
                    .child(pop)
                    .into_any_element()
            };
            suggestion_overlay = Some(overlay);
        }

        let composer_col = div()
            .relative()
            .w_full()
            .min_w_0()
            .px(composer_pad_x)
            .pb(composer_pad_b)
            .pt(px(4.))
            .flex()
            .flex_col()
            .gap(px(5.));

        let has_staged = app.has_staged_files(at);
        let Some(wr) = app.writing_at(at) else { return (div().into_any_element(), None) };
        let composer_built = composer_col
            // Animated multi-typer `.typingbar` in `--accent-soft` (1:1 `@keyframes typingBounce`)
            .when_some(typing_line, |col, line| composer_typing_bar(app, t, col, line))
            // Electron-ISO `.replybar` with accent left bar & reply icon
            .when_some(wr.reply_to.clone(), |col, (_, rname, rtext)| composer_reply_bar(
                at,
                wr.reply_quiet,
                t,
                w,
                rname,
                col,
                rtext,
                cx,
            ))
            // Staged attachments preview strip right above `#say`.
            .when(has_staged, |col| staged_files_tray(app, at, wr, t, w, col, window, cx))
            .child(composer_say_box(
                app,
                cc,
                wr,
                list_open && !suggestions_for_edit,
                has_staged,
                wizz_cd,
                show_sound,
                show_wizz,
                wizz_disabled,
                wizz_tip,
                window,
                cx,
            ));
        if cc.centred {
            div()
                .w_full()
                .flex()
                .justify_center()
                .child(div().w_full().max_w(px(DM_READING_COLUMN_MAX_W)).child(composer_built))
                .into_any_element()
        } else {
            composer_built.into_any_element()
        }
    };
    (composer, suggestion_overlay)
}

/// The box one writes in: « + », the words, the style and the language on, then the GIFs, the emoji, the sounds, the wizz
/// and the voice message. No Send button: Enter sends.
fn composer_say_box(
    app: &RooftopApp,
    cc: &ComposerCtx,
    wr: &Writing,
    list_open: bool,
    has_staged_files: bool,
    wizz_cd: Option<u64>,
    show_sound: bool,
    show_wizz: bool,
    wizz_disabled: bool,
    wizz_tip: &'static str,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let ComposerCtx { t, w, is_universal_lobby, .. } = *cc;
    let at = &cc.at;
    let composer_focused = wr.input.focus_handle(cx).is_focused(window);
    let stacked = cc.stacked();
    let look = if stacked { BarButtons { size: 30., sign: 16., mic_sign: 16. } } else { BarButtons { size: 34., sign: 17.5, mic_sign: 15.5 } };
    let active_style_now = app.effective_composer_style();
    let active_prof_now = app.active_profile_for_context();

    let said_to;
    let placeholder = if let Some(name) = &cc.to {
        said_to = match w.lang {
            crate::i18n::Lang::Fr => format!("Écrire à {name}"),
            crate::i18n::Lang::En => format!("Message {name}"),
        };
        &said_to
    } else if has_staged_files {
        w.t(
            "Ajouter un message… (Entrée pour envoyer)",
            "Add a caption… (Enter to send)",
        )
    } else if is_universal_lobby {
        w.t(
            "Pose une question rapide…",
            "Ask a quick question…",
        )
    } else {
        w.write()
    };
    let active_mode = active_style_now.as_ref().and_then(|s| s.mode);
    let composer_fg = match active_mode {
        Some(crate::profiles::ChatColorMode::Solid)
        | Some(crate::profiles::ChatColorMode::AltChar)
        | Some(crate::profiles::ChatColorMode::AltWord)
        | Some(crate::profiles::ChatColorMode::Gradient) => t.c(
            crate::profiles::adapt_text_color(Some(&active_prof_now.color), t.is_light, Some(t.input_well)),
        ),
        Some(crate::profiles::ChatColorMode::Pill) => t.c(
            crate::profiles::adapt_bg_surface(Some(&active_prof_now.color), t.is_light).pill_text,
        ),
        _ => t.c(t.t1),
    };
    let composer_style_cfg = active_style_now
        .as_ref()
        .filter(|s| s.is_expressive())
        .map(|style| crate::ui::ComposerStyleConfig {
            style: style.clone(),
            primary_hex: active_prof_now.color.clone(),
            surfaces: vec![t.input_well],
            is_light: t.is_light,
            t2: t.t2,
            t3: t.t3,
            font: style.font.and_then(|f| f.gpui_font(FontWeight::NORMAL, w.lang)),
        });
    wr.view.update(cx, |view, cx| {
        view.sync(
            placeholder,
            app.store.font_scale(),
            list_open,
            composer_focused,
            window.is_window_active(),
            composer_fg,
            t.c(t.t3),
            t.ca(t.accent, 0x55),
            cx,
        );
        view.sync_style(composer_style_cfg, cx);
        // Beside « + », its words are closer to it than to the edge of the box.
        view.sync_pad(if stacked { 14. } else { 8. }, cx);
    });

    let focus_halo = vec![BoxShadow {
        color: gpui::rgb_to_hsla(t.ca(t.accent, 0x29)).into(),
        offset: point(px(0.), px(0.)),
        blur_radius: px(0.),
        spread_radius: px(2.),
        inset: false,
    }];

    let mut box_div = div()
        .id("say-composer-box")
        .role(gpui::Role::Group)
        .aria_label(w.write())
        .w_full()
        .min_w_0()
        .min_h(px(44.))
        .pt(px(if stacked { 5. } else { 4. }))
        .pr(px(if stacked { 6. } else { 4. }))
        .pb(px(4.))
        .pl(px(if stacked { 2. } else { 4. }))
        .rounded(px(14.))
        .bg(t.c(t.input_well))
        .border_1()
        .border_color(if composer_focused {
            t.c(t.accent_soft)
        } else {
            t.hairline()
        })
        .when(!composer_focused, |d| {
            d.hover(|s| s.border_color(t.hairline_strong()))
        })
        .when(composer_focused, |d| d.shadow(focus_halo))
        .transitions(motion::tr_card)
        .on_mouse_down(
            MouseButton::Left,
            cx.listener({
                let at = at.clone();
                move |this, _, window, cx| {
                    this.focus_chat_input(&at, window, cx);
                    if this.writing_at(&at).is_some_and(|wr| wr.mention_was_open) {
                        cx.notify();
                    }
                }
            }),
        )
        .on_mouse_up(
            MouseButton::Left,
            cx.listener({
                let at = at.clone();
                move |this, _, window, cx| {
                    let near = this.writing_at(&at).is_some_and(|wr| {
                        let txt = wr.input.read(cx).as_str();
                        wr.mention_was_open || txt.contains('@') || txt.contains('#') || txt.contains(':')
                    });
                    if near {
                        let at = at.clone();
                        cx.defer_in(window, move |this, _, cx| {
                            if this.suggestions_stir(&at, false, cx) {
                                cx.notify();
                            }
                        });
                    }
                }
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener({
                let at = at.clone();
                move |this, ev: &gpui::MouseDownEvent, window, cx| {
                    cx.stop_propagation();
                    this.focus_chat_input(&at, window, cx);
                    this.open_menu_at("chat-input-ctx", MenuKind::ChatInput(at.clone()), ev.position, true);
                    cx.notify();
                }
            }),
        );

    if let Some(note) = app.voice_note_rec.as_ref().filter(|note| note.at == *at) {
        box_div = voice_note_recording_box(t, w, box_div, &note.rec, cx);
    } else {
        let more = more_button(app, at, wr, &look, w, t, cx);
        let words = div().min_w_0().child(wr.view.clone());
        let pills = composer_pills(app, at, w, t, cx);
        let media = composer_media_row(app, cc, wr, &look, wizz_cd, show_sound, show_wizz, wizz_disabled, wizz_tip, cx);
        box_div = if stacked {
            box_div
                .flex()
                .flex_col()
                .gap(px(1.))
                .children(pills.map(|pills| pills.h(px(26.)).pl(px(6.)).mb(px(4.))))
                .child(words.w_full())
                .child(
                    div()
                        .w_full()
                        .pt(px(3.))
                        .pl(px(6.))
                        .pr(px(2.))
                        .border_t_1()
                        .border_color(t.ca(t.border_subtle, 0x99))
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(more)
                        .child(media),
                )
        } else {
            box_div
                .flex()
                .items_end()
                .gap(px(4.))
                .child(more)
                .child(words.flex_1())
                .children(pills.map(|pills| pills.h(px(34.))))
                .child(media)
        };
    }
    // Its board stands over it (`modals`).
    let tracked = div().relative().w_full().min_w_0().child(track_anchor_bounds(wr.bar_rect.clone())).child(box_div);
    // Words over the limit: « 5 546 / 4 000 » and a way to send them whole, never cut without a word.
    let typed_len = wr.input.read(cx).as_str().encode_utf16().count();
    if typed_len > crate::protocol::MESSAGE_MAX {
        let long_bar = long_message_bar(at, t, w, typed_len, cx);
        div()
            .w_full()
            .flex()
            .flex_col()
            .child(long_bar)
            .child(tracked)
            .into_any_element()
    } else {
        tracked.into_any_element()
    }
}

/// The sizes of the buttons of the bar.
pub(super) struct BarButtons {
    pub size: f32,
    pub sign: f32,
    pub mic_sign: f32,
}

/// A button of the bar with its sign, marked while what it opens is open.
pub(super) fn bar_button(
    id: &'static str,
    sign: &'static str,
    size: f32,
    sign_size: f32,
    on: bool,
    label: &'static str,
    t: ThemeTokens,
) -> gpui::Stateful<gpui::Div> {
    let sign = icon(sign, sign_size, t.c(if on { t.t1 } else { t.t2 }))
        .group_hover(id, |s| s.text_color(t.c(t.t1)))
        // « + » open is a cross, which closes.
        .when(on && sign == "plus", |s| s.with_transformation(gpui::Transformation::rotate(gpui::radians(std::f32::consts::FRAC_PI_4))));
    icon_button(id, size, sign, t.c(t.s3))
        .group(id)
        .flex_shrink_0()
        .rounded(px(8.))
        .when(on, |b| b.bg(t.c(t.s4)))
        .active(|s| s.bg(t.c(t.s4)))
        .transitions(motion::tr_btn)
        .tip_button(label, t)
}

/// « + »: a file, the writing style, one's answer translated. The style and the languages open from it too.
fn more_button(
    app: &RooftopApp,
    at: &At,
    wr: &Writing,
    look: &BarButtons,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let kind = MenuKind::WritingMore(at.clone());
    let on = app.open_menu.as_ref().is_some_and(|m| m.kind == kind);
    let rect = wr.more_rect.clone();
    bar_button("chat-more-btn", "plus", look.size, look.sign, on, w.t("Plus d'actions", "More actions"), t)
        .relative()
        .child(track_anchor_bounds(rect.clone()))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_from("writing-more", kind.clone(), rect.get(), ev.position, true);
                cx.notify();
            }),
        )
}

/// The style one writes in and the language of one's answers, while they are on: a click sets or uses them, the cross
/// takes them off.
fn composer_pills(app: &RooftopApp, at: &At, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<gpui::Div> {
    let style = app.effective_composer_style().is_some_and(|s| s.is_expressive()).then(|| {
        let color = crate::profiles::adapt_text_color(Some(&app.active_profile_for_context().color), t.is_light, Some(t.input_well));
        let rect = new_anchor_slot();
        let (at_set, at_off) = (at.clone(), at.clone());
        let tip = w.t("Style d'écriture", "Writing style").to_string();
        pill("chat-style", "Aa".into(), tip, w.t("Réinitialiser", "Reset"), color, rect.clone(), t,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_from("chat-style", MenuKind::ChatStyle(at_set.clone()), rect.get(), ev.position, true);
                cx.notify();
            }),
            cx.listener(move |this, _: &gpui::ClickEvent, window, cx| {
                this.clear_writing_style();
                this.focus_chat_input(&at_off, window, cx);
                cx.notify();
            }),
        )
    });
    let scope = app.translate_available().then(|| app.thread_key_at(at)).flatten();
    let lang = scope.and_then(|scope| Some((app.draft_translate_lang_for(&scope).and_then(crate::translate::translate_lang_info)?, scope)));
    let lang = lang.map(|(info, scope)| {
        let tip = if app.store.lang == crate::i18n::Lang::En {
            format!("Translate to {} (right-click: change)", info.native)
        } else {
            format!("Traduire en {} (clic droit : changer)", info.native)
        };
        let busy = app.writing_at(at).is_some_and(|wr| wr.translating.is_some());
        let rect = new_anchor_slot();
        let (rect_use, rect_change) = (rect.clone(), rect.clone());
        let (at_use, at_change, at_off) = (at.clone(), at.clone(), at.clone());
        pill("chat-lang", info.code.to_ascii_uppercase().into(), tip, w.t("Effacer", "Clear"), t.accent_soft, rect, t,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.translate_reply(&at_use, rect_use.get(), ev.position, cx);
                cx.notify();
            }),
            cx.listener(move |this, _: &gpui::ClickEvent, window, cx| {
                this.set_draft_translate_lang(&scope, None);
                this.focus_chat_input(&at_off, window, cx);
                cx.notify();
            }),
        )
            .when(busy, |el| el.opacity(0.55))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_draft_translate_menu(&at_change, rect_change.get(), ev.position, cx);
                    cx.notify();
                }),
            )
    });
    if style.is_none() && lang.is_none() {
        return None;
    }
    Some(div().flex_shrink_0().flex().items_center().gap(px(4.)).children(style).children(lang))
}

/// A pill of the bar: what is on, then the cross that takes it off.
fn pill(
    id: &'static str,
    words: SharedString,
    tip: String,
    off_tip: &'static str,
    color: u32,
    rect: crate::ui::menu::AnchorBoundsSlot,
    t: ThemeTokens,
    set: impl Fn(&gpui::MouseDownEvent, &mut Window, &mut App) + 'static,
    off: impl Fn(&gpui::ClickEvent, &mut Window, &mut App) + 'static,
) -> gpui::Stateful<gpui::Div> {
    let lit = move |s: gpui::StyleRefinement| s.bg(t.ca(color, 0x38));
    div()
        .id(SharedString::from(format!("{id}-pill")))
        .relative()
        .flex_shrink_0()
        .h(px(26.))
        .rounded(px(8.))
        .bg(t.ca(color, 0x24))
        .flex()
        .items_center()
        .child(track_anchor_bounds(rect))
        .child(
            div()
                .id(SharedString::from(format!("{id}-pill-go")))
                .h(px(26.))
                .pl(px(8.))
                .pr(px(6.))
                .rounded(px(8.))
                .hover(lit)
                .flex()
                .items_center()
                .cursor_pointer()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(color))
                .role(gpui::Role::Button)
                .aria_label(tip.clone())
                .tooltip(tooltip_pill(tip, t))
                .on_mouse_down(MouseButton::Left, set)
                .child(words),
        )
        .child(
            icon_button(SharedString::from(format!("{id}-pill-off")), 22., icon("x", 12., t.c(color)), t.ca(color, 0x38))
                .h(px(26.))
                .rounded(px(8.))
                .tip_button(off_tip, t)
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(off),
        )
}
