//! The camera's menu: a look at oneself, which camera, how it looks.

use gpui::{Context, Div, FontWeight, div, img, prelude::*, px, rgb, rgba};

use crate::{
    i18n::Words,
    store::CamQuality,
    theme::ThemeTokens,
    ui::{RooftopApp, SettingsTab},
};
use super::pieces::{Card, RowSpec, menu_row, menu_sec, menu_sep, settings_row};

pub(super) fn camera(
    app: &RooftopApp,
    mut card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    card = card.child(menu_sec(w.t("Caméra", "Camera"), t));
    if app.cam_on || app.cam_preview_on {
        card = card.child(preview(app, w, t));
    }
    if !app.cam_on {
        card = card.child(menu_row(
            RowSpec::new(
                "dcam-preview",
                if app.cam_preview_on {
                    w.t("Arrêter l'aperçu", "Stop preview")
                } else {
                    w.t("Aperçu caméra", "Camera preview")
                },
            )
            .ico(if app.cam_preview_on { "eye-off" } else { "eye" })
            .checked(app.cam_preview_on),
            t,
            |this, _, _| {
                this.toggle_cam_preview();
            },
            cx,
        ));
    }
    let mut toggle_spec = RowSpec::new(
        "dcam-toggle",
        if app.cam_on {
            w.t("Couper la caméra", "Turn camera off")
        } else {
            w.t("Allumer la caméra", "Turn camera on")
        },
    )
    .ico(if app.cam_on { "video-off" } else { "video" });
    if app.cam_on {
        toggle_spec = toggle_spec.danger();
    }
    card = card.child(menu_row(
        toggle_spec,
        t,
        |this, _, _| {
            this.toggle_camera();
            this.close_menu();
        },
        cx,
    ));
    if !app.available_cameras.is_empty() {
        card = card.child(menu_sep(t));
        card = card.child(menu_sec(w.t("Périphérique", "Device"), t));
        for (idx, cam) in app.available_cameras.iter().enumerate() {
            let cid = cam.id.clone();
            let active = app.store.cam_device == cam.id
                || (app.store.cam_device.is_empty() && idx == 0);
            card = card.child(menu_row(
                RowSpec::new(format!("dcam-dev-{idx}"), cam.label.clone())
                    .ico("video")
                    .checked(active),
                t,
                move |this, _, _| {
                    this.store.cam_device = cid.clone();
                    this.store.save();
                    this.restart_camera_if_active();
                    if !this.cam_preview_on {
                        this.close_menu();
                    }
                },
                cx,
            ));
        }
    }
    card = card.child(menu_sep(t));
    card = card.child(menu_row(
        RowSpec::new("dcam-mirror", w.t("Effet miroir", "Mirror preview"))
            .ico("flip-horizontal")
            .checked(app.store.cam_mirror),
        t,
        |this, _, _| {
            this.store.cam_mirror = !this.store.cam_mirror;
            this.store.save();
            this.restart_camera_if_active();
        },
        cx,
    ));
    card = card.child(menu_row(
        RowSpec::new(
            "dcam-blur",
            w.t("Flou d'arrière-plan", "Background blur"),
        )
        .ico("sparkles")
        .checked(app.store.cam_bg_blur),
        t,
        |this, _, _| {
            let next = !this.store.cam_bg_blur;
            this.set_cam_bg_blur(next);
        },
        cx,
    ));
    card = card.child(menu_sep(t));
    card = card.child(menu_sec(w.t("Qualité", "Quality"), t));
    for (q, label) in [
        (CamQuality::Q360, "360p"),
        (CamQuality::Q720, "720p"),
        (CamQuality::Q1080, "1080p"),
    ] {
        card = card.child(menu_row(
            RowSpec::new(format!("dcam-q-{label}"), label)
                .ico("video")
                .checked(app.store.cam_quality == q),
            t,
            move |this, _, _| {
                this.store.cam_quality = q;
                this.store.save();
                this.restart_camera_if_active();
                this.close_menu();
            },
            cx,
        ));
    }
    let label = w.t("Réglages vidéo…", "Video settings…");
    card.child(menu_sep(t)).child(settings_row("dcam-set", label, SettingsTab::AudioVideo, t, cx))
}

/// Oneself, live, as the others see it or before they do.
fn preview(app: &RooftopApp, w: Words, t: ThemeTokens) -> Div {
    let preview_frame = if app.cam_on {
        app.local_cam_frame.as_ref()
    } else {
        app.cam_preview_frame.as_ref()
    };
    div()
        .mx(px(6.))
        .mb(px(6.))
        .h(px(124.))
        .rounded(px(9.))
        .overflow_hidden()
        .bg(rgb(0x09090D))
        .border_1()
        .border_color(if app.cam_on {
            t.c(t.green)
        } else {
            t.hairline_strong()
        })
        .relative()
        .flex()
        .items_center()
        .justify_center()
        .map(|box_el| match preview_frame {
            Some(fr) => box_el.child(
                img(fr.image.clone())
                    .size_full()
                    .rounded(px(8.))
                    .object_fit(gpui::ObjectFit::Cover),
            ),
            None => box_el.child(
                div()
                    .text_xs()
                    .text_color(t.c(t.t3))
                    .child(w.t("Démarrage caméra…", "Starting camera…")),
            ),
        })
        .child(
            div()
                .absolute()
                .top(px(6.))
                .left(px(6.))
                .px(px(6.))
                .py(px(2.))
                .rounded_full()
                .bg(rgba(0x09090DCC))
                .text_size(crate::theme::fsz(10.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if app.cam_on {
                    t.c(t.green)
                } else {
                    t.c(t.t1)
                })
                .child(if app.cam_on {
                    w.t("EN DIRECT", "LIVE")
                } else {
                    w.t("APERÇU", "PREVIEW")
                }),
        )
}
