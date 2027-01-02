//! Files in messages, and the overlay when files are dragged over the chat.
use super::*;
use crate::ui::pieces::button::icon_button;
use crate::ui::pieces::moving::moving_img;

pub(in crate::ui) fn render_chat_drop_overlay(drag_count: usize, w: Words, t: ThemeTokens) -> gpui::Div {
    let subtitle = if drag_count > 1 {
        format!(
            "{drag_count} {} · {}",
            w.t("fichiers", "files"),
            w.t("relâche pour joindre", "release to attach")
        )
    } else {
        w.t(
            "Relâche pour joindre au message",
            "Release to attach to your message",
        )
        .to_string()
    };
    div()
        .absolute()
        .inset_0()
        .rounded(px(14.))
        .bg(t.ca(t.s0, 0xD8))
        .border_2()
        .border_color(t.c(t.accent))
        .flex()
        .items_center()
        .justify_center()
        .p_4()
        .child(
            div()
                .max_w(px(300.))
                .px_6()
                .py_5()
                .rounded(px(16.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.ca(t.accent, 0x77))
                .shadow_lg()
                .flex()
                .flex_col()
                .items_center()
                .gap(px(10.))
                .child(
                    div()
                        .w(px(48.))
                        .h(px(48.))
                        .rounded_full()
                        .bg(t.ca(t.accent, 0x22))
                        .border_1()
                        .border_color(t.ca(t.accent, 0x66))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(icon("paperclip", 22., t.c(t.accent_soft))),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(15.5))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(w.t("Dépose ici pour envoyer", "Drop here to send")),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.5))
                        .text_color(t.c(t.t2))
                        .child(subtitle),
                )
                .child(
                    div()
                        .px(px(10.))
                        .py(px(3.))
                        .rounded_full()
                        .bg(t.c(t.s3))
                        .text_size(crate::theme::fsz(11.))
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "Images, vidéos, documents · 25 Mo max",
                            "Images, videos, files · 25 MB max",
                        )),
                ),
        )
}

/// Fits a chat image inside `(max_w, max_h)` without cropping: preserves the image's full aspect
/// ratio with `ObjectFit::Contain`, respects `chat_media_max_w`, never upscales small images past
/// their natural pixels, and keeps ultra-wide/ultra-tall strips clickable (`>= 44 px` tall, `>= 64 px` wide).
pub(crate) fn image_preview_box(width: u32, height: u32, chat_media_max_w: f32) -> (f32, f32) {
    // Pictures are kept in memory for this much at most.
    let (widest, max_h) = crate::assets::CHAT_PICTURE_MAX;
    let max_w = if chat_media_max_w.is_finite() && chat_media_max_w > 0.0 {
        chat_media_max_w.clamp(120.0, widest)
    } else {
        360.0
    };
    if width == 0 || height == 0 {
        return (max_w.min(280.0), 168.0);
    }
    let nat_w = width as f32;
    let nat_h = height as f32;
    let scale = (max_w / nat_w).min(max_h / nat_h).min(1.0);
    let fit_w = (nat_w * scale).max(64.0).min(max_w);
    let fit_h = (nat_h * scale).max(44.0).min(max_h);
    (fit_w, fit_h)
}

/// Renders Image / Video / Audio `.mediacard` and color-coded `.filecard` attachments for BOTH Rooms and DMs.
#[allow(clippy::too_many_arguments)]
pub(in crate::ui) fn render_file_attachments(
    msg_id: u64,
    files: &[FileRef],
    is_dm: bool,
    target_id: &str,
    chat_media_max_w: f32,
    app: &mut RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let w = Words::new(app.store.lang);
    let mut fcol = div().w_full().min_w_0().flex().flex_col().items_start().gap(px(6.)).pt(px(4.));
    // What a click opens in the viewer: the file, among those of its message.
    let all: Arc<[FileRef]> = files.into();
    let view = move |file_id: &str| {
        let (all, file_id) = (all.clone(), file_id.to_string());
        move |this: &mut RooftopApp, cx: &mut Context<RooftopApp>| this.open_attachment(is_dm, msg_id, &all, &file_id, cx)
    };
    for (fi, f) in files.iter().enumerate() {
        let sp_key = format!("{msg_id}:{}", f.id);
        let is_spoiler_hidden = f.spoiler == Some(true) && !app.shown_file_spoilers.contains(&sp_key);
        if is_spoiler_hidden {
            let sp_key_click = sp_key.clone();
            let sp_w = if f.mime.starts_with("image/") || f.mime.starts_with("video/") {
                260.0
            } else {
                240.0
            };
            let sp_h = if f.mime.starts_with("image/") || f.mime.starts_with("video/") {
                148.0
            } else {
                56.0
            };
            fcol = fcol.child(
                div()
                    .id(SharedString::from(format!("att-sp-{msg_id}-{fi}")))
                    .w(px(sp_w))
                    .h(px(sp_h))
                    .rounded(px(10.))
                    .bg(t.c(t.s3))
                    .border_1()
                    .border_color(t.hairline_strong())
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .hover(|s| s.border_color(t.c(t.accent)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.shown_file_spoilers.insert(sp_key_click.clone());
                        cx.notify();
                    }))
                    .child(
                        div()
                            .px(px(12.))
                            .py(px(5.))
                            .rounded_full()
                            .bg(rgba(0x0D0F14E6))
                            .border_1()
                            .border_color(rgba(0xFFFFFF33))
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .child(icon("eye-off", 12., rgb(0xFFFFFF)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .child("SPOILER"),
                            ),
                    ),
            );
            continue;
        }
        let alt_badge = f.alt.as_ref().map(|alt_text| {
            let alt_for_click = alt_text.clone();
            let alt_for_tip = alt_text.clone();
            div()
                .id(SharedString::from(format!("att-alt-{msg_id}-{fi}")))
                .px(px(6.))
                .py(px(2.))
                .rounded(px(4.))
                .bg(rgba(0x0D0F14D8))
                .border_1()
                .border_color(rgba(0xFFFFFF33))
                .text_size(crate::theme::fsz(9.5))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .cursor_pointer()
                .tip_button(alt_for_tip, t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.push_toast(format!("ALT: {alt_for_click}"));
                }))
                .child("ALT")
        });
        let _ = w;
        let file_url = app.attachment_file_url(is_dm, &f.id);
        let is_enc_file = f.encrypted == Some(true) || app.is_encrypted_attachment(is_dm, &f.id);
        if f.mime.starts_with("image/") {
            app.fetch_attachment_image_flagged(is_dm, is_enc_file, &f.id, file_url.clone(), crate::assets::PictureSize::Chat);
            let cache_key = app.attachment_cache_key(is_enc_file, &file_url);
            let loaded_im = app.images.get_remote_chat(&cache_key);
            let (raw_w, raw_h) = if f.width > 0 && f.height > 0 {
                (f.width, f.height)
            } else {
                app.images.natural_size(&cache_key).unwrap_or_default()
            };
            let (w_px, h_px) = image_preview_box(raw_w, raw_h, chat_media_max_w);
            let view_img = view(&f.id);
            let ctx_target = target_id.to_string();
            let ctx_file_id = f.id.clone();
            if let Some(im) = loaded_im {
                let card = div()
                    .id(SharedString::from(format!("img-{}", f.id)))
                    .role(gpui::Role::Image)
                    .aria_label(format!("Chat image {}", f.id))
                    .relative()
                    .w(px(w_px))
                    .max_w_full()
                    .h(px(h_px))
                    .rounded(px(10.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(t.c(t.border))
                    .bg(t.c(t.s2))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        view_img(this, cx);
                    }))
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_at(
                                format!("msg-{msg_id}-img-{ctx_file_id}"),
                                MenuKind::Message {
                                    is_dm,
                                    target: ctx_target.clone(),
                                    msg_id,
                                    file_id: Some(ctx_file_id.clone()),
                                },
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .child(
                        moving_img(SharedString::from(format!("att-img-{}", f.id)), im)
                            .size_full()
                            .rounded(px(9.))
                            .object_fit(ObjectFit::Contain),
                    )
                    .when_some(alt_badge, |box_el, badge| {
                        box_el.child(
                            div()
                                .absolute()
                                .left(px(6.))
                                .bottom(px(6.))
                                .child(badge),
                        )
                    });
                let card_el: AnyElement = if app.last_window_focused {
                    card.with_animation(
                        SharedString::from(format!("img-reveal-{}", f.id)),
                        motion::anim_view_fade(),
                        |el, p| el.opacity(0.35 + 0.65 * p),
                    )
                    .into_any_element()
                } else {
                    card.into_any_element()
                };
                fcol = fcol.child(card_el);
            } else if is_enc_file
                && !app
                    .e2ee_attachments
                    .contains_key(&app.attachment_descriptor_key(is_dm, &f.id))
            {
                // Encrypted attachment whose key has not synced yet: show honest locked state instead of infinite skeleton.
                fcol = fcol.child(
                    div()
                        .id(SharedString::from(format!("img-locked-{}", f.id)))
                        .role(gpui::Role::Image)
                        .aria_label(w.t("Image chiffrée indisponible", "Encrypted image unavailable"))
                        .relative()
                        .w(px(w_px))
                        .max_w_full()
                        .h(px(h_px.max(84.0)))
                        .rounded(px(10.))
                        .overflow_hidden()
                        .border_1()
                        .border_color(t.c(t.border))
                        .bg(t.c(t.s2))
                        .flex()
                        .flex_col()
                        .items_center()
                        .justify_center()
                        .gap(px(5.))
                        .px(px(14.))
                        .child(icon("lock", 18., t.c(t.t3)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .child(w.t("Image chiffrée indisponible", "Encrypted image unavailable")),
                        ),
                );
            } else if app.images.remote_failed(&cache_key) {
                let dl_u = file_url.clone();
                let label = f
                    .name
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "Image".to_string());
                let retry_key = cache_key.clone();
                let retry_fid = f.id.clone();
                let retry_url = file_url.clone();
                fcol = fcol.child(
                    div()
                        .id(SharedString::from(format!("img-failed-{}", f.id)))
                        .relative()
                        .w(px(w_px))
                        .max_w_full()
                        .h(px(h_px.max(84.0)))
                        .rounded(px(10.))
                        .overflow_hidden()
                        .border_1()
                        .border_color(t.c(t.border))
                        .bg(t.c(t.s2))
                        .hover(|s| s.border_color(t.c(t.s4)))
                        .cursor_pointer()
                        .flex()
                        .flex_col()
                        .items_center()
                        .justify_center()
                        .gap(px(5.))
                        .px(px(14.))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.images.clear_failed_key(&retry_key);
                            this.fetch_attachment_image_flagged(
                                is_dm,
                                is_enc_file,
                                &retry_fid,
                                retry_url.clone(),
                                crate::assets::PictureSize::Chat,
                            );
                            cx.notify();
                        }))
                        .child(icon("image", 20., t.c(t.t3)))
                        .child(
                            div()
                                .max_w_full()
                                .truncate()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t2))
                                .child(label),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(10.5))
                                .text_color(t.c(t.t3))
                                .child(w.t("Réessayer", "Retry")),
                        )
                        .child(
                            div()
                                .id(SharedString::from(format!("img-dl-{}", f.id)))
                                .absolute()
                                .right(px(8.))
                                .bottom(px(8.))
                                .w(px(26.))
                                .h(px(26.))
                                .rounded(px(7.))
                                .bg(t.ca(t.s1, 0xCC))
                                .border_1()
                                .border_color(t.hairline())
                                .hover(|s| s.bg(t.c(t.s3)))
                                .flex()
                                .items_center()
                                .justify_center()
                                .on_click(cx.listener({
                                    let dl_fid = f.id.clone();
                                    let dl_name = f.name.clone().unwrap_or_else(|| "image.png".to_string());
                                    let dl_raw_u = file_url.clone();
                                    move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        if is_enc_file {
                                            this.open_encrypted_attachment(
                                                is_dm,
                                                &dl_fid,
                                                &dl_name,
                                                dl_raw_u.clone(),
                                            );
                                        } else {
                                            crate::os_shell::open_external(&dl_u);
                                        }
                                    }
                                }))
                                .child(icon("download", 12., t.c(t.t2))),
                        ),
                );
            } else {
                // Clean reserved aspect-ratio pulsing skeleton while the image downloads (zero filename/size clutter).
                let skel = div()
                    .id(SharedString::from(format!("img-skeleton-{}", f.id)))
                    .role(gpui::Role::Image)
                    .aria_label(w.t("Chargement de l'image", "Loading image"))
                    .relative()
                    .w(px(w_px))
                    .max_w_full()
                    .h(px(h_px))
                    .rounded(px(10.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(t.hairline())
                    .bg(t.c(t.s2))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_center()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        view_img(this, cx);
                    }))
                    .child(icon("image", 20., t.ca(t.t3, 0x66)));
                let skel_el: AnyElement = if app.last_window_focused {
                    skel.with_animation(
                        SharedString::from(format!("img-skel-pulse-{}", f.id)),
                        motion::anim_live_pulse(),
                        |el, p| el.opacity(motion::pulse_wave(p, 0.56, 0.94)),
                    )
                    .into_any_element()
                } else {
                    skel.opacity(0.75).into_any_element()
                };
                fcol = fcol.child(skel_el);
            }
            continue;
        }

        if !is_enc_file && f.mime.starts_with("video/") {
            let thumb = app
                .video_poster_url(is_dm, f.poster.as_deref())
                .and_then(|poster_url| {
                    app.fetch_remote_image(poster_url.clone());
                    app.images.get_remote(&poster_url)
                });
            let vsnap = app.inline_video.snapshot();
            let is_active = vsnap.active_url.as_deref() == Some(file_url.as_str());
            let is_playing = is_active && vsnap.playing;
            let is_loading = is_active && vsnap.loading;
            let active_frame = if is_active { vsnap.frame.clone() } else { None };
            let display_img = active_frame.or(thumb);

            let (raw_w, raw_h) = if f.width > 0 && f.height > 0 {
                (f.width as u32, f.height as u32)
            } else if is_active && vsnap.width > 0 && vsnap.height > 0 {
                (vsnap.width, vsnap.height)
            } else if let Some(im) = display_img.as_ref() {
                let nat = im.size(0);
                (u32::from(nat.width), u32::from(nat.height))
            } else {
                (0, 0)
            };
            let fname = f.name.clone().unwrap_or_else(|| "Vidéo".to_string());
            let sz_txt = f.size.map(format_bytes).unwrap_or_else(|| "VIDEO".to_string());
            let card_slot = new_anchor_slot();
            let card_slot_c = card_slot.clone();
            let play_u = file_url.clone();
            let play_btn_u = file_url.clone();
            let scrub_u = file_url.clone();
            let open_u = file_url.clone();
            let dl_u = crate::inline_video::download_url(&file_url);
            let (view_card, view_active, view_idle) = (view(&f.id), view(&f.id), view(&f.id));
            let is_webview_active =
                app.inline_video_embed_url.as_deref() == Some(file_url.as_str());
            let in_video_modal = app.viewed_video() == Some(file_url.as_str());
            let can_inline = app.can_play_video_inline();
            let scrub_rect = new_anchor_slot();
            let scrub_rect_c = scrub_rect.clone();
            let (vid_w, vid_h) =
                crate::inline_video::fit_chat_video_size(raw_w, raw_h, chat_media_max_w);
            if is_webview_active {
                let embed_rect = app.inline_video_embed_rect.clone();
                fcol = fcol.child(
                    div()
                        .id(SharedString::from(format!("vid-wv-{}", f.id)))
                        .w(px(vid_w))
                        .h(px(vid_h))
                        .rounded(px(12.))
                        .overflow_hidden()
                        .bg(rgb(0x09090F))
                        .border_1()
                        .border_color(t.ca(t.accent, 0x88))
                        .flex()
                        .flex_col()
                        .on_click(|_, _, cx| cx.stop_propagation())
                        .child(
                            div()
                                .flex_shrink_0()
                                .h(px(28.))
                                .px(px(8.))
                                .bg(rgba(0x0E0E16F0))
                                .border_b_1()
                                .border_color(t.hairline())
                                .flex()
                                .items_center()
                                .justify_between()
                                .gap(px(6.))
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(crate::theme::fsz(11.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(fname),
                                )
                                .child(
                                    div()
                                        .flex_shrink_0()
                                        .flex()
                                        .items_center()
                                        .gap(px(4.))
                                        .child(
                                            icon_button(SharedString::from(format!("vwv-full-{}", f.id)), 20., icon("maximize-2", 11., rgb(0xFFFFFF)), rgba(0xFFFFFF22))
                                                .rounded(px(5.))
                                                .on_click(cx.listener(move |this, _, _, cx| {
                                                    cx.stop_propagation();
                                                    view_active(this, cx);
                                                })),
                                        )
                                        .child(
                                            icon_button(SharedString::from(format!("vwv-open-{}", f.id)), 20., icon("external-link", 10.5, rgb(0xFFFFFF)), rgba(0xFFFFFF22))
                                                .rounded(px(5.))
                                                .on_click(move |_, _, cx| {
                                                    cx.stop_propagation();
                                                    crate::os_shell::open_external(&open_u);
                                                }),
                                        )
                                        .child(
                                            icon_button(SharedString::from(format!("vwv-dl-{}", f.id)), 20., icon("download", 11., rgb(0xFFFFFF)), rgba(0xFFFFFF22))
                                                .rounded(px(5.))
                                                .on_click(move |_, _, cx| {
                                                    cx.stop_propagation();
                                                    crate::os_shell::open_external(&dl_u);
                                                }),
                                        )
                                        .child(
                                            icon_button(SharedString::from(format!("vwv-close-{}", f.id)), 20., icon("x", 11.5, rgb(0xFFFFFF)), rgba(0xFFFFFF22))
                                                .role(gpui::Role::Button)
                                                .aria_label(w.t("Fermer", "Close"))
                                                .rounded(px(5.))
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    cx.stop_propagation();
                                                    this.close_inline_video_embed(cx);
                                                })),
                                        ),
                                ),
                        )
                        .child(
                            div()
                                .relative()
                                .flex_1()
                                .min_h_0()
                                .w_full()
                                .bg(rgb(0x09090F))
                                .flex()
                                .items_center()
                                .justify_center()
                                .text_xs()
                                .text_color(t.c(t.t3))
                                .child(match display_img {
                                    _ if in_video_modal => {
                                        w.t("Ouverte en plein écran", "Playing in fullscreen").into_any_element()
                                    }
                                    // Seen before the player opens, and while a menu hides it.
                                    Some(im) => img(im).size_full().object_fit(ObjectFit::Contain).into_any_element(),
                                    None => w.t("Chargement…", "Loading…").into_any_element(),
                                })
                                .when(!in_video_modal, |slot| {
                                    slot.child(track_anchor_bounds(embed_rect))
                                }),
                        ),
                );
                continue;
            }
            let clock_txt = if is_active {
                if vsnap.duration_ms > 0 {
                    format!(
                        "{} / {}",
                        crate::inline_video::format_video_clock(vsnap.position_ms),
                        crate::inline_video::format_video_clock(vsnap.duration_ms)
                    )
                } else {
                    crate::inline_video::format_video_clock(vsnap.position_ms)
                }
            } else {
                String::new()
            };

            fcol = fcol.child(
                div()
                    .id(SharedString::from(format!("vid-{}", f.id)))
                    .w(px(vid_w))
                    .h(px(vid_h))
                    .rounded(px(12.))
                    .overflow_hidden()
                    .bg(gpui::linear_gradient(
                        135.,
                        gpui::linear_color_stop(rgb(0x13131D), 0.0),
                        gpui::linear_color_stop(rgb(0x09090F), 1.0),
                    ))
                    .border_1()
                    .border_color(if is_active {
                        t.ca(t.accent, 0x88)
                    } else {
                        t.hairline_strong()
                    })
                    .relative()
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        if this.uses_webview_for_video(&play_u)
                            && !this.card_fits_inline_video(card_slot_c.get())
                        {
                            view_card(this, cx);
                        } else {
                            this.toggle_inline_video(play_u.clone(), cx);
                        }
                    }))
                    .child(track_anchor_bounds(card_slot))
                    .when_some(display_img, |card, im| {
                        card.child(
                            img(im)
                                .size_full()
                                .rounded(px(11.))
                                .object_fit(ObjectFit::Contain),
                        )
                    })
                    .when(!is_playing, |card| {
                        card.child(
                            div()
                                .absolute()
                                .inset_0()
                                .bg(rgba(0x05050A44))
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(
                                    div()
                                        .w(px(46.))
                                        .h(px(46.))
                                        .rounded_full()
                                        .bg(rgba(0x0A0A10D4))
                                        .border_1()
                                        .border_color(rgba(0xFFFFFF44))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .child(icon("play", 18., rgb(0xFFFFFF))),
                                ),
                        )
                    })
                    .child(
                        div()
                            .absolute()
                            .top(px(8.))
                            .left(px(8.))
                            .px(px(7.))
                            .py(px(2.))
                            .rounded(px(5.))
                            .bg(rgba(0x0A0A10CC))
                            .border_1()
                            .border_color(rgba(0xFFFFFF22))
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(icon("film", 10.5, t.c(t.accent_soft)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(10.))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .child(if is_loading { "…".to_string() } else { sz_txt }),
                            ),
                    )
                    .child(if is_active {
                        div()
                            .id(SharedString::from(format!("vbar-{}", f.id)))
                            .absolute()
                            .bottom_0()
                            .left_0()
                            .right_0()
                            .px(px(8.))
                            .py(px(6.))
                            .bg(rgba(0x08080EE0))
                            .flex()
                            .items_center()
                            .gap(px(7.))
                            .on_click(|_, _, cx| cx.stop_propagation())
                            .child(
                                icon_button(SharedString::from(format!("vplay-{}", f.id)), 24., icon(if is_playing { "pause" } else { "play" }, 12., rgb(0xFFFFFF)), rgba(0xFFFFFF2E))
                                    .flex_shrink_0()
                                    .rounded(px(6.))
                                    .bg(rgba(0xFFFFFF18))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.toggle_inline_video(play_btn_u.clone(), cx);
                                    })),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("vscrub-{}", f.id)))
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
                                                this.seek_inline_video(scrub_u.clone(), frac, cx);
                                            }
                                        }),
                                    )
                                    .child(
                                        div()
                                            .w_full()
                                            .h(px(4.))
                                            .rounded_full()
                                            .bg(rgba(0xFFFFFF33))
                                            .overflow_hidden()
                                            .child(
                                                div()
                                                    .h_full()
                                                    .w(gpui::relative(vsnap.progress))
                                                    .rounded_full()
                                                    .bg(t.c(t.accent_soft)),
                                            ),
                                    )
                                    .child(track_anchor_bounds(scrub_rect)),
                            )
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                                    .text_size(crate::theme::fsz(10.))
                                    .text_color(rgba(0xFFFFFFCC))
                                    .child(clock_txt),
                            )
                            .child(
                                icon_button(SharedString::from(format!("vmute-{}", f.id)), 24., icon(if vsnap.muted { "volume-x" } else { "volume-2" }, 12., rgb(0xFFFFFF)), rgba(0xFFFFFF2E))
                                    .flex_shrink_0()
                                    .rounded(px(6.))
                                    .bg(rgba(0xFFFFFF18))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.toggle_inline_video_mute(cx);
                                    })),
                            )
                            .child(
                                icon_button(SharedString::from(format!("vfull-{}", f.id)), 24., icon("maximize-2", 11.5, rgb(0xFFFFFF)), rgba(0xFFFFFF2E))
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Plein écran", "Fullscreen"))
                                    .flex_shrink_0()
                                    .rounded(px(6.))
                                    .bg(rgba(0xFFFFFF18))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        view_active(this, cx);
                                    })),
                            )
                            .child(
                                icon_button(SharedString::from(format!("vdl-{}", f.id)), 24., icon("external-link", 11.5, rgb(0xFFFFFF)), rgba(0xFFFFFF2E))
                                    .flex_shrink_0()
                                    .rounded(px(6.))
                                    .bg(rgba(0xFFFFFF18))
                                    .on_click(move |_, _, cx| {
                                        cx.stop_propagation();
                                        crate::os_shell::open_external(&open_u);
                                    }),
                            )
                            .into_any_element()
                    } else {
                        div()
                            .absolute()
                            .bottom_0()
                            .left_0()
                            .right_0()
                            .px(px(10.))
                            .py(px(7.))
                            .bg(rgba(0x08080ED8))
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(crate::theme::fsz(12.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .child(fname),
                            )
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.))
                                    .when(can_inline, |acts| {
                                        acts.child(
                                            icon_button(SharedString::from(format!("vfull-idle-{}", f.id)), 26., icon("maximize-2", 12., rgb(0xFFFFFF)), rgba(0xFFFFFF2E))
                                                .role(gpui::Role::Button)
                                                .aria_label(w.t("Plein écran", "Fullscreen"))
                                                .bg(rgba(0xFFFFFF18))
                                                .on_click(cx.listener(move |this, _, _, cx| {
                                                    cx.stop_propagation();
                                                    view_idle(this, cx);
                                                })),
                                        )
                                    })
                                    .child(
                                        icon_button(SharedString::from(format!("vdl-{}", f.id)), 26., icon("download", 12., rgb(0xFFFFFF)), rgba(0xFFFFFF2E))
                                            .bg(rgba(0xFFFFFF18))
                                            .on_click(move |_, _, cx| {
                                                cx.stop_propagation();
                                                crate::os_shell::open_external(&dl_u);
                                            }),
                                    ),
                            )
                            .into_any_element()
                    }),
            );
            continue;
        }

        if !is_enc_file && is_playable_audio_attachment(&f.mime, f.name.as_deref()) {
            fcol = fcol.child(render_inline_audio_card(msg_id, fi, f, file_url, app, t, cx));
            continue;
        }

        let fname = f.name.clone().unwrap_or_else(|| f.id.clone());
        let ext = fname
            .rsplit('.')
            .next()
            .filter(|e| e.len() <= 5 && *e != fname)
            .unwrap_or("FILE")
            .to_ascii_uppercase();
        let (badge_txt, badge_col) = if f.mime.starts_with("video/") {
            ("VID".to_string(), t.accent)
        } else if f.mime.starts_with("audio/") {
            ("AUD".to_string(), t.green)
        } else if ext == "PDF" {
            ("PDF".to_string(), t.red)
        } else if matches!(ext.as_str(), "ZIP" | "RAR" | "7Z" | "TAR" | "GZ") {
            (ext, t.amber)
        } else if f.mime.starts_with("model/")
            || f.mime == "application/x-blender"
            || f.mime == "application/vnd.autodesk.fbx"
            || matches!(
                ext.as_str(),
                "GLB"
                    | "GLTF"
                    | "OBJ"
                    | "FBX"
                    | "STL"
                    | "USDZ"
                    | "PLY"
                    | "3MF"
                    | "DAE"
                    | "BLEND"
            )
        {
            (ext, 0x06B6D4)
        } else {
            (ext, t.accent_soft)
        };
        let view_doc = view(&f.id);
        let open_u = file_url.clone();
        let open_fid = f.id.clone();
        let open_name = fname.clone();
        let dl_u = file_url.clone();
        let dl_fid = f.id.clone();
        let dl_name = fname.clone();
        let sz_txt = f.size.map(format_bytes).unwrap_or_else(|| f.mime.clone());

        fcol = fcol.child(
            div()
                .id(SharedString::from(format!("file-{}", f.id)))
                .role(gpui::Role::Button)
                .aria_label(fname.clone())
                .max_w(px(340.))
                .px(px(10.))
                .py(px(8.))
                .rounded(px(12.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.s4)))
                .flex()
                .items_center()
                .justify_between()
                .gap(px(10.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    if view_doc(this, cx) {
                        // Read in the viewer.
                    } else if is_enc_file {
                        this.open_encrypted_attachment(is_dm, &open_fid, &open_name, open_u.clone());
                    } else {
                        crate::os_shell::open_external(&open_u);
                    }
                }))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(
                            div()
                                .flex_shrink_0()
                                .w(px(40.))
                                .h(px(34.))
                                .rounded(px(8.))
                                .bg(t.ca(badge_col, 0x24))
                                .border_1()
                                .border_color(t.ca(badge_col, 0x55))
                                .flex()
                                .items_center()
                                .justify_center()
                                .text_size(crate::theme::fsz(10.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(badge_col))
                                .child(badge_txt),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .child(
                                    div()
                                        .truncate()
                                        .text_size(crate::theme::fsz(13.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(fname),
                                )
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(11.))
                                        .text_color(t.c(t.t3))
                                        .child(sz_txt),
                                ),
                        ),
                )
                .child(
                    icon_button(SharedString::from(format!("fdl-{}", f.id)), 28., icon("download", 13., t.c(t.t1)), t.c(t.chosen))
                        .flex_shrink_0()
                        .bg(t.c(t.s3))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if is_enc_file {
                                this.open_encrypted_attachment(is_dm, &dl_fid, &dl_name, dl_u.clone());
                            } else {
                                crate::os_shell::open_external(&dl_u);
                            }
                        })),
                ),
        );
    }
    fcol.into_any_element()
}

#[cfg(test)]
mod attachment_preview_tests {
    use super::image_preview_box;

    #[test]
    fn wide_strip_and_tall_screenshots_use_available_width_without_cropping() {
        // Dater's 1757x68 header bar screenshot: must expand across the chat media column instead
        // of getting cropped inside a tiny 290x64 ObjectFit::Cover frame.
        let (w, h) = image_preview_box(1757, 68, 480.0);
        assert_eq!(w, 480.0);
        assert!(h >= 44.0 && h <= 260.0, "strip box stays clickable ({w}x{h})");

        // Standard 16:9 screenshot fits proportionally inside bounds.
        let (w2, h2) = image_preview_box(1920, 1080, 480.0);
        assert!((w2 / h2 - 16.0 / 9.0).abs() < 0.05, "16:9 preserved: {w2}x{h2}");
        assert!(w2 <= 480.0 && h2 <= 260.0);

        // Tall portrait screenshot stays bounded vertically without stretching wide.
        let (w3, h3) = image_preview_box(538, 1162, 480.0);
        assert_eq!(h3, 260.0);
        assert!((w3 - 538.0 * (260.0 / 1162.0)).abs() < 1.0, "portrait width preserved: {w3}x{h3}");

        // Small image is not upscaled blurry.
        let (w4, h4) = image_preview_box(120, 80, 480.0);
        assert_eq!((w4, h4), (120.0, 80.0));

        // Narrow mini-chat respects its actual column width (never overflows to 220 px and distorts height).
        let (w5, h5) = image_preview_box(400, 400, 160.0);
        assert_eq!((w5, h5), (160.0, 160.0));

        // Structural guardrail: chat image attachments must render with ObjectFit::Contain, never Cover.
        let src = include_str!("attachments.rs");
        let img_idx = src.find("att-img-").expect("att-img present");
        let snippet = &src[img_idx..img_idx + 220];
        assert!(snippet.contains("ObjectFit::Contain"), "chat image preview must use ObjectFit::Contain");
        assert!(!snippet.contains("ObjectFit::Cover"), "chat image preview must not crop with ObjectFit::Cover");
    }
}
