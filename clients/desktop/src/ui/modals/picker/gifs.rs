//! The picker's GIFs: the search and its results in an aspect-preserving two-column waterfall.

use gpui::{AnyElement, Context, FontWeight, ObjectFit, SharedString, div, img, prelude::*, px, rgb};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{RooftopApp, styled_text_input},
};

/// Computes the exact aspect-matched height for a GIF picker tile inside a masonry column
/// of width `col_w`, preventing cropping or distortion on square, portrait, and ultrawide GIFs.
pub(crate) fn gif_picker_tile_height(src_w: f32, src_h: f32, col_w: f32) -> f32 {
    if !col_w.is_finite() || col_w <= 0.0 {
        return 116.0;
    }
    if !src_w.is_finite() || !src_h.is_finite() || src_w <= 0.0 || src_h <= 0.0 {
        return (col_w * 0.65).round().clamp(56.0, 280.0);
    }
    (col_w * (src_h / src_w)).round().clamp(56.0, 280.0)
}

/// Formats the GIF message payload with `#WxH` dimensions when known so chat can reserve the
/// exact aspect-matched box before the animated image finishes downloading.
pub(crate) fn format_gif_payload(url: &str, width: u32, height: u32) -> String {
    if width >= 16 && height >= 16 {
        format!("{url}#{width}x{height}")
    } else {
        url.to_string()
    }
}

pub(super) fn gifs_tab(
    app: &RooftopApp,
    card_w: f32,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let gif_q_nonempty = !app.gif_input.read(cx).as_str().trim().is_empty();
    let grid: AnyElement = if app.gif_results.is_empty() {
        div()
            .p_3()
            .text_xs()
            .text_color(t.c(t.t3))
            .child(if app.gif_loading {
                w.t("Chargement des GIFs…", "Loading GIFs…")
            } else if gif_q_nonempty {
                w.t("Aucun GIF trouvé.", "No GIF found.")
            } else {
                w.t("Tape pour chercher un GIF…", "Type to search GIFs…")
            })
            .into_any_element()
    } else {
        // Two-column masonry waterfall (matches Web's `gifGrid`): each GIF keeps its native aspect ratio.
        // Column width derives from the picker card width (`p_3` = 24 px horizontal padding + 8 px gap),
        // and dimensions prefer server-declared `g.width x g.height` so tiles never jump columns mid-load.
        const GAP: f32 = 8.0;
        let col_w = ((card_w - 24.0 - GAP) * 0.5).max(120.0);
        let mut cols: [Vec<AnyElement>; 2] = [Vec::new(), Vec::new()];
        let mut heights = [0.0_f32; 2];

        for (i, g) in app.gif_results.iter().take(30).enumerate() {
            app.fetch_remote_image(g.preview.clone());
            let preview_img = app.images.get_remote(&g.preview);
            let (src_w, src_h) = if g.width >= 16 && g.height >= 16 {
                (g.width as f32, g.height as f32)
            } else if let Some(ref im) = preview_img {
                let sz = im.size(0);
                if sz.width.0 > 0 && sz.height.0 > 0 {
                    (sz.width.0 as f32, sz.height.0 as f32)
                } else {
                    (0.0, 0.0)
                }
            } else {
                (0.0, 0.0)
            };
            let tile_h = gif_picker_tile_height(src_w, src_h, col_w);
            let (send_w, send_h) = if g.width >= 16 && g.height >= 16 {
                (g.width, g.height)
            } else if src_w >= 16.0 && src_h >= 16.0 {
                (src_w.round() as u32, src_h.round() as u32)
            } else {
                (0, 0)
            };
            let gif_text = format_gif_payload(&g.url, send_w, send_h);
            let is_missing = preview_img.is_none();
            let tile = div()
                .id(SharedString::from(format!("gif-{i}")))
                .w_full()
                .h(px(tile_h))
                .flex_shrink_0()
                .rounded(px(8.))
                .overflow_hidden()
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.border_color(t.c(t.accent)))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.send_gif_to_active_chat(&gif_text);
                    this.active_modal = None;
                    this.gif_input.update(cx, |s, cx| s.emplace("", cx));
                    this.gif_results.clear();
                    this.gif_loading = false;
                    this.gif_in_flight_seq = this.gif_in_flight_seq.wrapping_add(1);
                    cx.notify();
                }))
                .when_some(preview_img, |el, im| {
                    el.child(
                        img(im)
                            .id(SharedString::from(format!("gif-pick-img-{i}")))
                            .size_full()
                            .rounded(px(7.))
                            .object_fit(ObjectFit::Contain),
                    )
                })
                .when(is_missing, |el| {
                    el.px_2()
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_xs()
                        .text_color(t.c(t.t3))
                        .child(g.title.clone())
                })
                .into_any_element();

            let col = if heights[0] <= heights[1] { 0 } else { 1 };
            cols[col].push(tile);
            heights[col] += tile_h + GAP;
        }

        let [col_left, col_right] = cols;
        div()
            .w_full()
            .p_3()
            .flex()
            .items_start()
            .gap(px(GAP))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(GAP))
                    .children(col_left),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(GAP))
                    .children(col_right),
            )
            .into_any_element()
    };

    div()
        .flex_1()
        .min_h_0()
        .flex()
        .flex_col()
        .child(
            div()
                .px_3()
                .pt_2()
                .flex()
                .gap_2()
                .child(
                    styled_text_input(
                        "gif-search-input",
                        app.gif_input.downgrade(),
                        w.t("Chercher un GIF (KLIPY)…", "Search KLIPY…"),
                        t.c(t.input_well),
                        t.c(t.border),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .flex_1()
                    .h(px(32.))
                    .py(px(7.))
                    .px_3()
                    .rounded(px(8.)),
                )
                .child(
                    div()
                        .id("gif-search-go")
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Chercher", "Search"))
                        .px_3()
                        .h(px(32.))
                        .rounded(px(8.))
                        .bg(t.c(t.accent))
                        .flex()
                        .items_center()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.search_gifs(cx);
                        }))
                        .child(w.t("Chercher", "Search")),
                ),
        )
        .child(div().id("gif-scroll").flex_1().min_h_0().overflow_y_scroll().child(grid))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_tiles_preserve_square_portrait_and_landscape_aspect_ratios() {
        let col_w = 184.0;
        // 1:1 square GIF stays 184x184 (not cropped to 184x110).
        assert_eq!(gif_picker_tile_height(320.0, 320.0, col_w), 184.0);
        // 16:9 landscape GIF keeps ~104 px height.
        assert_eq!(gif_picker_tile_height(480.0, 270.0, col_w), 104.0);
        // 9:16 portrait GIF scales up to max 280 px instead of squashing into 110 px.
        assert_eq!(gif_picker_tile_height(281.0, 498.0, col_w), 280.0);
        // 4:5 portrait GIF keeps exact 230 px height.
        assert_eq!(gif_picker_tile_height(400.0, 500.0, col_w), 230.0);
        // Missing/invalid dimensions fall back to neutral tile height without NaN.
        assert_eq!(gif_picker_tile_height(0.0, 0.0, col_w), 120.0);
        // Zero dimensions do not serialize invalid `#0x0` fragments.
        assert_eq!(format_gif_payload("https://cdn.example/a.webp", 0, 0), "https://cdn.example/a.webp");
        assert_eq!(format_gif_payload("https://cdn.example/a.webp", 281, 498), "https://cdn.example/a.webp#281x498");
    }

    #[test]
    fn picker_uses_contain_not_cover() {
        let src = include_str!("gifs.rs");
        let idx = src.find("gif-pick-img-").expect("gif-pick-img present");
        let snippet = &src[idx..idx + 220];
        assert!(snippet.contains("ObjectFit::Contain"));
        assert!(!snippet.contains("ObjectFit::Cover"));
    }
}
