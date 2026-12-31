//! Message text with its formatting: Markdown, code blocks.
use super::*;
use crate::ui::pieces::badge::caps_title;

/// The writer's message style (Aa) as one piece of a Markdown message wears it: the colours, weight
/// and slant of its words, and the frame's glyphs, opening before the message's first piece and
/// closing after its last, as around a message of one paragraph.
#[derive(Clone, Copy)]
pub(super) struct PieceLook<'a> {
    pub persona: Option<&'a crate::profiles::MessagePersona>,
    pub surfaces: &'a [u32],
    pub style_view: crate::profiles::ChatStyleView,
    pub open: &'a str,
    pub close: &'a str,
    pub frame_hs: HighlightStyle,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_inline_md_element(
    msg_id: u64,
    sub_id: &str,
    place: Option<(&SharedString, &Arc<crate::format::Piece>)>,
    nodes: &[crate::format::Inline],
    my_aliases: &[String],
    known_names: &[String],
    spoilers_shown: bool,
    look: PieceLook<'_>,
    selection_scope: crate::ui::MsgSelectionScope,
    t: ThemeTokens,
    app: &RooftopApp,
    cx: &Context<RooftopApp>,
) -> AnyElement {
    let (plain, looks) = crate::format::shown_inline(nodes);
    let shared_text = SharedString::from(plain.clone());
    let (whole, piece) = place
        .map(|(whole, piece)| (whole.clone(), piece.clone()))
        .unwrap_or_else(|| (shared_text.clone(), Arc::new(vec![(0, 0)])));
    let (mut rich_highlights, mut links) = parse_rich_highlights_ex(&plain, my_aliases, known_names, t);
    append_channel_highlights(&plain, &looks, spoilers_shown, app, t, &mut rich_highlights, &mut links);
    let format_highlights = build_format_highlights(msg_id, &looks, spoilers_shown, &mut links, t);
    let top_highlights = layer_highlights(rich_highlights, format_highlights);
    let expr_highlights = build_expressive_highlights(&plain, look.persona, look.surfaces, look.style_view, t);
    let base_highlights = layer_expressive_highlights(&plain, expr_highlights, top_highlights);
    let sel_range = piece_selection(app, selection_scope, msg_id, whole.len(), &piece, plain.len());
    let (inserted_breaks, body, body_highlights, body_sel) =
        if let Some((wrapped, map, breaks)) = soft_wrap_long_tokens(&plain) {
            let remap = |i: usize| map[snap_char_boundary(&plain, i.min(plain.len()))];
            let remapped_base = base_highlights
                .into_iter()
                .map(|(r, hs)| (remap(r.start)..remap(r.end), hs))
                .collect();
            let remapped_sel = sel_range.map(|r| remap(r.start)..remap(r.end));
            (Some(Arc::new(breaks)), wrapped, remapped_base, remapped_sel)
        } else {
            (None, plain.clone(), base_highlights, sel_range)
        };
    // The frame's glyphs hug the words, inside a piece's blank edges (a paragraph against a code block keeps
    // its line break), so neither stands alone on an empty line. They are never selected nor copied:
    // `prefix_bytes` says how far the opening one reaches.
    let pre_len = look.open.len();
    let post_len = look.close.len();
    let lead = body.len() - body.trim_start().len();
    let tail = body.trim_end().len().max(lead);
    let display = format!(
        "{}{}{}{}{}",
        &body[..lead],
        look.open,
        &body[lead..tail],
        look.close,
        &body[tail..]
    );
    let start_at = |p: usize| p + if p >= lead { pre_len } else { 0 } + if p >= tail { post_len } else { 0 };
    let end_at = |p: usize| p + if p > lead { pre_len } else { 0 } + if p > tail { post_len } else { 0 };
    let shift = |r: Range<usize>| start_at(r.start)..end_at(r.end).max(start_at(r.start));
    let mut framed: Vec<(Range<usize>, HighlightStyle)> = Vec::with_capacity(body_highlights.len() + 2);
    if pre_len > 0 {
        framed.push((lead..lead + pre_len, look.frame_hs));
    }
    // A stretch across a glyph's place is cut there, so no stretch covers a glyph.
    for (r, hs) in body_highlights {
        for (a, b) in [(r.start, r.end.min(lead)), (r.start.max(lead), r.end.min(tail)), (r.start.max(tail), r.end)] {
            if a < b {
                framed.push((shift(a..b), hs));
            }
        }
    }
    if post_len > 0 {
        let close_at = tail + pre_len;
        framed.push((close_at..close_at + post_len, look.frame_hs));
    }
    framed.sort_by_key(|(r, _)| r.start);
    let highlights = merge_selection_highlight(
        &display,
        framed,
        body_sel.map(shift),
        gpui::rgb_to_hsla(t.ca(t.accent, 0x55)),
    );
    let disp = SharedString::from(display);
    let styled = if highlights.is_empty() {
        StyledText::new(disp)
    } else {
        StyledText::new(disp).with_highlights(highlights)
    };
    SelectableMessageText {
        id: ElementId::Name(SharedString::from(format!("msg-md-{msg_id}-{sub_id}"))),
        scope: selection_scope,
        msg_id,
        text: shared_text,
        inserted_breaks,
        prefix_bytes: pre_len,
        styled,
        links: Arc::new(links),
        hug_content: false,
        whole,
        piece,
        app_entity: cx.entity(),
    }
    .into_any_element()
}

/// The part of a piece of a message (`piece` in its whole text of `whole_len` bytes) under the selection, in
/// the piece's own words of `len` bytes.
pub(super) fn piece_selection(
    app: &RooftopApp,
    selection_scope: crate::ui::MsgSelectionScope,
    msg_id: u64,
    whole_len: usize,
    piece: &[(usize, usize)],
    len: usize,
) -> Option<Range<usize>> {
    let r = app.selection_range_for_message(selection_scope, msg_id, whole_len)?;
    let lo = crate::format::shown_to_piece(piece, len, r.start);
    let hi = crate::format::shown_to_piece(piece, len, r.end);
    (lo < hi).then_some(lo..hi)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_code_block_card(
    msg_id: u64,
    block_idx: usize,
    place: Option<(usize, &[(usize, usize)])>,
    code: &str,
    lang: Option<&str>,
    font_scale: f32,
    selection_scope: crate::ui::MsgSelectionScope,
    t: ThemeTokens,
    app: &RooftopApp,
    cx: &Context<RooftopApp>,
) -> AnyElement {
    use crate::format::CodeTokenKind;
    let w = Words::new(app.store.lang);
    let copy_key = format!("{msg_id}:{block_idx}");
    let is_copied = app
        .copied_code_key
        .as_ref()
        .is_some_and(|(k, at)| k == &copy_key && at.elapsed() < std::time::Duration::from_millis(1600));

    let lang_label = lang
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase())
        .unwrap_or_else(|| "CODE".to_string());

    let (kw_col, str_col, com_col, num_col, ty_col) = if t.is_light {
        (0x7C3AED, 0x15803D, t.t3, 0xC2410C, 0x1D4ED8)
    } else {
        (0xC792EA, 0xA5E075, t.t3, 0xF78C6C, 0x82AAFF)
    };

    let tokens = crate::format::highlight_code(code, lang);
    let highlights: Vec<(Range<usize>, HighlightStyle)> = tokens
        .into_iter()
        .map(|(range, kind)| {
            let style = match kind {
                CodeTokenKind::Keyword => HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(kw_col))),
                    font_weight: Some(FontWeight::SEMIBOLD),
                    ..Default::default()
                },
                CodeTokenKind::String => HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(str_col))),
                    ..Default::default()
                },
                CodeTokenKind::Comment => HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(com_col))),
                    font_style: Some(gpui::FontStyle::Italic),
                    ..Default::default()
                },
                CodeTokenKind::Number => HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(num_col))),
                    ..Default::default()
                },
                CodeTokenKind::Type => HighlightStyle {
                    color: Some(gpui::rgb_to_hsla(t.c(ty_col))),
                    ..Default::default()
                },
            };
            (range, style)
        })
        .collect();

    // Copied with the rest of a selection that covers it, so painted as selected too.
    let sel = place.and_then(|(whole_len, piece)| {
        piece_selection(app, selection_scope, msg_id, whole_len, piece, code.len())
    });
    #[cfg(test)]
    if let Some(ref r) = sel {
        CODE_SELECTED.with(|c| c.borrow_mut().push((msg_id, r.clone())));
    }
    let highlights = merge_selection_highlight(code, highlights, sel, gpui::rgb_to_hsla(t.ca(t.accent, 0x55)));
    let code_shared = SharedString::from(code.to_string());
    let styled_code = if highlights.is_empty() {
        StyledText::new(code_shared)
    } else {
        StyledText::new(code_shared).with_highlights(highlights)
    };

    let code_to_copy = code.to_string();
    let copy_key_click = copy_key.clone();

    div()
        .id(SharedString::from(format!("md-code-{msg_id}-{block_idx}")))
        .w_full()
        .my(px(2.))
        .rounded(px(8.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .overflow_hidden()
        .flex()
        .flex_col()
        .child(
            div()
                .px(px(10.))
                .py(px(5.))
                .bg(t.c(t.s3))
                .border_b_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    caps_title(lang_label, t),
                )
                .child(
                    div()
                        .id(SharedString::from(format!("md-code-copy-{msg_id}-{block_idx}")))
                        .px(px(7.))
                        .py(px(2.5))
                        .rounded(px(5.))
                        .bg(t.c(t.s2))
                        .border_1()
                        .border_color(if is_copied {
                            t.ca(t.green, 0x88)
                        } else {
                            t.hairline()
                        })
                        .hover(|s| s.bg(t.c(t.s4)))
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(code_to_copy.clone()));
                            this.flash_copied(copy_key_click.clone(), cx);
                        }))
                        .child(icon(
                            if is_copied { "check" } else { "copy" },
                            11.,
                            if is_copied { t.c(t.green) } else { t.c(t.t2) },
                        ))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if is_copied { t.c(t.green) } else { t.c(t.t2) })
                                .child(if is_copied {
                                    w.t("Copié", "Copied")
                                } else {
                                    w.t("Copier", "Copy")
                                }),
                        ),
                ),
        )
        .child(
            div()
                .w_full()
                .px(px(11.))
                .py(px(9.))
                .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                .text_size(px(12.5 * font_scale))
                .line_height(px(18.5 * font_scale))
                .text_color(t.c(t.t1))
                .child(styled_code),
        )
        .into_any_element()
}

/// Renders selectable multi-line text with inline `@mentions`, clickable `http(s)://` URLs,
/// Markdown blocks (headings, subtext, lists, blockquotes, syntax-highlighted code cards),
/// expressive mIRC/MSN + RP styles, and drag/double/triple-click selection.
#[allow(clippy::too_many_arguments)]
pub(super) fn render_rich_text(
    msg_id: u64,
    text: &str,
    my_aliases: &[String],
    known_names: &[String],
    font_scale: f32,
    persona: Option<&crate::profiles::MessagePersona>,
    surfaces: &[u32],
    style_view: crate::profiles::ChatStyleView,
    show_frames: bool,
    inline_edited: Option<&str>,
    hug_content: bool,
    selection_scope: crate::ui::MsgSelectionScope,
    allow_custom_emojis: bool,
    t: ThemeTokens,
    app: &RooftopApp,
    cx: &Context<RooftopApp>,
) -> AnyElement {
    let body_sz = px(14.5 * font_scale);
    let body_lh = px(21.0 * font_scale);
    let spoilers_shown = app.shown_spoilers.contains(&msg_id);
    let blocks = if crate::format::has_format(text) {
        Some(crate::format::format(text))
    } else {
        None
    };

    let active_code = crate::i18n::active_code(app.store.lang);
    let msg_lang_code = if active_code != "zh-CN" && active_code != "zh-TW" && crate::theme::text_has_japanese_kana(text) {
        "ja"
    } else {
        active_code
    };
    let resolved_style = crate::profiles::resolve_style_for_view(
        persona.and_then(|p| p.style.as_ref()),
        persona.and_then(|p| p.color.as_deref()),
        style_view,
        t.is_light,
        surfaces,
    );
    let chat_font = (resolved_style.expressive && resolved_style.font != crate::profiles::ChatFont::Modern)
        .then(|| resolved_style.font.gpui_font_for_code(FontWeight::NORMAL, msg_lang_code))
        .flatten()
        .or_else(|| {
            (msg_lang_code == "ja" && active_code != "ja")
                .then(|| crate::theme::rooftop_ui_font_for_code(FontWeight::NORMAL, "ja"))
        });

    let frame_glyphs = (show_frames
        && resolved_style.expressive
        && (!resolved_style.frame_open.is_empty() || !resolved_style.frame_close.is_empty()))
    .then(|| (resolved_style.frame_open.as_str(), resolved_style.frame_close.as_str()));
    let frame_hs = HighlightStyle {
        color: Some(gpui::rgb_to_hsla(t.c(resolved_style.frame_color))),
        background_color: resolved_style.pill.map(|ps| gpui::rgb_to_hsla(t.c(ps.pill_bg))),
        ..Default::default()
    };
    let edited_hs = HighlightStyle {
        color: Some(gpui::rgb_to_hsla(t.ca(t.t3, 0xB0))),
        font_weight: Some(FontWeight::NORMAL),
        font_style: Some(FontStyle::Normal),
        ..Default::default()
    };

    if let Some(ref parsed_blocks) = blocks {
        if crate::format::has_rich_blocks(parsed_blocks) {
            // The message style reaches every piece; its frame opens before the first piece of words and
            // closes after the last.
            let (first_words, last_words) = crate::format::word_block_ends(parsed_blocks);
            let (open, close) = frame_glyphs.unwrap_or(("", ""));
            let look_for = |first: bool, last: bool| PieceLook {
                persona,
                surfaces,
                style_view,
                open: if first { open } else { "" },
                close: if last { close } else { "" },
                frame_hs,
            };
            let (whole, _, pieces) = crate::format::shown_pieces(parsed_blocks);
            let whole = SharedString::from(whole);
            let pieces: Vec<Vec<Arc<crate::format::Piece>>> =
                pieces.into_iter().map(|b| b.into_iter().map(Arc::new).collect()).collect();
            let place = |bi: usize, ii: usize| pieces.get(bi).and_then(|b| b.get(ii)).map(|p| (&whole, p));
            let mut col = div()
                .flex()
                .flex_col()
                .gap(px(4.))
                .when(!hug_content, |d| d.w_full().max_w(px(680.)))
                .min_w_0()
                .text_size(body_sz)
                .line_height(body_lh)
                .text_color(t.c(t.t1))
                .when_some(chat_font, |d, f| d.font(f));

            for (bi, block) in parsed_blocks.iter().enumerate() {
                let (first, last) = (Some(bi) == first_words, Some(bi) == last_words);
                let lk = look_for(first, last);
                match block {
                    crate::format::Block::Para(nodes) => {
                        let (plain, _) = crate::format::shown_inline(nodes);
                        if plain.trim().is_empty() {
                            col = col.child(div().h(px(8.0 * font_scale)));
                        } else {
                            let trailing_blank = plain.ends_with('\n');
                            let el = render_inline_md_element(
                                msg_id,
                                &format!("p{bi}"),
                                place(bi, 0),
                                nodes,
                                my_aliases,
                                known_names,
                                spoilers_shown,
                                lk,
                                selection_scope,
                                t,
                                app,
                                cx,
                            );
                            if trailing_blank {
                                col = col.child(div().pb(px(6.0 * font_scale)).child(el));
                            } else {
                                col = col.child(el);
                            }
                        }
                    }
                    crate::format::Block::Heading { level, children } => {
                        let (sz, lh, fw) = match level {
                            1 => (px(19.5 * font_scale), px(25.0 * font_scale), FontWeight::BOLD),
                            2 => (px(17.0 * font_scale), px(22.5 * font_scale), FontWeight::BOLD),
                            _ => (px(15.2 * font_scale), px(21.0 * font_scale), FontWeight::SEMIBOLD),
                        };
                        col = col.child(
                            div()
                                .pt(px(2.))
                                .text_size(sz)
                                .line_height(lh)
                                .font_weight(fw)
                                .text_color(t.c(t.t1))
                                .child(render_inline_md_element(
                                    msg_id,
                                    &format!("h{bi}"),
                                    place(bi, 0),
                                    children,
                                    my_aliases,
                                    known_names,
                                    spoilers_shown,
                                    lk,
                                    selection_scope,
                                    t,
                                    app,
                                    cx,
                                )),
                        );
                    }
                    crate::format::Block::Subtext(children) => {
                        col = col.child(
                            div()
                                .text_size(px(12.0 * font_scale))
                                .line_height(px(16.5 * font_scale))
                                .text_color(t.c(t.t3))
                                .child(render_inline_md_element(
                                    msg_id,
                                    &format!("sub{bi}"),
                                    place(bi, 0),
                                    children,
                                    my_aliases,
                                    known_names,
                                    spoilers_shown,
                                    lk,
                                    selection_scope,
                                    t,
                                    app,
                                    cx,
                                )),
                        );
                    }
                    crate::format::Block::List { items, .. } => {
                        let mut list = div().flex().flex_col().gap(px(3.)).my(px(2.));
                        for (ii, item) in items.iter().enumerate() {
                            let mark = item
                                .marker
                                .as_deref()
                                .unwrap_or(if item.indent == 0 { "•" } else { "◦" })
                                .to_string();
                            let mark_el = if resolved_style.expressive {
                                div()
                                    .flex_none()
                                    .min_w(px(12.))
                                    .font_weight(if resolved_style.bold { FontWeight::BOLD } else { FontWeight::SEMIBOLD })
                                    .when(resolved_style.italic, |d| d.italic())
                                    .text_color(t.c(resolved_style.accent))
                                    .child(mark)
                            } else {
                                div()
                                    .flex_none()
                                    .min_w(px(12.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t3))
                                    .child(mark)
                            };
                            let is_first_item = first && ii == 0;
                            let is_last_item = last && ii + 1 == items.len();
                            let mut item_row = div()
                                .flex()
                                .items_start()
                                .gap(px(6.))
                                .pl(px(item.indent as f32 * 16.0));
                            if is_first_item && !open.is_empty() {
                                item_row = item_row.child(
                                    div()
                                        .flex_none()
                                        .text_color(t.c(resolved_style.frame_color))
                                        .child(open.trim().to_string()),
                                );
                            }
                            let content_el = render_inline_md_element(
                                msg_id,
                                &format!("li{bi}-{ii}"),
                                place(bi, ii),
                                &item.children,
                                my_aliases,
                                known_names,
                                spoilers_shown,
                                look_for(false, is_last_item),
                                selection_scope,
                                t,
                                app,
                                cx,
                            );
                            if is_last_item && let Some(ed) = inline_edited {
                                item_row = item_row.child(mark_el).child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .flex()
                                        .flex_wrap()
                                        .items_baseline()
                                        .gap_x(px(6.))
                                        .child(div().min_w_0().child(content_el))
                                        .child(
                                            div()
                                                .flex_none()
                                                .text_size(crate::theme::fsz(10.5))
                                                .text_color(t.ca(t.t3, 0xB0))
                                                .child(ed.trim().to_string()),
                                        ),
                                );
                            } else {
                                item_row = item_row
                                    .child(mark_el)
                                    .child(div().flex_1().min_w_0().child(content_el));
                            }
                            list = list.child(item_row);
                        }
                        col = col.child(list);
                    }
                    crate::format::Block::Quote(nodes) => {
                        col = col.child(
                            div()
                                .flex()
                                .gap(px(10.))
                                .py(px(2.))
                                .my(px(1.))
                                .child(
                                    div()
                                        .flex_none()
                                        .w(px(3.))
                                        .rounded_full()
                                        .bg(t.c(t.t3)),
                                )
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .text_color(t.c(t.t2))
                                        .child(render_inline_md_element(
                                            msg_id,
                                            &format!("q{bi}"),
                                            place(bi, 0),
                                            nodes,
                                            my_aliases,
                                            known_names,
                                            spoilers_shown,
                                            lk,
                                            selection_scope,
                                            t,
                                            app,
                                            cx,
                                        )),
                                ),
                        );
                    }
                    crate::format::Block::CodeBlock { text: code, lang } => {
                        col = col.child(render_code_block_card(
                            msg_id,
                            bi,
                            place(bi, 0).map(|(whole, piece)| (whole.len(), piece.as_slice())),
                            code,
                            lang.as_deref(),
                            font_scale,
                            selection_scope,
                            t,
                            app,
                            cx,
                        ));
                    }
                }
            }
            return col.into_any_element();
        }
    }

    // Fast path: plain text or inline-only formatting in a single SelectableMessageText.
    let (mut text_owned, mut looks) = match blocks {
        Some(ref b) => crate::format::shown(b),
        None => (text.to_string(), Vec::new()),
    };

    // Inline custom server emoji rendering (`:name:` -> inline emoji sized to match Unicode glyphs within body line-height).
    if allow_custom_emojis
        && !app.custom_emojis.is_empty()
        && text_owned.contains(':')
    {
        let mut custom_spans: Vec<(usize, usize, String, String)> = Vec::new();
        let bytes = text_owned.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b':' {
                let mut j = i + 1;
                while j < bytes.len()
                    && (bytes[j].is_ascii_lowercase() || bytes[j].is_ascii_digit() || bytes[j] == b'_')
                    && j - (i + 1) <= 32
                {
                    j += 1;
                }
                let len = j - (i + 1);
                if j < bytes.len() && bytes[j] == b':' && (2..=32).contains(&len) {
                    let tok_start = i;
                    let tok_end = j + 1;
                    let in_code = looks.iter().any(|(r, l)| {
                        matches!(l, crate::format::Look::Code | crate::format::Look::CodeBlock)
                            && tok_start >= r.start
                            && tok_end <= r.end
                    });
                    if !in_code {
                        let name = &text_owned[i + 1..j];
                        if let Some(ce) = app.custom_emoji_by_name(name) {
                            custom_spans.push((tok_start, tok_end, ce.name.clone(), ce.file_id.clone()));
                            i = tok_end;
                            continue;
                        }
                    }
                }
            }
            i += 1;
        }
        if !custom_spans.is_empty() {
            let emoji_sz = px(crate::theme::glyph::EMOJI_INLINE * font_scale);
            let make_line = || {
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .when(!hug_content, |d| d.w_full().max_w(px(680.)))
                    .min_w_0()
                    .text_size(body_sz)
                    .line_height(body_lh)
                    .text_color(t.c(t.t1))
                    .when_some(chat_font.clone(), |d, f| d.font(f))
            };
            let styled_piece = |seg: &str| -> AnyElement {
                let hls = build_expressive_highlights(seg, persona, surfaces, style_view, t);
                let st = if hls.is_empty() {
                    StyledText::new(SharedString::from(seg.to_string()))
                } else {
                    StyledText::new(SharedString::from(seg.to_string())).with_highlights(hls)
                };
                div().min_w_0().child(st).into_any_element()
            };
            let mut lines: Vec<gpui::Div> = vec![make_line()];
            if let Some((pre, _)) = frame_glyphs && !pre.is_empty() {
                if let Some(first) = lines.last_mut() {
                    *first = std::mem::replace(first, make_line()).child(
                        div()
                            .flex_none()
                            .text_color(t.c(resolved_style.frame_color))
                            .child(pre.to_string()),
                    );
                }
            }
            let push_text_seg = |lines: &mut Vec<gpui::Div>, seg: &str| {
                for (li, line_part) in seg.split('\n').enumerate() {
                    if li > 0 {
                        lines.push(make_line());
                    }
                    if line_part.is_empty() {
                        continue;
                    }
                    for word in line_part.split_inclusive(' ') {
                        if !word.is_empty()
                            && let Some(cur_line) = lines.last_mut()
                        {
                            *cur_line = std::mem::replace(cur_line, make_line()).child(styled_piece(word));
                        }
                    }
                }
            };
            let mut cur = 0usize;
            for (ei, (s, e, ename, fid)) in custom_spans.into_iter().enumerate() {
                if s > cur {
                    push_text_seg(&mut lines, &text_owned[cur..s]);
                }
                let tip = format!(":{ename}:");
                let emoji_el: AnyElement = if let Some(im) = app.custom_emoji_image(&fid) {
                    div()
                        .id(SharedString::from(format!("ce-{msg_id}-{ei}-{ename}")))
                        .w(emoji_sz)
                        .h(body_lh)
                        .mx(px(1.))
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .justify_center()
                        .tooltip(tooltip_pill(tip, t))
                        .child(
                            img(im)
                                .w(emoji_sz)
                                .h(emoji_sz)
                                .object_fit(ObjectFit::Contain),
                        )
                        .into_any_element()
                } else {
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(t.c(t.t3))
                        .child(tip)
                        .into_any_element()
                };
                if let Some(cur_line) = lines.last_mut() {
                    *cur_line = std::mem::replace(cur_line, make_line()).child(emoji_el);
                }
                cur = e;
            }
            if cur < text_owned.len() {
                push_text_seg(&mut lines, &text_owned[cur..]);
            }
            if let Some((_, suf)) = frame_glyphs && !suf.is_empty() {
                if let Some(last) = lines.last_mut() {
                    *last = std::mem::replace(last, make_line()).child(
                        div()
                            .flex_none()
                            .text_color(t.c(resolved_style.frame_color))
                            .child(suf.to_string()),
                    );
                }
            }
            if let Some(ed) = inline_edited {
                if let Some(last) = lines.last_mut() {
                    *last = std::mem::replace(last, make_line()).child(
                        div()
                            .flex_none()
                            .ml(px(4.))
                            .text_size(crate::theme::fsz(10.5))
                            .text_color(t.ca(t.t3, 0xB0))
                            .child(ed.trim().to_string()),
                    );
                }
            }
            if lines.len() == 1 {
                return lines.pop().unwrap().into_any_element();
            }
            return div()
                .flex()
                .flex_col()
                .when(!hug_content, |d| d.w_full().max_w(px(680.)))
                .min_w_0()
                .children(lines)
                .into_any_element();
        }
    }
    let mut ts_highlights: Vec<(Range<usize>, HighlightStyle)> = Vec::new();
    let mut ts_links: Vec<(Range<usize>, String)> = Vec::new();
    if crate::format::has_timestamp(&text_owned) {
        let fr = app.store.lang == crate::i18n::Lang::Fr;
        let now_secs = chrono::Utc::now().timestamp();
        let tokens = crate::format::parse_timestamps(&text_owned);
        if !tokens.is_empty() {
            let mut out = String::with_capacity(text_owned.len());
            let mut cursor = 0usize;
            let mut shifts: Vec<(usize, usize, usize)> = Vec::new();
            for tok in tokens {
                let in_code = looks.iter().any(|(r, l)| {
                    matches!(l, crate::format::Look::Code | crate::format::Look::CodeBlock)
                        && tok.range.start >= r.start
                        && tok.range.end <= r.end
                });
                if in_code {
                    continue;
                }
                out.push_str(&text_owned[cursor..tok.range.start]);
                let new_start = out.len();
                let formatted = crate::format::format_timestamp(tok.unix, tok.style, fr, now_secs);
                let full = crate::format::format_timestamp_full(tok.unix, fr);
                out.push_str(&formatted);
                let new_end = out.len();
                ts_highlights.push((
                    new_start..new_end,
                    HighlightStyle {
                        background_color: Some(gpui::rgb_to_hsla(t.c(t.s3))),
                        ..Default::default()
                    },
                ));
                ts_links.push((new_start..new_end, format!("{TIMESTAMP_LINK}{full}")));
                shifts.push((tok.range.start, tok.range.end, new_end - new_start));
                cursor = tok.range.end;
            }
            if !shifts.is_empty() {
                out.push_str(&text_owned[cursor..]);
                let remap = |pos: usize| -> usize {
                    let mut delta: isize = 0;
                    for &(os, oe, nlen) in &shifts {
                        if pos >= oe {
                            delta += nlen as isize - (oe - os) as isize;
                        } else if pos > os {
                            return (os as isize + delta).max(0) as usize;
                        }
                    }
                    (pos as isize + delta).max(0) as usize
                };
                for (r, _) in &mut looks {
                    let s = remap(r.start);
                    let e = remap(r.end).max(s);
                    *r = s..e;
                }
                text_owned = out;
            }
        }
    }
    let text = text_owned.as_str();
    let shared_text = SharedString::from(text_owned.clone());
    let expr_highlights = build_expressive_highlights(text, persona, surfaces, style_view, t);
    let (mut rich_highlights, mut links) = parse_rich_highlights_ex(text, my_aliases, known_names, t);
    rich_highlights.extend(ts_highlights);
    links.extend(ts_links);
    append_channel_highlights(text, &looks, spoilers_shown, app, t, &mut rich_highlights, &mut links);
    let format_highlights = build_format_highlights(msg_id, &looks, spoilers_shown, &mut links, t);
    let top_highlights = layer_highlights(rich_highlights, format_highlights);
    let base_highlights = layer_expressive_highlights(text, expr_highlights, top_highlights);
    let sel_range = app.selection_range_for_message(
        selection_scope,
        msg_id,
        text.len(),
    );

    // Embed mIRC/MSN decorative prefix/suffix directly inline inside StyledText so `✦ mdr ✦`
    // hugs the actual words on the exact same baseline (never stretched across the chat width).
    // Also inject `\u{200B}` soft-wrap opportunities inside long unbroken URLs/tokens so GPUI
    // wraps them inside chat and DM bubbles instead of overflowing horizontally.
    let wrapped_opt = soft_wrap_long_tokens(text);
    let (body_for_display, body_highlights, body_sel, inserted_breaks) =
        if let Some((ref wrapped, ref map, ref breaks)) = wrapped_opt {
            let remap = |i: usize| map[snap_char_boundary(text, i.min(text.len()))];
            let remapped_base = base_highlights
                .into_iter()
                .map(|(r, hs)| (remap(r.start)..remap(r.end), hs))
                .collect();
            let remapped_sel = sel_range.map(|r| remap(r.start)..remap(r.end));
            (
                wrapped.as_str(),
                remapped_base,
                remapped_sel,
                Some(Arc::new(breaks.clone())),
            )
        } else {
            (text, base_highlights, sel_range, None)
        };
    let edited_tail = inline_edited.unwrap_or("");
    let (prefix_bytes, styled) = if frame_glyphs.is_some() || !edited_tail.is_empty() {
        let (pre, suf) = frame_glyphs.unwrap_or(("", ""));
        let pre_len = pre.len();
        let display = format!("{pre}{body_for_display}{suf}{edited_tail}");
        let mut combined: Vec<(Range<usize>, HighlightStyle)> = Vec::with_capacity(body_highlights.len() + 3);
        if pre_len > 0 {
            combined.push((0..pre_len, frame_hs));
        }
        for (r, hs) in body_highlights {
            combined.push(((r.start + pre_len)..(r.end + pre_len), hs));
        }
        let suf_start = pre_len + body_for_display.len();
        let suf_end = suf_start + suf.len();
        if !suf.is_empty() {
            combined.push((suf_start..suf_end, frame_hs));
        }
        if !edited_tail.is_empty() {
            combined.push((suf_end..display.len(), edited_hs));
        }
        let shifted_sel = body_sel.map(|r| (r.start + pre_len)..(r.end + pre_len));
        let highlights = merge_selection_highlight(
            &display,
            combined,
            shifted_sel,
            gpui::rgb_to_hsla(t.ca(t.accent, 0x55)),
        );
        let disp_shared = SharedString::from(display);
        let st = if highlights.is_empty() {
            StyledText::new(disp_shared)
        } else {
            StyledText::new(disp_shared).with_highlights(highlights)
        };
        (pre_len, st)
    } else {
        let highlights = merge_selection_highlight(
            body_for_display,
            body_highlights,
            body_sel,
            gpui::rgb_to_hsla(t.ca(t.accent, 0x55)),
        );
        let st_str = if wrapped_opt.is_some() {
            SharedString::from(body_for_display.to_string())
        } else {
            shared_text.clone()
        };
        let st = if highlights.is_empty() {
            StyledText::new(st_str)
        } else {
            StyledText::new(st_str).with_highlights(highlights)
        };
        (0, st)
    };

    let sel_el = SelectableMessageText {
        id: ElementId::Name(SharedString::from(format!("msg-sel-text-{msg_id}"))),
        scope: selection_scope,
        msg_id,
        text: shared_text.clone(),
        inserted_breaks,
        prefix_bytes,
        styled,
        links: Arc::new(links),
        hug_content,
        whole: shared_text,
        piece: Arc::new(vec![(0, 0)]),
        app_entity: cx.entity(),
    };

    div()
        .flex()
        .flex_col()
        .when(!hug_content, |d| d.w_full().max_w(px(680.)))
        .min_w_0()
        .text_size(body_sz)
        .line_height(body_lh)
        .text_color(t.c(t.t1))
        .when_some(chat_font, |d, f| d.font(f))
        .child(sel_el)
        .into_any_element()
}
