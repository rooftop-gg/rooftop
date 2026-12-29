//! Native GPUI Ambiances backdrop, and the controls of Settings -> Appearance.
//!
//! Shares the exact 4 built-in Rooftop 3D DA scenes (`nuit`, `crepuscule`, `pluie`, `matin`),
//! calibrated single-slider intensity curve, curated status-safe accents, and bounded (`<= 2 MB`)
//! custom image auto-contrast rules with the Web/Mobile client (`shared/ambiances.ts`).

use gpui::{
    Context, Div, FontWeight, ObjectFit, SharedString, Stateful, div, img,
    linear_color_stop, linear_gradient, prelude::*, px, rgb, rgba,
};
use rooftop_core::ambiance::{
    AmbianceAccent, AmbianceKind, compute_ambiance_curve,
};

use crate::{
    assets::{
        ambiance_preset_backdrop_image, ambiance_preset_image, ambiance_scrim_image,
        import_custom_ambiance_file,
    },
    i18n::Words,
    os_shell,
    theme::ThemeTokens,
    ui::{RooftopApp, motion},
};
use crate::ui::pieces::button::{Kind, text_button};

const INTENSITY_STEPS: [u8; 6] = [0, 25, 50, 65, 85, 100];

fn preset_label(kind: AmbianceKind, w: Words) -> &'static str {
    match kind {
        AmbianceKind::None => w.t("Aucune", "None"),
        AmbianceKind::Nuit => w.t("Nuit", "Night"),
        AmbianceKind::Crepuscule => w.t("Crépuscule", "Dusk"),
        AmbianceKind::Pluie => w.t("Pluie", "Rain"),
        AmbianceKind::Matin => w.t("Matin", "Morning"),
        AmbianceKind::Custom => w.t("Image perso", "Custom"),
    }
}

/// Full-window bokeh wallpaper + vertical and left-to-right reading scrims placed behind the GPUI shell.
pub fn render_ambiance_backdrop(app: &RooftopApp, t: ThemeTokens) -> Option<Stateful<Div>> {
    if !t.ambiance.active {
        return None;
    }
    let kind = app.store.ambiance.kind;
    let curve = compute_ambiance_curve(
        app.store.ambiance.clamped_intensity(),
        t.is_light,
        app.store.ambiance.effective_luma(t.is_light),
    );
    let backdrop_img = match kind {
        AmbianceKind::None => return None,
        AmbianceKind::Custom => app
            .ambiance_custom_image
            .as_ref()?
            .backdrop_for_blur(curve.blur_px),
        preset => ambiance_preset_backdrop_image(preset, curve.blur_px)?,
    };
    let tint = t.ambiance.tint;
    let scrim_img = ambiance_scrim_image(
        tint,
        curve.top_veil,
        curve.mid_veil,
        curve.bot_veil,
        curve.left_veil,
    );

    Some(
        div()
            .id("ambiance-backdrop")
            .absolute()
            .inset_0()
            .size_full()
            .overflow_hidden()
            .child(
                img(backdrop_img)
                    .absolute()
                    .inset_0()
                    .size_full()
                    .object_fit(ObjectFit::Cover),
            )
            // Combined vertical atmospheric gradient + left-to-right reading scrim in one cached
            // texture pass (eliminates 6 full-window linear-gradient quads per frame).
            .child(
                img(scrim_img)
                    .absolute()
                    .inset_0()
                    .size_full()
                    .object_fit(ObjectFit::Fill),
            ),
    )
}

fn spawn_custom_ambiance_picker(this: &mut RooftopApp, cx: &mut Context<RooftopApp>) {
    if this.ambiance_picking {
        return;
    }
    this.ambiance_picking = true;
    cx.spawn(async move |this, cx| {
        let picked = cx
            .background_executor()
            .spawn(async move {
                let path = os_shell::pick_image_file()?;
                Some(import_custom_ambiance_file(&path))
            })
            .await;
        let _ = this.update(cx, |this, cx| {
            this.ambiance_picking = false;
            let Some(result) = picked else {
                cx.notify();
                return;
            };
            match result {
                Ok((render_img, luma)) => {
                    this.ambiance_custom_gen = this.ambiance_custom_gen.wrapping_add(1);
                    if let Some(prev) = this.ambiance_custom_image.replace(render_img) {
                        this.retired_images.extend(prev.all_render_images());
                    }
                    this.store.ambiance.kind = AmbianceKind::Custom;
                    this.store.ambiance.custom_luma = Some(luma);
                    this.store.save();
                    this.send_telemetry("feat_ambiance", "custom".to_string());
                    cx.notify();
                }
                Err(err) => {
                    this.http.report_error_async("ambiance_image", format!("import: {err}"));
                    let w = Words::new(this.store.lang);
                    this.push_toast(
                        w.t(
                            "Impossible de charger cette image d'ambiance (2 Mo max).",
                            "Could not load this ambiance image (2 MB max).",
                        )
                        .to_string(),
                    );
                    cx.notify();
                }
            }
        });
    })
    .detach();
}

/// The Ambiances controls of Settings -> Appearance.
pub fn render_ambiance_controls(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let cur_kind = app.store.ambiance.kind;
    let cur_intensity = app.store.ambiance.clamped_intensity();
    let cur_accent = app.store.ambiance.accent;
    let has_custom = app.ambiance_custom_image.is_some();

    let make_tile = |id_suffix: &str,
                     kind: AmbianceKind,
                     label_txt: &'static str,
                     sub_txt: Option<&'static str>,
                     thumb: Option<std::sync::Arc<gpui::RenderImage>>,
                     active: bool,
                     is_upload: bool,
                     cx: &mut Context<RooftopApp>|
     -> Stateful<Div> {
        let is_light_tile = kind.is_light_preset();
        let has_thumb = thumb.is_some();
        div()
            .id(SharedString::from(format!("amb-settings-{id_suffix}")))
            .flex_1()
            .min_w_0()
            .h(px(64.))
            .rounded(px(10.))
            .overflow_hidden()
            .relative()
            .bg(if t.is_light { t.c(t.s2) } else { t.c(t.s3) })
            .border_2()
            .border_color(if active { t.c(t.accent) } else { t.c(t.border) })
            .when(!active, |el| el.hover(|s| s.border_color(t.c(t.accent_soft))))
            .transitions(motion::tr_btn)
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                if is_upload {
                    if this.ambiance_custom_image.is_some()
                        && this.store.ambiance.kind != AmbianceKind::Custom
                    {
                        this.store.ambiance.kind = AmbianceKind::Custom;
                        this.store.save();
                        this.send_telemetry("feat_ambiance", "custom".to_string());
                        cx.notify();
                    } else {
                        spawn_custom_ambiance_picker(this, cx);
                    }
                    return;
                }
                if let Some(target_theme) = kind.preset_theme() {
                    this.store.theme = target_theme;
                    this.store.ambiance.kind = kind;
                    this.store.ambiance.accent = None;
                    this.store.ambiance.custom_luma = None;
                    this.sync_account_prefs(crate::account::AccountPrefs {
                        theme: Some(RooftopApp::theme_choice_wire(target_theme).to_string()),
                        ambiance: Some(kind.telemetry_detail().to_string()),
                        accent: Some("none".to_string()),
                        ..Default::default()
                    });
                } else {
                    this.store.ambiance.kind = AmbianceKind::None;
                    this.store.ambiance.custom_luma = None;
                    this.sync_account_prefs(crate::account::AccountPrefs {
                        ambiance: Some("none".to_string()),
                        ..Default::default()
                    });
                }
                this.store.save();
                this.send_telemetry("feat_ambiance", kind.telemetry_detail().to_string());
                cx.notify();
            }))
            .when_some(thumb, |el, im| {
                el.child(
                    img(im)
                        .absolute()
                        .inset_0()
                        .size_full()
                        .object_fit(ObjectFit::Cover),
                )
                .child(
                    div()
                        .absolute()
                        .inset_0()
                        .bg(linear_gradient(
                            180.,
                            linear_color_stop(rgba(0x00000000), 0.25),
                            linear_color_stop(
                                if is_light_tile { rgba(0x18181E9C) } else { rgba(0x06060CCC) },
                                1.0,
                            ),
                        )),
                )
            })
            .child(
                div()
                    .relative()
                    .size_full()
                    .px(px(8.))
                    .py(px(6.))
                    .flex()
                    .flex_col()
                    .when(has_thumb, |d| d.justify_end().items_start())
                    .when(!has_thumb, |d| d.justify_center().items_center().gap(px(2.)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(if has_thumb { rgb(0xF7F7FC) } else { t.c(t.t1) })
                            .truncate()
                            .child(label_txt),
                    )
                    .when_some(sub_txt, |d, s| {
                        d.child(
                            div()
                                .text_size(crate::theme::fsz(9.5))
                                .text_color(if has_thumb { rgba(0xFFFFFFCC) } else { t.c(t.t3) })
                                .child(s),
                        )
                    }),
            )
    };

    let row1 = div()
        .w_full()
        .flex()
        .gap(px(8.))
        .child(make_tile(
            "none",
            AmbianceKind::None,
            preset_label(AmbianceKind::None, w),
            None,
            None,
            cur_kind == AmbianceKind::None,
            false,
            cx,
        ))
        .child(make_tile(
            "nuit",
            AmbianceKind::Nuit,
            preset_label(AmbianceKind::Nuit, w),
            None,
            ambiance_preset_image(AmbianceKind::Nuit),
            cur_kind == AmbianceKind::Nuit,
            false,
            cx,
        ))
        .child(make_tile(
            "crepuscule",
            AmbianceKind::Crepuscule,
            preset_label(AmbianceKind::Crepuscule, w),
            None,
            ambiance_preset_image(AmbianceKind::Crepuscule),
            cur_kind == AmbianceKind::Crepuscule,
            false,
            cx,
        ));

    let row2 = div()
        .w_full()
        .flex()
        .gap(px(8.))
        .child(make_tile(
            "pluie",
            AmbianceKind::Pluie,
            preset_label(AmbianceKind::Pluie, w),
            None,
            ambiance_preset_image(AmbianceKind::Pluie),
            cur_kind == AmbianceKind::Pluie,
            false,
            cx,
        ))
        .child(make_tile(
            "matin",
            AmbianceKind::Matin,
            preset_label(AmbianceKind::Matin, w),
            None,
            ambiance_preset_image(AmbianceKind::Matin),
            cur_kind == AmbianceKind::Matin,
            false,
            cx,
        ))
        .child(make_tile(
            "custom",
            AmbianceKind::Custom,
            if has_custom {
                w.t("Image perso", "Custom")
            } else {
                w.t("+ Image", "+ Image")
            },
            Some(w.t("contraste auto", "auto contrast")),
            app.ambiance_custom_image.as_ref().map(|c| c.thumb()),
            cur_kind == AmbianceKind::Custom && has_custom,
            true,
            cx,
        ));

    let intensity_row = (cur_kind != AmbianceKind::None && (cur_kind != AmbianceKind::Custom || has_custom)).then(|| {
        let nearest_step = INTENSITY_STEPS
            .iter()
            .copied()
            .min_by_key(|&s| s.abs_diff(cur_intensity))
            .unwrap_or(65);
        let mut bar = div()
            .w_full()
            .flex()
            .gap(px(4.))
            .p(px(3.))
            .rounded(px(9.))
            .bg(t.c(t.s0))
            .border_1()
            .border_color(t.c(t.border));
        for step in INTENSITY_STEPS {
            let active = nearest_step == step;
            bar = bar.child(
                div()
                    .id(SharedString::from(format!("amb-settings-int-{step}")))
                    .flex_1()
                    .h(px(26.))
                    .rounded(px(6.))
                    .bg(if active { t.c(t.accent) } else { rgba(0x00000000) })
                    .when(!active, |el| el.hover(|s| s.bg(t.c(t.s2))))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(if active { t.c(t.accent_ink) } else { t.c(t.t2) })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.store.ambiance.intensity = step;
                        this.store.save();
                        this.send_telemetry("feat_ambiance", "intensity".to_string());
                        cx.notify();
                    }))
                    .child(format!("{step}%")),
            );
        }
        div()
            .pt(px(10.))
            .border_t_1()
            .border_color(t.hairline())
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(t.c(t.t2))
                            .child(w.t("Intensité du fond", "Backdrop intensity")),
                    )
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t1))
                            .child(format!("{cur_intensity} %")),
                    ),
            )
            .child(bar)
    });

    let mut dots = div().flex().flex_wrap().items_center().gap(px(8.));
    let auto_active = cur_accent.is_none();
    dots = dots.child(
        div()
            .id("amb-settings-acc-auto")
            .w(px(24.))
            .h(px(24.))
            .rounded_full()
            .bg(linear_gradient(
                135.,
                linear_color_stop(rgb(0x6554FA), 0.0),
                linear_color_stop(rgb(0xC7925B), 1.0),
            ))
            .border_2()
            .border_color(if auto_active {
                if t.is_light { rgb(0x18181B) } else { rgb(0xFFFFFF) }
            } else {
                t.hairline_strong()
            })
            .cursor_pointer()
            .on_click(cx.listener(|this, _, _, cx| {
                this.store.ambiance.accent = None;
                this.store.save();
                this.sync_account_prefs(crate::account::AccountPrefs {
                    accent: Some("none".to_string()),
                    ..Default::default()
                });
                this.send_telemetry("feat_ambiance", "accent_auto".to_string());
                cx.notify();
            })),
    );
    for acc in AmbianceAccent::ALL {
        let on = cur_accent == Some(acc);
        let tok = acc.tokens(t.is_light);
        dots = dots.child(
            div()
                .id(SharedString::from(format!("amb-settings-acc-{acc:?}")))
                .w(px(24.))
                .h(px(24.))
                .rounded_full()
                .bg(rgb(tok.accent))
                .border_2()
                .border_color(if on {
                    if t.is_light { rgb(0x18181B) } else { rgb(0xFFFFFF) }
                } else {
                    t.hairline_strong()
                })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.store.ambiance.accent = Some(acc);
                    this.store.save();
                    this.sync_account_prefs(crate::account::AccountPrefs {
                        accent: Some(acc.wire_id().to_string()),
                        ..Default::default()
                    });
                    this.send_telemetry("feat_ambiance", acc.telemetry_detail().to_string());
                    cx.notify();
                })),
        );
    }

    let change_image = has_custom.then(|| {
        text_button("amb-settings-change-img", Kind::Soft, w.t("Changer l'image", "Change image"), t)
            .h(px(28.))
            .px(px(10.))
            .rounded(px(7.))
            .border_color(t.hairline())
            .text_size(crate::theme::fsz(11.5))
            .font_weight(FontWeight::MEDIUM)
            .on_click(cx.listener(|this, _, _, cx| {
                spawn_custom_ambiance_picker(this, cx);
            }))
    });

    div()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(div().w_full().flex().flex_col().gap(px(8.)).child(row1).child(row2))
        .when_some(intensity_row, |el, r| el.child(r))
        .child(
            div()
                .pt(px(10.))
                .border_t_1()
                .border_color(t.hairline())
                .flex()
                .flex_col()
                .gap(px(7.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .text_size(crate::theme::fsz(12.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t2))
                                .child(w.t("Accent", "Accent")),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(w.t("calibré sur la palette", "matched to palette")),
                        ),
                )
                .child(dots),
        )
        .child(
            div()
                .pt(px(10.))
                .border_t_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.))
                        .text_color(t.c(t.t3))
                        .child(w.t("Palette + fond + accent en 1 clic", "Palette + scene + accent in 1 click")),
                )
                .when_some(change_image, |el, button| el.child(button)),
        )
}

#[cfg(test)]
mod tests {
    use rooftop_core::ambiance::{AmbianceAccent, AmbianceKind, AmbianceSettings};
    use rooftop_core::theme::{PaletteId, ThemeTokens};

    #[test]
    fn theme_tokens_apply_translucent_shell_and_accent_override() {
        let off = ThemeTokens::for_palette_with_ambiance(
            PaletteId::Obsidian,
            &AmbianceSettings::default(),
            false,
        );
        assert!(!off.ambiance.active);
        assert_eq!(off.shell_chat_bg(), off.c(off.s0));
        assert_eq!(off.shell_rail_bg(), off.c(off.s0));

        let on = ThemeTokens::for_palette_with_ambiance(
            PaletteId::Obsidian,
            &AmbianceSettings {
                kind: AmbianceKind::Nuit,
                intensity: 65,
                accent: Some(AmbianceAccent::Rose),
                custom_luma: None,
            },
            false,
        );
        assert!(on.ambiance.active);
        assert_eq!(on.accent, AmbianceAccent::Rose.tokens(false).accent);
        assert_eq!(on.shell_chat_bg().alpha, 0.0);
        assert!(on.shell_panel_bg(on.s0).alpha < 1.0 && on.shell_panel_bg(on.s0).alpha > 0.45);
        assert!(on.shell_rail_bg().alpha < 1.0 && on.shell_rail_bg().alpha > 0.50);

        let missing_custom = ThemeTokens::for_palette_with_ambiance(
            PaletteId::Paper,
            &AmbianceSettings {
                kind: AmbianceKind::Custom,
                intensity: 80,
                accent: None,
                custom_luma: Some(0.92),
            },
            false,
        );
        assert!(!missing_custom.ambiance.active);
    }
}
