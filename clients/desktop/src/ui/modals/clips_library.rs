//! The clips and recordings kept on this computer.

use gpui::{Context, FontWeight, MouseButton, MouseDownEvent, SharedString, Stateful, div, prelude::*, px, rgb};

use super::super::tooltip_pill;
use crate::{
    assets::icon,
    i18n::Words,
    store::SavedClip,
    theme::{ThemeTokens, fsz},
    ui::{
        RooftopApp,
        menu::{new_anchor_slot, track_anchor_bounds},
        pieces::{
            button::{Kind, button, sign_button},
            modal::{modal_box, modal_title},
        },
        room::format_clip_clock,
    },
};

/// A file's size, in the reader's units.
fn size_text(bytes: u64, w: Words) -> String {
    if bytes >= 1_048_576 {
        format!("{:.1} {}", bytes as f64 / 1_048_576.0, w.t("Mo", "MB"))
    } else {
        format!("{:.1} {}", bytes as f64 / 1024.0, w.t("Ko", "KB"))
    }
}

/// « Vidéo · 0:30 · 9.4 Mo »
fn about(clip: &SavedClip, w: Words) -> String {
    let what = if clip.is_video() {
        w.t("Vidéo", "Video")
    } else if clip.is_clip {
        w.t("Audio", "Audio")
    } else {
        w.t("Appel enregistré", "Recorded call")
    };
    format!("{what} · {}:{:02} · {}", clip.duration_secs / 60, clip.duration_secs % 60, size_text(clip.size_bytes, w))
}

/// A square button of a row: a sign, and what it does under the mouse.
fn act(id: &str, clip: &SavedClip, sign: &str, name: &'static str, t: ThemeTokens) -> Stateful<gpui::Div> {
    button(SharedString::from(format!("{id}-{}", clip.id)), Kind::Soft, name, t)
        .size(px(30.))
        .px_0()
        .tooltip(tooltip_pill(name.to_string(), t))
        .child(icon(sign, 14., t.c(t.t1)))
}

fn row(app: &RooftopApp, clip: &SavedClip, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let video = clip.is_video();
    let clip_key = format!("local-clip:{}", clip.path);
    let clip_ext = std::path::Path::new(&clip.path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("ogg")
        .to_string();
    let snap = app.sounds.clip_snapshot();
    let is_active = !video && snap.active_url.as_deref() == Some(clip_key.as_str());
    let is_playing = is_active && snap.playing;
    let is_loading = !video && snap.loading_url.as_deref() == Some(clip_key.as_str());
    let progress = if is_active { snap.progress } else { 0.0 };

    let (path, to_send, to_download, to_delete) = (clip.path.clone(), clip.id.clone(), clip.id.clone(), clip.id.clone());
    let play_key = clip_key.clone();
    let play_ext = clip_ext.clone();
    let scrub_key = clip_key.clone();
    let scrub_ext = clip_ext.clone();
    let scrub_rect = new_anchor_slot();
    let scrub_rect_c = scrub_rect.clone();

    let del_key = format!("cl-del-{}", clip.id);
    let sure = app.clip_sure.as_ref() == Some(&del_key);
    let when = chrono::DateTime::from_timestamp(clip.created_at as i64, 0)
        .map(|at| at.with_timezone(&chrono::Local).format("%d/%m %H:%M").to_string())
        .unwrap_or_default();

    let active_ink = t.c(t.s0);
    let play_btn_label = if is_playing { w.t("Pause", "Pause") } else { w.t("Lire", "Play") };

    div()
        .p(px(10.))
        .rounded(px(10.))
        .bg(t.c(t.s2))
        .when(is_active, |card| card.border_1().border_color(t.ca(t.green, 0x66)))
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(
            div()
                .flex()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(72.))
                        .h(px(42.))
                        .rounded(px(8.))
                        .bg(if is_playing { t.ca(t.green, 0x22) } else { t.c(t.s3) })
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(icon(
                            if video { "film" } else { "audio-lines" },
                            18.,
                            if is_playing { t.c(t.green) } else { t.c(t.t2) },
                        )),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(div().truncate().text_size(fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(clip.title.clone()))
                        .child(
                            div()
                                .id(SharedString::from(format!("cl-about-{}", clip.id)))
                                .truncate()
                                .text_size(fsz(11.))
                                .text_color(t.c(t.t3))
                                .tooltip(tooltip_pill(when, t))
                                .child(about(clip, w)),
                        ),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            button(SharedString::from(format!("cl-play-{}", clip.id)), Kind::Soft, play_btn_label, t)
                                .size(px(30.))
                                .px_0()
                                .when(is_playing, |b| b.bg(t.c(t.green)))
                                .tooltip(tooltip_pill(play_btn_label.to_string(), t))
                                .child(icon(
                                    if is_playing { "pause" } else { "play" },
                                    14.,
                                    if is_playing { active_ink } else { t.c(t.t1) },
                                ))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    if video {
                                        crate::os_shell::open_local_path(&path);
                                    } else {
                                        this.stop_soundbox();
                                        this.toggle_audio_clip(play_key.clone(), play_ext.clone(), cx);
                                    }
                                })),
                        )
                        .child(act("cl-send", clip, "send", w.t("Envoyer", "Send"), t).on_click(cx.listener(move |this, _, _, cx| {
                            this.send_saved_clip_to_chat(&to_send, cx);
                            cx.notify();
                        })))
                        .child(
                            act("cl-down", clip, "download", w.t("Télécharger", "Download"), t)
                                .on_click(cx.listener(move |this, _, _, _| this.download_clip(&to_download))),
                        )
                        // The summary and the transcript made before the Studio left.
                        .when_some(clip.text_path.clone(), |acts, text| {
                            acts.child(
                                act("cl-text", clip, "file-text", w.t("Ouvrir le texte (résumé, transcription)", "Open the text (summary, transcript)"), t)
                                    .on_click(move |_, _, _| crate::os_shell::open_local_path(&text)),
                            )
                        })
                        .child({
                            let name = if sure { w.t("Confirmer ?", "Confirm?") } else { w.t("Supprimer", "Delete") };
                            let del = button(SharedString::from(del_key.clone()), if sure { Kind::Danger } else { Kind::Soft }, name, t);
                            if sure {
                                del.child(name)
                            } else {
                                del.size(px(30.)).px_0().tooltip(tooltip_pill(name.to_string(), t)).child(icon("trash-2", 14., t.c(t.red_hi)))
                            }
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if this.clip_sure.take().as_ref() == Some(&del_key) {
                                    this.delete_clip(&to_delete);
                                } else {
                                    this.clip_sure = Some(del_key.clone());
                                }
                                cx.notify();
                            }))
                        }),
                ),
        )
        .when(is_active || is_loading, |card| {
            let clock = if is_loading {
                "…".to_string()
            } else {
                format!("{} / {}", format_clip_clock(snap.position_ms), format_clip_clock(snap.duration_ms))
            };
            let rate = snap.playback_rate;
            let rate_label = crate::sounds::format_clip_playback_rate(rate);
            card.child(
                div()
                    .pt(px(2.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(
                        div()
                            .id(SharedString::from(format!("cl-scrub-{}", clip.id)))
                            .relative()
                            .flex_1()
                            .min_w_0()
                            .h(px(18.))
                            .flex()
                            .items_center()
                            .cursor_pointer()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                                    cx.stop_propagation();
                                    if let Some(b) = scrub_rect_c.get() {
                                        let w_px: f32 = b.size.width.into();
                                        let frac = if w_px > 1.0 {
                                            let x_px: f32 = (ev.position.x - b.origin.x).into();
                                            (x_px / w_px).clamp(0.0, 1.0)
                                        } else {
                                            0.0
                                        };
                                        this.clip_scrub_drag = Some((scrub_key.clone(), scrub_ext.clone(), b));
                                        this.seek_audio_clip(scrub_key.clone(), scrub_ext.clone(), frac, cx);
                                    }
                                }),
                            )
                            .child(track_anchor_bounds(scrub_rect))
                            .child(
                                div()
                                    .w_full()
                                    .h(px(5.))
                                    .rounded_full()
                                    .bg(t.c(t.s4))
                                    .overflow_hidden()
                                    .child(
                                        div()
                                            .h_full()
                                            .w(gpui::relative(if is_loading { 0.35 } else { progress }))
                                            .rounded_full()
                                            .bg(t.c(t.green)),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .text_size(fsz(10.5))
                            .text_color(t.c(t.t2))
                            .child(clock),
                    )
                    .child(
                        div()
                            .id(SharedString::from(format!("cl-spd-{}", clip.id)))
                            .flex_shrink_0()
                            .h(px(20.))
                            .px(px(6.))
                            .rounded_full()
                            .bg(if rate > 1.05 { t.ca(t.accent, 0x38) } else { t.c(t.s3) })
                            .hover(|s| s.bg(t.c(t.chosen)))
                            .flex()
                            .items_center()
                            .justify_center()
                            .cursor_pointer()
                            .text_size(fsz(10.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(if rate > 1.05 { t.c(t.t1) } else { t.c(t.t2) })
                            .tooltip(tooltip_pill(w.t("Vitesse de lecture", "Playback speed").to_string(), t))
                            .on_click(cx.listener(|this, _, _, cx| {
                                cx.stop_propagation();
                                this.cycle_audio_clip_speed(cx);
                            }))
                            .child(rate_label),
                    ),
            )
        })
}

pub(super) fn render_clips_library(app: &mut RooftopApp, max_w: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let empty = app.store.clips.is_empty();
    let local_clip_active = app
        .sounds
        .clip_snapshot()
        .active_url
        .as_deref()
        .is_some_and(|u| u.starts_with("local-clip:"));
    let mut list = div().id("clips-scroll").flex().flex_col().gap_2().max_h(px(420.)).overflow_y_scroll();
    for clip in app.store.clips.iter().rev() {
        list = list.child(row(app, clip, w, t, cx).flex_shrink_0());
    }
    modal_box(560., max_w, t)
        .child(modal_title("clips-close", w.t("Clips & Enregistrements", "Clips & Recordings"), w, t, cx))
        .child(if empty {
            div()
                .py_4()
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t("Aucun clip ou enregistrement local pour l'instant.", "No local clips or recordings yet."))
                .into_any_element()
        } else {
            list.into_any_element()
        })
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_xs()
                        .text_color(t.c(t.t3))
                        .child(w.t("Gardés sur cet appareil seulement", "Kept on this device only")),
                )
                .when(local_clip_active || app.sounds.is_soundbox_playing(), |foot| {
                    foot.child(
                        sign_button("clips-stop-play", Kind::Danger, icon("square", 10., rgb(0xFFFFFF)), "Stop", t) // design-ok: white on a filled button, on every theme
                            .gap(px(5.))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.sounds.clip_stop();
                                this.stop_soundbox();
                                cx.notify();
                            })),
                    )
                })
                .child(
                    sign_button("clips-open-folder", Kind::Soft, icon("folder-open", 12., t.c(t.t2)), w.t("Ouvrir le dossier", "Open folder"), t)
                        .gap(px(5.))
                        .on_click(|_, _, _| crate::os_shell::open_local_path(&crate::store::clips_dir().to_string_lossy())),
                ),
        )
}
