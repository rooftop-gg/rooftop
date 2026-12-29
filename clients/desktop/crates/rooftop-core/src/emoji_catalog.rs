//! Searchable Unicode 16.0 emoji catalog loaded from the single shared source of truth
//! (`shared/emoji-catalog.json`, 1,906 emojis across 9 standard categories with pre-normalized FR + EN keywords).

use std::sync::LazyLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmojiEntry {
    pub glyph: String,
    /// Space-separated, lowercase ASCII-folded FR + EN search keywords.
    pub keywords: String,
}

#[derive(Debug, Clone)]
pub struct EmojiCategory {
    pub id: String,
    pub icon: String,
    pub fr: String,
    pub en: String,
    pub emojis: Vec<EmojiEntry>,
}

type RawCategory = (String, String, String, String, Vec<(String, String)>);

const CATALOG_JSON: &str = include_str!("../../../../../shared/emoji-catalog.json");

pub static EMOJI_CATEGORIES: LazyLock<Vec<EmojiCategory>> = LazyLock::new(|| {
    let raw: Vec<RawCategory> =
        serde_json::from_str(CATALOG_JSON).expect("valid shared/emoji-catalog.json");
    raw.into_iter()
        .map(|(id, icon, fr, en, entries)| EmojiCategory {
            id,
            icon,
            fr,
            en,
            emojis: entries
                .into_iter()
                .map(|(glyph, keywords)| EmojiEntry { glyph, keywords })
                .collect(),
        })
        .collect()
});

/// Normalize a search string for accent-insensitive, case-insensitive matching.
pub fn normalize_search(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.trim().chars() {
        for lc in ch.to_lowercase() {
            match lc {
                'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => out.push('a'),
                'ç' => out.push('c'),
                'è' | 'é' | 'ê' | 'ë' => out.push('e'),
                'ì' | 'í' | 'î' | 'ï' => out.push('i'),
                'ñ' => out.push('n'),
                'ò' | 'ó' | 'ô' | 'õ' | 'ö' => out.push('o'),
                'ù' | 'ú' | 'û' | 'ü' => out.push('u'),
                'ý' | 'ÿ' => out.push('y'),
                'œ' => out.push_str("oe"),
                'æ' => out.push_str("ae"),
                ':' | '_' | '-' => out.push(' '),
                other => out.push(other),
            }
        }
    }
    out
}

/// Search the Unicode emoji catalog by FR/EN keywords or raw glyph.
/// Exact primary-keyword hits are ranked first, followed by other exact keyword hits,
/// prefix hits, and substring hits.
pub fn search_unicode_emojis(query: &str) -> Vec<&'static EmojiEntry> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let norm_q = normalize_search(trimmed);
    let tokens: Vec<&str> = norm_q.split_whitespace().collect();

    let mut ranked: Vec<(u8, usize, &'static EmojiEntry)> = Vec::new();
    let mut seq = 0usize;
    for cat in EMOJI_CATEGORIES.iter() {
        for entry in &cat.emojis {
            seq += 1;
            if entry.glyph == trimmed {
                ranked.push((0, seq, entry));
                continue;
            }
            if tokens.is_empty() {
                continue;
            }
            // Catalog keywords are pre-normalized lowercase ASCII space-separated words.
            let kw = entry.keywords.as_str();
            let all_match = tokens
                .iter()
                .all(|tok| entry.glyph.contains(*tok) || kw.contains(*tok));
            if !all_match {
                continue;
            }
            let first_word = kw.split_whitespace().next();
            let rank = if tokens.len() == 1 && first_word == Some(tokens[0]) {
                1
            } else if tokens.len() == 1 && kw.split_whitespace().any(|w| w == tokens[0]) {
                2
            } else if tokens
                .iter()
                .all(|tok| kw.split_whitespace().any(|w| w.starts_with(tok)))
            {
                3
            } else {
                4
            };
            ranked.push((rank, seq, entry));
        }
    }
    ranked.sort_by_key(|&(rank, idx, _)| (rank, idx));
    ranked.into_iter().map(|(_, _, e)| e).collect()
}

/// Check if a custom server emoji name matches the user's search query.
/// Accepts optional leading/trailing `:` (e.g., `:pepe:` or `pepe`).
pub fn matches_custom_emoji_query(name: &str, query: &str) -> bool {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return true;
    }
    let norm_q = normalize_search(trimmed);
    let tokens: Vec<&str> = norm_q.split_whitespace().collect();
    if tokens.is_empty() {
        return true;
    }
    let norm_name = normalize_search(name);
    let compact_name = norm_name.replace(' ', "");
    tokens
        .iter()
        .all(|tok| norm_name.contains(*tok) || compact_name.contains(*tok))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn emoji_catalog_has_apple_iso_unicode_16_entries() {
        assert_eq!(EMOJI_CATEGORIES.len(), 9);
        let mut total = 0usize;
        let mut seen = HashSet::new();
        for cat in EMOJI_CATEGORIES.iter() {
            assert!(!cat.id.is_empty());
            assert!(!cat.icon.is_empty());
            assert!(!cat.fr.is_empty());
            assert!(!cat.en.is_empty());
            assert!(!cat.emojis.is_empty());
            for entry in &cat.emojis {
                assert!(!entry.glyph.is_empty());
                assert!(
                    !entry.keywords.trim().is_empty(),
                    "missing keywords for {}",
                    entry.glyph
                );
                assert!(
                    entry
                        .keywords
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b' '),
                    "keywords must be pre-normalized lowercase ASCII for {}: {:?}",
                    entry.glyph,
                    entry.keywords
                );
                assert!(
                    seen.insert(entry.glyph.as_str()),
                    "duplicate emoji in catalog: {}",
                    entry.glyph
                );
                total += 1;
            }
        }
        assert!(
            total >= 1800,
            "expected full Unicode 16 catalog (>= 1800 emojis), got {total}"
        );
        for required in ["🫠", "🫡", "🫶", "🩷", "🐦‍🔥", "🇫🇷", "🇵🇹", "🐉", "🎮", "✈️", "🍕", "🪉"] {
            assert!(seen.contains(required), "missing Apple staple emoji {required}");
        }
    }

    #[test]
    fn emoji_search_matches_french_and_english_keywords() {
        let fire_fr = search_unicode_emojis("feu");
        assert!(fire_fr.iter().any(|e| e.glyph == "🔥"));
        assert_eq!(fire_fr[0].glyph, "🔥");

        let fire_en = search_unicode_emojis("fire");
        assert!(fire_en.iter().any(|e| e.glyph == "🔥"));

        let laugh_fr = search_unicode_emojis("mdr");
        assert!(laugh_fr.iter().any(|e| e.glyph == "😂"));

        let heart_accent = search_unicode_emojis("cœur");
        assert!(heart_accent.iter().any(|e| e.glyph == "❤️"));

        let heart_plain = search_unicode_emojis("coeur bleu");
        assert!(heart_plain.iter().any(|e| e.glyph == "💙"));
        assert!(!heart_plain.iter().any(|e| e.glyph == "❤️"));

        let party = search_unicode_emojis("fête");
        assert!(party.iter().any(|e| e.glyph == "🥳"));
        assert!(party.iter().any(|e| e.glyph == "🎉"));

        let portugal = search_unicode_emojis("portugal");
        assert_eq!(portugal[0].glyph, "🇵🇹");

        let france = search_unicode_emojis("france");
        assert!(france.iter().any(|e| e.glyph == "🇫🇷"));
    }

    #[test]
    fn emoji_search_matches_raw_glyph_and_custom_names() {
        let direct = search_unicode_emojis("🚀");
        assert!(!direct.is_empty());
        assert_eq!(direct[0].glyph, "🚀");

        assert!(matches_custom_emoji_query("pepe_hyped", "pepe"));
        assert!(matches_custom_emoji_query("pepe_hyped", ":pepe:"));
        assert!(matches_custom_emoji_query("pepe_hyped", "PEPE hyped"));
        assert!(!matches_custom_emoji_query("pepe_hyped", "cat"));
    }
}
