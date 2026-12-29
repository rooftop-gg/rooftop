//! Markdown parser for chat messages, mirroring `shared/format.ts`:
//! **bold**, *italic* or _italic_, ***bold italic***, __underline__, ~~struck~~, `code`,
//! ```lang code blocks```, `#`/`##`/`###` headings, `-#` subtext, unordered (`-`/`*`) & ordered (`1.`) lists,
//! `>` single-line & `>>>` multi-line blockquotes, and ||spoiler||. No masked links: links always stay visible.
//! Tested on the exact same cases (`shared/format.cases.json`).

use std::ops::Range;

// One file per subject (they were here: what was private is pub(super)).
mod timestamps;
mod code;
mod html;
mod paste;
pub use self::{
    timestamps::*,
    code::*,
    paste::*,
};
use self::{
    html::*,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Bold,
    Italic,
    Underline,
    Strike,
    Spoiler,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Inline {
    Text(String),
    Code(String),
    Marked(Mark, Vec<Inline>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ListItem {
    pub indent: u8,
    pub marker: Option<String>,
    pub children: Vec<Inline>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Block {
    Para(Vec<Inline>),
    Heading { level: u8, children: Vec<Inline> },
    Subtext(Vec<Inline>),
    List { ordered: bool, items: Vec<ListItem> },
    Quote(Vec<Inline>),
    CodeBlock { text: String, lang: Option<String> },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodeTokenKind {
    Keyword,
    String,
    Comment,
    Number,
    Type,
}

const MARKS: [(&str, Mark); 6] = [
    ("**", Mark::Bold),
    ("__", Mark::Underline),
    ("~~", Mark::Strike),
    ("||", Mark::Spoiler),
    ("*", Mark::Italic),
    ("_", Mark::Italic),
];

fn is_word(c: char) -> bool {
    c.is_alphanumeric()
}
fn before(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}
fn after(text: &str, at: usize) -> Option<char> {
    text.get(at..).and_then(|rest| rest.chars().next())
}

/// Where a sign opened at `from` closes: not after a space, not empty, `_` only at a word's end.
fn closing(text: &str, sign: &str, from: usize) -> Option<usize> {
    let one = sign.chars().next()?;
    let mut search = from;
    while let Some(found) = text.get(search..).and_then(|rest| rest.find(sign)) {
        let at = search + found;
        search = at + 1;
        if at == from || before(text, at).is_some_and(char::is_whitespace) {
            continue;
        }
        if sign.len() == 1 && (after(text, at + 1) == Some(one) || before(text, at) == Some(one)) {
            continue;
        }
        if sign == "_" && after(text, at + 1).is_some_and(is_word) {
            continue;
        }
        if before(text, at) == Some('\\') {
            continue;
        }
        return Some(at);
    }
    None
}

fn url_len(rest: &str) -> usize {
    let starts = |head: &str| rest.get(..head.len()).is_some_and(|got| got.eq_ignore_ascii_case(head));
    let scheme = if starts("https://") {
        8
    } else if starts("http://") {
        7
    } else {
        return 0;
    };
    let body = rest[scheme..].find(|c: char| c.is_whitespace() || c == '<' || c == '>').unwrap_or(rest.len() - scheme);
    if body == 0 { 0 } else { scheme + body }
}

/// The signs inside one line (or a quote's lines): links and code are taken as they are.
pub fn inline(text: &str) -> Vec<Inline> {
    let mut out = Vec::new();
    let mut plain = String::new();
    let flush = |plain: &mut String, out: &mut Vec<Inline>| {
        if !plain.is_empty() {
            out.push(Inline::Text(std::mem::take(plain)));
        }
    };
    let mut at = 0usize;
    while at < text.len() {
        let rest = &text[at..];
        let ch = rest.chars().next().unwrap_or(' ');
        if ch == '\\' && after(text, at + 1).is_some_and(|c| "\\*_~|`>#-".contains(c)) {
            plain.push(after(text, at + 1).unwrap_or('\\'));
            at += 2;
            continue;
        }
        let url = url_len(rest);
        if url > 0 && (at == 0 || !before(text, at).is_some_and(is_word)) {
            plain.push_str(&rest[..url]);
            at += url;
            continue;
        }
        if ch == '`' {
            // One backtick opens code; a run of them (an unclosed fence) is written as it is.
            let run = rest.len() - rest.trim_start_matches('`').len();
            if run == 1
                && let Some(end) = text[at + 1..].find('`').map(|i| at + 1 + i)
                && end > at + 1
                && after(text, end + 1) != Some('`')
            {
                flush(&mut plain, &mut out);
                out.push(Inline::Code(text[at + 1..end].to_string()));
                at = end + 1;
                continue;
            }
            plain.push_str(&rest[..run]);
            at += run;
            continue;
        }
        // « ***bold italic*** »: handled before « ** » so the third star is not orphaned.
        if rest.starts_with("***")
            && after(text, at + 3).is_some_and(|c| !c.is_whitespace())
            && let Some(end) = closing(text, "***", at + 3)
        {
            flush(&mut plain, &mut out);
            out.push(Inline::Marked(
                Mark::Bold,
                vec![Inline::Marked(Mark::Italic, inline(&text[at + 3..end]))],
            ));
            at = end + 3;
            continue;
        }
        let mark = MARKS.iter().find(|(sign, _)| rest.starts_with(sign));
        if let Some((sign, kind)) = mark
            && after(text, at + sign.len()).is_some_and(|c| !c.is_whitespace())
            && !(*sign == "_" && at > 0 && before(text, at).is_some_and(is_word))
            && let Some(end) = closing(text, sign, at + sign.len())
        {
            flush(&mut plain, &mut out);
            out.push(Inline::Marked(*kind, inline(&text[at + sign.len()..end])));
            at = end + sign.len();
            continue;
        }
        // A sign that does not close is written as it is, the whole of it.
        let sign = mark.map(|(sign, _)| *sign).unwrap_or(&rest[..ch.len_utf8()]);
        plain.push_str(sign);
        at += sign.len();
    }
    flush(&mut plain, &mut out);
    out
}

/// The code block starting at `start` (its three backticks): its content, its language, and where it ends.
fn fence_at(text: &str, start: usize) -> Option<(Range<usize>, Option<String>, usize)> {
    let open = start + 3;
    let lang_len = text[open..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || "+#.-".contains(*c))
        .take(21)
        .count();
    let (from, lang) = if (1..=20).contains(&lang_len) && text[open + lang_len..].starts_with('\n') {
        (open + lang_len + 1, Some(text[open..open + lang_len].to_string()))
    } else {
        (open, None)
    };
    let end = from + text[from..].find("```")?;
    Some((from..end, lang, end + 3))
}

/// A line's blocks: code blocks first (nothing inside them is read), then headings/subtext/lists/quotes/paragraphs.
pub fn format(text: &str) -> Vec<Block> {
    let mut out = Vec::new();
    let mut at = 0usize;
    let mut search = 0usize;
    while let Some(found) = text.get(search..).and_then(|rest| rest.find("```")) {
        let start = search + found;
        let Some((content, lang, end)) = fence_at(text, start) else {
            search = start + 1;
            continue;
        };
        search = end;
        let inner = &text[content];
        if inner.trim().is_empty() {
            continue;
        }
        lines(text[at..start].strip_suffix('\n').unwrap_or(&text[at..start]), &mut out);
        let inner = inner.strip_prefix('\n').unwrap_or(inner);
        let inner = inner.strip_suffix('\n').unwrap_or(inner);
        out.push(Block::CodeBlock { text: inner.to_string(), lang });
        at = end;
        if text[at..].starts_with('\n') {
            at += 1;
        }
        search = at;
    }
    lines(&text[at..], &mut out);
    out
}

fn parse_heading(line: &str) -> Option<(u8, &str)> {
    let hashes = line.bytes().take_while(|&b| b == b'#').count();
    if (1..=3).contains(&hashes) && line.as_bytes().get(hashes) == Some(&b' ') {
        let rest = &line[hashes + 1..];
        if !rest.is_empty() {
            return Some((hashes as u8, rest));
        }
    }
    None
}

fn parse_subtext(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("-# ")?;
    (!rest.is_empty()).then_some(rest)
}

fn parse_unordered(line: &str) -> Option<(u8, &str)> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    let rest = &line[spaces..];
    let body = rest.strip_prefix("- ").or_else(|| rest.strip_prefix("* "))?;
    (!body.is_empty()).then_some(((spaces / 2).min(3) as u8, body))
}

fn parse_ordered(line: &str) -> Option<(u8, &str, &str)> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    let rest = &line[spaces..];
    let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if !(1..=4).contains(&digits) {
        return None;
    }
    let after_digits = &rest[digits..];
    let body = after_digits.strip_prefix(". ")?;
    if body.is_empty() {
        return None;
    }
    Some(((spaces / 2).min(3) as u8, &rest[..digits + 1], body))
}

fn lines(text: &str, out: &mut Vec<Block>) {
    if text.is_empty() {
        return;
    }
    let mut para: Vec<&str> = Vec::new();
    let mut quote: Vec<&str> = Vec::new();
    let mut list_ordered: Option<bool> = None;
    let mut list_items: Vec<ListItem> = Vec::new();

    let flush_para = |para: &mut Vec<&str>, out: &mut Vec<Block>| {
        if !para.is_empty() {
            out.push(Block::Para(inline(&para.join("\n"))));
            para.clear();
        }
    };
    let flush_quote = |quote: &mut Vec<&str>, out: &mut Vec<Block>| {
        if !quote.is_empty() {
            out.push(Block::Quote(inline(&quote.join("\n"))));
            quote.clear();
        }
    };
    let flush_list = |list_ordered: &mut Option<bool>, list_items: &mut Vec<ListItem>, out: &mut Vec<Block>| {
        if let Some(ordered) = list_ordered.take() {
            if !list_items.is_empty() {
                out.push(Block::List {
                    ordered,
                    items: std::mem::take(list_items),
                });
            }
        }
    };

    let all: Vec<&str> = text.split('\n').collect();
    for (i, &line) in all.iter().enumerate() {
        // Multi-line blockquote: `>>> ` quotes this line and everything remaining.
        if let Some(first) = line.strip_prefix(">>> ") {
            flush_quote(&mut quote, out);
            flush_list(&mut list_ordered, &mut list_items, out);
            flush_para(&mut para, out);
            let mut rest = Vec::with_capacity(all.len() - i);
            rest.push(first);
            rest.extend_from_slice(&all[i + 1..]);
            out.push(Block::Quote(inline(&rest.join("\n"))));
            return;
        }

        if line.starts_with("> ") || line == ">" {
            flush_para(&mut para, out);
            flush_list(&mut list_ordered, &mut list_items, out);
            quote.push(line.get(2..).unwrap_or(""));
            continue;
        }

        if let Some((level, body)) = parse_heading(line) {
            flush_quote(&mut quote, out);
            flush_list(&mut list_ordered, &mut list_items, out);
            flush_para(&mut para, out);
            out.push(Block::Heading {
                level,
                children: inline(body),
            });
            continue;
        }

        if let Some(body) = parse_subtext(line) {
            flush_quote(&mut quote, out);
            flush_list(&mut list_ordered, &mut list_items, out);
            flush_para(&mut para, out);
            out.push(Block::Subtext(inline(body)));
            continue;
        }

        if let Some((indent, body)) = parse_unordered(line) {
            flush_para(&mut para, out);
            flush_quote(&mut quote, out);
            if list_ordered == Some(true) {
                flush_list(&mut list_ordered, &mut list_items, out);
            }
            list_ordered = Some(false);
            list_items.push(ListItem {
                indent,
                marker: None,
                children: inline(body),
            });
            continue;
        }

        if let Some((indent, marker, body)) = parse_ordered(line) {
            flush_para(&mut para, out);
            flush_quote(&mut quote, out);
            if list_ordered == Some(false) {
                flush_list(&mut list_ordered, &mut list_items, out);
            }
            list_ordered = Some(true);
            list_items.push(ListItem {
                indent,
                marker: Some(marker.to_string()),
                children: inline(body),
            });
            continue;
        }

        flush_quote(&mut quote, out);
        flush_list(&mut list_ordered, &mut list_items, out);
        para.push(line);
    }
    flush_quote(&mut quote, out);
    flush_list(&mut list_ordered, &mut list_items, out);
    flush_para(&mut para, out);
}

/// Whether a line holds any sign at all: most do not, and are drawn as they always were.
pub fn has_format(text: &str) -> bool {
    if text.contains(['*', '_', '~', '|', '`', '>', '\\']) {
        return true;
    }
    text.split('\n').any(|line| {
        parse_heading(line).is_some()
            || parse_subtext(line).is_some()
            || parse_unordered(line).is_some()
            || parse_ordered(line).is_some()
    })
}

/// Whether the parsed blocks contain rich block elements that need dedicated layout cards
/// (fenced code blocks, headings, subtext, lists, or blockquotes with a real left bar).
pub fn has_rich_blocks(blocks: &[Block]) -> bool {
    blocks.iter().any(|b| !matches!(b, Block::Para(_)))
}

/// The first and last blocks that hold words, where a message style's frame opens and closes: a code
/// block keeps its own look and is neither, nor is a blank line.
pub fn word_block_ends(blocks: &[Block]) -> (Option<usize>, Option<usize>) {
    let words = |nodes: &[Inline]| !shown_inline(nodes).0.trim().is_empty();
    let has_words = |b: &Block| match b {
        Block::Para(nodes) | Block::Quote(nodes) | Block::Subtext(nodes) => words(nodes),
        Block::Heading { children, .. } => words(children),
        Block::List { items, .. } => items.iter().any(|item| words(&item.children)),
        Block::CodeBlock { .. } => false,
    };
    (blocks.iter().position(has_words), blocks.iter().rposition(has_words))
}

/// How a stretch of the shown words is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Look {
    Mark(Mark),
    Code,
    Quote,
    CodeBlock,
    Heading(u8),
    Subtext,
}

/// Flatten a list of inline nodes to plain text + look ranges (for a single block).
pub fn shown_inline(nodes: &[Inline]) -> (String, Vec<(Range<usize>, Look)>) {
    fn walk(nodes: &[Inline], text: &mut String, looks: &mut Vec<(Range<usize>, Look)>) {
        for node in nodes {
            match node {
                Inline::Text(plain) => text.push_str(plain),
                Inline::Code(code) => {
                    let start = text.len();
                    text.push_str(code);
                    looks.push((start..text.len(), Look::Code));
                }
                Inline::Marked(mark, children) => {
                    let start = text.len();
                    walk(children, text, looks);
                    looks.push((start..text.len(), Look::Mark(*mark)));
                }
            }
        }
    }
    let mut text = String::new();
    let mut looks = Vec::new();
    walk(nodes, &mut text, &mut looks);
    (text, looks)
}

/// The words as shown (signs gone, a « ▎ » before each quoted line) and how each stretch of them is drawn.
pub fn shown(blocks: &[Block]) -> (String, Vec<(Range<usize>, Look)>) {
    let (text, looks, _) = shown_pieces(blocks);
    (text, looks)
}

/// Where a piece drawn on its own (a paragraph, a point of a list, a quote, a code block) lies in the shown
/// text: the `(offset in the piece's own words, offset in the shown text)` start of each of its stretches.
/// A quote has one stretch per line, the shown text putting « ▎ » after each of its line breaks.
pub type Piece = Vec<(usize, usize)>;

/// `shown`, with where each piece lies in it: one piece per paragraph, heading, subtext, quote and code
/// block, one per point of a list. Built as the text is, so every offset is right.
pub fn shown_pieces(blocks: &[Block]) -> (String, Vec<(Range<usize>, Look)>, Vec<Vec<Piece>>) {
    struct Out {
        text: String,
        looks: Vec<(Range<usize>, Look)>,
        piece: Piece,
        local: usize,
    }
    fn walk(nodes: &[Inline], out: &mut Out, quote: bool) {
        for node in nodes {
            match node {
                Inline::Text(plain) => push(out, plain, quote),
                Inline::Code(code) => {
                    let start = out.text.len();
                    push(out, code, quote);
                    out.looks.push((start..out.text.len(), Look::Code));
                }
                Inline::Marked(mark, children) => {
                    let start = out.text.len();
                    walk(children, out, quote);
                    out.looks.push((start..out.text.len(), Look::Mark(*mark)));
                }
            }
        }
    }
    fn push(out: &mut Out, words: &str, quote: bool) {
        if !quote {
            out.text.push_str(words);
            out.local += words.len();
            return;
        }
        for (i, line) in words.split('\n').enumerate() {
            if i > 0 {
                out.text.push_str("\n▎ ");
                out.local += 1;
                out.piece.push((out.local, out.text.len()));
            }
            out.text.push_str(line);
            out.local += line.len();
        }
    }
    fn begin(out: &mut Out) {
        out.local = 0;
        out.piece = vec![(0, out.text.len())];
    }
    fn end(out: &mut Out) -> Piece {
        std::mem::take(&mut out.piece)
    }
    let mut out = Out { text: String::new(), looks: Vec::new(), piece: Vec::new(), local: 0 };
    let mut pieces = Vec::with_capacity(blocks.len());
    for (i, block) in blocks.iter().enumerate() {
        if i > 0 {
            out.text.push('\n');
        }
        let start = out.text.len();
        match block {
            Block::Para(nodes) => {
                begin(&mut out);
                walk(nodes, &mut out, false);
                pieces.push(vec![end(&mut out)]);
            }
            Block::Heading { level, children } => {
                begin(&mut out);
                walk(children, &mut out, false);
                out.looks.push((start..out.text.len(), Look::Heading(*level)));
                pieces.push(vec![end(&mut out)]);
            }
            Block::Subtext(children) => {
                begin(&mut out);
                walk(children, &mut out, false);
                out.looks.push((start..out.text.len(), Look::Subtext));
                pieces.push(vec![end(&mut out)]);
            }
            Block::List { items, .. } => {
                let mut points = Vec::with_capacity(items.len());
                for (j, item) in items.iter().enumerate() {
                    if j > 0 {
                        out.text.push('\n');
                    }
                    for _ in 0..item.indent {
                        out.text.push_str("  ");
                    }
                    if let Some(ref marker) = item.marker {
                        out.text.push_str(marker);
                        out.text.push(' ');
                    } else if item.indent == 0 {
                        out.text.push_str("• ");
                    } else {
                        out.text.push_str("◦ ");
                    }
                    begin(&mut out);
                    walk(&item.children, &mut out, false);
                    points.push(end(&mut out));
                }
                pieces.push(points);
            }
            Block::Quote(nodes) => {
                out.text.push_str("▎ ");
                begin(&mut out);
                walk(nodes, &mut out, true);
                out.looks.push((start..out.text.len(), Look::Quote));
                pieces.push(vec![end(&mut out)]);
            }
            Block::CodeBlock { text: code, .. } => {
                begin(&mut out);
                out.text.push_str(code);
                out.looks.push((start..out.text.len(), Look::CodeBlock));
                pieces.push(vec![end(&mut out)]);
            }
        }
    }
    (out.text, out.looks, pieces)
}

/// Where an offset in a piece's own words falls in the shown text.
pub fn piece_to_shown(piece: &[(usize, usize)], local: usize) -> usize {
    let (l, s) = piece.iter().rev().find(|(l, _)| *l <= local).copied().unwrap_or((0, 0));
    s + (local - l)
}

/// Where an offset of the shown text falls in a piece's own words of `len` bytes (clamped to them).
pub fn shown_to_piece(piece: &[(usize, usize)], len: usize, at: usize) -> usize {
    let Some(i) = piece.iter().rposition(|(_, s)| *s <= at) else {
        return 0;
    };
    let (l, s) = piece[i];
    let next = piece.get(i + 1).map_or(len, |(nl, _)| *nl);
    (l + (at - s)).min(next).min(len)
}

/// The blocks written back as tags, as `shared/format.ts` writes them for the shared cases.
#[cfg(test)]
pub fn markup(blocks: &[Block]) -> String {
    fn of(nodes: &[Inline]) -> String {
        nodes
            .iter()
            .map(|node| match node {
                Inline::Text(text) => text.clone(),
                Inline::Code(text) => format!("<code>{text}</code>"),
                Inline::Marked(mark, children) => {
                    let tag = match mark {
                        Mark::Bold => "bold",
                        Mark::Italic => "italic",
                        Mark::Underline => "underline",
                        Mark::Strike => "strike",
                        Mark::Spoiler => "spoiler",
                    };
                    format!("<{tag}>{}</{tag}>", of(children))
                }
            })
            .collect()
    }
    blocks
        .iter()
        .map(|block| match block {
            Block::Para(nodes) => of(nodes),
            Block::Heading { level, children } => format!("<h{level}>{}</h{level}>", of(children)),
            Block::Subtext(children) => format!("<subtext>{}</subtext>", of(children)),
            Block::List { ordered, items } => {
                let tag = if *ordered { "ol" } else { "ul" };
                let body: String = items
                    .iter()
                    .map(|it| {
                        let mut attrs = String::new();
                        if it.indent > 0 {
                            attrs.push_str(&format!(" indent=\"{}\"", it.indent));
                        }
                        if let Some(ref m) = it.marker {
                            attrs.push_str(&format!(" marker=\"{m}\""));
                        }
                        format!("<li{attrs}>{}</li>", of(&it.children))
                    })
                    .collect();
                format!("<{tag}>{body}</{tag}>")
            }
            Block::Quote(nodes) => format!("<quote>{}</quote>", of(nodes)),
            Block::CodeBlock { text, lang } => match lang {
                Some(lang) => format!("<pre lang=\"{lang}\">{text}</pre>"),
                None => format!("<pre>{text}</pre>"),
            },
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests;
