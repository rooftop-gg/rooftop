//! What was shared in a conversation, in its panel.
use super::*;
use crate::ui::pieces::moving::moving_img;

/// The name of a section of these panels, and how many things it holds.
pub(super) fn section_head(title: &'static str, count: usize, t: ThemeTokens) -> gpui::Div {
    div()
        .flex()
        .items_center()
        .justify_between()
        .child(section_title(title, t))
        .child(
            div()
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t3))
                .child(count.to_string()),
        )
}

fn section_title(title: &'static str, t: ThemeTokens) -> gpui::Div {
    div().text_size(crate::theme::fsz(12.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t2)).child(title)
}

/// What was shared in the conversation: pictures, files, links. One sentence when there is none.
pub(super) fn shared_sections(
    mut content: gpui::Stateful<gpui::Div>,
    app: &mut RooftopApp,
    shared: &DmSharedItems,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    if shared.images.is_empty() && shared.files.is_empty() && shared.links.is_empty() {
        return content.child(
            div()
                .w_full()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(section_title(w.t("Médias, fichiers et liens", "Media, files and links"), t))
                .child(div().text_size(crate::theme::fsz(13.)).text_color(t.c(t.t2)).child(w.t("Rien de partagé pour l'instant.", "Nothing shared yet."))),
        );
    }
    if !shared.images.is_empty() || !shared.files.is_empty() {
        let total_media = shared.images.len() + shared.files.len();
        let mut media_sec = div().w_full().flex().flex_col().gap(px(8.)).child(
            section_head(w.t("Médias et fichiers", "Shared media & files"), total_media, t),
        );

        if !shared.images.is_empty() {
            let mut grid = div().w_full().flex().flex_wrap().gap(px(6.));
            for (idx, item) in shared.images.iter().enumerate() {
                let is_enc = item.encrypted || app.is_encrypted_attachment(true, &item.id);
                app.fetch_attachment_image_flagged(true, is_enc, &item.id, item.url.clone(), crate::assets::PictureSize::Chat);
                let cache_key = app.attachment_cache_key(is_enc, &item.url);
                let thumb = app.images.get_remote_chat(&cache_key);
                let has_thumb = thumb.is_some();
                let open_item = item.clone();
                grid = grid.child(
                    div()
                        .id(SharedString::from(format!("dm-info-img-{idx}-{}", item.id)))
                        .w(px(82.))
                        .h(px(68.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.border_color(t.c(t.accent_soft)))
                        .overflow_hidden()
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if !this.open_message_file(&open_item.url, cx) {
                                this.open_picture(open_item.url.clone(), cx);
                            }
                        }))
                        .when_some(thumb, |el, im| {
                            el.child(
                                moving_img(SharedString::from(format!("dm-info-anim-{idx}-{}", item.id)), im)
                                    .size_full()
                                    .object_fit(ObjectFit::Cover),
                            )
                        })
                        .when(!has_thumb, |el| el.child(icon("image-plus", 16., t.c(t.t3)))),
                );
            }
            media_sec = media_sec.child(grid);
        }

        if !shared.files.is_empty() {
            let mut flist = div().w_full().flex().flex_col().gap(px(5.));
            for (idx, item) in shared.files.iter().enumerate() {
                let is_enc = item.encrypted || app.is_encrypted_attachment(true, &item.id);
                let open_fid = item.id.clone();
                let open_u = item.url.clone();
                let open_name = item.name.clone();
                let (ico_name, ico_sz) = if item.mime.starts_with("video/") {
                    ("video", 14.)
                } else if item.mime.starts_with("audio/") {
                    ("music", 14.)
                } else {
                    ("file-text", 14.)
                };
                let size_str = item.size.map(format_bytes);
                flist = flist.child(
                    div()
                        .id(SharedString::from(format!("dm-info-file-{idx}-{}", item.id)))
                        .w_full()
                        .px(px(9.))
                        .py(px(7.))
                        .rounded(px(8.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(t.hairline())
                        .hover(|s| s.bg(t.c(t.s3)))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if this.open_message_file(&open_u, cx) {
                                // Read in the viewer.
                            } else if is_enc {
                                this.open_encrypted_attachment(
                                    true,
                                    &open_fid,
                                    &open_name,
                                    open_u.clone(),
                                );
                            } else {
                                crate::os_shell::open_external(&open_u);
                            }
                        }))
                        .child(icon(ico_name, ico_sz, t.c(t.accent_soft)))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.))
                                .text_color(t.c(t.t1))
                                .child(item.name.clone()),
                        )
                        .when_some(size_str, |row, sz| {
                            row.child(
                                div()
                                    .flex_shrink_0()
                                    .text_size(crate::theme::fsz(11.))
                                    .text_color(t.c(t.t3))
                                    .child(sz),
                            )
                        }),
                );
            }
            media_sec = media_sec.child(flist);
        }
        content = content.child(media_sec);
    }

    if !shared.links.is_empty() {
        let mut links_sec = div().w_full().flex().flex_col().gap(px(6.)).child(
            section_head(w.t("Liens récents", "Recent links"), shared.links.len(), t),
        );
        for (idx, item) in shared.links.iter().enumerate() {
            let open_u = item.url.clone();
            let title = app
                .link_previews
                .get(&item.url)
                .filter(|_| !item.encrypted)
                .and_then(|opt| opt.as_ref())
                .and_then(|lp| lp.title.clone())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| item.host.clone());
            let label = div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .text_size(crate::theme::fsz(12.))
                .text_color(t.c(t.t1))
                .child(div().w_full().min_w_0().truncate().font_weight(FontWeight::SEMIBOLD).child(title))
                .child(div().w_full().min_w_0().truncate().text_size(crate::theme::fsz(11.)).text_color(t.c(t.t3)).child(item.host.clone()));
            links_sec = links_sec.child(
                div()
                    .id(SharedString::from(format!("dm-info-link-{idx}")))
                    .w_full()
                    .px(px(9.))
                    .py(px(7.))
                    .rounded(px(8.))
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline())
                    .hover(|s| s.bg(t.c(t.s3)))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .cursor_pointer()
                    .on_click(move |_, _, cx| {
                        cx.stop_propagation();
                        crate::os_shell::open_external(&open_u);
                    })
                    .child(icon("link", 13., t.c(t.accent_soft)))
                    .child(label)
                    .child(icon("external-link", 11.5, t.c(t.t3))),
            );
        }
        content = content.child(links_sec);
    }
    content
}
