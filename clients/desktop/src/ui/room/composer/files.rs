//! Files about to be sent: compact horizontal card tray, click-to-edit alt/HD/spoiler, video duration badge.
use super::*;
use crate::ui::MAX_STAGED_FILES;

fn format_duration_clock(sec: u32) -> String {
    let m = sec / 60;
    let s = sec % 60;
    format!("{m}:{s:02}")
}

/// Compact SOTA horizontal tray of staged attachments above the composer.
pub(in super::super) fn staged_files_tray(
    app: &RooftopApp,
    at: &At,
    wr: &Writing,
    t: ThemeTokens,
    w: Words,
    col: gpui::Div,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let count = wr.staged_files.len();
    let (at_more, at_hd, at_clear) = (at.clone(), at.clone(), at.clone());
    let hd_candidates: Vec<&crate::ui::StagedAttachment> = wr
        .staged_files
        .iter()
        .filter(|f| f.can_toggle_hd())
        .collect();
    let all_hd = !hd_candidates.is_empty() && hd_candidates.iter().all(|f| f.hd);
    let total_hd_bytes: u64 = hd_candidates.iter().map(|f| f.orig_size).sum();

    let mut cards = div()
        .id("staged-tiles-scroll")
        .w_full()
        .overflow_x_scroll()
        .flex()
        .items_stretch()
        .gap(px(10.))
        .pb(px(2.));

    for item in &wr.staged_files {
        cards = cards.child(staged_file_card(app, at, wr, t, w, item, cx));
    }

    if count < MAX_STAGED_FILES {
        cards = cards.child(
            div()
                .id("staged-add-more")
                .flex_shrink_0()
                .w(px(68.))
                .rounded(px(12.))
                .border_1()
                .border_color(t.hairline_strong())
                .bg(t.c(t.s1))
                .hover(|s| s.border_color(t.c(t.accent)).bg(t.c(t.s2)))
                .cursor_pointer()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(icon("plus", 16., t.c(t.t2)))
                .child(w.t("Ajouter", "Add"))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.attach_file_to_chat(&at_more, cx);
                })),
        );
    }

    let editing_item = wr.staged_open.and_then(|open| wr.staged_files.iter().find(|f| f.id == open));

    // In a bubble the card opened takes the place of the others, or they would push the bar out of its window.
    let in_bubble = matches!(at, At::Dock(_));
    let alone = in_bubble && editing_item.is_some();

    let count_hint = if count == 1 {
        w.t("1 fichier prêt · Clic pour modifier", "1 file ready · Click to edit").to_string()
    } else {
        format!("{count} {} · {}", w.t("fichiers prêts", "files ready"), w.t("Clic pour modifier", "Click to edit"))
    };

    col.child(
        div()
            .id("staged-files-tray")
            .p(px(10.))
            .rounded(px(14.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline_strong())
            .flex()
            .flex_col()
            .gap(px(8.))
            .when(in_bubble, |el| el.max_h(px(240.)).overflow_y_scroll())
            .when(!alone, |el| el.child(cards))
            .when_some(editing_item, |el, item| {
                el.child(staged_inline_editor(at, wr, t, w, item, window, cx))
            })
            .when(!alone, |el| el.child(
                div()
                    .pt(px(6.))
                    .border_t_1()
                    .border_color(t.hairline())
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap(px(8.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t3))
                            .child(count_hint),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .when(!hd_candidates.is_empty(), |row| {
                                let hd_lbl = if all_hd {
                                    format!("HD · {} ({})", w.t("Original", "Original"), format_bytes(total_hd_bytes))
                                } else {
                                    format!("HD · {}", w.t("Original", "Original"))
                                };
                                row.child(
                                    div()
                                        .id("staged-hd-all")
                                        .px(px(10.))
                                        .py(px(3.))
                                        .rounded_full()
                                        .border_1()
                                        .border_color(if all_hd { t.c(t.accent) } else { t.hairline_strong() })
                                        .bg(if all_hd { t.ca(t.accent, 0x28) } else { t.c(t.s3) })
                                        .text_size(crate::theme::fsz(11.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(if all_hd { t.c(t.accent_soft) } else { t.c(t.t2) })
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.toggle_all_staged_hd(&at_hd, cx);
                                        }))
                                        .child(hd_lbl),
                                )
                            })
                            .when(count > 1, |row| {
                                row.child(
                                    div()
                                        .id("staged-clear-all")
                                        .px(px(6.))
                                        .py(px(2.))
                                        .rounded(px(6.))
                                        .text_size(crate::theme::fsz(11.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t3))
                                        .hover(|s| s.bg(t.ca(t.red, 0x1E)).text_color(t.c(t.red_hi)))
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.clear_staged_files(&at_clear, cx);
                                        }))
                                        .child(w.t("Tout retirer", "Clear all")),
                                )
                            }),
                    ),
            )),
    )
}

fn staged_file_card(
    app: &RooftopApp,
    at: &At,
    wr: &Writing,
    t: ThemeTokens,
    w: Words,
    item: &crate::ui::StagedAttachment,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let (item_id, is_sp, is_hd) = (item.id, item.spoiler, item.hd);
    let is_editing = wr.staged_open == Some(item_id);
    let (at_card, at_edit, at_spoiler, at_remove) = (at.clone(), at.clone(), at.clone(), at.clone());
    let has_alt = item.alt.as_deref().is_some_and(|s| !s.trim().is_empty());

    let is_audio = !item.is_image && !item.is_video && is_playable_audio_attachment(&item.mime, Some(&item.name));
    let on_play = is_audio.then(|| (item.bytes.clone(), audio_probe_ext(&item.mime, Some(&item.name))));

    let media: AnyElement = if item.is_image || item.is_video {
        staged_picture(t, item).into_any_element()
    } else if is_audio {
        let staged_key = format!("staged:{item_id}");
        let staged_playing = {
            let s = app.sounds.clip_snapshot();
            s.active_url.as_deref() == Some(staged_key.as_str()) && s.playing
        };
        let ink = if t.is_light { crate::ui::pieces::button::on_fill() } else { t.c(t.s0) };
        div()
            .w(px(38.))
            .h(px(38.))
            .rounded_full()
            .bg(if staged_playing { t.c(t.green) } else { t.ca(t.green, 0x24) })
            .border_1()
            .border_color(if staged_playing { t.c(t.green) } else { t.ca(t.green, 0x55) })
            .flex()
            .items_center()
            .justify_center()
            .child(if staged_playing {
                icon("pause", 14., ink).into_any_element()
            } else {
                div().pl(px(1.5)).child(icon("play", 14., t.c(t.green))).into_any_element()
            })
            .into_any_element()
    } else {
        let ext = item
            .name
            .rsplit('.')
            .next()
            .filter(|e| e.len() <= 5 && *e != item.name)
            .unwrap_or("FILE")
            .to_ascii_uppercase();
        let badge_col = if ext == "PDF" {
            t.red
        } else if matches!(ext.as_str(), "ZIP" | "RAR" | "7Z" | "TAR" | "GZ") {
            t.amber
        } else if item.mime.starts_with("model/")
            || item.mime == "application/x-blender"
            || item.mime == "application/vnd.autodesk.fbx"
        {
            t.accent
        } else {
            t.accent_soft
        };
        div()
            .w(px(38.))
            .h(px(38.))
            .rounded(px(10.))
            .bg(t.ca(badge_col, 0x24))
            .border_1()
            .border_color(t.ca(badge_col, 0x55))
            .flex()
            .items_center()
            .justify_center()
            .text_size(crate::theme::fsz(10.5))
            .font_weight(FontWeight::BOLD)
            .text_color(t.c(badge_col))
            .child(ext)
            .into_any_element()
    };

    let size_txt = format!(
        "{}{}",
        format_bytes(item.active_size()),
        if is_hd { " · HD" } else { "" },
    );

    div()
        .id(SharedString::from(format!("staged-file-{item_id}")))
        .flex_shrink_0()
        .w(px(138.))
        .rounded(px(12.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(if is_editing { t.c(t.accent) } else { t.hairline_strong() })
        .hover(|s| s.border_color(t.c(t.accent)))
        .overflow_hidden()
        .cursor_pointer()
        .flex()
        .flex_col()
        .on_click(cx.listener(move |this, _, _, cx| {
            if let Some((ref bytes, ref ext)) = on_play {
                this.toggle_staged_audio_clip(item_id, bytes.clone(), ext.clone(), cx);
            } else {
                this.toggle_editing_staged(&at_card, item_id, cx);
            }
        }))
        .child(
            div()
                .relative()
                .w_full()
                .h(px(88.))
                .bg(t.c(t.s3))
                .overflow_hidden()
                .flex()
                .items_center()
                .justify_center()
                .child(media)
                .when(is_sp, |el| {
                    el.child(
                        div()
                            .absolute()
                            .inset_0()
                            .bg(t.ca(t.s0, 0xCC))
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon("eye-off", 18., crate::ui::pieces::button::on_fill())),
                    )
                })
                .when(is_hd, |el| {
                    el.child(
                        div()
                            .absolute()
                            .top(px(5.))
                            .left(px(5.))
                            .px(px(5.))
                            .py(px(1.5))
                            .rounded(px(6.))
                            .bg(t.c(t.accent))
                            .text_size(crate::theme::fsz(9.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(crate::ui::pieces::button::on_fill())
                            .child("HD"),
                    )
                })
                .when_some(item.duration_sec, |el, dur| {
                    el.child(
                        div()
                            .absolute()
                            .bottom(px(5.))
                            .left(px(5.))
                            .px(px(5.))
                            .py(px(1.5))
                            .rounded(px(6.))
                            .bg(t.ca(t.s0, 0xCC))
                            .text_size(crate::theme::fsz(9.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(crate::ui::pieces::button::on_fill())
                            .child(format_duration_clock(dur)),
                    )
                })
                .when(has_alt, |el| {
                    el.child(
                        div()
                            .absolute()
                            .bottom(px(5.))
                            .right(px(5.))
                            .px(px(5.))
                            .py(px(1.5))
                            .rounded(px(6.))
                            .bg(t.ca(t.s0, 0xCC))
                            .text_size(crate::theme::fsz(9.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(crate::ui::pieces::button::on_fill())
                            .child("ALT"),
                    )
                })
                // Compact floating toolbar (Edit / Spoiler / Remove)
                .child(
                    div()
                        .absolute()
                        .top(px(4.))
                        .right(px(4.))
                        .p(px(2.))
                        .rounded(px(8.))
                        .bg(t.ca(t.s0, 0xE0))
                        .border_1()
                        .border_color(t.hairline_strong())
                        .flex()
                        .items_center()
                        .gap(px(2.))
                        .child(
                            icon_button("staged-edit", 22., icon("pencil", 12., t.c(if is_editing { t.accent_soft } else { t.t1 })), t.c(t.s3))
                                .when(is_editing, |el| el.bg(t.ca(t.accent, 0x33)))
                                .tip_button(w.t("Modifier", "Edit"), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.toggle_editing_staged(&at_edit, item_id, cx);
                                })),
                        )
                        .child(
                            icon_button("staged-spoiler", 22., icon("eye-off", 12., t.c(if is_sp { t.accent_soft } else { t.t2 })), t.c(t.s3))
                                .when(is_sp, |el| el.bg(t.ca(t.accent, 0x33)))
                                .aria_selected(is_sp)
                                .tip_button(
                                    if is_sp { w.t("Retirer le spoiler", "Remove spoiler") } else { w.t("Marquer comme spoiler", "Mark as spoiler") },
                                    t,
                                )
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.toggle_staged_spoiler(&at_spoiler, item_id, cx);
                                })),
                        )
                        .child(
                            icon_button("staged-remove", 22., icon("x", 12., t.c(t.t2)), t.c(t.s3))
                                .tip_button(w.t("Retirer", "Remove"), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.remove_staged_file(&at_remove, item_id, cx);
                                })),
                        ),
                ),
        )
        .child(
            div()
                .px(px(8.))
                .py(px(6.))
                .flex()
                .flex_col()
                .gap(px(1.))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(item.name.clone()),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(size_txt),
                ),
        )
}

/// On-demand detail panel opened only when clicking a staged card (keeps default tray compact!).
fn staged_inline_editor(
    at: &At,
    wr: &Writing,
    t: ThemeTokens,
    w: Words,
    item: &crate::ui::StagedAttachment,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let item_id = item.id;
    let is_sp = item.spoiler;
    let is_hd = item.hd;
    let can_hd = item.can_toggle_hd();
    let (at_close, at_hd, at_spoiler) = (at.clone(), at.clone(), at.clone());
    let label = if item.is_image {
        w.t("Description (alt-text, optionnel)", "Description (alt-text, optional)")
    } else {
        w.t("Description (optionnel)", "Description (optional)")
    };

    div()
        .w_full()
        .p(px(10.))
        .rounded(px(12.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.c(t.accent))
        .flex()
        .items_start()
        .gap(px(12.))
        .when(item.is_image || item.is_video, |el| {
            el.child(
                div()
                    .flex_shrink_0()
                    .size(px(110.))
                    .rounded(px(10.))
                    .overflow_hidden()
                    .bg(t.c(t.s3))
                    .child(staged_picture(t, item)),
            )
        })
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(format!("{} · {}", item.name, format_bytes(item.active_size()))),
                        )
                        .child(
                            icon_button("staged-edit-close", 24., icon("x", 13., t.c(t.t2)), t.c(t.s3))
                                .tip_button(w.t("Fermer", "Close"), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.toggle_editing_staged(&at_close, item_id, cx);
                                })),
                        ),
                )
                .when_some(wr.alt_inputs.get(&item_id), |el, input| {
                    el.child(crate::ui::pieces::modal::labelled_field("staged-alt", label, "", input, t, window, cx))
                })
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(px(8.))
                        .when(can_hd, |row| {
                            row.child(
                                div()
                                    .id("staged-edit-hd")
                                    .px(px(10.))
                                    .py(px(5.))
                                    .rounded(px(8.))
                                    .border_1()
                                    .border_color(if is_hd { t.c(t.accent) } else { t.hairline_strong() })
                                    .bg(if is_hd { t.ca(t.accent, 0x26) } else { t.c(t.s2) })
                                    .text_size(crate::theme::fsz(11.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(if is_hd { t.c(t.accent_soft) } else { t.c(t.t2) })
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.toggle_staged_hd(&at_hd, item_id, cx);
                                    }))
                                    .child(format!("HD · {} ({})", w.t("Original", "Original"), format_bytes(item.orig_size))),
                            )
                        })
                        .child(
                            div()
                                .id("staged-edit-sp")
                                .px(px(10.))
                                .py(px(5.))
                                .rounded(px(8.))
                                .border_1()
                                .border_color(if is_sp { t.c(t.accent) } else { t.hairline_strong() })
                                .bg(if is_sp { t.ca(t.accent, 0x26) } else { t.c(t.s2) })
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(if is_sp { t.c(t.accent_soft) } else { t.c(t.t2) })
                                .cursor_pointer()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.toggle_staged_spoiler(&at_spoiler, item_id, cx);
                                }))
                                .child(if is_sp { w.t("Spoiler activé", "Spoiler on") } else { w.t("Marquer comme spoiler", "Mark as spoiler") }),
                        ),
                ),
        )
}

/// A picture about to be sent, or a video with its frame thumbnail / film mark.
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
