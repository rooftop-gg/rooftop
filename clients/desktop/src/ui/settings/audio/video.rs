//! The picture: the screen one shares, the camera, the clips.

use gpui::{Context, Div, FontWeight, SharedString, div, img, prelude::*, px, rgb, rgba};
use std::sync::atomic::Ordering;

use crate::{
    assets::icon,
    i18n::Words,
    store::CamQuality,
    theme::ThemeTokens,
    ui::{
        ModalKind, RooftopApp, motion,
        pieces::settings::{card, card_title_icon, hint, label, setting_label, small, toggle_pill},
    },
};
use crate::ui::pieces::button::icon_button;

pub(super) fn video(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    card(t)
        .child(card_title_icon(
            "video",
            w.t("Caméra, partage et clips", "Camera, sharing and clips"),
            t,
        ))
        .child(share_quality(app, w, t, cx))
        .child(camera(app, w, t, cx))
        .child(hardware_encoding(app, w, t, cx))
        .child(av1(app, w, t, cx))
        .child(clips(app, w, t, cx))
        .child(video_clips(app, w, t, cx))
        .child(
            div()
                .px_4()
                .py_3()
                .border_t_1()
                .border_color(t.c(t.border_subtle))
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .child(label(
                            w.t(
                                "Autoriser ma voix et mon partage dans les enregistrements et clips",
                                "Allow my voice and screen share in recordings and clips",
                            ),
                            t,
                        ))
                        .child(hint(
                            w.t(
                                "Si désactivé, votre voix et votre partage d'écran sont exclus des enregistrements et clips des autres membres.",
                                "When off, your voice and screen share are excluded from other members' recordings and clips.",
                            ),
                            t,
                        )),
                )
                .child(toggle_pill("clip-voice-consent", app.store.allow_voice_in_clips, t).on_click(cx.listener(|this, _, _, cx| {
                    this.set_allow_voice_in_clips(!this.store.allow_voice_in_clips);
                    cx.notify();
                }))),
        )
}

/// The size sent and the images a second.
fn share_quality(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py_3()
        .flex()
        .flex_col()
        .gap_2()
        .child(
            div()
                .flex()
                .flex_col()
                .child(label(w.t("Partage d'écran", "Screen share"), t))
                .child(hint(
                    w.t(
                        "Ce que tes amis reçoivent au plus. 1440p et 4K si ton écran est assez grand.",
                        "The most your friends receive. 1440p and 4K when what you show is tall enough.",
                    ),
                    t,
                )),
        )
        .child({
            let now = app.screen_choice();
            let fit = app.recommended_screen();
            let rec = |label: String, on: bool| if on { format!("{label} · {}", w.t("Recommandé", "Recommended")) } else { label };
            let seg = |id: SharedString, on: bool, label: String| {
                div()
                    .id(id)
                    .px_3()
                    .py_1()
                    .rounded(px(6.))
                    .bg(if on { t.c(t.chosen) } else { rgba(0) })
                    .text_xs()
                    .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
                    .cursor_pointer()
                    .child(label)
            };
            let group = || div().flex().flex_wrap().p(px(3.)).rounded(px(9.)).bg(t.c(t.s0)).border_1().border_color(t.c(t.border));
            let mut sizes = group();
            for size in crate::screen_quality::offered_sizes(app.effective_screen_source_height()) {
                sizes = sizes.child(seg(format!("sq-{size}").into(), now.size == size, rec(crate::screen_quality::size_label(size), size == fit.size)).on_click(cx.listener(move |this, _, _, cx| {
                    this.set_publisher_screen_choice(Some(size), None);
                    cx.notify();
                })));
            }
            let mut rates = group();
            for &fps in crate::screen_quality::fps_choices() {
                rates = rates.child(seg(format!("sfps-{fps}").into(), now.fps == fps, rec({ let (fr, en) = crate::screen_quality::fps_words(fps); w.t(&fr, &en).to_string() }, fps == fit.fps)).on_click(cx.listener(move |this, _, _, cx| {
                    this.set_publisher_screen_choice(None, Some(fps));
                    cx.notify();
                })));
            }
            div().flex().flex_wrap().items_center().gap_2().child(sizes).child(rates)
        })
}

/// Which camera, a look at oneself, the mirror and the blur.
fn camera(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .flex_col()
        .gap_3()
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap_2()
                .child(setting_label(
                    w.t("Caméra", "Camera"),
                    if app.available_cameras.is_empty() {
                        w.t("Aucune caméra détectée", "No camera detected").to_string()
                    } else if app.store.cam_device.is_empty() {
                        app.available_cameras[0].label.clone()
                    } else {
                        app.available_cameras
                            .iter()
                            .find(|c| c.id == app.store.cam_device)
                            .map(|c| c.label.clone())
                            .unwrap_or_else(|| app.store.cam_device.clone())
                    },
                    t,
                ))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap_2()
                        .when(app.available_cameras.len() > 1, |row| {
                            row.child(
                                div()
                                    .id("cam-dev-pick")
                                    .h(px(28.))
                                    .px(px(9.))
                                    .rounded(px(8.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.c(t.border))
                                    .flex()
                                    .items_center()
                                    .gap_1()
                                    .text_xs()
                                    .text_color(t.c(t.t1))
                                    .cursor_pointer()
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.cam_dev_menu_open = !this.cam_dev_menu_open;
                                        this.refresh_cameras();
                                        cx.notify();
                                    }))
                                    .child(w.t("Source", "Device"))
                                    .child(icon("chevron-down", 12., t.c(t.t3))),
                            )
                        })
                        .child(
                            icon_button("cam-refresh-btn", 28., icon("refresh-cw", 12., t.c(t.t2)), t.c(t.s3))
                                .rounded(px(8.))
                                .bg(t.c(t.s2))
                                .border_1()
                                .border_color(t.c(t.border))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.refresh_cameras();
                                    cx.notify();
                                })),
                        )
                        .child(
                            div()
                                .id("cam-preview-btn")
                                .h(px(28.))
                                .px(px(10.))
                                .rounded(px(8.))
                                .bg(if app.cam_preview_on { t.ca(t.green, 0x24) } else { t.c(t.s2) })
                                .border_1()
                                .border_color(if app.cam_preview_on { t.c(t.green) } else { t.c(t.border) })
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if app.cam_preview_on { t.c(t.green) } else { t.c(t.t1) })
                                .cursor_pointer()
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.toggle_cam_preview();
                                    cx.notify();
                                }))
                                .child(icon(if app.cam_preview_on { "video-off" } else { "video" }, 12., if app.cam_preview_on { t.c(t.green) } else { t.c(t.t2) }))
                                .child(if app.cam_preview_on {
                                    w.t("Arrêter", "Stop")
                                } else {
                                    w.t("Tester", "Preview")
                                }),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(small(w.t("Miroir", "Mirror"), t))
                                .child(toggle_pill("cam-mirror-tog", app.store.cam_mirror, t).on_click(cx.listener(|this, _, _, cx| {
                                    this.store.cam_mirror = !this.store.cam_mirror;
                                    this.store.save();
                                    this.restart_camera_if_active();
                                    cx.notify();
                                }))),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(small(w.t("Flou d'arrière-plan", "Background blur"), t))
                                .child(toggle_pill("cam-blur-tog", app.store.cam_bg_blur, t).on_click(cx.listener(|this, _, _, cx| {
                                    let next = !this.store.cam_bg_blur;
                                    this.set_cam_bg_blur(next);
                                    cx.notify();
                                }))),
                        )
                        .child(
                            div()
                                .flex()
                                .p(px(3.))
                                .rounded(px(9.))
                                .bg(t.c(t.s0))
                                .border_1()
                                .border_color(t.c(t.border))
                                .child(cam_chip(app, t, "cam-360", CamQuality::Q360, "360p", cx))
                                .child(cam_chip(app, t, "cam-720", CamQuality::Q720, "720p", cx))
                                .child(cam_chip(app, t, "cam-1080", CamQuality::Q1080, "1080p", cx)),
                        ),
                ),
        )
        .when(app.cam_dev_menu_open && !app.available_cameras.is_empty(), |col| {
            let mut list = div()
                .rounded(px(10.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.c(t.border))
                .p(px(4.))
                .flex()
                .flex_col()
                .gap(px(2.));
            for cam in &app.available_cameras {
                let cid = cam.id.clone();
                let active = app.store.cam_device == cam.id
                    || (app.store.cam_device.is_empty()
                        && app.available_cameras.first().map(|c| &c.id) == Some(&cam.id));
                list = list.child(
                    div()
                        .id(SharedString::from(format!("set-cam-dev-{}", cam.id)))
                        .px_3()
                        .py(px(6.))
                        .rounded(px(7.))
                        .bg(if active { t.c(t.chosen) } else { rgba(0) })
                        .hover(|s| s.bg(t.c(t.s2)))
                        .text_xs()
                        .text_color(if active { t.c(t.t1) } else { t.c(t.t2) })
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.store.cam_device = cid.clone();
                            this.store.save();
                            this.cam_dev_menu_open = false;
                            this.restart_camera_if_active();
                            cx.notify();
                        }))
                        .child(cam.label.clone()),
                );
            }
            col.child(list)
        })
        .when(app.cam_preview_on, |col| {
            col.child(
                div()
                    .w(px(280.))
                    .h(px(158.))
                    .rounded(px(12.))
                    .overflow_hidden()
                    .bg(rgb(0x09090D))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .flex()
                    .items_center()
                    .justify_center()
                    .map(|box_el| match &app.cam_preview_frame {
                        Some(fr) => box_el.child(
                            img(fr.image.clone())
                                .size_full()
                                .rounded(px(11.))
                                .object_fit(gpui::ObjectFit::Cover),
                        ),
                        None => box_el.child(hint(w.t("Démarrage caméra…", "Starting camera…"), t)),
                    }),
            )
        })
}

fn hardware_encoding(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex()
                .flex_col()
                .min_w_0()
                .child(label(w.t("Accélération matérielle vidéo", "Hardware video encoding"), t))
                .child(hint(
                    w.t(
                        "Encode le partage d'écran et la webcam via le GPU (NVENC / VAAPI / VideoToolbox)",
                        "Encode screen shares and webcam on the GPU (NVENC / VAAPI / VideoToolbox)",
                    ),
                    t,
                )),
        )
        .child(
            toggle_pill("set-hw-video-encode", app.store.hw_video_encode, t).on_click(
                cx.listener(|this, _, _, cx| {
                    this.store.hw_video_encode = !this.store.hw_video_encode;
                    this.audio_shared
                        .hw_video_encode
                        .store(this.store.hw_video_encode, Ordering::Relaxed);
                    crate::livekit_client::reset_hw_screen_encode_fallback();
                    this.store.save();
                    cx.notify();
                }),
            ),
        )
}

fn av1(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex()
                .flex_col()
                .min_w_0()
                .child(label(w.t("Codec AV1 (expérimental)", "AV1 codec (experimental)"), t))
                .child(hint(
                    w.t(
                        "Meilleure netteté à débit égal (GPU compatible requis ; sans secours H.264)",
                        "Sharper video at the same bitrate (compatible GPU required; no H.264 backup)",
                    ),
                    t,
                )),
        )
        .child(
            toggle_pill("set-av1-encode", app.store.av1_encode, t).on_click(
                cx.listener(|this, _, _, cx| {
                    this.store.av1_encode = !this.store.av1_encode;
                    this.audio_shared
                        .av1_encode
                        .store(this.store.av1_encode, Ordering::Relaxed);
                    this.store.save();
                    cx.notify();
                }),
            ),
        )
}

/// How many seconds a clip keeps, and the ones already kept.
fn clips(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .px_4()
        .py_3()
        .border_t_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .items_center()
        .justify_between()
        .child(
            div()
                .flex()
                .flex_col()
                .child(label(w.t("Clips instantanés", "Instant clips"), t))
                .child(hint(format!("{} clip(s)", app.store.clips.len()), t)),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(toggle_pill("clip-buf-on", app.store.clip_buffer_enabled, t).on_click(cx.listener(|this, _, _, cx| {
                    this.set_clip_config(!this.store.clip_buffer_enabled, this.store.clip_duration_secs);
                    cx.notify();
                })))
                .children([("clip-15", 15, "15s"), ("clip-30", 30, "30s"), ("clip-60", 60, "60s")].map(|(id, secs, label)| {
                    div()
                        .id(id)
                        .px_2()
                        .py_1()
                        .rounded(px(6.))
                        .bg(if app.store.clip_duration_secs == secs { t.c(t.chosen) } else { t.c(t.s2) })
                        .text_xs()
                        .text_color(t.c(t.t1))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.set_clip_config(this.store.clip_buffer_enabled, secs);
                            cx.notify();
                        }))
                        .child(label)
                }))
                .child(
                    div()
                        .id("open-clips-lib")
                        .px_3()
                        .py_1()
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.c(t.border))
                        .text_xs()
                        .text_color(t.c(t.t1))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.active_modal = Some(ModalKind::ClipsLibrary);
                            cx.notify();
                        }))
                        .child(w.t("Bibliothèque", "Library")),
                ),
        )
}

/// Zero-transcode video clip ring buffer: disabled by default, with explicit E2EE call opt-in.
fn video_clips(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let tier = app.video_stats.clips.tier();
    let max_secs = (tier.longest_ms / 1_000).to_string();
    let max_mb = (tier.budget_bytes / (1024 * 1024)).to_string();
    let cap_hint = w
        .t(
            "Désactivé par défaut. Tampon local sans réencodage (max {0} s · {1} Mo RAM) sur tes partages et ceux que tu regardes.",
            "Off by default. Local zero-transcode buffer (max {0} s · {1} MB RAM) for your shares and streams you watch.",
        )
        .replace("{0}", &max_secs)
        .replace("{1}", &max_mb);

    div()
        .flex()
        .flex_col()
        .child(
            div()
                .px_4()
                .py_3()
                .border_t_1()
                .border_color(t.c(t.border_subtle))
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .child(label(
                            w.t("Clips vidéo des partages d'écran", "Screen share video clips"),
                            t,
                        ))
                        .child(hint(cap_hint, t)),
                )
                .child(
                    toggle_pill("video-clips-on", app.store.video_clips_enabled, t).on_click(
                        cx.listener(|this, _, _, cx| {
                            this.set_video_clips_enabled(!this.store.video_clips_enabled);
                            cx.notify();
                        }),
                    ),
                ),
        )
        .when(app.store.video_clips_enabled, |col| {
            col.child(
                div()
                    .px_4()
                    .py_3()
                    .border_t_1()
                    .border_color(t.c(t.border_subtle))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(label(
                                w.t(
                                    "Autoriser les clips vidéo en appel chiffré (E2EE)",
                                    "Allow video clips in encrypted (E2EE) calls",
                                ),
                                t,
                            ))
                            .child(hint(
                                w.t(
                                    "Désactivé par défaut : aucune image n'est gardée en RAM durant un appel E2EE tant que tu ne l'actives pas.",
                                    "Off by default: no video frames are buffered during E2EE calls unless you enable this.",
                                ),
                                t,
                            )),
                    )
                    .child(
                        toggle_pill("video-clips-e2ee", app.store.video_clips_in_e2ee, t).on_click(
                            cx.listener(|this, _, _, cx| {
                                this.set_video_clips_in_e2ee(!this.store.video_clips_in_e2ee);
                                cx.notify();
                            }),
                        ),
                    ),
            )
        })
}

fn cam_chip(app: &RooftopApp, t: ThemeTokens, id: &'static str, q: CamQuality, label: &'static str, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let active = app.store.cam_quality == q;
    div()
        .id(id)
        .h(px(26.))
        .px_2()
        .rounded(px(6.))
        .bg(if active { t.c(t.chosen) } else { rgba(0) })
        .flex()
        .items_center()
        .justify_center()
        .text_xs()
        .text_color(if active { t.c(t.t1) } else { t.c(t.t2) })
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.store.cam_quality = q;
            this.store.save();
            this.restart_camera_if_active();
            cx.notify();
        }))
        .child(label)
}
