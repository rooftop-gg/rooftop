//! A pasted page turned into markdown.
use super::*;

/// Convert clipboard HTML into clean Rooftop Markdown.
///
/// Returns `None` when the HTML carries no semantic rich formatting (e.g., plain text or
/// VS Code / IDE syntax-colored `<div>`/`<span>` blocks) so callers fall back to raw plain-text paste.
pub fn html_to_markdown(html: &str) -> Option<String> {
    let src = strip_cf_html_wrapper(html).trim();
    if src.is_empty() || !src.contains('<') {
        return None;
    }

    enum FrameKind {
        Root,
        Pre { lang: Option<String> },
        Quote,
        Heading { level: u8 },
        InlineMark { tag: String, bold: bool, italic: bool, strike: bool },
        InlineCode,
        Link { href: String },
    }
    struct Frame {
        kind: FrameKind,
        buf: String,
    }
    struct ListCtx {
        ordered: bool,
        next_index: usize,
    }

    let mut frames: Vec<Frame> = vec![Frame {
        kind: FrameKind::Root,
        buf: String::new(),
    }];
    let mut list_stack: Vec<ListCtx> = Vec::new();
    let mut div_code_editor_stack: Vec<bool> = Vec::new();
    let mut code_editor_depth: usize = 0;
    let mut skip_depth: usize = 0;
    let mut in_pre: usize = 0;
    let mut in_li_depth: usize = 0;
    let mut has_rich = false;
    let mut p_count: usize = 0;

    let close_frame = |frames: &mut Vec<Frame>| {
        if frames.len() <= 1 {
            return;
        }
        let frame = frames.pop().unwrap();
        let active_bold = frames
            .iter()
            .any(|f| matches!(f.kind, FrameKind::InlineMark { bold: true, .. }));
        let active_italic = frames
            .iter()
            .any(|f| matches!(f.kind, FrameKind::InlineMark { italic: true, .. }));
        let active_strike = frames
            .iter()
            .any(|f| matches!(f.kind, FrameKind::InlineMark { strike: true, .. }));
        let parent = frames.last_mut().unwrap();
        match frame.kind {
            FrameKind::Root => {}
            FrameKind::Pre { lang } => {
                let code = frame.buf.strip_prefix('\n').unwrap_or(&frame.buf);
                let code = code.strip_suffix('\n').unwrap_or(code);
                if !code.is_empty() {
                    ensure_blank_line(&mut parent.buf);
                    parent.buf.push_str("```");
                    if let Some(l) = lang {
                        parent.buf.push_str(&l);
                    }
                    parent.buf.push('\n');
                    parent.buf.push_str(code);
                    parent.buf.push_str("\n```\n\n");
                }
            }
            FrameKind::Quote => {
                let inner = cleanup_markdown(&frame.buf);
                if !inner.is_empty() {
                    ensure_blank_line(&mut parent.buf);
                    for (idx, line) in inner.split('\n').enumerate() {
                        if idx > 0 {
                            parent.buf.push('\n');
                        }
                        if line.is_empty() {
                            parent.buf.push('>');
                        } else {
                            parent.buf.push_str("> ");
                            parent.buf.push_str(line);
                        }
                    }
                    parent.buf.push_str("\n\n");
                }
            }
            FrameKind::Heading { level } => {
                let inner = frame.buf.trim();
                if !inner.is_empty() {
                    ensure_blank_line(&mut parent.buf);
                    for _ in 0..level.clamp(1, 3) {
                        parent.buf.push('#');
                    }
                    parent.buf.push(' ');
                    parent.buf.push_str(inner);
                    parent.buf.push_str("\n\n");
                }
            }
            FrameKind::InlineMark {
                bold,
                italic,
                strike,
                ..
            } => {
                let mut text = frame.buf;
                if strike && !active_strike {
                    text = wrap_inline_mark(&text, "~~");
                }
                if italic && !active_italic {
                    text = wrap_inline_mark(&text, "*");
                }
                if bold && !active_bold {
                    text = wrap_inline_mark(&text, "**");
                }
                parent.buf.push_str(&text);
            }
            FrameKind::InlineCode => {
                let inner = frame.buf.trim();
                if !inner.is_empty() {
                    if inner.contains('`') {
                        parent.buf.push_str("`` ");
                        parent.buf.push_str(inner);
                        parent.buf.push_str(" ``");
                    } else {
                        parent.buf.push('`');
                        parent.buf.push_str(inner);
                        parent.buf.push('`');
                    }
                }
            }
            FrameKind::Link { href } => {
                let label = frame.buf.trim();
                if label.is_empty() || links_match(label, &href) {
                    parent.buf.push_str(&href);
                } else {
                    parent.buf.push('[');
                    parent.buf.push_str(label);
                    parent.buf.push_str("](");
                    parent.buf.push_str(&href);
                    parent.buf.push(')');
                }
            }
        }
    };

    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;

    while i < n {
        if bytes[i] == b'<' {
            // HTML comment <!-- ... -->
            if src[i..].starts_with("<!--") {
                if let Some(end) = src[i + 4..].find("-->") {
                    i += 4 + end + 3;
                } else {
                    break;
                }
                continue;
            }
            // Doctype or declaration <!...> or <?...>
            if bytes.get(i + 1).is_some_and(|&b| b == b'!' || b == b'?') {
                if let Some(end) = src[i + 2..].find('>') {
                    i += 2 + end + 1;
                } else {
                    break;
                }
                continue;
            }
            // Find matching '>' respecting quoted attributes
            let mut j = i + 1;
            let mut quote: u8 = 0;
            while j < n {
                let b = bytes[j];
                if quote != 0 {
                    if b == quote {
                        quote = 0;
                    }
                } else if b == b'"' || b == b'\'' {
                    quote = b;
                } else if b == b'>' {
                    break;
                }
                j += 1;
            }
            if j >= n {
                // Unclosed '<': treat as literal text
                if skip_depth == 0 {
                    let text = decode_html_entities(&src[i..]);
                    frames.last_mut().unwrap().buf.push_str(&text);
                }
                break;
            }
            let raw_tag = src[i + 1..j].trim();
            i = j + 1;
            if raw_tag.is_empty() {
                continue;
            }

            let is_close = raw_tag.starts_with('/');
            let body = if is_close { raw_tag[1..].trim() } else { raw_tag };
            let self_closing = !is_close && body.ends_with('/');
            let body = if self_closing {
                body[..body.len() - 1].trim()
            } else {
                body
            };
            let name_end = body
                .find(|c: char| c.is_ascii_whitespace() || c == '/')
                .unwrap_or(body.len());
            let tag = body[..name_end].to_ascii_lowercase();
            let attrs = body[name_end..].trim();

            if tag.is_empty() {
                continue;
            }

            if is_skip_html_tag(&tag) {
                if is_close {
                    skip_depth = skip_depth.saturating_sub(1);
                } else if !self_closing {
                    skip_depth += 1;
                }
                continue;
            }
            if skip_depth > 0 {
                continue;
            }

            // Inside <pre>: only handle </pre>, <code class=...>, <br>, </div>, </p>
            if in_pre > 0 {
                if is_close && tag == "pre" {
                    in_pre = in_pre.saturating_sub(1);
                    if in_pre == 0 {
                        close_frame(&mut frames);
                    }
                } else if !is_close && tag == "pre" {
                    in_pre += 1;
                } else if !is_close && tag == "code" {
                    if let Some(Frame {
                        kind: FrameKind::Pre { lang },
                        ..
                    }) = frames.last_mut()
                        && lang.is_none()
                    {
                        *lang = extract_code_lang(attrs);
                    }
                } else if !is_close && tag == "br" {
                    frames.last_mut().unwrap().buf.push('\n');
                } else if is_close && (tag == "div" || tag == "p") {
                    let b = &mut frames.last_mut().unwrap().buf;
                    if !b.ends_with('\n') {
                        b.push('\n');
                    }
                }
                continue;
            }

            if is_close {
                match tag.as_str() {
                    "ul" | "ol" => {
                        list_stack.pop();
                        if list_stack.is_empty() {
                            ensure_blank_line(&mut frames.last_mut().unwrap().buf);
                        }
                    }
                    "li" => {
                        in_li_depth = in_li_depth.saturating_sub(1);
                        ensure_newline(&mut frames.last_mut().unwrap().buf);
                    }
                    "p" => {
                        if in_li_depth > 0 {
                            ensure_newline(&mut frames.last_mut().unwrap().buf);
                        } else {
                            ensure_blank_line(&mut frames.last_mut().unwrap().buf);
                        }
                    }
                    "div" => {
                        if let Some(was_editor) = div_code_editor_stack.pop()
                            && was_editor
                        {
                            code_editor_depth = code_editor_depth.saturating_sub(1);
                        }
                        ensure_newline(&mut frames.last_mut().unwrap().buf);
                    }
                    "tr" => {
                        ensure_newline(&mut frames.last_mut().unwrap().buf);
                    }
                    "td" | "th" => {
                        let b = &mut frames.last_mut().unwrap().buf;
                        if !b.is_empty() && !b.ends_with('\n') && !b.ends_with(' ') {
                            b.push(' ');
                        }
                    }
                    "blockquote" => {
                        if matches!(frames.last().map(|f| &f.kind), Some(FrameKind::Quote)) {
                            close_frame(&mut frames);
                        }
                    }
                    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                        if matches!(frames.last().map(|f| &f.kind), Some(FrameKind::Heading { .. })) {
                            close_frame(&mut frames);
                        }
                    }
                    "code" => {
                        if matches!(frames.last().map(|f| &f.kind), Some(FrameKind::InlineCode)) {
                            close_frame(&mut frames);
                        }
                    }
                    "a" => {
                        if matches!(frames.last().map(|f| &f.kind), Some(FrameKind::Link { .. })) {
                            close_frame(&mut frames);
                        }
                    }
                    "strong" | "b" | "em" | "i" | "s" | "del" | "strike" | "span" | "font" => {
                        if let Some(Frame {
                            kind: FrameKind::InlineMark { tag: open_tag, .. },
                            ..
                        }) = frames.last()
                            && open_tag == &tag
                        {
                            close_frame(&mut frames);
                        }
                    }
                    _ => {}
                }
                continue;
            }

            // Open tag
            let is_void = self_closing || is_void_html_tag(&tag);
            match tag.as_str() {
                "br" => {
                    let b = &mut frames.last_mut().unwrap().buf;
                    trim_trailing_line_spaces(b);
                    b.push('\n');
                }
                "hr" => {
                    let b = &mut frames.last_mut().unwrap().buf;
                    ensure_blank_line(b);
                    b.push_str("---\n\n");
                }
                "pre" if !is_void => {
                    has_rich = true;
                    in_pre = 1;
                    let lang = extract_code_lang(attrs);
                    frames.push(Frame {
                        kind: FrameKind::Pre { lang },
                        buf: String::new(),
                    });
                }
                "blockquote" if !is_void => {
                    has_rich = true;
                    frames.push(Frame {
                        kind: FrameKind::Quote,
                        buf: String::new(),
                    });
                }
                "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if !is_void => {
                    has_rich = true;
                    let level = tag.as_bytes()[1].saturating_sub(b'0').clamp(1, 3);
                    frames.push(Frame {
                        kind: FrameKind::Heading { level },
                        buf: String::new(),
                    });
                }
                "ul" if !is_void => {
                    has_rich = true;
                    let b = &mut frames.last_mut().unwrap().buf;
                    if list_stack.is_empty() {
                        ensure_blank_line(b);
                    } else {
                        ensure_newline(b);
                    }
                    list_stack.push(ListCtx {
                        ordered: false,
                        next_index: 1,
                    });
                }
                "ol" if !is_void => {
                    has_rich = true;
                    let start = get_html_attr(attrs, "start")
                        .and_then(|s| s.trim().parse::<usize>().ok())
                        .unwrap_or(1);
                    let b = &mut frames.last_mut().unwrap().buf;
                    if list_stack.is_empty() {
                        ensure_blank_line(b);
                    } else {
                        ensure_newline(b);
                    }
                    list_stack.push(ListCtx {
                        ordered: true,
                        next_index: start,
                    });
                }
                "li" if !is_void => {
                    has_rich = true;
                    in_li_depth += 1;
                    let b = &mut frames.last_mut().unwrap().buf;
                    ensure_newline(b);
                    let depth = list_stack.len().saturating_sub(1);
                    for _ in 0..depth {
                        b.push_str("  ");
                    }
                    if let Some(ctx) = list_stack.last_mut()
                        && ctx.ordered
                    {
                        let idx = ctx.next_index;
                        ctx.next_index += 1;
                        b.push_str(&format!("{idx}. "));
                    } else {
                        b.push_str("- ");
                    }
                }
                "p" if !is_void => {
                    p_count += 1;
                    let b = &mut frames.last_mut().unwrap().buf;
                    if !ends_with_list_marker(b) {
                        if in_li_depth > 0 {
                            ensure_newline(b);
                        } else {
                            ensure_blank_line(b);
                        }
                    }
                }
                "div" if !is_void => {
                    let is_editor = get_html_attr(attrs, "style")
                        .is_some_and(|st| style_is_monospace_editor(&st));
                    div_code_editor_stack.push(is_editor);
                    if is_editor {
                        code_editor_depth += 1;
                    }
                    let b = &mut frames.last_mut().unwrap().buf;
                    if !ends_with_list_marker(b) {
                        ensure_newline(b);
                    }
                }
                "strong" | "b" if !is_void => {
                    let style = get_html_attr(attrs, "style");
                    let suppressed = style
                        .as_deref()
                        .and_then(style_font_weight)
                        == Some(false);
                    if !suppressed {
                        has_rich = true;
                        let italic = style
                            .as_deref()
                            .and_then(style_font_italic)
                            == Some(true);
                        let strike = style.as_deref().is_some_and(style_line_through);
                        frames.push(Frame {
                            kind: FrameKind::InlineMark {
                                tag,
                                bold: true,
                                italic,
                                strike,
                            },
                            buf: String::new(),
                        });
                    }
                }
                "em" | "i" if !is_void => {
                    let style = get_html_attr(attrs, "style");
                    let suppressed = style
                        .as_deref()
                        .and_then(style_font_italic)
                        == Some(false);
                    if !suppressed {
                        has_rich = true;
                        let bold = style
                            .as_deref()
                            .and_then(style_font_weight)
                            == Some(true);
                        let strike = style.as_deref().is_some_and(style_line_through);
                        frames.push(Frame {
                            kind: FrameKind::InlineMark {
                                tag,
                                bold,
                                italic: true,
                                strike,
                            },
                            buf: String::new(),
                        });
                    }
                }
                "s" | "del" | "strike" if !is_void => {
                    has_rich = true;
                    frames.push(Frame {
                        kind: FrameKind::InlineMark {
                            tag,
                            bold: false,
                            italic: false,
                            strike: true,
                        },
                        buf: String::new(),
                    });
                }
                "code" if !is_void => {
                    has_rich = true;
                    frames.push(Frame {
                        kind: FrameKind::InlineCode,
                        buf: String::new(),
                    });
                }
                "a" if !is_void => {
                    if let Some(href) = get_html_attr(attrs, "href") {
                        let href = href.trim().to_string();
                        let low = href.to_ascii_lowercase();
                        if low.starts_with("https://")
                            || low.starts_with("http://")
                            || low.starts_with("mailto:")
                        {
                            has_rich = true;
                            frames.push(Frame {
                                kind: FrameKind::Link { href },
                                buf: String::new(),
                            });
                        }
                    }
                }
                "span" | "font" if !is_void && code_editor_depth == 0 => {
                    if let Some(style) = get_html_attr(attrs, "style") {
                        let bold = style_font_weight(&style) == Some(true);
                        let italic = style_font_italic(&style) == Some(true);
                        let strike = style_line_through(&style);
                        if bold || italic || strike {
                            has_rich = true;
                            frames.push(Frame {
                                kind: FrameKind::InlineMark {
                                    tag,
                                    bold,
                                    italic,
                                    strike,
                                },
                                buf: String::new(),
                            });
                        }
                    }
                }
                _ => {}
            }
        } else {
            let next_lt = src[i..].find('<').map(|rel| i + rel).unwrap_or(n);
            let raw_text = &src[i..next_lt];
            i = next_lt;
            if skip_depth > 0 || raw_text.is_empty() {
                continue;
            }
            let decoded = decode_html_entities(raw_text);
            if in_pre > 0 {
                let normalized = decoded.replace("\r\n", "\n").replace('\r', "\n");
                frames.last_mut().unwrap().buf.push_str(&normalized);
            } else {
                let collapsed = collapse_html_whitespace(&decoded);
                let buf = &mut frames.last_mut().unwrap().buf;
                let text = if collapsed.starts_with(' ')
                    && (buf.is_empty() || buf.ends_with('\n') || buf.ends_with(' '))
                {
                    &collapsed[1..]
                } else {
                    &collapsed[..]
                };
                buf.push_str(text);
            }
        }
    }

    while frames.len() > 1 {
        close_frame(&mut frames);
    }

    if !has_rich && p_count < 2 {
        return None;
    }

    let cleaned = cleanup_markdown(&frames[0].buf);
    (!cleaned.is_empty()).then_some(cleaned)
}
