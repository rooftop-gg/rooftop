//! Reading HTML: entities, attributes, styles, tags, and tidying the markdown made from it.

// ---------------------------------------------------------------------------
// Clipboard HTML -> Rooftop Markdown converter (zero external dependencies)
// ---------------------------------------------------------------------------

pub(super) fn strip_cf_html_wrapper(html: &str) -> &str {
    const START_MARK: &str = "<!--StartFragment-->";
    const END_MARK: &str = "<!--EndFragment-->";
    if let Some(start_idx) = html.find(START_MARK) {
        let after = &html[start_idx + START_MARK.len()..];
        return match after.find(END_MARK) {
            Some(end_idx) => &after[..end_idx],
            None => after,
        };
    }
    // Windows CF_HTML without markers: skip leading header lines (`Version:...`) before first `<`.
    if html.starts_with("Version:")
        && let Some(tag_start) = html.find('<')
    {
        return &html[tag_start..];
    }
    html
}

pub(super) fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    while i < n {
        if bytes[i] == b'&'
            && let Some(rel_semi) = input[i + 1..].find(';')
            && rel_semi > 0
            && rel_semi <= 12
        {
            let entity = &input[i + 1..i + 1 + rel_semi];
            let decoded = match entity {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" => Some("'".to_string()),
                "nbsp" => Some(" ".to_string()),
                "ndash" => Some("–".to_string()),
                "mdash" => Some("—".to_string()),
                "hellip" => Some("…".to_string()),
                "lsquo" => Some("‘".to_string()),
                "rsquo" => Some("’".to_string()),
                "ldquo" => Some("“".to_string()),
                "rdquo" => Some("”".to_string()),
                "bull" => Some("•".to_string()),
                "copy" => Some("©".to_string()),
                "reg" => Some("®".to_string()),
                "trade" => Some("™".to_string()),
                "times" => Some("×".to_string()),
                "divide" => Some("÷".to_string()),
                "euro" => Some("€".to_string()),
                _ if entity.starts_with('#') => {
                    let code = if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
                        u32::from_str_radix(hex, 16).ok()
                    } else {
                        entity[1..].parse::<u32>().ok()
                    };
                    code.and_then(char::from_u32).map(|ch| {
                        if ch == '\u{00A0}' {
                            " ".to_string()
                        } else {
                            ch.to_string()
                        }
                    })
                }
                _ => None,
            };
            if let Some(rep) = decoded {
                out.push_str(&rep);
                i += rel_semi + 2;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub(super) fn get_html_attr(attrs: &str, name: &str) -> Option<String> {
    let bytes = attrs.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    while i < n {
        while i < n && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= n {
            break;
        }
        let key_start = i;
        while i < n && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' && bytes[i] != b'/' && bytes[i] != b'>' {
            i += 1;
        }
        if i == key_start {
            i += 1;
            continue;
        }
        let key = &attrs[key_start..i];
        while i < n && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut val_raw = "";
        if i < n && bytes[i] == b'=' {
            i += 1;
            while i < n && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < n && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let vstart = i;
                while i < n && bytes[i] != quote {
                    i += 1;
                }
                val_raw = &attrs[vstart..i];
                if i < n {
                    i += 1;
                }
            } else {
                let vstart = i;
                while i < n && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                val_raw = &attrs[vstart..i];
            }
        }
        if key.eq_ignore_ascii_case(name) {
            return Some(decode_html_entities(val_raw));
        }
    }
    None
}

pub(super) fn css_prop<'a>(style: &'a str, prop: &str) -> Option<&'a str> {
    for decl in style.split(';') {
        if let Some((k, v)) = decl.split_once(':')
            && k.trim().eq_ignore_ascii_case(prop)
        {
            return Some(v.trim());
        }
    }
    None
}

pub(super) fn style_font_weight(style: &str) -> Option<bool> {
    let v = css_prop(style, "font-weight")?
        .trim_end_matches("!important")
        .trim()
        .to_ascii_lowercase();
    if v == "bold" || v == "bolder" {
        return Some(true);
    }
    if v == "normal" || v == "lighter" {
        return Some(false);
    }
    if let Ok(num) = v.parse::<u32>() {
        return Some(num >= 600);
    }
    None
}

pub(super) fn style_font_italic(style: &str) -> Option<bool> {
    let v = css_prop(style, "font-style")?
        .trim_end_matches("!important")
        .trim()
        .to_ascii_lowercase();
    if v == "italic" || v == "oblique" || v.starts_with("oblique ") {
        Some(true)
    } else if v == "normal" {
        Some(false)
    } else {
        None
    }
}

pub(super) fn style_line_through(style: &str) -> bool {
    for prop in ["text-decoration", "text-decoration-line"] {
        if let Some(v) = css_prop(style, prop)
            && v.to_ascii_lowercase().contains("line-through")
        {
            return true;
        }
    }
    false
}

pub(super) fn style_is_monospace_editor(style: &str) -> bool {
    let Some(ff) = css_prop(style, "font-family") else {
        return false;
    };
    let low = ff.to_ascii_lowercase();
    let is_mono = low.contains("monospace")
        || low.contains("consolas")
        || low.contains("menlo")
        || low.contains("monaco")
        || low.contains("courier")
        || low.contains("fira code")
        || low.contains("jetbrains mono")
        || low.contains("cascadia")
        || low.contains("sf mono")
        || low.contains("ubuntu mono")
        || low.contains("dejavu sans mono");
    if !is_mono {
        return false;
    }
    css_prop(style, "white-space").is_some_and(|w| w.to_ascii_lowercase().contains("pre"))
        || css_prop(style, "background-color").is_some()
}

pub(super) fn extract_code_lang(attrs: &str) -> Option<String> {
    let cls = get_html_attr(attrs, "class")?;
    for tok in cls.split_whitespace() {
        let low = tok.to_ascii_lowercase();
        let raw = low
            .strip_prefix("language-")
            .or_else(|| low.strip_prefix("lang-"));
        if let Some(lang) = raw {
            let clean: String = lang
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || "+#.-".contains(*c))
                .take(20)
                .collect();
            if !clean.is_empty() && clean != "plaintext" && clean != "text" && clean != "none" {
                return Some(clean);
            }
        }
    }
    None
}

pub(super) fn is_void_html_tag(tag: &str) -> bool {
    matches!(
        tag,
        "br" | "hr" | "img" | "meta" | "link" | "input" | "wbr" | "col" | "area" | "base" | "embed" | "param" | "source" | "track"
    )
}

pub(super) fn is_skip_html_tag(tag: &str) -> bool {
    matches!(tag, "head" | "style" | "script" | "title" | "noscript" | "svg")
}

pub(super) fn wrap_inline_mark(content: &str, marker: &str) -> String {
    if content.trim().is_empty() {
        return content.to_string();
    }
    let lead_len = content.len() - content.trim_start().len();
    let trail_start = content.trim_end().len();
    let lead = &content[..lead_len];
    let inner = &content[lead_len..trail_start];
    let trail = &content[trail_start..];
    format!("{lead}{marker}{inner}{marker}{trail}")
}

pub(super) fn links_match(label: &str, href: &str) -> bool {
    fn norm(s: &str) -> &str {
        let s = s.trim();
        let s = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")).unwrap_or(s);
        let s = s.strip_prefix("mailto:").unwrap_or(s);
        s.trim_end_matches('/')
    }
    norm(label).eq_ignore_ascii_case(norm(href))
}

pub(super) fn trim_trailing_line_spaces(buf: &mut String) {
    while buf.ends_with(' ') || buf.ends_with('\t') {
        buf.pop();
    }
}

pub(super) fn ensure_newline(buf: &mut String) {
    trim_trailing_line_spaces(buf);
    if !buf.is_empty() && !buf.ends_with('\n') {
        buf.push('\n');
    }
}

pub(super) fn ensure_blank_line(buf: &mut String) {
    trim_trailing_line_spaces(buf);
    if buf.is_empty() {
        return;
    }
    if buf.ends_with("\n\n") {
        return;
    }
    if buf.ends_with('\n') {
        buf.push('\n');
    } else {
        buf.push_str("\n\n");
    }
}

pub(super) fn ends_with_list_marker(buf: &str) -> bool {
    let line = buf.rsplit('\n').next().unwrap_or(buf);
    let trimmed = line.trim_start_matches(' ');
    if trimmed == "- " || trimmed == "* " {
        return true;
    }
    let digits = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
    digits > 0 && trimmed.get(digits..) == Some(". ")
}

pub(super) fn collapse_html_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_ws = false;
    for ch in text.chars() {
        if ch.is_ascii_whitespace() || ch == '\u{00A0}' {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

pub(super) fn cleanup_markdown(raw: &str) -> String {
    // Preserve fenced code blocks verbatim while normalizing blank lines and trailing spaces outside them.
    let mut out = String::with_capacity(raw.len());
    let mut in_fence = false;
    let mut consecutive_empty = 0usize;
    let mut started = false;

    for line in raw.split('\n') {
        let trimmed_start = line.trim_start();
        if trimmed_start.starts_with("```") {
            if started {
                out.push('\n');
            }
            out.push_str(line.trim_end());
            in_fence = !in_fence;
            consecutive_empty = 0;
            started = true;
            continue;
        }
        if in_fence {
            if started {
                out.push('\n');
            }
            out.push_str(line);
            started = true;
            continue;
        }
        let clean = line.trim_end_matches([' ', '\t', '\r']);
        if clean.is_empty() {
            if !started {
                continue;
            }
            consecutive_empty += 1;
            if consecutive_empty <= 1 {
                out.push('\n');
            }
        } else {
            if started {
                out.push('\n');
            }
            out.push_str(clean);
            consecutive_empty = 0;
            started = true;
        }
    }
    out.trim_end_matches('\n').to_string()
}
