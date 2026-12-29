//! Standard Unicode emoji shortcode catalog and `:shortcode:` composer autocomplete matcher.
//! Mirrors `shared/emoji-shortcodes.ts`.

use crate::protocol::CustomEmoji;
use std::collections::HashSet;

pub struct StandardEmojiEntry {
    pub code: &'static str,
    pub glyph: &'static str,
}

/// Curated catalog of ~140 most-used standard Unicode emoji shortcodes.
pub const STANDARD_EMOJI_SHORTCODES: &[StandardEmojiEntry] = &[
    // Reactions & faces
    StandardEmojiEntry { code: "fire", glyph: "🔥" },
    StandardEmojiEntry { code: "thumbsup", glyph: "👍" },
    StandardEmojiEntry { code: "+1", glyph: "👍" },
    StandardEmojiEntry { code: "thumbsdown", glyph: "👎" },
    StandardEmojiEntry { code: "-1", glyph: "👎" },
    StandardEmojiEntry { code: "heart", glyph: "❤️" },
    StandardEmojiEntry { code: "joy", glyph: "😂" },
    StandardEmojiEntry { code: "rofl", glyph: "🤣" },
    StandardEmojiEntry { code: "sob", glyph: "😭" },
    StandardEmojiEntry { code: "cry", glyph: "😢" },
    StandardEmojiEntry { code: "smile", glyph: "😄" },
    StandardEmojiEntry { code: "grin", glyph: "😁" },
    StandardEmojiEntry { code: "laughing", glyph: "😆" },
    StandardEmojiEntry { code: "sweat_smile", glyph: "😅" },
    StandardEmojiEntry { code: "wink", glyph: "😉" },
    StandardEmojiEntry { code: "blush", glyph: "😊" },
    StandardEmojiEntry { code: "heart_eyes", glyph: "😍" },
    StandardEmojiEntry { code: "kissing_heart", glyph: "😘" },
    StandardEmojiEntry { code: "thinking", glyph: "🤔" },
    StandardEmojiEntry { code: "sunglasses", glyph: "😎" },
    StandardEmojiEntry { code: "skull", glyph: "💀" },
    StandardEmojiEntry { code: "flushed", glyph: "😳" },
    StandardEmojiEntry { code: "scream", glyph: "😱" },
    StandardEmojiEntry { code: "angry", glyph: "😠" },
    StandardEmojiEntry { code: "rage", glyph: "😡" },
    StandardEmojiEntry { code: "exploding_head", glyph: "🤯" },
    StandardEmojiEntry { code: "mind_blown", glyph: "🤯" },
    StandardEmojiEntry { code: "pleading_face", glyph: "🥺" },
    StandardEmojiEntry { code: "melting_face", glyph: "🫠" },
    StandardEmojiEntry { code: "salute", glyph: "🫡" },
    StandardEmojiEntry { code: "nerd", glyph: "🤓" },
    StandardEmojiEntry { code: "clown", glyph: "🤡" },
    StandardEmojiEntry { code: "cold_face", glyph: "🥶" },
    StandardEmojiEntry { code: "hot_face", glyph: "🥵" },
    StandardEmojiEntry { code: "sleeping", glyph: "😴" },
    StandardEmojiEntry { code: "zzz", glyph: "💤" },
    StandardEmojiEntry { code: "rolling_eyes", glyph: "🙄" },
    StandardEmojiEntry { code: "neutral_face", glyph: "😐" },
    StandardEmojiEntry { code: "expressionless", glyph: "😑" },
    StandardEmojiEntry { code: "smirk", glyph: "😏" },
    StandardEmojiEntry { code: "wink_tongue", glyph: "😜" },
    StandardEmojiEntry { code: "yum", glyph: "😋" },
    StandardEmojiEntry { code: "shrug", glyph: "🤷" },
    StandardEmojiEntry { code: "facepalm", glyph: "🤦" },
    StandardEmojiEntry { code: "ghost", glyph: "👻" },
    StandardEmojiEntry { code: "alien", glyph: "👽" },
    StandardEmojiEntry { code: "robot", glyph: "🤖" },
    StandardEmojiEntry { code: "poop", glyph: "💩" },
    // Hands & gestures
    StandardEmojiEntry { code: "clap", glyph: "👏" },
    StandardEmojiEntry { code: "wave", glyph: "👋" },
    StandardEmojiEntry { code: "pray", glyph: "🙏" },
    StandardEmojiEntry { code: "ok_hand", glyph: "👌" },
    StandardEmojiEntry { code: "muscle", glyph: "💪" },
    StandardEmojiEntry { code: "raised_hands", glyph: "🙌" },
    StandardEmojiEntry { code: "handshake", glyph: "🤝" },
    StandardEmojiEntry { code: "heart_hands", glyph: "🫶" },
    StandardEmojiEntry { code: "fist", glyph: "✊" },
    StandardEmojiEntry { code: "punch", glyph: "👊" },
    StandardEmojiEntry { code: "v", glyph: "✌️" },
    StandardEmojiEntry { code: "metal", glyph: "🤘" },
    StandardEmojiEntry { code: "call_me", glyph: "🤙" },
    StandardEmojiEntry { code: "point_up", glyph: "☝️" },
    StandardEmojiEntry { code: "point_right", glyph: "👉" },
    StandardEmojiEntry { code: "point_left", glyph: "👈" },
    StandardEmojiEntry { code: "point_down", glyph: "👇" },
    StandardEmojiEntry { code: "eyes", glyph: "👀" },
    // Hearts & celebration
    StandardEmojiEntry { code: "100", glyph: "💯" },
    StandardEmojiEntry { code: "party", glyph: "🥳" },
    StandardEmojiEntry { code: "tada", glyph: "🎉" },
    StandardEmojiEntry { code: "confetti_ball", glyph: "🎊" },
    StandardEmojiEntry { code: "sparkles", glyph: "✨" },
    StandardEmojiEntry { code: "star", glyph: "⭐" },
    StandardEmojiEntry { code: "glowing_star", glyph: "🌟" },
    StandardEmojiEntry { code: "crown", glyph: "👑" },
    StandardEmojiEntry { code: "gem", glyph: "💎" },
    StandardEmojiEntry { code: "trophy", glyph: "🏆" },
    StandardEmojiEntry { code: "medal", glyph: "🏅" },
    StandardEmojiEntry { code: "first_place", glyph: "🥇" },
    StandardEmojiEntry { code: "gift", glyph: "🎁" },
    StandardEmojiEntry { code: "balloon", glyph: "🎈" },
    StandardEmojiEntry { code: "broken_heart", glyph: "💔" },
    StandardEmojiEntry { code: "purple_heart", glyph: "💜" },
    StandardEmojiEntry { code: "blue_heart", glyph: "💙" },
    StandardEmojiEntry { code: "green_heart", glyph: "💚" },
    StandardEmojiEntry { code: "yellow_heart", glyph: "💛" },
    StandardEmojiEntry { code: "orange_heart", glyph: "🧡" },
    StandardEmojiEntry { code: "white_heart", glyph: "🤍" },
    StandardEmojiEntry { code: "black_heart", glyph: "🖤" },
    StandardEmojiEntry { code: "boom", glyph: "💥" },
    StandardEmojiEntry { code: "zap", glyph: "⚡" },
    // Symbols & status
    StandardEmojiEntry { code: "check", glyph: "✅" },
    StandardEmojiEntry { code: "white_check_mark", glyph: "✅" },
    StandardEmojiEntry { code: "x", glyph: "❌" },
    StandardEmojiEntry { code: "warning", glyph: "⚠️" },
    StandardEmojiEntry { code: "question", glyph: "❓" },
    StandardEmojiEntry { code: "exclamation", glyph: "❗" },
    StandardEmojiEntry { code: "no_entry", glyph: "⛔" },
    StandardEmojiEntry { code: "prohibited", glyph: "🚫" },
    StandardEmojiEntry { code: "rocket", glyph: "🚀" },
    StandardEmojiEntry { code: "bug", glyph: "🐛" },
    StandardEmojiEntry { code: "wrench", glyph: "🔧" },
    StandardEmojiEntry { code: "hammer", glyph: "🔨" },
    StandardEmojiEntry { code: "gear", glyph: "⚙️" },
    StandardEmojiEntry { code: "lock", glyph: "🔒" },
    StandardEmojiEntry { code: "unlock", glyph: "🔓" },
    StandardEmojiEntry { code: "key", glyph: "🔑" },
    StandardEmojiEntry { code: "shield", glyph: "🛡️" },
    StandardEmojiEntry { code: "bell", glyph: "🔔" },
    StandardEmojiEntry { code: "pin", glyph: "📌" },
    StandardEmojiEntry { code: "link", glyph: "🔗" },
    StandardEmojiEntry { code: "memo", glyph: "📝" },
    StandardEmojiEntry { code: "calendar", glyph: "📅" },
    StandardEmojiEntry { code: "bulb", glyph: "💡" },
    StandardEmojiEntry { code: "package", glyph: "📦" },
    StandardEmojiEntry { code: "hourglass", glyph: "⏳" },
    StandardEmojiEntry { code: "alarm_clock", glyph: "⏰" },
    StandardEmojiEntry { code: "chart", glyph: "📈" },
    StandardEmojiEntry { code: "moneybag", glyph: "💰" },
    // Gaming, audio & tech
    StandardEmojiEntry { code: "video_game", glyph: "🎮" },
    StandardEmojiEntry { code: "joystick", glyph: "🕹️" },
    StandardEmojiEntry { code: "headphones", glyph: "🎧" },
    StandardEmojiEntry { code: "microphone", glyph: "🎤" },
    StandardEmojiEntry { code: "music", glyph: "🎵" },
    StandardEmojiEntry { code: "loudspeaker", glyph: "📢" },
    StandardEmojiEntry { code: "camera", glyph: "📷" },
    StandardEmojiEntry { code: "tv", glyph: "📺" },
    StandardEmojiEntry { code: "laptop", glyph: "💻" },
    StandardEmojiEntry { code: "keyboard", glyph: "⌨️" },
    // Food & drink
    StandardEmojiEntry { code: "coffee", glyph: "☕" },
    StandardEmojiEntry { code: "tea", glyph: "🍵" },
    StandardEmojiEntry { code: "pizza", glyph: "🍕" },
    StandardEmojiEntry { code: "burger", glyph: "🍔" },
    StandardEmojiEntry { code: "fries", glyph: "🍟" },
    StandardEmojiEntry { code: "taco", glyph: "🌮" },
    StandardEmojiEntry { code: "sushi", glyph: "🍣" },
    StandardEmojiEntry { code: "ramen", glyph: "🍜" },
    StandardEmojiEntry { code: "cake", glyph: "🎂" },
    StandardEmojiEntry { code: "cookie", glyph: "🍪" },
    StandardEmojiEntry { code: "popcorn", glyph: "🍿" },
    StandardEmojiEntry { code: "beer", glyph: "🍺" },
    StandardEmojiEntry { code: "wine", glyph: "🍷" },
    StandardEmojiEntry { code: "champagne", glyph: "🍾" },
    // Nature & animals
    StandardEmojiEntry { code: "sun", glyph: "☀️" },
    StandardEmojiEntry { code: "moon", glyph: "🌙" },
    StandardEmojiEntry { code: "rainbow", glyph: "🌈" },
    StandardEmojiEntry { code: "snowflake", glyph: "❄️" },
    StandardEmojiEntry { code: "dog", glyph: "🐶" },
    StandardEmojiEntry { code: "cat", glyph: "🐱" },
    StandardEmojiEntry { code: "fox", glyph: "🦊" },
    StandardEmojiEntry { code: "unicorn", glyph: "🦄" },
    StandardEmojiEntry { code: "dragon", glyph: "🐉" },
    StandardEmojiEntry { code: "penguin", glyph: "🐧" },
    StandardEmojiEntry { code: "bee", glyph: "🐝" },
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShortcodeMatch {
    /// Byte index of the opening `:` in `text`.
    pub start: usize,
    /// Byte index of the cursor in `text` (exclusive).
    pub end: usize,
    /// Lowercased query after `:`, at least 2 ASCII characters.
    pub query: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmojiSuggestion {
    Custom {
        code: String,
        emoji: CustomEmoji,
        insert: String,
    },
    Unicode {
        code: &'static str,
        glyph: &'static str,
        insert: String,
    },
}

impl EmojiSuggestion {
    pub fn code(&self) -> &str {
        match self {
            Self::Custom { code, .. } => code.as_str(),
            Self::Unicode { code, .. } => code,
        }
    }

    pub fn insert_text(&self) -> &str {
        match self {
            Self::Custom { insert, .. } => insert.as_str(),
            Self::Unicode { insert, .. } => insert.as_str(),
        }
    }
}

fn is_query_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'-')
}

fn is_boundary_char(c: char) -> bool {
    c.is_whitespace() || matches!(c, '(' | '[' | '{')
}

/// Detect an active `:shortcode` query immediately before `cursor` (byte offset).
pub fn match_shortcode_query(text: &str, cursor: usize) -> Option<ShortcodeMatch> {
    let mut end = cursor.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    if end < 3 {
        return None;
    }
    let bytes = text.as_bytes();
    let mut i = end;
    while i > 0 {
        i -= 1;
        let b = bytes[i];
        if b == b':' {
            let len = end - (i + 1);
            if !(2..=32).contains(&len) {
                return None;
            }
            if i > 0 {
                let prev = text[..i].chars().next_back()?;
                if !is_boundary_char(prev) {
                    return None;
                }
            }
            let query = text[i + 1..end].to_ascii_lowercase();
            return Some(ShortcodeMatch {
                start: i,
                end,
                query,
            });
        }
        if !is_query_byte(b) {
            return None;
        }
        if end - i > 33 {
            return None;
        }
    }
    None
}

fn rank_match(code: &str, query: &str) -> u8 {
    let lower = code.to_ascii_lowercase();
    if lower == query {
        0
    } else if lower.starts_with(query) {
        1
    } else if lower.contains(query) {
        2
    } else {
        99
    }
}

/// Return matching emoji suggestions for `query`:
/// custom server emojis come first, followed by standard Unicode shortcodes.
pub fn suggest_emojis(
    query: &str,
    custom_emojis: &[CustomEmoji],
    limit: usize,
) -> Vec<EmojiSuggestion> {
    let q = query.trim().to_ascii_lowercase();
    if q.len() < 2 || limit == 0 {
        return Vec::new();
    }

    let mut custom_matches: Vec<(u8, EmojiSuggestion)> = Vec::new();
    for emoji in custom_emojis {
        let rank = rank_match(&emoji.name, &q);
        if rank < 99 {
            custom_matches.push((
                rank,
                EmojiSuggestion::Custom {
                    code: emoji.name.clone(),
                    insert: format!(":{}: ", emoji.name),
                    emoji: emoji.clone(),
                },
            ));
        }
    }
    custom_matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.code().cmp(b.1.code())));

    let mut unicode_matches: Vec<(u8, EmojiSuggestion)> = Vec::new();
    let mut seen_glyphs: HashSet<&'static str> = HashSet::new();
    for entry in STANDARD_EMOJI_SHORTCODES {
        let rank = rank_match(entry.code, &q);
        if rank < 99 {
            if seen_glyphs.contains(entry.glyph) && rank > 0 {
                continue;
            }
            seen_glyphs.insert(entry.glyph);
            unicode_matches.push((
                rank,
                EmojiSuggestion::Unicode {
                    code: entry.code,
                    glyph: entry.glyph,
                    insert: format!("{} ", entry.glyph),
                },
            ));
        }
    }
    unicode_matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.code().cmp(b.1.code())));

    let mut out = Vec::with_capacity(limit.min(custom_matches.len() + unicode_matches.len()));
    for (_, item) in custom_matches {
        if out.len() >= limit {
            break;
        }
        out.push(item);
    }
    for (_, item) in unicode_matches {
        if out.len() >= limit {
            break;
        }
        out.push(item);
    }
    out
}

/// Apply a chosen suggestion into `text`, replacing `[m.start, m.end)` and returning `(next_text, next_cursor)`.
pub fn apply_emoji_suggestion(
    text: &str,
    m: &ShortcodeMatch,
    suggestion: &EmojiSuggestion,
) -> (String, usize) {
    if m.start > m.end
        || m.end > text.len()
        || !text.is_char_boundary(m.start)
        || !text.is_char_boundary(m.end)
    {
        return (text.to_string(), text.len());
    }
    let before = &text[..m.start];
    let after = &text[m.end..];
    let raw_insert = suggestion.insert_text();
    let insert = if after.starts_with(' ') {
        raw_insert.trim_end()
    } else {
        raw_insert
    };
    let mut next = String::with_capacity(before.len() + insert.len() + after.len());
    next.push_str(before);
    next.push_str(insert);
    next.push_str(after);
    (next, before.len() + insert.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_custom(name: &str) -> CustomEmoji {
        CustomEmoji {
            id: format!("e_{name}"),
            name: name.to_string(),
            file_id: format!("f_{name}"),
            created_by: "u1".to_string(),
            created_at: 1,
        }
    }

    #[test]
    fn matches_shortcode_at_start_and_after_space() {
        let m = match_shortcode_query(":fi", 3).unwrap();
        assert_eq!(m.start, 0);
        assert_eq!(m.end, 3);
        assert_eq!(m.query, "fi");

        let m2 = match_shortcode_query("hello :rock", 11).unwrap();
        assert_eq!(m2.start, 6);
        assert_eq!(m2.end, 11);
        assert_eq!(m2.query, "rock");
    }

    #[test]
    fn ignores_short_queries_and_urls_and_times() {
        assert!(match_shortcode_query(":f", 2).is_none());
        assert!(match_shortcode_query("https://rooftop.gg", 8).is_none());
        assert!(match_shortcode_query("12:30", 5).is_none());
        assert!(match_shortcode_query("foo:bar", 7).is_none());
    }

    #[test]
    fn custom_emojis_rank_before_unicode() {
        let custom = vec![sample_custom("fire_dance"), sample_custom("party_parrot")];
        let results = suggest_emojis("fi", &custom, 8);
        assert!(!results.is_empty());
        assert!(matches!(&results[0], EmojiSuggestion::Custom { code, .. } if code == "fire_dance"));
        assert!(results.iter().any(|s| matches!(s, EmojiSuggestion::Unicode { code: "fire", glyph: "🔥", .. })));
    }

    #[test]
    fn applies_suggestion_cleanly() {
        let m = match_shortcode_query("gg :fi", 6).unwrap();
        let sugg = EmojiSuggestion::Unicode {
            code: "fire",
            glyph: "🔥",
            insert: "🔥 ".to_string(),
        };
        let (next, cur) = apply_emoji_suggestion("gg :fi", &m, &sugg);
        assert_eq!(next, "gg 🔥 ");
        assert_eq!(cur, next.len());
    }
}
