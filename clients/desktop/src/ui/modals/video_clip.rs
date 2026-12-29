//! Video clip trim modal: live frame preview + audio replay, 10-frame filmstrip scrubber,
//! start/end bounds, live size budget, save locally, or send directly into the current chat/DM.

use gpui::{AnyElement, Context, FontWeight, ObjectFit, Role, SharedString, div, img, prelude::*, px, relative, rgb, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        CLIP_STRIP, ClipCut, ClipStep, RooftopApp,
        menu::draggable_range_hits,
        pieces::{
            button::{Kind, icon_button, on_fill, sign_button, text_button},
            modal::modal_box,
        },
        styled_text_input,
    },
    video::MAX_CLIP_BYTES,
};

const NAME_W: f32 = 64.;
const TIME_W: f32 = 44.;
const GAP: f32 = 12.;
/// Fixed dark overlays rendered strictly on top of video frames (invariant across light/dark themes).
const VIDEO_BG: u32 = 0x000000;
const OVERLAY_PLATE: u32 = 0x000000C8;
const OVERLAY_PLATE_HOVER: u32 = 0x1E1E24E6;
const SCRUB_DIM: u32 = 0x000000B0;

fn clock(ms: u64) -> String {
    let s = ms.div_ceil(1000);
    format!("{}:{:02}", s / 60, s % 60)
}

fn mb_label(bytes: usize, w: Words) -> String {
    let mb = (bytes as f64 / 1_048_576.0).max(0.1);
    format!("{mb:.1} {}", w.t("Mo", "MB"))
}

fn bound(
    id: &str,
    name: &'static str,
    at: u64,
    length: u64,
    t: ThemeTokens,
    set: fn(&mut ClipCut, u64),
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let frac = (at as f32 / length.max(1) as f32).clamp(0., 1.);
    let steps = (length / 500).clamp(10, 180) as usize;
    div()
        .flex()
        .items_center()
        .gap(px(GAP))
        .child(
            div()
                .w(px(NAME_W))
                .text_xs()
                .truncate()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .child(name),
        )
        .child(
            div()
                .relative()
                .flex_1()
                .h(px(26.))
                .flex()
                .items_center()
                .child(div().w_full().h(px(5.)).rounded_full().bg(t.c(t.s4)))
                .child(
                    div()
                        .absolute()
                        .top(px(5.))
                        .left(relative(frac))
                        .ml(px(-8.))
                        .size(px(16.))
                        .rounded_full()
                        .bg(on_fill())
                        .border_2()
                        .border_color(t.c(t.accent)),
                )
                .child(
                    div()
                        .absolute()
                        .top_0()
                        .bottom_0()
                        .left(px(-8.))
                        .right(px(-8.))
                        .child(draggable_range_hits(
                            id,
                            steps,
                            0.,
                            length as f32,
                            move |app, ms| {
                                if let Some(cut) = app.clip_cut.as_mut() {
                                    set(cut, ms as u64);
                                }
                                app.stop_clip_again();
                            },
                            cx,
                        )),
                ),
        )
        .child(
            div()
                .w(px(TIME_W))
                .font(crate::theme::rooftop_mono_font(FontWeight::NORMAL))
                .text_xs()
                .text_color(t.c(t.t1))
                .child(clock(at)),
        )
        .into_any_element()
}

/// Inline status line with fixed minimum height so trim sliders never shift while dragging.
fn status_line(cut: &ClipCut, w: Words, t: ThemeTokens) -> gpui::Div {
    let line = div()
        .min_h(px(20.))
        .flex()
        .items_center()
        .gap_2()
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD);
    match &cut.step {
        ClipStep::Failed(why) => line
            .text_color(t.c(t.red_hi))
            .child(SharedString::from(why.clone())),
        ClipStep::Exporting => line
            .text_color(t.c(t.t2))
            .child(w.t("Préparation du clip…", "Preparing clip…")),
        ClipStep::Cutting => {
            let done = cut.note.clone().or_else(|| {
                let path = cut.saved.as_ref()?;
                Some(
                    w.t("Enregistré sur ton PC : {0}", "Saved on your computer: {0}")
                        .replace("{0}", path),
                )
            });
            line.when_some(done, |line, said| {
                line.text_color(t.c(t.t1))
                    .child(icon("check", 14., t.c(t.green)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(SharedString::from(said)),
                    )
            })
        }
    }
}

pub(super) fn render_video_clip(
    app: &mut RooftopApp,
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let w = Words::new(app.store.lang);
    let Some(cut) = app.clip_cut.as_ref() else {
        return div().into_any_element();
    };
    let length = cut.held.length_ms();
    let max_secs = cut.max_clip_ms() / 1_000;
    let seen_at = cut.seen_at();
    let shown_at = seen_at.unwrap_or(if cut.shows_end { cut.to_ms } else { cut.from_ms });
    let preview = cut.frame_at(shown_at);
    let playing = seen_at.is_some();
    let exporting = matches!(cut.step, ClipStep::Exporting);
    let est_bytes = cut.estimated_bytes();
    let over_chat_cap = est_bytes > MAX_CLIP_BYTES;
    let chat_target = app.clip_chat_target();
    let typed_title = app.clip_title_input.read(cx).as_str().trim().to_string();
    let effective_title = if !typed_title.is_empty() {
        typed_title
    } else if !cut.who.trim().is_empty() {
        w.t("Clip de {0}", "Clip of {0}").replace("{0}", cut.who.trim())
    } else {
        w.t("Clip vidéo", "Video clip").to_string()
    };
    let already_saved = cut.saved.is_some() && cut.saved_as == effective_title;

    let preview_w = (540.0_f32.min(max_w) - 40.0).max(240.0);
    let preview_h = (preview_w * 9.0 / 16.0).clamp(150.0, 276.0);

    let play_btn = div() // piece-ok: circular overlay playback button over video frame
        .id("clip-play")
        .role(Role::Button)
        .aria_label(if playing {
            w.t("Pause", "Pause")
        } else {
            w.t("Lire l'extrait", "Play preview")
        })
        .size(px(44.))
        .rounded_full()
        .bg(rgba(OVERLAY_PLATE))
        .hover(|s| s.bg(rgba(OVERLAY_PLATE_HOVER)))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            if playing {
                this.stop_clip_again();
            } else {
                this.see_clip_again();
            }
            cx.notify();
        }))
        .child(icon(if playing { "pause" } else { "play" }, 18., on_fill()));

    let stage = div()
        .relative()
        .w_full()
        .h(px(preview_h))
        .rounded(px(10.))
        .overflow_hidden()
        .bg(rgb(VIDEO_BG))
        .flex()
        .items_center()
        .justify_center()
        .when_some(preview, |s, frame| {
            s.child(img(frame).size_full().object_fit(ObjectFit::Contain))
        })
        .when(cut.frames.is_empty(), |s| {
            s.child(
                div()
                    .text_xs()
                    .text_color(t.c(t.t3))
                    .child(w.t("Aperçu du clip…", "Clip preview…")),
            )
        })
        .child(
            div()
                .absolute()
                .inset_0()
                .flex()
                .items_center()
                .justify_center()
                .child(play_btn),
        )
        .child(
            div()
                .absolute()
                .bottom(px(8.))
                .right(px(8.))
                .px_2()
                .py_1()
                .rounded(px(6.))
                .bg(rgba(OVERLAY_PLATE))
                .font(crate::theme::rooftop_mono_font(FontWeight::SEMIBOLD))
                .text_xs()
                .text_color(on_fill())
                .child(clock(shown_at)),
        );

    let (a, b) = (
        cut.from_ms as f32 / length.max(1) as f32,
        cut.to_ms as f32 / length.max(1) as f32,
    );
    let mut strip = div()
        .relative()
        .w_full()
        .h(px(40.))
        .rounded(px(6.))
        .overflow_hidden()
        .bg(rgb(VIDEO_BG))
        .flex();
    for i in 0..CLIP_STRIP {
        let cell = div().flex_1().h_full().overflow_hidden();
        strip = strip.child(
            match cut.frame_at(length * (2 * i as u64 + 1) / (2 * CLIP_STRIP as u64)) {
                Some(frame) => cell.child(img(frame).size_full().object_fit(ObjectFit::Cover)),
                None => cell,
            },
        );
    }
    strip = strip
        .child(
            div()
                .absolute()
                .top_0()
                .left_0()
                .h_full()
                .w(relative(a))
                .bg(rgba(SCRUB_DIM)),
        )
        .child(
            div()
                .absolute()
                .top_0()
                .right_0()
                .h_full()
                .w(relative((1.0_f32 - b).max(0.0)))
                .bg(rgba(SCRUB_DIM)),
        )
        .child(
            div()
                .absolute()
                .top_0()
                .left(relative(a))
                .h_full()
                .w(relative((b - a).max(0.0)))
                .rounded(px(6.))
                .border_2()
                .border_color(t.c(t.accent)),
        );
    if let Some(at) = seen_at {
        strip = strip.child(
            div()
                .absolute()
                .top_0()
                .left(relative((at as f32 / length.max(1) as f32).clamp(0., 1.)))
                .w(px(2.))
                .h_full()
                .bg(on_fill()),
        );
    }
    strip = strip.child(draggable_range_hits(
        "clip-strip",
        120,
        0.,
        length as f32,
        |app, ms| {
            if let Some(cut) = app.clip_cut.as_mut() {
                cut.drag_to(ms as u64);
            }
            app.stop_clip_again();
        },
        cx,
    ));

    let secs = cut.to_ms.saturating_sub(cut.from_ms).div_ceil(1000).to_string();
    let size_txt = mb_label(est_bytes, w);
    let len_summary = w
        .t("Durée du clip : {0} s", "Clip length: {0} s")
        .replace("{0}", &secs);
    let range_hint = w
        .t("de 5 à {0} secondes", "from 5 to {0} seconds")
        .replace("{0}", &max_secs.to_string());

    let privacy_copy = if chat_target.as_ref().is_some_and(|c| c.encrypted) {
        w.t(
            "Le clip contient aussi les voix de l'appel. Envoyé ici, il est chiffré de bout en bout comme ce salon.",
            "The clip also holds the voices of the call. Sent here, it is end-to-end encrypted like this chat.",
        )
    } else {
        w.t(
            "Le clip contient aussi les voix de l'appel. Envoyé dans le chat, il suit exactement la confidentialité du salon.",
            "The clip also holds the voices of the call. Sent in chat, it uses the exact same privacy as images and videos.",
        )
    };

    let save_btn = sign_button(
        "clip-save",
        Kind::Soft,
        icon(if already_saved { "folder-open" } else { "download" }, 13., t.c(t.t1)),
        if already_saved {
            w.t("Ouvrir le dossier", "Open folder")
        } else {
            w.t("Enregistrer sur ce PC", "Save on this PC")
        },
        t,
    )
    .gap(px(6.))
    .when(!exporting, |b| {
        b.on_click(cx.listener(|this, _, _, cx| this.save_clip_cut(cx)))
    });

    let send_btn: AnyElement = match chat_target {
        Some(ref target) if !over_chat_cap => {
            let label = w
                .t("Envoyer dans {0}", "Send to {0}")
                .replace("{0}", &target.label);
            let ico_name = if target.encrypted { "lock" } else { "send" };
            sign_button(
                "clip-send-chat",
                Kind::Primary,
                icon(ico_name, 13., on_fill()),
                label,
                t,
            )
            .gap(px(6.))
            .when(exporting, |b| b.opacity(0.6))
            .when(!exporting, |b| {
                b.on_click(cx.listener(|this, _, _, cx| this.send_clip_cut_to_chat(cx)))
            })
            .into_any_element()
        }
        Some(_) => text_button(
            "clip-send-over",
            Kind::Quiet,
            w.t("Trop lourd (> 24 Mo)", "Over 24 MB limit"),
            t,
        )
        .opacity(0.65)
        .into_any_element(),
        None => text_button(
            "clip-send-none",
            Kind::Quiet,
            w.t("Ouvre un salon pour envoyer", "Open a chat to send"),
            t,
        )
        .opacity(0.65)
        .into_any_element(),
    };

    let set_from: fn(&mut ClipCut, u64) = ClipCut::set_from;
    let set_to: fn(&mut ClipCut, u64) = ClipCut::set_to;

    modal_box(540., max_w, t)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .min_w_0()
                        .child(icon("scissors", 16., t.c(t.accent)))
                        .child(
                            div()
                                .text_base()
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .truncate()
                                .child(w.t("Faire un clip", "Make a clip")),
                        )
                        .when(!cut.who.trim().is_empty(), |row| {
                            row.child(
                                div()
                                    .text_xs()
                                    .text_color(t.c(t.t3))
                                    .truncate()
                                    .child(SharedString::from(cut.who.clone())),
                            )
                        }),
                )
                .child(
                    icon_button("clip-close", 28., icon("x", 14., t.c(t.t2)), t.c(t.s3))
                        .role(Role::Button)
                        .aria_label(w.t("Fermer", "Close"))
                        .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
                ),
        )
        .child(stage)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .text_xs()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(SharedString::from(len_summary)),
                        )
                        .child(div().text_color(t.c(t.t3)).child("·"))
                        .child(
                            div()
                                .font(crate::theme::rooftop_mono_font(FontWeight::SEMIBOLD))
                                .text_color(if over_chat_cap { t.c(t.red_hi) } else { t.c(t.t2) })
                                .child(SharedString::from(format!("~{size_txt}"))),
                        ),
                )
                .child(
                    div()
                        .text_color(t.c(t.t2))
                        .child(SharedString::from(range_hint)),
                ),
        )
        .child(
            div()
                .pl(px(NAME_W + GAP))
                .pr(px(TIME_W + GAP))
                .child(strip),
        )
        .child(bound(
            "clip-from",
            w.t("Début", "Start at"),
            cut.from_ms,
            length,
            t,
            set_from,
            cx,
        ))
        .child(bound(
            "clip-to",
            w.t("Fin", "End at"),
            cut.to_ms,
            length,
            t,
            set_to,
            cx,
        ))
        .child(
            div()
                .px_3()
                .py_2()
                .rounded(px(8.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .child(styled_text_input(
                    "clip-title-input",
                    app.clip_title_input.downgrade(),
                    w.t("Titre (facultatif)", "Title (optional)"),
                    t.c(t.s2),
                    t.c(t.s2),
                    t.c(t.t1),
                    t.c(t.t3),
                )),
        )
        .child(div().text_xs().text_color(t.c(t.t2)).child(privacy_copy))
        .child(status_line(cut, w, t))
        .child(
            div()
                .flex()
                .flex_wrap()
                .justify_end()
                .gap_2()
                .child(save_btn)
                .child(send_btn),
        )
        .into_any_element()
}
