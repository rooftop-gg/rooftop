//! Sending feedback: the text, dictated or typed, its pictures and its logs.

use gpui::{
    Bounds, Context, DispatchPhase, Div, Focusable, FontWeight, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ObjectFit, Pixels, Point,
    Stateful, div, img, prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, a11y::TipButton, shot_marks::{self, MarkTool}, styled_text_area},
};
use crate::ui::pieces::{
    button::{Kind, icon_button},
    modal::{foot_button, modal_box, modal_title},
    settings::{segment, segments},
};

pub(super) fn render_feedback_modal(app: &mut RooftopApp, max_w: f32, vp_h: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let voice_on = app.feedback_voice.is_some();
    let words = app.feedback_words.view();
    let level = if voice_on { words.level } else { 0.0 };
    let voice_speaking = level > 0.11;
    let live_transcribing = voice_speaking || !words.settled;
    let mic_err = app.feedback_voice_error.clone();
    let bar_heights: [f32; 4] = [
        (3.0 + level * 9.0 * 0.6).min(12.0),
        (3.0 + level * 9.0 * 1.0).min(12.0),
        (3.0 + level * 9.0 * 0.85).min(12.0),
        (3.0 + level * 9.0 * 0.65).min(12.0),
    ];

    let mic = words.can_dictate.then(|| mic_button(voice_on, voice_speaking, mic_err.is_some(), bar_heights, w, t, cx));

    modal_box(480., max_w, t)
        .child(modal_title("fb-close", w.t("Donner un avis", "Send feedback"), w, t, cx))
        .when(
            voice_on && app.active_voice_channel.is_some(),
            |box_el| {
                let room_muted = app.audio_shared.muted.load(std::sync::atomic::Ordering::Relaxed);
                let room_deafened = app.audio_shared.deafened.load(std::sync::atomic::Ordering::Relaxed);
                let fully_isolated = room_muted && room_deafened;
                let pill_fg = if fully_isolated {
                    if t.is_light {
                        t.c(t.amber)
                    } else {
                        rgb(0xFDE68A)
                    }
                } else {
                    t.c(t.red)
                };
                box_el.child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(7.))
                        .px(px(11.))
                        .py(px(6.))
                        .rounded(px(10.))
                        .bg(if fully_isolated { rgba(0xE5A93B24) } else { t.ca(t.red, 0x22) })
                        .border_1()
                        .border_color(if fully_isolated { rgba(0xE5A93B78) } else { t.ca(t.red, 0x66) })
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(pill_fg)
                        .child(icon(if fully_isolated { "volume-x" } else { "alert-triangle" }, 13., pill_fg))
                        .child(if fully_isolated {
                            w.t(
                                "Micro coupé · Son du salon coupé — personne ne t'entend et tu n'entends plus le salon.",
                                "Room mic muted · Room audio deafened — others can't hear you and you can't hear the room.",
                            )
                        } else {
                            w.t(
                                "Attention : le salon vocal n'est pas totalement coupé.",
                                "Warning: the voice room is not fully muted and deafened.",
                            )
                        }),
                )
            },
        )
        .when(words.can_dictate && !voice_on && app.active_voice_channel.is_some() && mic_err.is_none(), |box_el| {
            box_el.child(
                div()
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(t.c(t.t3))
                    .child(w.t(
                        "Cliquer sur Dicter met temporairement le salon en sourdine pour parler au calme.",
                        "Clicking Dictate temporarily mutes and deafens your room while you speak.",
                    )),
            )
        })
        .when_some(mic_err.clone(), |box_el, err| {
            box_el.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .px(px(10.))
                    .py(px(7.))
                    .rounded(px(9.))
                    .bg(rgba(0xF8717124))
                    .border_1()
                    .border_color(rgba(0xF8717170))
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(if t.is_light {
                        t.c(t.red)
                    } else {
                        rgb(0xFECACA)
                    })
                    .child(err)
                    .child(
                        div()
                            .id("fb-mic-resume")
                            .px(px(8.))
                            .py(px(3.))
                            .rounded(px(6.))
                            .bg(if t.is_light {
                                t.c(t.red)
                            } else {
                                rgba(0xF8717140)
                            })
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xFFFFFF))
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.start_feedback_voice(cx);
                                cx.notify();
                            }))
                            .child(w.t("Réessayer", "Retry")),
                    ),
            )
        })
        .child(
            styled_text_area(
                "fb-text",
                app.feedback_input.downgrade(),
                if voice_on {
                    w.t("Je t'écoute… parle ou écris ici", "I'm listening… speak or type here")
                } else {
                    w.t("Un bug, une idée, un ressenti…", "A bug, an idea, or feedback…")
                },
                t.c(t.input_well),
                t.hairline_strong(),
                t.c(t.t1),
                t.c(t.t3),
            )
            .key_context("FeedbackInput EditableText")
            .w_full()
            .min_h(px(96.))
            .max_h(px(180.))
            .p_3()
            .rounded(px(10.)),
        )
        .when(voice_on, |box_el| {
            let dot_color = if live_transcribing {
                rgb(0x34D399)
            } else {
                t.c(t.accent)
            };
            box_el.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .px(px(2.))
                    .text_size(crate::theme::fsz(11.5))
                    .text_color(if live_transcribing {
                        t.c(t.t1)
                    } else {
                        t.c(t.t3)
                    })
                    .child(
                        div()
                            .w(px(7.))
                            .h(px(7.))
                            .rounded_full()
                            .bg(dot_color)
                            .opacity(if live_transcribing {
                                0.55 + (level * 0.45)
                            } else {
                                0.7
                            }),
                    )
                    .child(if live_transcribing {
                        w.t("Transcription en direct…", "Live transcription…")
                    } else {
                        w.t("Écoute…", "Listening…")
                    }),
            )
        })
        .child(pictures(app, max_w, vp_h, w, t, cx))
        .child(tools(app, mic, w, t, cx))
        .child(actions(w, t, cx))
        .child(
            div()
                .flex()
                .items_end()
                .gap(px(8.))
                .text_size(crate::theme::fsz(10.5))
                .text_color(t.c(t.t3))
                .child(div().flex_1().min_w_0().child(w.t(
                    "Capture auto + logs joints · ajoute ou colle (Ctrl+V) d'autres images · Ctrl+Entrée pour envoyer.",
                    "Auto-screenshot & logs attached · add or paste (Ctrl+V) more images · Ctrl+Enter to send.",
                )))
                .child(copy_logs(w, t, cx)),
        )
}

/// Dictating: the button, and the level of the voice while it listens.
fn mic_button(
    voice_on: bool,
    voice_speaking: bool,
    mic_blocked: bool,
    bar_heights: [f32; 4],
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    div()
        .id("fb-mic-toggle")
        .flex()
        .items_center()
        .gap(px(7.))
        .h(px(30.))
        .px(px(12.))
        .rounded(px(999.))
        .bg(if voice_speaking {
            rgba(0x34D3992B)
        } else if voice_on {
            t.ca(t.accent, 0x26)
        } else if mic_blocked {
            rgba(0xF8717126)
        } else {
            t.c(t.s2)
        })
        .border_1()
        .border_color(if voice_speaking {
            rgb(0x34D399)
        } else if voice_on {
            t.c(t.accent)
        } else if mic_blocked {
            rgb(0xF87171)
        } else {
            t.c(t.border)
        })
        .when(!voice_on && !mic_blocked, |el| {
            el.hover(|s| s.border_color(t.c(t.accent)).text_color(t.c(t.t1)))
        })
        .text_size(crate::theme::fsz(11.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if voice_speaking || voice_on {
            t.c(t.t1)
        } else if mic_blocked {
            if t.is_light {
                t.c(t.red)
            } else {
                rgb(0xFECACA)
            }
        } else {
            t.c(t.t2)
        })
        .cursor_pointer()
        .on_click(cx.listener(|this, _, _, cx| {
            if this.feedback_voice.is_some() {
                this.stop_feedback_voice();
                this.pending_focus =
                    Some(this.feedback_input.focus_handle(cx));
            } else {
                this.start_feedback_voice(cx);
            }
            cx.notify();
        }))
        .when(!voice_on, |el| {
            let ico_color = if mic_blocked {
                if t.is_light {
                    t.c(t.red)
                } else {
                    rgb(0xFECACA)
                }
            } else {
                t.c(t.t2)
            };
            el.child(icon("mic", 13., ico_color))
        })
        .when(voice_on, |el| {
            el.child(
                div()
                    .w(px(7.))
                    .h(px(7.))
                    .rounded(px(999.))
                    .bg(if voice_speaking {
                        rgb(0x34D399)
                    } else {
                        t.c(t.accent)
                    }),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(2.))
                    .h(px(12.))
                    .children(bar_heights.into_iter().map(|h| {
                        div()
                            .w(px(2.))
                            .h(px(h))
                            .rounded(px(2.))
                            .bg(if voice_speaking {
                                rgb(0x34D399)
                            } else {
                                t.c(t.t1)
                            })
                    })),
            )
        })
        .child(if voice_speaking {
            w.t("Parole…", "Speaking…")
        } else if voice_on {
            w.t("Micro actif", "Mic live")
        } else if mic_blocked {
            w.t("Micro bloqué", "Mic blocked")
        } else {
            w.t("Dicter", "Dictate")
        })
}

/// The pictures that go with the feedback: the one shown large, to draw on; several, the small ones choose it.
fn pictures(app: &RooftopApp, max_w: f32, vp_h: f32, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let shown = app.feedback_shot_shown().cloned();
    let video = app.feedback_video.as_ref().map(|(name, _, size)| (name.clone(), *size));
    let mut col = div().flex().flex_col().gap(px(10.));
    if app.feedback_shots.len() > 1 {
        let mut small = div().flex().flex_wrap().gap(px(8.));
        for shot in &app.feedback_shots {
            let sid = shot.id;
            let on = shown.as_ref().is_some_and(|s| s.id == sid);
            small = small.child(
                div()
                    .id(gpui::SharedString::from(format!("fb-shot-{sid}")))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Capture d'écran", "Screenshot"))
                    .aria_selected(on)
                    .w(px(62.))
                    .h(px(40.))
                    .rounded(px(8.))
                    .overflow_hidden()
                    .bg(t.c(t.s0))
                    .border_1()
                    .border_color(if on { t.c(t.accent) } else { t.hairline_strong() })
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.feedback_preview_shot_id = Some(sid);
                        this.feedback_drawing = None;
                        cx.notify();
                    }))
                    .child(img(shot.thumb.clone()).size_full().object_fit(ObjectFit::Cover)),
            );
        }
        col = col.child(small);
    }
    if let Some(shot) = shown {
        let sid = shot.id;
        let drawn = !shot.marks.is_empty();
        let room = (max_w.min(480.) - 42.).max(120.);
        col = col
            .child(
                div().relative().flex().justify_center().child(canvas_over(app, &shot, room, (vp_h - 440.).clamp(110., 272.), w, t, cx)).child(
                    icon_button("fb-shot-remove", 24., icon("x", 12., rgb(0xFFFFFF)), rgb(0xD63042)) // design-ok: over a picture
                        .absolute()
                        .top(px(6.))
                        .right(px(6.))
                        .rounded_full()
                        .bg(rgba(0x0A0A0CD6)) // design-ok: over a picture
                        .tip_button(w.t("Retirer la capture", "Remove screenshot"), t)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.remove_feedback_shot(sid);
                            cx.notify();
                        })),
                ),
            )
            .child(drawing_tools(app, drawn, w, t, cx));
    }
    col.when_some(video, |col, (name, size)| col.child(video_line(name, size, t, cx)))
        .when_some(app.feedback_shot_notice.clone(), |col, notice| {
            col.child(div().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(notice))
        })
}

/// The picture, as large as it fits, and over it what is drawn. The mouse is followed out of it, until let go.
fn canvas_over(app: &RooftopApp, shot: &crate::ui::FeedbackShot, room_w: f32, room_h: f32, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let size = shot.thumb.size(0);
    let (pw, ph) = (i32::from(size.width).max(1) as f32, i32::from(size.height).max(1) as f32);
    let fit = (room_w / pw).min(room_h / ph);
    let mut marks = shot.marks.clone();
    marks.extend(app.feedback_drawing.clone());
    let app = cx.entity().downgrade();
    let share = |at: Point<Pixels>, over: Bounds<Pixels>| {
        (f32::from(at.x - over.origin.x) / f32::from(over.size.width).max(1.), f32::from(at.y - over.origin.y) / f32::from(over.size.height).max(1.))
    };
    div()
        .id("fb-canvas")
        .role(gpui::Role::Image)
        .aria_label(w.t("Entourer", "Circle"))
        .relative()
        .w(px((pw * fit).round()))
        .h(px((ph * fit).round()))
        .rounded(px(10.))
        .overflow_hidden()
        .bg(t.c(t.s0))
        .cursor(gpui::CursorStyle::Crosshair)
        .child(img(shot.thumb.clone()).size_full().object_fit(ObjectFit::Fill))
        .child(
            gpui::canvas(
                |bounds, window, _| window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal),
                move |over, hitbox, window, _| {
                    shot_marks::paint(&marks, over, window);
                    let down = app.clone();
                    window.on_mouse_event(move |ev: &MouseDownEvent, phase, window, cx| {
                        if phase == DispatchPhase::Bubble && ev.button == MouseButton::Left && hitbox.is_hovered(window) {
                            cx.stop_propagation();
                            let _ = down.update(cx, |this, cx| this.begin_feedback_mark(share(ev.position, over), cx));
                        }
                    });
                    // Always listening: a quick stroke ends before the window is painted again.
                    let (moved, up) = (app.clone(), app.clone());
                    window.on_mouse_event(move |ev: &MouseMoveEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            let _ = moved.update(cx, |this, cx| this.extend_feedback_mark(share(ev.position, over), cx));
                        }
                    });
                    window.on_mouse_event(move |ev: &MouseUpEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture && ev.button == MouseButton::Left {
                            let _ = up.update(cx, |this, cx| {
                                this.extend_feedback_mark(share(ev.position, over), cx);
                                this.end_feedback_mark(cx);
                            });
                        }
                    });
                },
            )
            .absolute()
            .inset_0(),
        )
}

/// « Entourer » or « Masquer », and the way back.
fn drawing_tools(app: &RooftopApp, drawn: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let tools = [
        (MarkTool::Circle, "fb-circle", "pencil", w.t("Entourer", "Circle")),
        (MarkTool::Hide, "fb-hide", "eye-off", w.t("Masquer", "Hide")),
    ]
    .map(|(tool, id, sign, word)| {
        let on = app.feedback_tool == tool;
        segment(id, on, t)
            .role(gpui::Role::Button)
            .aria_label(word)
            .aria_selected(on)
            .h(px(30.))
            .gap(px(7.))
            .text_size(crate::theme::fsz(13.))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.feedback_tool = tool;
                cx.notify();
            }))
            .child(icon(sign, 14., if on { t.c(t.t1) } else { t.c(t.t2) }))
            .child(word)
    });
    let back = |id: &'static str, sign: &'static str, tip: &'static str| {
        icon_button(id, 32., icon(sign, 15., t.c(t.t2)), t.c(t.s3)).flex_shrink_0().aria_disabled(!drawn).when(!drawn, |el| el.opacity(0.45)).tip_button(tip, t)
    };
    div()
        .flex()
        .items_center()
        .gap(px(4.))
        .child(segments(0., 10., t).flex_1().gap(px(4.)).children(tools))
        .child(
            back("fb-undo", "undo", w.t("Annuler le dernier trait", "Undo the last mark")).on_click(cx.listener(|this, _, _, cx| this.undo_feedback_mark(cx))),
        )
        .child(
            back("fb-erase", "trash-2", w.t("Effacer tout ce qui est dessiné", "Erase everything drawn"))
                .on_click(cx.listener(|this, _, _, cx| this.erase_feedback_marks(cx))),
        )
}

fn video_line(name: String, size: u64, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let mb = size as f64 / (1024.0 * 1024.0);
    div()
        .id("fb-video-chip")
        .w_full()
        .px(px(10.))
        .py(px(7.))
        .rounded(px(9.)) // design-ok: as before
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.ca(t.accent, 0x66))
        .flex()
        .items_center()
        .gap(px(8.))
        .child(icon("film", 14., t.c(t.accent_soft)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t1))
                .child(format!("{name} ({mb:.1} Mo)")),
        )
        .child(icon_button("fb-video-rm", 22., icon("x", 11.5, t.c(t.t2)), t.c(t.s3)).on_click(cx.listener(|this, _, _, cx| {
            this.feedback_video = None;
            cx.notify();
        })))
}

/// What one can add: another capture, a picture, a video, one's voice.
fn tools(app: &RooftopApp, mic: Option<Stateful<Div>>, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let full = app.feedback_shots.len() >= crate::os_shell::MAX_FEEDBACK_SHOTS;
    let chip = |id: &'static str, sign: &'static str, word: &'static str, off: bool| {
        crate::ui::pieces::modal::choice_chip(id, "", false, t)
            .aria_label(word)
            .aria_disabled(off)
            .h(px(30.))
            .py(px(0.))
            .flex()
            .items_center()
            .gap(px(6.))
            .when(off, |el| el.opacity(0.45))
            .child(icon(sign, 13., t.c(t.t2)))
            .child(word)
    };
    div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(6.))
        .child(
            chip("fb-capture-screen", "monitor", w.t("Capture d'écran", "Screenshot"), full || app.feedback_capturing)
                .on_click(cx.listener(|this, _, window, cx| this.capture_extra_feedback_screenshot(window, cx))),
        )
        .child(chip("fb-add-image", "image-plus", w.t("Image", "Image"), full).on_click(cx.listener(|this, _, _, cx| this.pick_feedback_images(cx))))
        .child(chip("fb-add-video", "film", w.t("Vidéo", "Video"), false).on_click(cx.listener(|this, _, _, cx| this.pick_feedback_video(cx))))
        .children(mic)
}

fn copy_logs(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let word = w.t("Copier les logs", "Copy logs");
    icon_button("fb-copy-logs", 24., icon("copy", 12., t.c(t.t3)), t.c(t.s3)).flex_shrink_0().tip_button(word, t).on_click(cx.listener(|this, _, _, cx| {
        let snap = this.build_diagnostics_snapshot();
        cx.write_to_clipboard(gpui::ClipboardItem::new_string(snap));
        let w = Words::new(this.store.lang);
        this.push_toast(w.t("Logs audio et connexion copiés.", "Audio & connection logs copied."));
        cx.notify();
    }))
}

fn actions(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .flex()
        .gap(px(8.))
        .child(foot_button("fb-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t).on_click(cx.listener(|this, _, _, cx| this.close_feedback_modal(cx))))
        .child(foot_button("fb-send", Kind::Primary, w.t("Envoyer", "Send"), t).on_click(cx.listener(|this, _, _, cx| this.submit_feedback(cx))))
}
