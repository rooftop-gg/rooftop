//! Highlighting inside message text: mentions, spoilers, channels, links, styles, the selection.
use super::*;

pub(super) fn snap_char_boundary(text: &str, idx: usize) -> usize {
    let mut i = idx.min(text.len());
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

pub(super) fn is_mention_word_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-')
}

/// Match `name` (accent-folded, case-insensitive, spaces included) at the start of `after_at`,
/// returning the exact UTF-8 byte length consumed in `after_at` when followed by a word boundary.
pub(super) fn match_known_mention_end(after_at: &str, name: &str) -> Option<usize> {
    let needle_folded = crate::ui::fold_mention_str(name.trim());
    if needle_folded.is_empty() {
        return None;
    }
    let needle_bytes = needle_folded.as_bytes();
    let mut matched = 0usize;
    let mut end_byte = 0usize;
    let mut iter = after_at.char_indices().peekable();
    while matched < needle_bytes.len() {
        let (idx, ch) = iter.next()?;
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            end_byte = idx + ch.len_utf8();
            continue;
        }
        let mut buf = [0u8; 4];
        let piece = crate::ui::fold_mention_str(ch.encode_utf8(&mut buf));
        let pb = piece.as_bytes();
        if !needle_bytes[matched..].starts_with(pb) {
            return None;
        }
        matched += pb.len();
        end_byte = idx + ch.len_utf8();
    }
    while let Some(&(idx, ch)) = iter.peek() {
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            end_byte = idx + ch.len_utf8();
            iter.next();
        } else {
            break;
        }
    }
    let next_ok = iter
        .peek()
        .map(|&(_, c)| !is_mention_word_char(c))
        .unwrap_or(true);
    if next_ok {
        Some(end_byte)
    } else {
        None
    }
}

/// `@Name` / `@here` / `@everyone` inline pill highlight:
/// warm luminous gold pill for self-mentions & broad tags, crisp indigo/violet pill for others.
pub(super) fn mention_highlight_style(is_me: bool, t: ThemeTokens) -> HighlightStyle {
    if is_me {
        HighlightStyle {
            color: Some(gpui::rgb_to_hsla(if t.is_light { rgb(0x92400E) } else { rgb(0xFDE68A) })),
            background_color: Some(gpui::rgb_to_hsla(if t.is_light { rgba(0xD977062E) } else { rgba(0xF59E0B3D) })),
            font_weight: Some(FontWeight::BOLD),
            ..Default::default()
        }
    } else {
        HighlightStyle {
            color: Some(gpui::rgb_to_hsla(if t.is_light { rgb(0x4A38D8) } else { rgb(0xC7BFFF) })),
            background_color: Some(gpui::rgb_to_hsla(if t.is_light { rgba(0x5B4AE822) } else { rgba(0x6554FA38) })),
            font_weight: Some(FontWeight::SEMIBOLD),
            ..Default::default()
        }
    }
}

#[cfg(test)]
pub(super) fn parse_rich_highlights(
    text: &str,
    my_name: &str,
    known_names: &[String],
    t: ThemeTokens,
) -> (Vec<(Range<usize>, HighlightStyle)>, Vec<(Range<usize>, String)>) {
    let aliases = if my_name.trim().is_empty() {
        Vec::new()
    } else {
        vec![my_name.to_string()]
    };
    parse_rich_highlights_ex(text, &aliases, known_names, t)
}

pub(super) fn parse_rich_highlights_ex(
    text: &str,
    my_aliases: &[String],
    known_names: &[String],
    t: ThemeTokens,
) -> (Vec<(Range<usize>, HighlightStyle)>, Vec<(Range<usize>, String)>) {
    let mut highlights: Vec<(Range<usize>, HighlightStyle)> = Vec::new();
    let mut links: Vec<(Range<usize>, String)> = Vec::new();
    let mut i = 0usize;
    let bytes = text.as_bytes();
    let matches_me = |word: &str| {
        my_aliases
            .iter()
            .any(|a| !a.trim().is_empty() && crate::ui::mentions_word_eq(word, a))
    };
    while i < bytes.len() {
        let rest = &text[i..];
        let prev = text[..i].chars().next_back();

        let boundary = prev
            .map(|c| c.is_whitespace() || matches!(c, '(' | '[' | '<' | '"' | '\''))
            .unwrap_or(true);
        let lower_prefix = |s: &str, pat: &str| -> bool {
            s.len() >= pat.len() && s.is_char_boundary(pat.len()) && s[..pat.len()].eq_ignore_ascii_case(pat)
        };
        let is_scheme = lower_prefix(rest, "https://") || lower_prefix(rest, "http://");
        let is_www = !is_scheme && lower_prefix(rest, "www.");

        if (is_scheme || is_www) && boundary {
            let url = super::cards::link_text_at(rest, text[..i].ends_with("]("));
            let target_url = if is_www {
                // Require at least `www.<host>.<tld>` (matching shared/links.ts `normalizeHref`).
                lower_prefix(url, "www.")
                    .then(|| url.get(4..))
                    .flatten()
                    .and_then(|after_www| {
                        let host = after_www.split(['/', '?', '#']).next().unwrap_or("");
                        (host.contains('.') && !host.starts_with('.') && !host.ends_with('.'))
                            .then(|| format!("https://{url}"))
                    })
            } else if lower_prefix(url, "https://") {
                url.get(8..)
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("https://{s}"))
            } else if lower_prefix(url, "http://") {
                url.get(7..)
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("http://{s}"))
            } else {
                None
            };
            let link_end = i + url.len();
            if let Some(target_url) = target_url
                && link_end > i
            {
                highlights.push((
                    i..link_end,
                    HighlightStyle {
                        color: Some(gpui::rgb_to_hsla(t.c(t.accent_soft))),
                        underline: Some(UnderlineStyle {
                            thickness: px(1.),
                            color: Some(gpui::rgb_to_hsla(t.ca(t.accent_soft, 0x88))),
                            wavy: false,
                        }),
                        ..Default::default()
                    },
                ));
                links.push((i..link_end, target_url));
            }
            i = link_end;
            continue;
        }

        if rest.starts_with('@') && prev.map(|c| !is_mention_word_char(c)).unwrap_or(true) {
            let after_at = &text[i + 1..];
            // Known names are sorted longest first (matching `shared/mentions.ts::tagsIn`), so
            // multi-word nicknames like `@Jean Pierre` or `@hereford` win before shorter prefixes or `@here`.
            let known_len = known_names
                .iter()
                .filter_map(|name| match_known_mention_end(after_at, name))
                .max()
                .or_else(|| {
                    my_aliases
                        .iter()
                        .filter(|a| !a.trim().is_empty())
                        .filter_map(|a| match_known_mention_end(after_at, a))
                        .max()
                });

            if let Some(matched_len) = known_len {
                let end = i + 1 + matched_len;
                let matched = &text[i + 1..end];
                let is_broad = crate::ui::broad_mention_kind(matched).is_some();
                let is_me = is_broad || matches_me(matched);
                highlights.push((i..end, mention_highlight_style(is_me, t)));
                if !is_broad {
                    links.push((i..end, format!("{MENTION_LINK}{matched}")));
                }
                i = end;
                continue;
            }

            let tok_len = after_at
                .find(char::is_whitespace)
                .unwrap_or(after_at.len());
            let clean = after_at[..tok_len]
                .trim_end_matches([',', '.', '!', '?', ':', ';', ')', ']', '"', '\'']);
            if !clean.is_empty() {
                let end = i + 1 + clean.len();
                let is_broad = crate::ui::broad_mention_kind(clean).is_some();
                let is_me = is_broad || matches_me(clean);
                highlights.push((i..end, mention_highlight_style(is_me, t)));
                if !is_broad {
                    links.push((i..end, format!("{MENTION_LINK}{clean}")));
                }
                i = end;
                continue;
            }
        }

        let ch = rest.chars().next().unwrap();
        i += ch.len_utf8();
    }
    (highlights, links)
}

/// Mentions and links over the chat's signs: every stretch takes all the looks that cover it, outermost first.
pub(super) fn layer_highlights(
    base: Vec<(Range<usize>, HighlightStyle)>,
    extra: Vec<(Range<usize>, HighlightStyle)>,
) -> Vec<(Range<usize>, HighlightStyle)> {
    if extra.is_empty() {
        return base;
    }
    let mut all = extra;
    all.extend(base);
    let mut points: Vec<usize> = all.iter().flat_map(|(r, _)| [r.start, r.end]).collect();
    points.sort_unstable();
    points.dedup();
    let mut out: Vec<(Range<usize>, HighlightStyle)> = Vec::new();
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let mut style: Option<HighlightStyle> = None;
        for (r, st) in &all {
            if r.start <= a && b <= r.end {
                style = Some(style.unwrap_or_default().highlight(*st));
            }
        }
        if let Some(style) = style {
            out.push((a..b, style));
        }
    }
    out
}

pub(super) fn merge_selection_highlight(
    text: &str,
    base: Vec<(Range<usize>, HighlightStyle)>,
    sel_range: Option<Range<usize>>,
    sel_bg: Hsla,
) -> Vec<(Range<usize>, HighlightStyle)> {
    let Some(raw_sel) = sel_range else {
        return base;
    };
    let sel_lo = snap_char_boundary(text, raw_sel.start.min(raw_sel.end));
    let sel_hi = snap_char_boundary(text, raw_sel.start.max(raw_sel.end));
    if sel_lo >= sel_hi {
        return base;
    }

    let mut points: Vec<usize> = Vec::with_capacity(base.len() * 2 + 2);
    points.push(sel_lo);
    points.push(sel_hi);
    for (r, _) in &base {
        points.push(r.start);
        points.push(r.end);
    }
    points.sort_unstable();
    points.dedup();

    let mut merged: Vec<(Range<usize>, HighlightStyle)> = Vec::with_capacity(points.len());
    for pair in points.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if a >= b {
            continue;
        }
        let base_style = base
            .iter()
            .find(|(r, _)| r.start <= a && b <= r.end)
            .map(|(_, st)| *st);
        let in_sel = a >= sel_lo && b <= sel_hi;
        if in_sel || base_style.is_some() {
            let mut st = base_style.unwrap_or_default();
            if in_sel {
                st.background_color = Some(sel_bg);
            }
            merged.push((a..b, st));
        }
    }
    merged
}

pub(in crate::ui) fn word_range_at(
    text: &str,
    idx: usize,
    links: &[(Range<usize>, String)],
) -> (usize, usize) {
    if text.is_empty() {
        return (0, 0);
    }
    let idx = snap_char_boundary(text, idx);
    if let Some((r, _)) = links
        .iter()
        .find(|(r, _)| r.contains(&idx) || (idx == r.end && !r.is_empty()))
    {
        return (r.start, r.end);
    }
    let classify = |c: char| -> u8 {
        if c.is_whitespace() {
            0
        } else if c.is_alphanumeric() || matches!(c, '_' | '-' | '@') {
            1
        } else {
            2
        }
    };
    let anchor_ch = text[idx..]
        .chars()
        .next()
        .or_else(|| text[..idx].chars().next_back());
    let Some(ch) = anchor_ch else {
        return (0, 0);
    };
    let cls = classify(ch);
    let mut start = idx;
    for (i, c) in text[..idx].char_indices().rev() {
        if classify(c) == cls {
            start = i;
        } else {
            break;
        }
    }
    let mut end = idx;
    for (rel, c) in text[idx..].char_indices() {
        if classify(c) == cls {
            end = idx + rel + c.len_utf8();
        } else {
            break;
        }
    }
    (start, end)
}

pub(super) fn line_range_at(text: &str, idx: usize) -> (usize, usize) {
    let idx = snap_char_boundary(text, idx);
    let start = text[..idx].rfind('\n').map(|p| p + 1).unwrap_or(0);
    let end = text[idx..].find('\n').map(|p| idx + p).unwrap_or(text.len());
    (start, end)
}

/// Build expressive mIRC / MSN + RP highlights (`*action*`, `(( ooc ))`, `alt_char`, `alt_word`,
/// `gradient`, `pill`, bold/italic/colored underline/strike) layered cleanly under links, mentions & selection.
pub(super) fn build_expressive_highlights(
    text: &str,
    persona: Option<&crate::profiles::MessagePersona>,
    surfaces: &[u32],
    style_view: crate::profiles::ChatStyleView,
    t: ThemeTokens,
) -> Vec<(Range<usize>, HighlightStyle)> {
    use crate::profiles::{RpKind, colorize_spans, hex_string, parse_rp_spans, resolve_style_for_view};

    let Some(p) = persona else {
        return Vec::new();
    };
    let resolved = resolve_style_for_view(p.style.as_ref(), p.color.as_deref(), style_view, t.is_light, surfaces);
    if !resolved.expressive {
        return Vec::new();
    }

    let primary = hex_string(resolved.primary);
    let secondary = hex_string(resolved.secondary);

    let mut out = Vec::new();
    for seg in parse_rp_spans(text) {
        if seg.start >= seg.end {
            continue;
        }
        match seg.kind {
            RpKind::Action => {
                out.push((
                    seg.start..seg.end,
                    HighlightStyle {
                        font_style: Some(FontStyle::Italic),
                        color: Some(gpui::rgb_to_hsla(t.c(t.t2))),
                        ..Default::default()
                    },
                ));
            }
            RpKind::Ooc => {
                out.push((
                    seg.start..seg.end,
                    HighlightStyle {
                        color: Some(gpui::rgb_to_hsla(t.c(t.t3))),
                        ..Default::default()
                    },
                ));
            }
            RpKind::Normal => {
                let slice = &text[seg.start..seg.end];
                let spans = colorize_spans(
                    slice,
                    seg.start,
                    resolved.mode,
                    &primary,
                    &secondary,
                    t.is_light,
                    surfaces,
                );
                for sp in spans {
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
                        out.push((sp.start..sp.end, hs));
                    }
                }
            }
        }
    }
    out
}

/// Layer high-priority highlights (links, @mentions, inline format) cleanly over base expressive highlights without overlapping ranges.
pub(super) fn layer_expressive_highlights(
    text: &str,
    base: Vec<(Range<usize>, HighlightStyle)>,
    top: Vec<(Range<usize>, HighlightStyle)>,
) -> Vec<(Range<usize>, HighlightStyle)> {
    if base.is_empty() {
        return top;
    }
    if top.is_empty() {
        return base;
    }
    let mut points: Vec<usize> = Vec::with_capacity((base.len() + top.len()) * 2);
    for (r, _) in base.iter().chain(top.iter()) {
        points.push(snap_char_boundary(text, r.start));
        points.push(snap_char_boundary(text, r.end));
    }
    points.sort_unstable();
    points.dedup();
    let mut merged = Vec::with_capacity(points.len());
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if a >= b {
            continue;
        }
        let b_st = base.iter().find(|(r, _)| r.start <= a && b <= r.end).map(|(_, s)| *s);
        let t_st = top.iter().find(|(r, _)| r.start <= a && b <= r.end).map(|(_, s)| *s);
        match (b_st, t_st) {
            (None, None) => {}
            (Some(s), None) => merged.push((a..b, s)),
            (None, Some(s)) => merged.push((a..b, s)),
            (Some(mut s), Some(over)) => {
                if over.color.is_some() { s.color = over.color; }
                if over.background_color.is_some() { s.background_color = over.background_color; }
                if over.font_weight.is_some() { s.font_weight = over.font_weight; }
                if over.font_style.is_some() { s.font_style = over.font_style; }
                if over.underline.is_some() { s.underline = over.underline; }
                if over.strikethrough.is_some() { s.strikethrough = over.strikethrough; }
                merged.push((a..b, s));
            }
        }
    }
    merged
}

pub(super) fn build_format_highlights(
    msg_id: u64,
    looks: &[(Range<usize>, crate::format::Look)],
    spoilers_shown: bool,
    links: &mut Vec<(Range<usize>, String)>,
    t: ThemeTokens,
) -> Vec<(Range<usize>, HighlightStyle)> {
    use crate::format::{Look, Mark};
    let mut format_highlights: Vec<(Range<usize>, HighlightStyle)> = Vec::with_capacity(looks.len());
    for (range, look) in looks {
        let style = match look {
            Look::Mark(Mark::Bold) => HighlightStyle {
                font_weight: Some(FontWeight::BOLD),
                ..Default::default()
            },
            Look::Mark(Mark::Italic) => HighlightStyle {
                font_style: Some(gpui::FontStyle::Italic),
                ..Default::default()
            },
            Look::Mark(Mark::Underline) => HighlightStyle {
                underline: Some(gpui::UnderlineStyle {
                    thickness: px(1.),
                    color: None,
                    wavy: false,
                }),
                ..Default::default()
            },
            Look::Mark(Mark::Strike) => HighlightStyle {
                strikethrough: Some(gpui::StrikethroughStyle {
                    thickness: px(1.),
                    color: None,
                }),
                ..Default::default()
            },
            Look::Mark(Mark::Spoiler) if !spoilers_shown => {
                links.push((range.clone(), format!("{SPOILER_LINK}{msg_id}")));
                HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(t.t3))),
                    background_color: Some(gpui::rgb_to_hsla(t.c(t.t3))),
                    ..Default::default()
                }
            }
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
            Look::Heading(_) => HighlightStyle {
                font_weight: Some(FontWeight::BOLD),
                ..Default::default()
            },
        };
        format_highlights.push((range.clone(), style));
    }
    format_highlights
}

pub(super) fn append_channel_highlights(
    text: &str,
    looks: &[(Range<usize>, crate::format::Look)],
    spoilers_shown: bool,
    app: &RooftopApp,
    t: ThemeTokens,
    rich_highlights: &mut Vec<(Range<usize>, HighlightStyle)>,
    links: &mut Vec<(Range<usize>, String)>,
) {
    if matches!(app.active_view, ActiveView::Dm { .. }) || !text.contains('#') {
        return;
    }
    for (range, ch_id) in crate::ui::find_channel_mention_spans(text, &app.channels) {
        let in_existing = links.iter().any(|(r, _)| range.start < r.end && range.end > r.start)
            || looks.iter().any(|(r, l)| {
                (matches!(l, crate::format::Look::Code | crate::format::Look::CodeBlock)
                    || (!spoilers_shown && matches!(l, crate::format::Look::Mark(crate::format::Mark::Spoiler))))
                    && range.start < r.end
                    && range.end > r.start
            });
        if in_existing {
            continue;
        }
        rich_highlights.push((
            range.clone(),
            HighlightStyle {
                color: Some(gpui::rgb_to_hsla(t.c(t.accent))),
                background_color: Some(gpui::rgb_to_hsla(t.ca(t.accent, 0x26))),
                font_weight: Some(FontWeight::SEMIBOLD),
                ..Default::default()
            },
        ));
        links.push((range, format!("{CHANNEL_LINK}{ch_id}")));
    }
}
