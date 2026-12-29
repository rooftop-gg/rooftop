//! A line of chat drawn with someone's style: its colours, its font, its frame, and canonical Markdown.

use gpui::{
    FontStyle, FontWeight, HighlightStyle, SharedString, StrikethroughStyle, StyledText,
    UnderlineStyle, px,
};

use crate::{
    format::{Look, Mark, format as parse_md, has_format, shown},
    profiles::{
        ChatStyle, ChatStyleView, RpKind, chat_text_surfaces, colorize_spans, hex_string,
        parse_rp_spans, resolve_style_for_view,
    },
    theme::ThemeTokens,
};

/// A line of text as a room would show it, with canonical Markdown + `resolve_style_for_view`.
pub(crate) fn build_styled_preview_text(
    sample: &str,
    primary_hex: &str,
    style: &ChatStyle,
    t: ThemeTokens,
) -> StyledText {
    let surfaces = chat_text_surfaces(&t, None);
    let resolved = resolve_style_for_view(Some(style), Some(primary_hex), ChatStyleView::Full, t.is_light, &surfaces);
    let primary = hex_string(resolved.primary);
    let secondary = hex_string(resolved.secondary);

    let (body_plain, md_looks) = if has_format(sample) {
        shown(&parse_md(sample))
    } else {
        (sample.to_string(), Vec::new())
    };

    let pre_g = resolved.frame_open;
    let suf_g = resolved.frame_close;
    let pre_len = pre_g.len();
    let display = if !pre_g.is_empty() || !suf_g.is_empty() {
        format!("{pre_g}{body_plain}{suf_g}")
    } else {
        body_plain.clone()
    };

    let mut base_hl: Vec<(std::ops::Range<usize>, HighlightStyle)> = Vec::new();
    let frame_hs = HighlightStyle {
        color: Some(gpui::rgb_to_hsla(t.c(resolved.frame_color))),
        background_color: resolved.pill.map(|ps| gpui::rgb_to_hsla(t.c(ps.pill_bg))),
        ..Default::default()
    };
    if pre_len > 0 {
        base_hl.push((0..pre_len, frame_hs));
    }

    if resolved.expressive {
        for seg in parse_rp_spans(&body_plain) {
            match seg.kind {
                RpKind::Action => {
                    base_hl.push((
                        (seg.start + pre_len)..(seg.end + pre_len),
                        HighlightStyle {
                            font_style: Some(FontStyle::Italic),
                            color: Some(gpui::rgb_to_hsla(t.c(t.t2))),
                            ..Default::default()
                        },
                    ));
                }
                RpKind::Ooc => {
                    base_hl.push((
                        (seg.start + pre_len)..(seg.end + pre_len),
                        HighlightStyle {
                            color: Some(gpui::rgb_to_hsla(t.c(t.t3))),
                            ..Default::default()
                        },
                    ));
                }
                RpKind::Normal => {
                    for sp in colorize_spans(
                        &body_plain[seg.start..seg.end],
                        seg.start,
                        resolved.mode,
                        &primary,
                        &secondary,
                        t.is_light,
                        &surfaces,
                    ) {
                        let mut hs = HighlightStyle::default();
                        if let Some(ps) = resolved.pill {
                            hs.color = Some(gpui::rgb_to_hsla(t.c(ps.pill_text)));
                            hs.background_color = Some(gpui::rgb_to_hsla(t.c(ps.pill_bg)));
                        } else if let Some(col) = sp.color {
                            hs.color = Some(gpui::rgb_to_hsla(t.c(col)));
                        }
                        if resolved.bold {
                            hs.font_weight = Some(FontWeight::BOLD);
                        }
                        if resolved.italic {
                            hs.font_style = Some(FontStyle::Italic);
                        }
                        if resolved.underline {
                            hs.underline = Some(UnderlineStyle {
                                thickness: px(1.5),
                                color: Some(gpui::rgb_to_hsla(t.c(resolved.accent))),
                                wavy: false,
                            });
                        }
                        if resolved.strike {
                            hs.strikethrough = Some(StrikethroughStyle {
                                thickness: px(1.2),
                                color: None,
                            });
                        }
                        if hs != HighlightStyle::default() {
                            base_hl.push(((sp.start + pre_len)..(sp.end + pre_len), hs));
                        }
                    }
                }
            }
        }
    }

    if !suf_g.is_empty() {
        let suf_start = pre_len + body_plain.len();
        base_hl.push((suf_start..display.len(), frame_hs));
    }

    let md_hl: Vec<(std::ops::Range<usize>, HighlightStyle)> = md_looks
        .into_iter()
        .map(|(r, look)| {
            let hs = match look {
                Look::Mark(Mark::Bold) | Look::Heading(_) => HighlightStyle {
                    font_weight: Some(FontWeight::BOLD),
                    ..Default::default()
                },
                Look::Mark(Mark::Italic) => HighlightStyle {
                    font_style: Some(FontStyle::Italic),
                    ..Default::default()
                },
                Look::Mark(Mark::Underline) => HighlightStyle {
                    underline: Some(UnderlineStyle {
                        thickness: px(1.),
                        color: None,
                        wavy: false,
                    }),
                    ..Default::default()
                },
                Look::Mark(Mark::Strike) => HighlightStyle {
                    strikethrough: Some(StrikethroughStyle {
                        thickness: px(1.),
                        color: None,
                    }),
                    ..Default::default()
                },
                Look::Mark(Mark::Spoiler) => HighlightStyle {
                    background_color: Some(gpui::rgb_to_hsla(t.c(t.s3))),
                    ..Default::default()
                },
                Look::Code | Look::CodeBlock => HighlightStyle {
                    background_color: Some(gpui::rgb_to_hsla(t.c(t.s3))),
                    ..Default::default()
                },
                Look::Quote | Look::Subtext => HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(t.t2))),
                    ..Default::default()
                },
            };
            ((r.start + pre_len)..(r.end + pre_len), hs)
        })
        .collect();

    let hl = if md_hl.is_empty() {
        base_hl
    } else if base_hl.is_empty() {
        md_hl
    } else {
        let mut points: Vec<usize> = Vec::with_capacity((base_hl.len() + md_hl.len()) * 2);
        for (r, _) in base_hl.iter().chain(md_hl.iter()) {
            points.push(r.start.min(display.len()));
            points.push(r.end.min(display.len()));
        }
        points.sort_unstable();
        points.dedup();
        let mut merged = Vec::with_capacity(points.len());
        for pair in points.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            if a >= b {
                continue;
            }
            let mut acc = base_hl.iter().find(|(r, _)| r.start <= a && b <= r.end).map(|(_, s)| *s);
            for (_, over) in md_hl.iter().filter(|(r, _)| r.start <= a && b <= r.end) {
                let s = acc.get_or_insert_with(HighlightStyle::default);
                if over.color.is_some() { s.color = over.color; }
                if over.background_color.is_some() { s.background_color = over.background_color; }
                if over.font_weight.is_some() { s.font_weight = over.font_weight; }
                if over.font_style.is_some() { s.font_style = over.font_style; }
                if over.underline.is_some() { s.underline = over.underline; }
                if over.strikethrough.is_some() { s.strikethrough = over.strikethrough; }
            }
            if let Some(s) = acc {
                merged.push((a..b, s));
            }
        }
        merged
    };

    if hl.is_empty() {
        StyledText::new(SharedString::from(display))
    } else {
        StyledText::new(SharedString::from(display)).with_highlights(hl)
    }
}
