//! What a line shows of a link: its preview, a GIF at the right size.
use super::*;

fn x_media_url(raw: &str, video: bool) -> bool {
    raw.len() <= 2048 && url::Url::parse(raw).is_ok_and(|u| {
        u.scheme() == "https" && u.username().is_empty() && u.password().is_none()
            && u.port().is_none()
            && if video {
                u.host_str() == Some("video.twimg.com") && u.path().to_ascii_lowercase().ends_with(".mp4")
            } else {
                u.host_str() == Some("pbs.twimg.com")
            }
    })
}

/// The preview of the first link of a line: its site, title, picture or player.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn add_link_preview(
    app: &mut RooftopApp,
    t: ThemeTokens,
    w: Words,
    mid: u64,
    body_col: gpui::Div,
    u: String,
    max_w: f32,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let card_w = 380.0_f32.min(max_w.max(206.0));
    let thumb_h = if card_w < 300.0 { 124.0 } else { 154.0 };
    add_link_preview_sized(app, t, w, format!("lp-{mid}"), body_col, u, card_w, thumb_h, cx)
}

#[allow(clippy::too_many_arguments)]
fn add_link_preview_sized(
    app: &mut RooftopApp,
    t: ThemeTokens,
    w: Words,
    id_prefix: String,
    mut body_col: gpui::Div,
    u: String,
    max_w: f32,
    thumb_h: f32,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    app.ensure_link_preview(u.clone());
    let prov = detect_embed_provider(&u);
    let resolved = app.link_previews.get(&u).cloned().flatten();
    let fallback_yt_thumb = (prov == EmbedProvider::YouTube)
        .then(|| youtube_thumb_url(&u))
        .flatten();
    let fallback_x_handle = (prov == EmbedProvider::X)
        .then(|| extract_x_handle(&u))
        .flatten();

    // Synthesize an instant deterministic preview for YouTube videos and X links when upstream
    // metadata is still loading or temporarily unavailable, so thumbnails & cards never vanish.
    let lp = match resolved {
        Some(mut lp) => {
            if lp.image.is_none() && fallback_yt_thumb.is_some() {
                lp.image = fallback_yt_thumb;
            }
            if lp.handle.is_none() && fallback_x_handle.is_some() {
                lp.handle = fallback_x_handle;
            }
            lp
        }
        None => {
            if let Some(yt_img) = fallback_yt_thumb {
                crate::protocol::LinkPreview {
                    photos: Vec::new(),
                    video: None,
                    quote: None,
                    url: u.clone(),
                    title: None,
                    description: None,
                    site: Some("YouTube".to_string()),
                    domain: Some("youtube.com".to_string()),
                    image: Some(yt_img),
                    author: None,
                    handle: None,
                    avatar: None,
                    stats: None,
                    layout: Some("video".to_string()),
                    badge: u.contains("/shorts/").then(|| "SHORT".to_string()),
                    live: None,
                    kind: None,
                }
            } else if let Some(x_handle) = fallback_x_handle {
                crate::protocol::LinkPreview {
                    photos: Vec::new(),
                    video: None,
                    quote: None,
                    url: u.clone(),
                    title: None,
                    description: None,
                    site: Some("X".to_string()),
                    domain: Some("x.com".to_string()),
                    image: None,
                    author: Some(x_handle.clone()),
                    handle: Some(x_handle),
                    avatar: None,
                    stats: None,
                    layout: Some("post".to_string()),
                    badge: None,
                    live: None,
                    kind: None,
                }
            } else {
                return body_col;
            }
        }
    };

    let open_u = u.clone();
    let open_btn_u = u.clone();
    let copy_u = u.clone();
    let tweet = prov == EmbedProvider::X && lp.layout.as_deref() == Some("post");
    let video = lp.video.filter(|url| tweet && x_media_url(url, true));
    let photos: Vec<_> = lp.photos.into_iter().filter(|url| tweet && x_media_url(url, false)).take(4).collect();
    let album: std::sync::Arc<[crate::ui::ViewFile]> = photos.iter().map(|url| crate::ui::ViewFile::at(crate::ui::ViewKind::Image, url.clone(), None)).collect();
    let mut gallery = div().flex().flex_col().gap(px(3.));
    for (i, pair) in photos.chunks(2).enumerate() {
        let mut row = div().flex().w_full().gap(px(3.));
        for (j, url) in pair.iter().cloned().enumerate() {
            app.fetch_chat_picture(url.clone());
            let image = app.images.get_remote_chat(&url);
            let album = album.clone();
            row = row.child(
                div()
                    .id(SharedString::from(format!("{id_prefix}-photo-{i}-{j}")))
                    .role(gpui::Role::Button).aria_label(format!("Photo {}", i * 2 + j + 1))
                    .flex_1().min_w_0().h(px(thumb_h)).rounded_md().overflow_hidden()
                    .cursor_pointer()
                    .when_some(image, |d, im| d.child(img(im).size_full().object_fit(ObjectFit::Cover)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.open_viewer(album.clone(), i * 2 + j, cx);
                    })),
            );
        }
        gallery = gallery.child(row);
    }
    let has_thumb_slot = lp.image.is_some() && photos.is_empty();
    let thumb_im = lp.image.as_ref().filter(|_| photos.is_empty()).and_then(|iu| {
        app.fetch_chat_picture(iu.clone());
        app.images.get_remote_chat(iu)
    });
    let avatar_im = lp.avatar.as_ref().and_then(|au| {
        app.fetch_remote_image(au.clone());
        app.images.get_remote(au)
    });
    let prov_col = prov.accent_hex(t.t1, t.accent);
    let prov_name = prov.label(lp.site.as_deref());
    let has_author_bar = lp.author.is_some() || lp.handle.is_some() || avatar_im.is_some();
    let stats_line = lp
        .stats
        .as_ref()
        .filter(|s| !s.is_empty())
        .map(|s| s.join("  ·  "));

    body_col = body_col.child(
        div()
            .id(SharedString::from(id_prefix.clone()))
            .mt(px(4.))
            .w_full()
            .max_w(px(max_w))
            .rounded(px(11.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(t.hairline_strong())
            .border_l_2()
            .border_color(t.ca(prov_col, 0x99))
            .overflow_hidden()
            .cursor_pointer()
            .hover(|s| s.bg(t.c(t.s3)))
            .on_click(move |_, _, _| {
                crate::os_shell::open_external(&open_u);
            })
            .flex()
            .flex_col()
            .when(has_thumb_slot, |c| {
                c.child(
                    div()
                        .w_full()
                        .p(px(6.))
                        .pb_0()
                        .child(
                            div()
                                .relative()
                                .w_full()
                                .h(px(thumb_h))
                                .rounded(px(7.))
                                .bg(t.c(t.s0))
                                .overflow_hidden()
                                .when_some(thumb_im, |d, im| {
                                    d.child(img(im).size_full().rounded(px(7.)).object_fit(ObjectFit::Cover))
                                })
                                .when(
                                    matches!(prov, EmbedProvider::YouTube | EmbedProvider::Twitch)
                                        || (prov == EmbedProvider::TikTok && lp.badge.as_deref() == Some("VIDEO")),
                                    |box_el| {
                                    box_el.child(
                                        div()
                                            .absolute()
                                            .inset_0()
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .child(
                                                div()
                                                    .w(px(42.))
                                                    .h(px(42.))
                                                    .rounded_full()
                                                    .bg(if prov == EmbedProvider::YouTube {
                                                        rgba(0xFF0000D8)
                                                    } else {
                                                        rgba(0x0A0A0ED0)
                                                    })
                                                    .border_1()
                                                    .border_color(rgba(0xFFFFFF44))
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .child(icon("play", 16., rgb(0xFFFFFF))),
                                            ),
                                    )
                                })
                                .when(prov == EmbedProvider::Twitch && lp.live == Some(true), |box_el| {
                                    box_el.child(
                                        div()
                                            .absolute()
                                            .top(px(8.))
                                            .left(px(8.))
                                            .px(px(7.))
                                            .py(px(2.))
                                            .rounded(px(5.))
                                            .bg(rgb(0xE91916))
                                            .text_size(crate::theme::fsz(10.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(rgb(0xFFFFFF))
                                            .child("LIVE"),
                                    )
                                }),
                        ),
                )
            })
            .child(
                div()
                    .p(px(9.))
                    .flex()
                    .flex_col()
                    .gap(px(4.))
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
                                    .gap(px(5.))
                                    .child(
                                        div()
                                            .w(px(7.))
                                            .h(px(7.))
                                            .rounded_full()
                                            .bg(rgb(prov_col)),
                                    )
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(10.5))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(rgb(prov_col))
                                            .child(prov_name),
                                    )
                                    .when_some(lp.badge.clone(), |row, badge| {
                                        row.child(
                                            div()
                                                .px(px(5.))
                                                .py(px(1.))
                                                .rounded(px(4.))
                                                .bg(t.c(t.s3))
                                                .text_size(crate::theme::fsz(9.5))
                                                .font_weight(FontWeight::BOLD)
                                                .text_color(t.c(t.t2))
                                                .child(badge),
                                        )
                                    }),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(4.))
                                    .child(
                                        div()
                                            .id(SharedString::from(format!("{id_prefix}-cp")))
                                            .h(px(22.))
                                            .px(px(6.))
                                            .rounded(px(6.))
                                            .bg(t.c(t.s3))
                                            .hover(|s| s.bg(t.c(t.chosen)))
                                            .flex()
                                            .items_center()
                                            .gap(px(3.))
                                            .text_size(crate::theme::fsz(10.5))
                                            .text_color(t.c(t.t2))
                                            .cursor_pointer()
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                cx.stop_propagation();
                                                cx.write_to_clipboard(gpui::ClipboardItem::new_string(copy_u.clone()));
                                                this.push_toast(Words::new(this.store.lang).t("Lien copié", "Link copied"));
                                                cx.notify();
                                            }))
                                            .child(icon("copy", 10.5, t.c(t.t2))),
                                    )
                                    .child(
                                        div()
                                            .id(SharedString::from(format!("{id_prefix}-op")))
                                            .h(px(22.))
                                            .px(px(7.))
                                            .rounded(px(6.))
                                            .bg(t.c(t.s3))
                                            .hover(|s| s.bg(t.c(t.chosen)))
                                            .flex()
                                            .items_center()
                                            .gap(px(3.))
                                            .text_size(crate::theme::fsz(10.5))
                                            .text_color(t.c(t.t1))
                                            .cursor_pointer()
                                            .on_click(move |_, _, cx| {
                                                cx.stop_propagation();
                                                crate::os_shell::open_external(&open_btn_u);
                                            })
                                            .child(icon("external-link", 10.5, t.c(t.t1)))
                                            .child(w.t("Ouvrir", "Open")),
                                    ),
                            ),
                    )
                    .when(has_author_bar, |b| {
                        let author_name = lp.author.clone();
                        let handle_same = match (&lp.author, &lp.handle) {
                            (Some(a), Some(h)) => a.eq_ignore_ascii_case(h),
                            _ => false,
                        };
                        let handle_show = lp.handle.clone().filter(|_| !handle_same);
                        b.child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .min_w_0()
                                .when_some(avatar_im.clone(), |row, av| {
                                    row.child(
                                        div()
                                            .size(px(20.))
                                            .flex_shrink_0()
                                            .rounded_full()
                                            .overflow_hidden()
                                            .bg(t.c(t.s3))
                                            .child(img(av).size_full().object_fit(ObjectFit::Cover)),
                                    )
                                })
                                .when_some(author_name, |row, a| {
                                    row.child(
                                        div()
                                            .min_w_0()
                                            .truncate()
                                            .text_size(crate::theme::fsz(12.))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(t.c(t.t1))
                                            .child(a),
                                    )
                                })
                                .when_some(handle_show, |row, h| {
                                    row.child(
                                        div()
                                            .min_w_0()
                                            .truncate()
                                            .text_size(crate::theme::fsz(11.))
                                            .text_color(t.c(t.t3))
                                            .child(h),
                                    )
                                }),
                        )
                    })
                    .when_some(lp.title, |b, ttl| {
                        b.child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(ttl),
                        )
                    })
                    .when_some(lp.description, |b, desc| {
                        b.child(
                            div()
                                .text_size(crate::theme::fsz(12.))
                                .text_color(t.c(t.t2))
                                .child(desc),
                        )
                    })
                    .when_some(lp.quote.filter(|_| tweet), |b, quote| {
                        b.child(div().border_l_2().border_color(t.hairline_strong()).pl(px(8.))
                            .text_size(crate::theme::fsz(12.)).text_color(t.c(t.t2))
                            .child(format!("{}\n{}", quote.author, quote.text)))
                    })
                    .when(!photos.is_empty(), |b| b.child(gallery))
                    .when_some(video, |b, url| {
                        b.child(div().id(SharedString::from(format!("{id_prefix}-video")))
                            .role(gpui::Role::Button).aria_label(w.t("Lire la vidéo", "Play video"))
                            .cursor_pointer().text_color(t.c(t.accent))
                            .child(w.t("Lire la vidéo", "Play video"))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.open_video(url.clone(), cx);
                            })))
                    })
                    .when_some(stats_line, |b, stats| {
                        b.child(
                            div()
                                .text_size(crate::theme::fsz(10.5))
                                .text_color(t.c(t.t3))
                                .child(stats),
                        )
                    }),
            ),
    );
    body_col
}

/// Parses trailing `#WxH` dimensions (e.g. Klipy GIF URLs `...webp#281x498`).
pub(in super::super) fn parse_gif_url_dims(url: &str) -> Option<(f32, f32)> {
    let frag = url.rsplit_once('#')?.1;
    let (w, h) = frag.split_once('x').or_else(|| frag.split_once('X'))?;
    let w: f32 = w.parse().ok()?;
    let h: f32 = h.parse().ok()?;
    (w.is_finite() && h.is_finite() && w >= 16.0 && h >= 16.0).then_some((w, h))
}

/// Computes exact aspect-matched chat display box inside `max_w x max_h` without upscaling,
/// eliminating vertical/horizontal letterbox gaps caused by independent Taffy `max_w`/`max_h` clamps.
pub(in super::super) fn fit_gif_box_size(src_w: f32, src_h: f32, max_w: f32, max_h: f32) -> (f32, f32) {
    if !src_w.is_finite() || !src_h.is_finite() || src_w <= 0.0 || src_h <= 0.0 {
        return (max_w.min(240.0), max_h.min(180.0));
    }
    let scale = (max_w / src_w).min(max_h / src_h).min(1.0);
    (
        (src_w * scale).round().max(32.0),
        (src_h * scale).round().max(32.0),
    )
}
