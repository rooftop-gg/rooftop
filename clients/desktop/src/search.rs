//! Where a search's words are in a message, to light them up (`shared/search.ts:searchHits`): whole words only, upper
//! or lower case, with or without accents; a phrase is its words in order.

use std::ops::Range;

fn fold_char(ch: char) -> String {
    crate::ui::fold_mention_str(&ch.to_string())
}

fn is_word(ch: Option<char>) -> bool {
    ch.is_some_and(char::is_alphanumeric)
}

/// Byte ranges of `text` where the words match, in order, not overlapping.
/// When `allow_prefix` is true, unquoted words also match word prefixes and camelCase/filename sub-tokens.
pub fn search_hits(text: &str, words: &[String], allow_prefix: bool) -> Vec<Range<usize>> {
    // The text folded, each folded char with the byte where its own char starts.
    let mut folded: Vec<char> = Vec::new();
    let mut from: Vec<usize> = Vec::new();
    for (at, ch) in text.char_indices() {
        for f in fold_char(ch).chars() {
            folded.push(f);
            from.push(at);
        }
    }
    let end_of = |i: usize| -> usize {
        // The byte after the folded char i: where the next original char starts.
        // Marks that follow it (a decomposed accent) belong to it too.
        let start = from[i];
        let mut end = start;
        for (k, c) in text[start..].char_indices() {
            if k > 0 && !('\u{0300}'..='\u{036f}').contains(&c) {
                break;
            }
            end = start + k + c.len_utf8();
        }
        end
    };
    let is_camel_start = |idx: usize| -> bool {
        if idx == 0 {
            return false;
        }
        let orig_at = text[from[idx]..].chars().next();
        let orig_prev = text[from[idx - 1]..].chars().next();
        matches!(
            (orig_prev, orig_at),
            (Some(p), Some(a)) if (p.is_lowercase() || p.is_numeric()) && a.is_uppercase()
        )
    };
    let mut hits: Vec<Range<usize>> = Vec::new();
    for word in words {
        let tokens: Vec<Vec<char>> = fold_char_str(word)
            .split(|c: char| !c.is_alphanumeric())
            .filter(|t| !t.is_empty())
            .map(|t| t.chars().collect())
            .collect();
        if tokens.is_empty() {
            continue;
        }
        let mut i = 0;
        while i < folded.len() {
            if let Some(end) = match_phrase(&folded, i, &tokens) {
                let left_ok = i == 0
                    || !is_word(folded.get(i - 1).copied())
                    || (allow_prefix && is_camel_start(i));
                let right_ok = allow_prefix || !is_word(folded.get(end).copied());
                if left_ok && right_ok {
                    hits.push(from[i]..end_of(end - 1));
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
    }
    hits.sort_by_key(|r| r.start);
    let mut out: Vec<Range<usize>> = Vec::new();
    for hit in hits {
        if let Some(last) = out.last_mut()
            && hit.start < last.end
        {
            last.end = last.end.max(hit.end);
        } else {
            out.push(hit);
        }
    }
    out
}

fn fold_char_str(s: &str) -> String {
    crate::ui::fold_mention_str(s)
}

/// The phrase's tokens from `at`, anything that is not a word between them: where it ends.
fn match_phrase(folded: &[char], at: usize, tokens: &[Vec<char>]) -> Option<usize> {
    let mut i = at;
    for (k, token) in tokens.iter().enumerate() {
        if k > 0 {
            let gap = i;
            while i < folded.len() && !folded[i].is_alphanumeric() {
                i += 1;
            }
            if i == gap {
                return None;
            }
        }
        if folded.len() < i + token.len() || folded[i..i + token.len()] != token[..] {
            return None;
        }
        i += token.len();
    }
    Some(i)
}

/// What kind of autocomplete dropdown should appear for the current search input.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SearchSuggestKind {
    Empty,
    Member { key: String, query: String },
    Channel { key: String, query: String },
    Has { key: String, query: String },
    Pinned { key: String, query: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchSuggestContext {
    pub kind: SearchSuggestKind,
    pub replace_start: usize,
    pub replace_end: usize,
}

/// Inspect the active filter token at `cursor` (byte offset, clamped to a valid char boundary)
/// to power search filter autocomplete.
pub fn search_autocomplete_context(input: &str, cursor: usize) -> Option<SearchSuggestContext> {
    if input.trim().is_empty() {
        return Some(SearchSuggestContext {
            kind: SearchSuggestKind::Empty,
            replace_start: 0,
            replace_end: input.len(),
        });
    }
    let mut pos = cursor.min(input.len());
    while pos > 0 && !input.is_char_boundary(pos) {
        pos -= 1;
    }
    let before = &input[..pos];
    // Find the start of the active token: either the last whitespace outside an open quote,
    // or specifically scan backward to find `<letters>:` at a token boundary.
    let token_start = find_filter_token_start(before)?;
    let token = &before[token_start..];
    let colon = token.find(':')?;
    let raw_key = &token[..colon];
    if raw_key.is_empty() || !raw_key.chars().all(char::is_alphabetic) {
        return None;
    }
    let after_colon = &token[colon + 1..];
    let raw_value = if let Some(quoted) = after_colon.strip_prefix('"') {
        if quoted.contains('"') {
            return None;
        }
        quoted
    } else {
        if after_colon.chars().any(char::is_whitespace) {
            return None;
        }
        after_colon
    };
    let folded_key = fold_char_str(raw_key);
    let kind = match folded_key.as_str() {
        "de" | "from" | "mentions" | "mention" | "mentionne" => SearchSuggestKind::Member {
            key: raw_key.to_string(),
            query: raw_value.strip_prefix('@').unwrap_or(raw_value).to_string(),
        },
        "dans" | "in" => SearchSuggestKind::Channel {
            key: raw_key.to_string(),
            query: raw_value.strip_prefix('#').unwrap_or(raw_value).to_string(),
        },
        "avec" | "has" => SearchSuggestKind::Has {
            key: raw_key.to_string(),
            query: raw_value.to_string(),
        },
        "pinned" | "epingle" | "epingles" => SearchSuggestKind::Pinned {
            key: raw_key.to_string(),
            query: raw_value.to_string(),
        },
        _ => return None,
    };
    Some(SearchSuggestContext {
        kind,
        replace_start: token_start,
        replace_end: pos,
    })
}

fn find_filter_token_start(before: &str) -> Option<usize> {
    // Check if we're inside an unclosed `key:"...` first.
    let mut quote_count = 0usize;
    let mut last_quote = None;
    for (idx, ch) in before.char_indices() {
        if ch == '"' {
            quote_count += 1;
            last_quote = Some(idx);
        }
    }
    if quote_count % 2 == 1
        && let Some(q_idx) = last_quote
        && q_idx > 0
        && before.as_bytes()[q_idx - 1] == b':'
    {
        let prefix = &before[..q_idx - 1];
        let start = prefix
            .char_indices()
            .rev()
            .find(|(_, c)| c.is_whitespace())
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        return Some(start);
    }
    let start = before
        .char_indices()
        .rev()
        .find(|(_, c)| c.is_whitespace())
        .map(|(i, c)| i + c.len_utf8())
        .unwrap_or(0);
    Some(start)
}

/// Quote a filter value if it contains whitespace.
pub fn format_filter_value(value: &str) -> String {
    if value.chars().any(char::is_whitespace) {
        format!("\"{}\"", value.replace('"', ""))
    } else {
        value.to_string()
    }
}

/// Replace `[replace_start..replace_end]` in `input` with `insert` and return `(next_text, next_cursor)`.
pub fn apply_search_suggestion(
    input: &str,
    replace_start: usize,
    replace_end: usize,
    insert: &str,
) -> (String, usize) {
    let start = replace_start.min(input.len());
    let end = replace_end.min(input.len()).max(start);
    let head = &input[..start];
    let tail = &input[end..];
    let needs_space = !insert.ends_with(':')
        && !insert.ends_with(' ')
        && (tail.is_empty() || !tail.chars().next().is_some_and(char::is_whitespace));
    let mut out = String::with_capacity(head.len() + insert.len() + tail.len() + 1);
    out.push_str(head);
    out.push_str(insert);
    if needs_space {
        out.push(' ');
    }
    let cursor = out.len();
    out.push_str(tail);
    (out, cursor)
}

#[cfg(test)]
mod tests {
    use super::{
        apply_search_suggestion, format_filter_value, search_autocomplete_context, search_hits,
        SearchSuggestContext, SearchSuggestKind,
    };

    fn lit(text: &str, words: &[&str]) -> Vec<String> {
        let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
        search_hits(text, &words, false).into_iter().map(|r| text[r].to_string()).collect()
    }

    fn lit_prefix(text: &str, words: &[&str]) -> Vec<String> {
        let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
        search_hits(text, &words, true).into_iter().map(|r| text[r].to_string()).collect()
    }

    #[test]
    fn whole_words_case_and_accents_aside() {
        let text = "Le gutter, pas le gut. GUT ! Élève et eleve.";
        assert_eq!(lit(text, &["gut"]), vec!["gut", "GUT"]);
        assert_eq!(lit(text, &["élève"]), vec!["Élève", "eleve"]);
    }

    #[test]
    fn a_phrase_in_its_order() {
        let text = "Ma pierre de foyer, et foyer de pierre.";
        assert_eq!(lit(text, &["pierre de foyer"]), vec!["pierre de foyer"]);
    }

    #[test]
    fn prefix_and_filename_camelcase_highlighting() {
        let text = "mon_doc_v2.pdf et myDoc.md et documentation";
        assert_eq!(lit_prefix(text, &["doc"]), vec!["doc", "Doc", "doc"]);
    }

    #[test]
    fn autocomplete_detects_filters_and_applies_suggestions() {
        assert_eq!(
            search_autocomplete_context("", 0),
            Some(SearchSuggestContext { kind: SearchSuggestKind::Empty, replace_start: 0, replace_end: 0 })
        );
        assert_eq!(
            search_autocomplete_context("raid from:@Ze", "raid from:@Ze".len()),
            Some(SearchSuggestContext {
                kind: SearchSuggestKind::Member { key: "from".into(), query: "Ze".into() },
                replace_start: 5,
                replace_end: 13,
            })
        );
        assert_eq!(
            search_autocomplete_context("mentionne:Al", "mentionne:Al".len()),
            Some(SearchSuggestContext {
                kind: SearchSuggestKind::Member { key: "mentionne".into(), query: "Al".into() },
                replace_start: 0,
                replace_end: 12,
            })
        );
        assert_eq!(
            search_autocomplete_context("dans:#Lob", "dans:#Lob".len()),
            Some(SearchSuggestContext {
                kind: SearchSuggestKind::Channel { key: "dans".into(), query: "Lob".into() },
                replace_start: 0,
                replace_end: 9,
            })
        );
        assert_eq!(
            search_autocomplete_context("avec:vid", "avec:vid".len()),
            Some(SearchSuggestContext {
                kind: SearchSuggestKind::Has { key: "avec".into(), query: "vid".into() },
                replace_start: 0,
                replace_end: 8,
            })
        );
        assert_eq!(
            search_autocomplete_context("épinglé:", "épinglé:".len()),
            Some(SearchSuggestContext {
                kind: SearchSuggestKind::Pinned { key: "épinglé".into(), query: "".into() },
                replace_start: 0,
                replace_end: "épinglé:".len(),
            })
        );
        assert_eq!(search_autocomplete_context("hello world", 11), None);

        assert_eq!(format_filter_value("Liam"), "Liam");
        assert_eq!(format_filter_value("Jean Pierre"), "\"Jean Pierre\"");
        let (next, cursor) = apply_search_suggestion("raid de:Je", 5, 10, "de:\"Jean Pierre\"");
        assert_eq!(next, "raid de:\"Jean Pierre\" ");
        assert_eq!(cursor, next.len());
        let (prefix_next, prefix_cursor) = apply_search_suggestion("", 0, 0, "de:");
        assert_eq!(prefix_next, "de:");
        assert_eq!(prefix_cursor, 3);
    }
}
