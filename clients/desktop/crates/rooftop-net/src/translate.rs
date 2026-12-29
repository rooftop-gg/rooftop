//! Chat translation constants, language table, and client-side eligibility rules.
//! Mirrors `shared/translate.ts` so Web, Mobile, and Native Desktop behave identically.

use rooftop_core::i18n::Lang;

pub const TRANSLATE_MAX_CHARS: usize = 1000;
pub const TRANSLATE_BACKFILL_LIMIT: usize = 20;
pub const TRANSLATE_CACHE_MAX_ENTRIES: usize = 2000;
pub const TRANSLATE_SCOPES_MAX: usize = 64;
pub const TRANSLATE_RECENT_MAX: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TranslateLang {
    pub code: &'static str,
    pub native: &'static str,
    pub fr: &'static str,
    pub en: &'static str,
}

pub const TRANSLATE_LANGS: &[TranslateLang] = &[
    TranslateLang { code: "fr", native: "Français", fr: "Français", en: "French" },
    TranslateLang { code: "en", native: "English", fr: "Anglais", en: "English" },
    TranslateLang { code: "es", native: "Español", fr: "Espagnol", en: "Spanish" },
    TranslateLang { code: "pt", native: "Português", fr: "Portugais", en: "Portuguese" },
    TranslateLang { code: "de", native: "Deutsch", fr: "Allemand", en: "German" },
    TranslateLang { code: "it", native: "Italiano", fr: "Italien", en: "Italian" },
    TranslateLang { code: "nl", native: "Nederlands", fr: "Néerlandais", en: "Dutch" },
    TranslateLang { code: "pl", native: "Polski", fr: "Polonais", en: "Polish" },
    TranslateLang { code: "ru", native: "Русский", fr: "Russe", en: "Russian" },
    TranslateLang { code: "uk", native: "Українська", fr: "Ukrainien", en: "Ukrainian" },
    TranslateLang { code: "tr", native: "Türkçe", fr: "Turc", en: "Turkish" },
    TranslateLang { code: "ar", native: "العربية", fr: "Arabe", en: "Arabic" },
    TranslateLang { code: "ja", native: "日本語", fr: "Japonais", en: "Japanese" },
    TranslateLang { code: "ko", native: "한국어", fr: "Coréen", en: "Korean" },
    TranslateLang { code: "zh", native: "中文", fr: "Chinois", en: "Chinese" },
    TranslateLang { code: "hi", native: "हिन्दी", fr: "Hindi", en: "Hindi" },
    TranslateLang { code: "vi", native: "Tiếng Việt", fr: "Vietnamien", en: "Vietnamese" },
    TranslateLang { code: "id", native: "Bahasa Indonesia", fr: "Indonésien", en: "Indonesian" },
];

pub fn normalize_translate_lang(raw: Option<&str>) -> Option<&'static str> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    let base = s
        .split(['-', '_', '.'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    TRANSLATE_LANGS
        .iter()
        .find(|l| l.code == base)
        .map(|l| l.code)
}

fn fold_lang_ascii(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.trim().chars() {
        for lc in ch.to_lowercase() {
            let mapped = match lc {
                'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
                'ç' => 'c',
                'è' | 'é' | 'ê' | 'ë' => 'e',
                'ì' | 'í' | 'î' | 'ï' => 'i',
                'ñ' => 'n',
                'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
                'ù' | 'ú' | 'û' | 'ü' => 'u',
                'ý' | 'ÿ' => 'y',
                other => other,
            };
            out.push(mapped);
        }
    }
    out
}

fn lang_extra_aliases(code: &str) -> &'static [&'static str] {
    match code {
        "pt" => &["br"],
        "uk" => &["ua"],
        "ja" => &["jp"],
        "ko" => &["kr"],
        "zh" => &["cn", "mandarin"],
        "vi" => &["vn"],
        _ => &[],
    }
}

/// Filter allowlisted translation languages by native name, French/English label, code, or alias.
pub fn filter_translate_langs(query: &str) -> Vec<&'static TranslateLang> {
    let q = fold_lang_ascii(query);
    if q.is_empty() {
        return TRANSLATE_LANGS.iter().collect();
    }
    TRANSLATE_LANGS
        .iter()
        .filter(|entry| {
            entry.code.contains(q.as_str())
                || fold_lang_ascii(entry.native).contains(q.as_str())
                || fold_lang_ascii(entry.fr).contains(q.as_str())
                || fold_lang_ascii(entry.en).contains(q.as_str())
                || lang_extra_aliases(entry.code)
                    .iter()
                    .any(|alias| alias.contains(q.as_str()))
        })
        .collect()
}

/// Prepend a validated language code to the bounded MRU recent-languages list.
pub fn push_recent_translate_lang(list: &mut Vec<String>, raw_code: &str) {
    let Some(code) = normalize_translate_lang(Some(raw_code)) else {
        return;
    };
    list.retain(|existing| normalize_translate_lang(Some(existing)) != Some(code));
    list.insert(0, code.to_string());
    list.truncate(TRANSLATE_RECENT_MAX);
}

pub fn translate_lang_info(code: &str) -> Option<&'static TranslateLang> {
    let norm = normalize_translate_lang(Some(code))?;
    TRANSLATE_LANGS.iter().find(|l| l.code == norm)
}

/// Best-effort OS locale language detection (matches Web `navigator.language` fallback).
pub fn system_locale_lang() -> Option<&'static str> {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if trimmed.is_empty()
                || trimmed.eq_ignore_ascii_case("C")
                || trimmed.to_ascii_uppercase().starts_with("C.")
                || trimmed.eq_ignore_ascii_case("POSIX")
            {
                continue;
            }
            if let Some(code) = normalize_translate_lang(Some(trimmed)) {
                return Some(code);
            }
        }
    }
    None
}

pub fn default_translate_target(override_code: Option<&str>, ui_lang: Lang) -> &'static str {
    if let Some(code) = normalize_translate_lang(override_code) {
        return code;
    }
    if let Some(sys) = system_locale_lang() {
        return sys;
    }
    match ui_lang {
        Lang::En => "en",
        Lang::Fr => "fr",
    }
}

/// True when a message has no translatable prose (URLs only, pure emojis/digits/mentions, or > max chars).
/// Matches `shouldSkipAutoTranslate` in `shared/translate.ts`.
pub fn should_skip_auto_translate(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() > TRANSLATE_MAX_CHARS {
        return true;
    }
    // Strip URLs and @mentions word by word, then count Unicode alphabetic characters.
    let mut letters = 0usize;
    for tok in trimmed.split_whitespace() {
        let low = tok.to_ascii_lowercase();
        if low.starts_with("http://") || low.starts_with("https://") {
            continue;
        }
        if let Some(rest) = tok.strip_prefix('@') {
            let is_mention = !rest.is_empty()
                && rest.chars().all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ',' | ':' | '!' | '?')
                });
            if is_mention {
                continue;
            }
        }
        for ch in tok.chars() {
            if ch.is_alphabetic() {
                letters += 1;
                if letters >= 2 {
                    return false;
                }
            }
        }
    }
    letters < 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_locale_codes() {
        assert_eq!(normalize_translate_lang(Some("fr-FR")), Some("fr"));
        assert_eq!(normalize_translate_lang(Some("es_CO.UTF-8")), Some("es"));
        assert_eq!(normalize_translate_lang(Some("PT")), Some("pt"));
        assert_eq!(normalize_translate_lang(Some("xx")), None);
        assert_eq!(normalize_translate_lang(Some("")), None);
        assert_eq!(normalize_translate_lang(None), None);
    }

    #[test]
    fn skips_non_prose_messages() {
        assert!(should_skip_auto_translate(""));
        assert!(should_skip_auto_translate("   "));
        assert!(should_skip_auto_translate("😂😂🔥"));
        assert!(should_skip_auto_translate("https://rooftop.gg/r/abc"));
        assert!(should_skip_auto_translate("@ayk 123 ???"));
        assert!(should_skip_auto_translate(&"a".repeat(TRANSLATE_MAX_CHARS + 1)));

        assert!(!should_skip_auto_translate("Hola parcero!"));
        assert!(!should_skip_auto_translate("gg wp"));
        assert!(!should_skip_auto_translate("こんにちは"));
        assert!(!should_skip_auto_translate("Regarde https://rooftop.gg c'est fou"));
    }

    #[test]
    fn respects_explicit_override() {
        assert_eq!(default_translate_target(Some("es-CO"), Lang::Fr), "es");
        assert_eq!(default_translate_target(Some("ja"), Lang::En), "ja");
    }

    #[test]
    fn filter_and_recent_translate_langs_work_across_scripts_and_aliases() {
        assert_eq!(filter_translate_langs("").len(), TRANSLATE_LANGS.len());
        assert!(filter_translate_langs("jp").iter().any(|l| l.code == "ja"));
        assert!(filter_translate_langs("chinois").iter().any(|l| l.code == "zh"));
        assert!(filter_translate_langs("francais").iter().any(|l| l.code == "fr"));
        assert!(filter_translate_langs("日本語").iter().any(|l| l.code == "ja"));
        assert!(filter_translate_langs("zzzzz").is_empty());

        let mut recent = Vec::new();
        for code in ["es", "ja", "zh", "de", "pt", "ja"] {
            push_recent_translate_lang(&mut recent, code);
        }
        assert_eq!(recent, vec!["ja", "pt", "de", "zh"]);
    }
}
