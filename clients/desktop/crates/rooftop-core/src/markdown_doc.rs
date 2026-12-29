//! Safe, zero-dependency Markdown document parser for attached `.md` / `.markdown` files.
//!
//! Mirrors `shared/markdown-doc.ts` and is verified against `shared/markdown-doc.cases.json`.
//! Never interprets raw HTML, never allows unsafe link schemes (`javascript:`, `data:`, `file:`, etc.),
//! and never fetches remote images from Markdown files.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MdAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MdInline {
    Text(String),
    Code(String),
    Bold(Vec<MdInline>),
    Italic(Vec<MdInline>),
    Strike(Vec<MdInline>),
    Link { label: String, href: String },
    Image { alt: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MdListItem {
    pub indent: u8,
    pub marker: Option<String>,
    pub checked: Option<bool>,
    pub children: Vec<MdInline>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MdBlock {
    Heading { level: u8, children: Vec<MdInline> },
    Paragraph(Vec<MdInline>),
    Code { lang: Option<String>, text: String },
    Quote(Vec<Vec<MdInline>>),
    List { ordered: bool, items: Vec<MdListItem> },
    Table { align: Vec<MdAlign>, headers: Vec<Vec<MdInline>>, rows: Vec<Vec<Vec<MdInline>>> },
    Hr,
}

/// Whether a viewed file should render as Markdown by default.
pub fn is_markdown_file(name: Option<&str>, mime: &str) -> bool {
    let clean_mime = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if clean_mime == "text/markdown" || clean_mime == "text/x-markdown" {
        return true;
    }
    let trimmed = name.unwrap_or("").trim();
    match trimmed.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown"),
        _ => false,
    }
}

/// Only `http://`, `https://`, and `mailto:` links may be opened.
pub fn safe_markdown_href(raw: &str) -> Option<String> {
    let mut href = raw.trim();
    if href.starts_with('<') && href.ends_with('>') && href.len() > 2 {
        href = href[1..href.len() - 1].trim();
    }
    if href.is_empty() || href.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return None;
    }
    let lower = href.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
        Some(href.to_string())
    } else {
        None
    }
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric()
}

fn prev_char(s: &str, idx: usize) -> Option<char> {
    s[..idx].chars().next_back()
}

fn next_char(s: &str, idx: usize) -> Option<char> {
    s[idx..].chars().next()
}

fn find_closing(text: &str, sign: &str, from: usize) -> Option<usize> {
    let mut search = from;
    while let Some(rel) = text[search..].find(sign) {
        let at = search + rel;
        search = at + 1;
        while !text.is_char_boundary(search) && search < text.len() {
            search += 1;
        }
        if at == from || prev_char(text, at).is_some_and(char::is_whitespace) {
            continue;
        }
        if sign.len() == 1 {
            let ch = sign.as_bytes()[0];
            if text.as_bytes().get(at + 1) == Some(&ch) || (at > 0 && text.as_bytes().get(at - 1) == Some(&ch)) {
                continue;
            }
        }
        if sign == "_" && next_char(text, at + 1).is_some_and(is_word) {
            continue;
        }
        if prev_char(text, at) == Some('\\') {
            continue;
        }
        return Some(at);
    }
    None
}

fn find_bracket_end(text: &str, start: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut iter = text[start..].char_indices();
    while let Some((rel, ch)) = iter.next() {
        let i = start + rel;
        if ch == '\\' {
            iter.next();
            continue;
        }
        if ch == '`' {
            if let Some(rel_end) = text[i + 1..].find('`') {
                let target = i + 1 + rel_end;
                while let Some((r, _)) = iter.next() {
                    if start + r >= target {
                        break;
                    }
                }
                continue;
            }
        }
        if ch == '[' {
            depth += 1;
        } else if ch == ']' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(i);
            }
        }
    }
    None
}

fn find_paren_end(text: &str, start: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut iter = text[start..].char_indices();
    while let Some((rel, ch)) = iter.next() {
        let i = start + rel;
        if ch == '\\' {
            iter.next();
            continue;
        }
        if ch == '\n' || ch == '\r' {
            return None;
        }
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(i);
            }
        }
    }
    None
}

fn trim_trailing_url_punct(url: &str) -> &str {
    let mut end = url.len();
    while end > 0 {
        let b = url.as_bytes()[end - 1];
        if matches!(b, b'.' | b',' | b';' | b':' | b'!' | b'?') {
            end -= 1;
            continue;
        }
        if b == b')' {
            let sub = &url[..end];
            let opens = sub.bytes().filter(|&c| c == b'(').count();
            let closes = sub.bytes().filter(|&c| c == b')').count();
            if closes > opens {
                end -= 1;
                continue;
            }
        }
        break;
    }
    &url[..end]
}

fn scan_bare_url(rest: &str) -> Option<&str> {
    let bytes = rest.as_bytes();
    let has_scheme = bytes.get(..8).is_some_and(|b| b.eq_ignore_ascii_case(b"https://"))
        || bytes.get(..7).is_some_and(|b| b.eq_ignore_ascii_case(b"http://"));
    if !has_scheme {
        return None;
    }
    let mut end = 0;
    for (i, ch) in rest.char_indices() {
        if ch.is_whitespace() || ch == '<' || ch == '>' {
            break;
        }
        end = i + ch.len_utf8();
    }
    let clean = trim_trailing_url_punct(&rest[..end]);
    (!clean.is_empty()).then_some(clean)
}

fn is_escapable(ch: char) -> bool {
    matches!(ch, '\\' | '`' | '*' | '_' | '{' | '}' | '[' | ']' | '(' | ')' | '#' | '+' | '-' | '.' | '!' | '|' | '>' | '~')
}

pub fn parse_markdown_inline(text: &str) -> Vec<MdInline> {
    parse_inline_depth(text, 0)
}

fn parse_inline_depth(text: &str, depth: u8) -> Vec<MdInline> {
    let mut out = Vec::new();
    let mut plain = String::new();
    let flush = |plain: &mut String, out: &mut Vec<MdInline>| {
        if !plain.is_empty() {
            out.push(MdInline::Text(std::mem::take(plain)));
        }
    };
    let bytes = text.as_bytes();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let ch = rest.chars().next().unwrap();

        if ch == '\\' {
            if let Some(next) = next_char(text, at + 1).filter(|&c| is_escapable(c)) {
                plain.push(next);
                at += 1 + next.len_utf8();
                continue;
            }
        }

        if ch == '`' {
            let mut run = 1;
            while bytes.get(at + run) == Some(&b'`') {
                run += 1;
            }
            let needle = &text[at..at + run];
            if let Some(rel) = text[at + run..].find(needle) {
                let close = at + run + rel;
                if close > at + run && bytes.get(close + run) != Some(&b'`') {
                    flush(&mut plain, &mut out);
                    let mut inner = &text[at + run..close];
                    if inner.len() >= 2 && inner.starts_with(' ') && inner.ends_with(' ') && !inner.trim().is_empty() {
                        inner = &inner[1..inner.len() - 1];
                    }
                    out.push(MdInline::Code(inner.to_string()));
                    at = close + run;
                    continue;
                }
            }
            plain.push_str(needle);
            at += run;
            continue;
        }

        if ch == '!' && bytes.get(at + 1) == Some(&b'[') {
            if let Some(end_b) = find_bracket_end(text, at + 1) {
                if bytes.get(end_b + 1) == Some(&b'(') {
                    if let Some(end_p) = find_paren_end(text, end_b + 1) {
                        flush(&mut plain, &mut out);
                        let alt = text[at + 2..end_b].trim();
                        out.push(MdInline::Image { alt: if alt.is_empty() { "image".to_string() } else { alt.to_string() } });
                        at = end_p + 1;
                        continue;
                    }
                }
            }
        }

        if ch == '[' {
            if let Some(end_b) = find_bracket_end(text, at) {
                if bytes.get(end_b + 1) == Some(&b'(') {
                    if let Some(end_p) = find_paren_end(text, end_b + 1) {
                        let label = text[at + 1..end_b].trim();
                        let dest_raw = text[end_b + 2..end_p].trim();
                        let dest = if dest_raw.starts_with('<') {
                            dest_raw.find('>').map(|k| &dest_raw[..=k]).unwrap_or(dest_raw)
                        } else {
                            dest_raw.split_whitespace().next().unwrap_or("")
                        };
                        if let Some(safe) = safe_markdown_href(dest) {
                            flush(&mut plain, &mut out);
                            out.push(MdInline::Link {
                                label: if label.is_empty() { safe.clone() } else { label.to_string() },
                                href: safe,
                            });
                            at = end_p + 1;
                            continue;
                        }
                        plain.push_str(if label.is_empty() { dest_raw } else { label });
                        at = end_p + 1;
                        continue;
                    }
                }
            }
        }

        if matches!(ch, 'h' | 'H') && (at == 0 || !prev_char(text, at).is_some_and(is_word)) {
            if let Some(url) = scan_bare_url(rest) {
                if let Some(safe) = safe_markdown_href(url) {
                    flush(&mut plain, &mut out);
                    out.push(MdInline::Link { label: safe.clone(), href: safe });
                    at += url.len();
                    continue;
                }
            }
        }

        if depth < 4 {
            if rest.starts_with("***") && !next_char(text, at + 3).unwrap_or(' ').is_whitespace() {
                if let Some(end) = find_closing(text, "***", at + 3) {
                    flush(&mut plain, &mut out);
                    out.push(MdInline::Bold(vec![MdInline::Italic(parse_inline_depth(&text[at + 3..end], depth + 1))]));
                    at = end + 3;
                    continue;
                }
            }
            let marks: &[(&str, fn(Vec<MdInline>) -> MdInline)] = &[
                ("**", MdInline::Bold),
                ("__", MdInline::Bold),
                ("~~", MdInline::Strike),
                ("*", MdInline::Italic),
                ("_", MdInline::Italic),
            ];
            if let Some(&(sign, wrap)) = marks.iter().find(|&&(s, _)| rest.starts_with(s)) {
                let open_ok = !next_char(text, at + sign.len()).unwrap_or(' ').is_whitespace()
                    && !(sign == "_" && at > 0 && prev_char(text, at).is_some_and(is_word));
                if open_ok {
                    if let Some(end) = find_closing(text, sign, at + sign.len()) {
                        flush(&mut plain, &mut out);
                        out.push(wrap(parse_inline_depth(&text[at + sign.len()..end], depth + 1)));
                        at = end + sign.len();
                        continue;
                    }
                }
                plain.push_str(sign);
                at += sign.len();
                continue;
            }
        }

        plain.push(ch);
        at += ch.len_utf8();
    }
    flush(&mut plain, &mut out);
    out
}

fn leading_spaces(line: &str) -> (usize, &str) {
    let n = line.bytes().take_while(|&b| b == b' ').count();
    (n, &line[n..])
}

fn parse_fence_open(line: &str) -> Option<(u8, usize, Option<String>)> {
    let (sp, rest) = leading_spaces(line);
    if sp > 3 {
        return None;
    }
    let ch = *rest.as_bytes().first()?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let len = rest.bytes().take_while(|&b| b == ch).count();
    if len < 3 {
        return None;
    }
    let after = rest[len..].trim();
    let lang = after.split_whitespace().next().filter(|tok| {
        !tok.is_empty()
            && tok.len() <= 24
            && tok.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'#' | b'.' | b'-'))
    });
    Some((ch, len, lang.map(str::to_string)))
}

fn is_fence_close(line: &str, ch: u8, min_len: usize) -> bool {
    let (sp, rest) = leading_spaces(line);
    if sp > 3 {
        return false;
    }
    let len = rest.bytes().take_while(|&b| b == ch).count();
    len >= min_len && rest[len..].trim().is_empty()
}

fn is_hr(line: &str) -> bool {
    let (sp, rest) = leading_spaces(line);
    if sp > 3 {
        return false;
    }
    let mut marker: Option<u8> = None;
    let mut count = 0usize;
    for b in rest.bytes() {
        if b == b' ' || b == b'\t' {
            continue;
        }
        if !matches!(b, b'*' | b'-' | b'_') {
            return false;
        }
        if let Some(m) = marker {
            if m != b {
                return false;
            }
        } else {
            marker = Some(b);
        }
        count += 1;
    }
    count >= 3
}

fn parse_heading(line: &str) -> Option<(u8, &str)> {
    let (sp, rest) = leading_spaces(line);
    if sp > 3 {
        return None;
    }
    let hashes = rest.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after = &rest[hashes..];
    if !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let mut body = after.trim();
    if body.is_empty() {
        return None;
    }
    // Strip optional closing `#`s preceded by whitespace.
    let trimmed_end = body.trim_end_matches('#');
    if trimmed_end.len() < body.len() && trimmed_end.ends_with([' ', '\t']) {
        body = trimmed_end.trim_end();
    }
    (!body.is_empty()).then_some((hashes as u8, body))
}

fn parse_quote_line(line: &str) -> Option<&str> {
    let (sp, rest) = leading_spaces(line);
    if sp > 3 {
        return None;
    }
    let after = rest.strip_prefix('>')?;
    Some(after.strip_prefix(' ').unwrap_or(after).trim())
}

fn parse_unordered_item(line: &str) -> Option<(u8, &str)> {
    let (sp, rest) = leading_spaces(line);
    let first = *rest.as_bytes().first()?;
    if !matches!(first, b'-' | b'*' | b'+') {
        return None;
    }
    let after = &rest[1..];
    if !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let body = after.trim_start_matches([' ', '\t']);
    (!body.is_empty()).then_some(((sp / 2).min(3) as u8, body))
}

fn parse_ordered_item(line: &str) -> Option<(u8, String, &str)> {
    let (sp, rest) = leading_spaces(line);
    let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if !(1..=4).contains(&digits) {
        return None;
    }
    let punct = *rest.as_bytes().get(digits)?;
    if punct != b'.' && punct != b')' {
        return None;
    }
    let after = &rest[digits + 1..];
    if !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    let body = after.trim_start_matches([' ', '\t']);
    (!body.is_empty()).then_some(((sp / 2).min(3) as u8, rest[..digits + 1].to_string(), body))
}

fn parse_task_prefix(body: &str) -> Option<(bool, &str)> {
    let b = body.as_bytes();
    if b.len() < 4 || b[0] != b'[' || b[2] != b']' || (b[3] != b' ' && b[3] != b'\t') {
        return None;
    }
    let checked = match b[1] {
        b' ' => false,
        b'x' | b'X' => true,
        _ => return None,
    };
    Some((checked, body[4..].trim_start_matches([' ', '\t'])))
}

fn split_table_row(line: &str) -> Option<Vec<String>> {
    let trimmed = line.trim();
    if !trimmed.contains('|') {
        return None;
    }
    let mut inner = trimmed;
    if let Some(s) = inner.strip_prefix('|') {
        inner = s;
    }
    if inner.ends_with('|') && !inner.ends_with("\\|") {
        inner = &inner[..inner.len() - 1];
    }
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' && chars.peek() == Some(&'|') {
            cur.push('|');
            chars.next();
            continue;
        }
        if ch == '|' {
            cells.push(cur.trim().to_string());
            cur.clear();
            continue;
        }
        cur.push(ch);
    }
    cells.push(cur.trim().to_string());
    (cells.len() >= 2).then_some(cells)
}

fn parse_table_separator(line: &str, expected: usize) -> Option<Vec<MdAlign>> {
    let cells = split_table_row(line)?;
    if cells.len() != expected {
        return None;
    }
    let mut align = Vec::with_capacity(expected);
    for raw in cells {
        let left = raw.starts_with(':');
        let right = raw.ends_with(':');
        let dashes = raw.trim_start_matches(':').trim_end_matches(':');
        if dashes.len() < 3 || !dashes.bytes().all(|b| b == b'-') {
            return None;
        }
        align.push(match (left, right) {
            (true, true) => MdAlign::Center,
            (false, true) => MdAlign::Right,
            _ => MdAlign::Left,
        });
    }
    Some(align)
}

fn is_block_start(line: &str, next: Option<&str>) -> bool {
    if line.trim().is_empty() {
        return true;
    }
    if parse_heading(line).is_some()
        || is_hr(line)
        || parse_fence_open(line).is_some()
        || parse_quote_line(line).is_some()
        || parse_unordered_item(line).is_some()
        || parse_ordered_item(line).is_some()
    {
        return true;
    }
    if let Some(n) = next {
        if let Some(headers) = split_table_row(line) {
            if parse_table_separator(n, headers.len()).is_some() {
                return true;
            }
        }
    }
    false
}

/// Parse a complete Markdown document into safe structured blocks.
pub fn parse_markdown_doc(raw: &str) -> Vec<MdBlock> {
    let clean = raw.strip_prefix('\u{feff}').unwrap_or(raw).replace("\r\n", "\n").replace('\r', "\n");
    let raw_lines: Vec<&str> = clean.split('\n').collect();
    let mut out = Vec::new();
    let mut i = 0;

    while i < raw_lines.len() {
        let line = raw_lines[i];
        if line.trim().is_empty() {
            i += 1;
            continue;
        }

        if let Some((fch, flen, lang)) = parse_fence_open(line) {
            let mut body = Vec::new();
            i += 1;
            while i < raw_lines.len() && !is_fence_close(raw_lines[i], fch, flen) {
                body.push(raw_lines[i]);
                i += 1;
            }
            if i < raw_lines.len() {
                i += 1;
            }
            out.push(MdBlock::Code { lang, text: body.join("\n") });
            continue;
        }

        if is_hr(line) {
            out.push(MdBlock::Hr);
            i += 1;
            continue;
        }

        if let Some((level, body)) = parse_heading(line) {
            out.push(MdBlock::Heading { level, children: parse_markdown_inline(body) });
            i += 1;
            continue;
        }

        if let Some(header_cells) = split_table_row(line) {
            if let Some(align) = raw_lines.get(i + 1).and_then(|n| parse_table_separator(n, header_cells.len())) {
                let cols = header_cells.len();
                let headers = header_cells.iter().map(|c| parse_markdown_inline(c)).collect();
                let mut rows = Vec::new();
                i += 2;
                while i < raw_lines.len() && !raw_lines[i].trim().is_empty() {
                    let Some(row_cells) = split_table_row(raw_lines[i]) else { break };
                    let padded = (0..cols)
                        .map(|idx| parse_markdown_inline(row_cells.get(idx).map(String::as_str).unwrap_or("")))
                        .collect();
                    rows.push(padded);
                    i += 1;
                }
                out.push(MdBlock::Table { align, headers, rows });
                continue;
            }
        }

        if parse_quote_line(line).is_some() {
            let mut q_lines = Vec::new();
            while i < raw_lines.len() {
                let Some(q) = parse_quote_line(raw_lines[i]) else { break };
                q_lines.push(parse_markdown_inline(q));
                i += 1;
            }
            out.push(MdBlock::Quote(q_lines));
            continue;
        }

        if parse_unordered_item(line).is_some() || parse_ordered_item(line).is_some() {
            let ordered = parse_unordered_item(line).is_none();
            let mut items = Vec::new();
            while i < raw_lines.len() {
                let cur = raw_lines[i];
                if cur.trim().is_empty() || is_hr(cur) {
                    break;
                }
                if !ordered {
                    let Some((indent, body)) = parse_unordered_item(cur) else { break };
                    if let Some((checked, rest)) = parse_task_prefix(body) {
                        items.push(MdListItem { indent, marker: None, checked: Some(checked), children: parse_markdown_inline(rest) });
                    } else {
                        items.push(MdListItem { indent, marker: None, checked: None, children: parse_markdown_inline(body) });
                    }
                } else {
                    let Some((indent, marker, body)) = parse_ordered_item(cur) else { break };
                    items.push(MdListItem { indent, marker: Some(marker), checked: None, children: parse_markdown_inline(body) });
                }
                i += 1;
            }
            out.push(MdBlock::List { ordered, items });
            continue;
        }

        let mut para = vec![line.trim()];
        i += 1;
        while i < raw_lines.len() && !is_block_start(raw_lines[i], raw_lines.get(i + 1).copied()) {
            para.push(raw_lines[i].trim());
            i += 1;
        }
        out.push(MdBlock::Paragraph(parse_markdown_inline(&para.join(" "))));
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn inline_json(item: &MdInline) -> Value {
        match item {
            MdInline::Text(text) => json!({ "kind": "text", "text": text }),
            MdInline::Code(text) => json!({ "kind": "code", "text": text }),
            MdInline::Bold(children) => json!({ "kind": "bold", "children": children.iter().map(inline_json).collect::<Vec<_>>() }),
            MdInline::Italic(children) => json!({ "kind": "italic", "children": children.iter().map(inline_json).collect::<Vec<_>>() }),
            MdInline::Strike(children) => json!({ "kind": "strike", "children": children.iter().map(inline_json).collect::<Vec<_>>() }),
            MdInline::Link { label, href } => json!({ "kind": "link", "label": label, "href": href }),
            MdInline::Image { alt } => json!({ "kind": "image", "alt": alt }),
        }
    }

    fn align_str(a: MdAlign) -> &'static str {
        match a {
            MdAlign::Left => "left",
            MdAlign::Center => "center",
            MdAlign::Right => "right",
        }
    }

    fn block_json(block: &MdBlock) -> Value {
        match block {
            MdBlock::Heading { level, children } => json!({ "kind": "heading", "level": level, "children": children.iter().map(inline_json).collect::<Vec<_>>() }),
            MdBlock::Paragraph(children) => json!({ "kind": "paragraph", "children": children.iter().map(inline_json).collect::<Vec<_>>() }),
            MdBlock::Code { lang, text } => match lang {
                Some(l) => json!({ "kind": "code", "lang": l, "text": text }),
                None => json!({ "kind": "code", "text": text }),
            },
            MdBlock::Quote(lines) => json!({ "kind": "quote", "lines": lines.iter().map(|l| l.iter().map(inline_json).collect::<Vec<_>>()).collect::<Vec<_>>() }),
            MdBlock::List { ordered, items } => json!({
                "kind": "list",
                "ordered": ordered,
                "items": items.iter().map(|it| {
                    let mut m = serde_json::Map::new();
                    m.insert("indent".into(), json!(it.indent));
                    if let Some(mk) = &it.marker { m.insert("marker".into(), json!(mk)); }
                    if let Some(chk) = it.checked { m.insert("checked".into(), json!(chk)); }
                    m.insert("children".into(), json!(it.children.iter().map(inline_json).collect::<Vec<_>>()));
                    Value::Object(m)
                }).collect::<Vec<_>>()
            }),
            MdBlock::Table { align, headers, rows } => json!({
                "kind": "table",
                "align": align.iter().map(|&a| align_str(a)).collect::<Vec<_>>(),
                "headers": headers.iter().map(|h| h.iter().map(inline_json).collect::<Vec<_>>()).collect::<Vec<_>>(),
                "rows": rows.iter().map(|r| r.iter().map(|c| c.iter().map(inline_json).collect::<Vec<_>>()).collect::<Vec<_>>()).collect::<Vec<_>>()
            }),
            MdBlock::Hr => json!({ "kind": "hr" }),
        }
    }

    #[test]
    fn shared_markdown_doc_contract_matches_ts_exactly() {
        let raw = include_str!("../../../../../shared/markdown-doc.cases.json");
        let cases: Vec<Value> = serde_json::from_str(raw).expect("valid markdown-doc.cases.json");
        assert!(cases.len() >= 7);
        for case in cases {
            let name = case["name"].as_str().unwrap_or("");
            let input = case["input"].as_str().unwrap();
            let got: Vec<Value> = parse_markdown_doc(input).iter().map(block_json).collect();
            assert_eq!(Value::Array(got), case["blocks"], "mismatch on case: {name}");
        }
    }

    #[test]
    fn detection_and_href_safety() {
        assert!(is_markdown_file(Some("README.md"), "text/plain"));
        assert!(is_markdown_file(Some("notes.MARKDOWN"), ""));
        assert!(is_markdown_file(Some("notes.txt"), "text/markdown; charset=utf-8"));
        assert!(!is_markdown_file(Some("notes.txt"), "text/plain"));
        assert!(!is_markdown_file(Some("a.md.txt"), "text/plain"));
        assert_eq!(safe_markdown_href("https://rooftop.gg").as_deref(), Some("https://rooftop.gg"));
        assert_eq!(safe_markdown_href("javascript:alert(1)"), None);
        assert_eq!(safe_markdown_href("data:text/html,hi"), None);
    }

    #[test]
    fn bare_url_scan_handles_multibyte_utf8_near_scheme_prefix() {
        // Reproduces live desktop panic when byte index 8 falls inside a multi-byte char after 'h'/'H'.
        for input in ["h123456分", "H123456分", "hello 5分", "he😊llo", "http://example.com/分"] {
            let parsed = parse_markdown_inline(input);
            assert!(!parsed.is_empty(), "parsed empty for {input}");
        }
        assert_eq!(
            parse_markdown_inline("hello 5分"),
            vec![MdInline::Text("hello 5分".to_string())]
        );
        assert_eq!(
            parse_markdown_inline("HTTPS://ROOFTOP.GG/café"),
            vec![MdInline::Link {
                label: "HTTPS://ROOFTOP.GG/café".to_string(),
                href: "HTTPS://ROOFTOP.GG/café".to_string(),
            }]
        );
    }
}
