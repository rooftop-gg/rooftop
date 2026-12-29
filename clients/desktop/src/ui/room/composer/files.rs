//! Files about to be sent: their tray, their progress, each tile.
use super::*;

/// The files about to be sent, over the box: a card each, its name, size and the cross that removes it.
pub(in super::super) fn staged_files_tray(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    col: gpui::Div,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let count = app.staged_files.len();
    let mut tiles = div()
        .id("staged-tiles-scroll")
        .w_full()
        .max_h(px(284.))
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap(px(10.));

    for item in &app.staged_files {
        let item_id = item.id;
        let mut on_play = None;
        let leading = if item.is_image || item.is_video {
            staged_picture(t, item).into_any_element()
        } else {
            let ext = item
                .name
                .rsplit('.')
                .next()
                .filter(|e| e.len() <= 5 && *e != item.name)
                .unwrap_or("FILE")
                .to_ascii_uppercase();
            let is_audio = is_playable_audio_attachment(&item.mime, Some(&item.name));
            let (badge_txt, badge_col) = if is_audio {
                (audio_format_badge(&item.mime, Some(&item.name)), t.green)
            } else if ext == "PDF" {
                ("PDF".to_string(), t.red)
            } else if matches!(ext.as_str(), "ZIP" | "RAR" | "7Z" | "TAR" | "GZ") {
                (ext, t.amber)
            } else if item.mime.starts_with("model/")
                || item.mime == "application/x-blender"
                || item.mime == "application/vnd.autodesk.fbx"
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
            let staged_key = format!("staged:{item_id}");
            let staged_playing = is_audio && {
                let s = app.sounds.clip_snapshot();
                s.active_url.as_deref() == Some(staged_key.as_str()) && s.playing
            };
            on_play = is_audio.then(|| (item.bytes.clone(), audio_probe_ext(&item.mime, Some(&item.name))));
            if is_audio {
                let ink = if t.is_light { rgb(0xFFFFFF) } else { rgb(0x0A0A0C) };
                div()
                    .flex_shrink_0()
                    .w(px(34.))
                    .h(px(34.))
                    .rounded_full()
                    .bg(if staged_playing { t.c(t.green) } else { t.ca(t.green, 0x24) })
                    .border_1()
                    .border_color(if staged_playing { t.c(t.green) } else { t.ca(t.green, 0x55) })
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(if staged_playing {
                        icon("pause", 13., ink).into_any_element()
                    } else {
                        div().pl(px(1.5)).child(icon("play", 13., t.c(t.green))).into_any_element()
                    })
                    .into_any_element()
            } else {
                div()
                    .flex_shrink_0()
                    .w(px(34.))
                    .h(px(34.))
                    .rounded(px(7.))
                    .bg(t.ca(badge_col, 0x24))
                    .border_1()
                    .border_color(t.ca(badge_col, 0x55))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(10.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(badge_col))
                    .child(badge_txt)
                    .into_any_element()
            }
        };
        tiles = tiles.child(staged_file_row(app, t, w, item, leading, on_play, window, cx));
    }

    let count_hint = format!("{count} {} · {}", w.t("fichiers prêts", "files ready"), w.t("Entrée pour envoyer", "Enter to send"));

    col.child(
        div()
            .id("staged-files-tray")
            .p(px(8.))
            .rounded(px(12.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline_strong())
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(tiles)
            // One file says it all by itself.
            .when(count > 1, |el| el.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px(px(2.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.))
                            .text_color(t.c(t.t3))
                            .child(count_hint),
                    )
                    .child(
                        div()
                            .id("staged-clear-all")
                            .px(px(6.))
                            .py(px(2.))
                            .rounded(px(5.))
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t3))
                            .hover(|s| {
                                s.bg(t.ca(t.red, 0x1E))
                                    .text_color(t.c(t.red_hi))
                            })
                            .cursor_pointer()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.clear_staged_files(cx);
                            }))
                            .child(w.t("Tout retirer", "Clear all")),
                        ),
            )),
    )
}

/// A file about to be sent: what it is, its name, the description one writes for those who cannot see it, and at the
/// right the spoiler and the cross.
fn staged_file_row(
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    item: &crate::ui::StagedAttachment,
    leading: AnyElement,
    // A sound: its bytes and kind, played by a click on its sign.
    on_play: Option<(Arc<Vec<u8>>, String)>,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let (item_id, is_sp) = (item.id, item.spoiler);
    let label = if item.is_image { w.t("Décrire l'image", "Describe the image") } else { w.t("Description", "Description") };
    let picture = div()
        .id("staged-picture")
        .relative()
        .flex_shrink_0()
        .size(px(if item.is_image || item.is_video { 84. } else { 56. }))
        .rounded(px(10.))
        .overflow_hidden()
        .bg(t.c(t.s3))
        .flex()
        .items_center()
        .justify_center()
        .child(leading)
        .when(is_sp, |el| {
            el.child(
                div().absolute().inset_0().bg(rgba(0x00000099)).flex().items_center().justify_center().child(icon("eye-off", 18., rgb(0xFFFFFF))), // design-ok: a veil over a picture
            )
        })
        .when_some(on_play, |el, (bytes, ext)| {
            el.role(gpui::Role::Button).aria_label(w.t("Écouter", "Listen")).cursor_pointer().on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.toggle_staged_audio_clip(item_id, bytes.clone(), ext.clone(), cx);
            }))
        });
    div()
        .id(SharedString::from(format!("staged-file-{item_id}")))
        .w_full()
        .flex()
        .flex_shrink_0()
        .items_start()
        .gap(px(12.))
        .child(picture)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(
                    div()
                        .flex()
                        .items_baseline()
                        .gap(px(8.))
                        .child(div().min_w_0().truncate().text_size(crate::theme::fsz(12.5)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(item.name.clone()))
                        .when(!item.is_image, |el| {
                            el.child(div().flex_shrink_0().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(format_bytes(item.size)))
                        }),
                )
                .when_some(app.alt_inputs.get(&item_id), |el, input| {
                    el.child(crate::ui::pieces::modal::labelled_field("staged-alt", label, "", input, t, window, cx))
                }),
        )
        .child(
            icon_button("staged-spoiler", 28., icon("eye-off", 14., t.c(if is_sp { t.accent_soft } else { t.t2 })), t.c(t.s3))
                .flex_shrink_0()
                .when(is_sp, |el| el.bg(t.ca(t.accent, 0x2E)))
                .aria_selected(is_sp)
                .tip_button(
                    if is_sp { w.t("Retirer le spoiler", "Remove spoiler") } else { w.t("Marquer comme spoiler", "Mark as spoiler") },
                    t,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.toggle_staged_spoiler(item_id, cx);
                })),
        )
        .child(
            icon_button("staged-remove", 28., icon("x", 14., t.c(t.t2)), t.c(t.s3))
                .flex_shrink_0()
                .tip_button(w.t("Retirer", "Remove"), t)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.remove_staged_file(item_id, cx);
                })),
        )
}

/// A picture about to be sent, or a video with its play mark.
fn staged_picture(t: ThemeTokens, item: &crate::ui::StagedAttachment) -> gpui::Div {
    let empty = if item.is_video { "film" } else { "image-plus" };
    div()
        .size_full()
        .flex()
        .items_center()
        .justify_center()
        .map(|el| match item.thumb.clone() {
            Some(thumb) => el.child(img(thumb).size_full().object_fit(ObjectFit::Cover)),
            None => el.child(icon(empty, 22., t.c(t.t2))),
        })
}
