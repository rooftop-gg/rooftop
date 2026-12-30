//! The « C'était comment ? » card, in the middle of the window over a light shade. The server asks
//! (`rate_ask`); a click beside it, Échap or 20 s without a click mean « later » (`rate_skip`).

use std::time::Instant;

use gpui::{
    AnimationExt, AnyElement, Context, Focusable, FontWeight, MouseButton, Rgba, SharedString,
    Window, div, prelude::*, px, rgba,
};

use crate::{
    assets::icon,
    home::HomeCommand,
    i18n::Words,
    net::{ConnStatus, NetCommand},
    protocol::ClientMessage,
    rate::{ExitKind, LOW_MAX, PendingExit, REASONS, RateCard, RateCtx, RateIn, RateLink, call_subtitle},
    theme::ThemeTokens,
    ui::{RooftopApp, motion, styled_text_area},
};
use crate::ui::pieces::button::{Kind, icon_button, sign_button};

impl RooftopApp {
    fn send_rate(&self, link: RateLink, msg: ClientMessage) {
        if let ClientMessage::Rate { score, reasons, .. } = &msg {
            if *score <= 1 {
                let reason_list = reasons
                    .as_deref()
                    .filter(|r| !r.is_empty())
                    .map(|r| r.join(","))
                    .unwrap_or_else(|| "none".to_string());
                let ctx = match link {
                    RateLink::Room => "room",
                    RateLink::Home => "dm",
                };
                let last_diag = rooftop_core::diag::recent_error_summary(220);
                let summary = format!(
                    "ctx={ctx} score={score} reasons={reason_list} lk={} peers={} diag={last_diag}",
                    self.livekit_connected,
                    self.voice_members().len(),
                );
                self.http.report_error_async("call_rating_low", summary);
            }
        }
        match link {
            RateLink::Room => {
                let _ = self.net_cmd_tx.send(NetCommand::SendRaw(msg));
            }
            RateLink::Home => {
                let _ = self.home_cmd_tx.send(HomeCommand::Rate(msg));
            }
        }
    }

    /// The call the card is about: after leaving a call, that one; on leaving the app, the one going on if any.
    fn rate_subtitle(&self, ctx: RateCtx) -> Option<String> {
        match (ctx, self.active_voice_label(), self.voice_started_at) {
            (RateCtx::Leave, Some(room), Some(since)) => Some(call_subtitle(&room, since.elapsed())),
            _ => self.last_call.clone(),
        }
    }

    pub fn on_rate(&mut self, link: RateLink, rate: RateIn, window: &mut Window, cx: &mut Context<Self>) {
        match rate {
            RateIn::None => {
                if let Some(exit) = self.pending_exit.as_mut() {
                    exit.answered_none();
                }
            }
            RateIn::Ask { ask, ctx } => {
                // One card at a time: the server never asks twice for the same moment.
                if self.rate_card.is_some() {
                    return;
                }
                self.rate_seq = self.rate_seq.wrapping_add(1);
                let subtitle = self.rate_subtitle(ctx);
                self.rate_card = Some(RateCard::new(ask, link, subtitle, self.rate_seq, Instant::now()));
                self.rate_input.update(cx, |s, cx| s.emplace("", cx));
                if let Some(exit) = self.pending_exit.as_mut() {
                    exit.held_by_card = true;
                    // Quitting from the tray with the window hidden: bring it up so the card is seen.
                    self.reveal_window(window, cx);
                    cx.activate(true);
                    window.activate();
                }
            }
        }
    }

    pub fn rate_pick(&mut self, score: u8) {
        if let Some(card) = self.rate_card.as_mut() {
            card.pick(score);
        }
    }

    pub fn rate_send(&mut self, cx: &mut Context<Self>) {
        let text = self.rate_input.read(cx).as_str().to_string();
        let Some(card) = self.rate_card.as_mut() else { return };
        if let Some(msg) = card.send(&text, Instant::now()) {
            let link = card.link;
            self.send_rate(link, msg);
        }
    }

    /// The card goes, whatever the reason, with its one reply if not sent yet; a sign-out or quit it held goes on.
    pub fn close_rate_card(&mut self, cx: &mut Context<Self>) {
        let Some(mut card) = self.rate_card.take() else { return };
        let text = self.rate_input.read(cx).as_str().to_string();
        if let Some(msg) = card.finish(&text) {
            self.send_rate(card.link, msg);
        }
        if let Some(exit) = self.pending_exit.as_mut() {
            exit.card_done(Instant::now());
        }
    }

    /// Sign-out or quit asked by the person: true when it is held while the server may ask for a rating
    /// (`rate_check`, 1.5 s at most), false when the caller leaves now. Asking again while held leaves now.
    pub fn hold_exit_for_rating(&mut self, kind: ExitKind, cx: &mut Context<Self>) -> bool {
        let is_held = self.is_exit_held_for_rating(kind, cx);
        if is_held && kind == ExitKind::Quit {
            // Nothing takes a quit back. An installer or the system may end the app while it waits: that
            // is no crash.
            crate::crash_guard::mark_clean_exit();
        }
        is_held
    }

    fn is_exit_held_for_rating(&mut self, kind: ExitKind, cx: &mut Context<Self>) -> bool {
        if self.pending_exit.take().is_some() {
            self.close_rate_card(cx);
            self.pending_exit = None;
            return false;
        }
        let now = Instant::now();
        if self.rate_card.is_some() {
            let mut exit = PendingExit::new(kind, 0, now);
            exit.held_by_card = true;
            self.pending_exit = Some(exit);
            return true;
        }
        let mut asked = 0;
        if self.conn_status == ConnStatus::Online {
            self.send_rate(RateLink::Room, ClientMessage::RateCheck);
            asked += 1;
        }
        if self.home_live {
            self.send_rate(RateLink::Home, ClientMessage::RateCheck);
            asked += 1;
        }
        if asked == 0 {
            return false;
        }
        self.pending_exit = Some(PendingExit::new(kind, asked, now));
        true
    }

    pub fn request_sign_out(&mut self, cx: &mut Context<Self>) {
        if !self.hold_exit_for_rating(ExitKind::SignOut, cx) {
            self.sign_out(cx);
        }
    }

    pub fn request_quit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.hold_exit_for_rating(ExitKind::Quit, cx) {
            self.prepare_clean_quit(window, cx);
            cx.quit();
        }
    }

    /// From the UI pump: the card's 20 s, and a held sign-out or quit once its time came.
    pub fn pump_rate(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let now = Instant::now();
        let mut dirty = false;
        if let Some(card) = self.rate_card.as_mut() {
            dirty = true;
            if card.tick(now) {
                self.close_rate_card(cx);
            }
        }
        if self.pending_exit.as_ref().is_some_and(|e| e.ready(now)) {
            let kind = self.pending_exit.take().map(|e| e.kind);
            match kind {
                Some(ExitKind::SignOut) => self.sign_out(cx),
                Some(ExitKind::Quit) => {
                    self.prepare_clean_quit(window, cx);
                    cx.quit();
                }
                None => {}
            }
            dirty = true;
        }
        dirty
    }
}

fn score_colors(t: ThemeTokens, score: u8) -> (Rgba, Rgba, Rgba) {
    if score <= LOW_MAX {
        (rgba(0xD6304247), rgba(0xFF8590B3), t.c(t.red_hi))
    } else if score == 3 {
        (rgba(0xFFB83033), rgba(0xFFB83099), t.c(t.amber))
    } else {
        (rgba(0x34E58C33), rgba(0x34E58C99), t.c(t.green))
    }
}

pub fn render_rate_card(app: &mut RooftopApp, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<AnyElement> {
    let card = app.rate_card.clone()?;
    let w = Words::new(app.store.lang);
    let lang = app.store.lang;

    let header = div()
        .flex()
        .items_start()
        .gap_2()
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(
                    div()
                        .text_size(crate::theme::fsz(15.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("C'était comment ?", "How was it?")),
                )
                .when_some(card.subtitle.clone(), |el, sub| {
                    el.child(div().mt(px(3.)).text_size(crate::theme::fsz(12.)).text_color(t.c(t.t3)).child(sub))
                }),
        )
        .child(
            icon_button("rate-x", 24., icon("x", 14., t.c(t.t3)), t.c(t.s3))
                .role(gpui::Role::Button)
                .aria_label(w.t("Fermer", "Close"))
                .rounded(px(6.))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.close_rate_card(cx);
                    cx.notify();
                })),
        );

    let body = if card.thanked() {
        div()
            .flex()
            .items_center()
            .gap_2()
            .py(px(6.))
            .text_size(crate::theme::fsz(14.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.t1))
            .child(icon("check", 16., t.c(t.green)))
            .child(w.t("Merci, c'est noté.", "Thanks, noted."))
            .into_any_element()
    } else {
        let scale = div().mt(px(12.)).flex().gap(px(6.)).children((0..=5u8).map(|v| {
            let chosen = card.score == Some(v);
            let (bg, border, fg) = if chosen {
                score_colors(t, v)
            } else {
                (t.c(t.s3), t.hairline(), t.c(t.t1))
            };
            div()
                .id(SharedString::from(format!("rate-{v}")))
                .flex_1()
                .h(px(40.))
                .rounded(px(9.))
                .bg(bg)
                .border_1()
                .border_color(border)
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(17.))
                .font_weight(FontWeight::BOLD)
                .text_color(fg)
                .when(card.score.is_some() && !chosen, |el| el.opacity(0.45))
                .when(card.score.is_none(), |el| {
                    el.cursor_pointer()
                        .hover(|s| s.bg(t.c(t.s4)).border_color(t.hairline_strong()))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.rate_pick(v);
                            this.pending_focus = Some(this.rate_input.focus_handle(cx));
                            cx.notify();
                        }))
                })
                .child(v.to_string())
        }));
        let ends = div()
            .mt(px(6.))
            .flex()
            .justify_between()
            .text_size(crate::theme::fsz(11.))
            .text_color(t.c(t.t3))
            .child(w.t("0 · très mauvais", "0 · very bad"))
            .child(w.t("5 · parfait", "5 · perfect"));

        let more = card.score.map(|score| {
            let saved = if lang == crate::i18n::Lang::En {
                format!("Rating saved: {score} out of 5")
            } else {
                format!("Note gardée : {score} sur 5")
            };
            let label = |text: &'static str| {
                div().text_size(crate::theme::fsz(12.5)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t2)).child(text)
            };
            let mut col = div()
                .mt(px(12.))
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.green))
                        .child(icon("check", 13., t.c(t.green)))
                        .child(saved),
                );
            if card.asks_why() {
                col = col.child(label(w.t("Qu'est-ce qui a cloché ?", "What went wrong?"))).child(
                    div().flex().flex_wrap().gap(px(6.)).children(REASONS.iter().map(|(key, fr, en)| {
                        let on = card.reasons.contains(key);
                        let key = *key;
                        div()
                            .id(SharedString::from(format!("rate-why-{key}")))
                            .h(px(28.))
                            .px(px(10.))
                            .rounded(px(8.))
                            .flex()
                            .items_center()
                            .bg(if on { rgba(0x6554FA33) } else { t.c(t.s3) })
                            .border_1()
                            .border_color(if on { rgba(0x9E92FF99) } else { t.hairline() })
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
                            .cursor_pointer()
                            .hover(|s| s.border_color(t.hairline_strong()))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let Some(card) = this.rate_card.as_mut() {
                                    card.toggle_reason(key);
                                }
                                cx.notify();
                            }))
                            .child(lang.t(fr, en))
                    })),
                );
            } else {
                col = col.child(label(w.t(
                    "Un mot ? (ce qui a marché, ce qui a cloché)",
                    "A word? (what worked, what didn't)",
                )));
            }
            col.child(
                styled_text_area(
                    "rate-text",
                    app.rate_input.downgrade(),
                    if card.asks_why() {
                        w.t("Raconte en une phrase (facultatif)", "Tell us in one sentence (optional)")
                    } else {
                        w.t("Facultatif", "Optional")
                    },
                    t.c(t.input_well),
                    t.hairline_strong(),
                    t.c(t.t1),
                    t.c(t.t3),
                )
                .key_context("RateInput EditableText")
                .w_full()
                .min_h(px(56.))
                .max_h(px(120.))
                .p_2()
                .rounded(px(9.)),
            )
            .child(
                div()
                    .flex()
                    .justify_end()
                    .gap(px(8.))
                    .child(
                        div()
                            .id("rate-skip")
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Passer", "Skip"))
                            .h(px(30.))
                            .px(px(12.))
                            .rounded(px(8.))
                            .flex()
                            .items_center()
                            .bg(t.c(t.s3))
                            .border_1()
                            .border_color(t.hairline())
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t2))
                            .cursor_pointer()
                            .hover(|s| s.bg(t.c(t.s4)))
                            .transitions(motion::tr_btn)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.close_rate_card(cx);
                                cx.notify();
                            }))
                            .child(w.t("Passer", "Skip")),
                    )
                    .child(
                        sign_button("rate-send", Kind::Flat, icon("send", 13., t.c(t.accent_ink)), w.t("Envoyer", "Send"), t)
                            .px(px(12.))
                            .gap(px(6.))
                            .text_size(crate::theme::fsz(12.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(t.c(t.accent_ink))
                            .transitions(motion::tr_btn)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.rate_send(cx);
                                cx.notify();
                            })),
                    ),
            )
        });

        div().child(scale).child(ends).when_some(more, |el, m| el.child(m)).into_any_element()
    };

    let bar = (card.score.is_none() && !card.thanked()).then(|| {
        div().h(px(3.)).w_full().child(
            div().h_full().w(gpui::relative(card.fraction_left())).bg(t.ca(t.accent_soft, 0xB3)),
        )
    });

    let seq = card.seq;
    let panel = div()
        .id("rate-card")
        .relative()
        .occlude()
        .w(px(340.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .overflow_hidden()
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .on_click(|_, _, cx| cx.stop_propagation())
        .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
            if let Some(card) = this.rate_card.as_mut() {
                card.hovered = *hovered;
            }
            cx.notify();
        }))
        .child(div().pt(px(13.)).px(px(14.)).pb(px(14.)).child(header).child(body))
        .when_some(bar, |el, b| el.child(b))
        .child(crate::ui::menu::track_overlay_cutout(
            app.overlay_cutouts.clone(),
            14.0,
        ))
        .with_animation(("rate-card-in", seq), motion::anim_modal_card(), move |el, d| {
            el.opacity(d).top(px(10.0 * (1.0 - d)))
        });

    Some(
        div()
            .id("rate-shade")
            .absolute()
            .inset_0()
            .occlude()
            .bg(rgba(0x00000052))
            .flex()
            .items_center()
            .justify_center()
            .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|this, _, _, cx| {
                this.close_rate_card(cx);
                cx.notify();
            }))
            .child(panel)
            .into_any_element(),
    )
}
