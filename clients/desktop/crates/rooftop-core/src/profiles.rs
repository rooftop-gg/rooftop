//! User profile and expressive writing styles (mIRC / MSN soul, WCAG-safe rendering).
//! Mirrored 1:1 with `shared/profiles.ts` and verified by `shared/profiles.test.ts`.

use serde::{Deserialize, Serialize};

use crate::theme::{BannerAmbiance, code_rgb, contrast, hsl_rgb, rgb_code, rgb_hsl};

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const PROFILE_NAME_MAX: usize = 32;
pub const PROFILE_MOOD_MAX: usize = 80;
pub const AVATAR_PRESET_COUNT: usize = 32;

pub const DARK_SURFACE_REF: u32 = 0x131317;
pub const LIGHT_SURFACE_REF: u32 = 0xF4F2ED;
pub const TEXT_MIN_CONTRAST: f64 = 4.5;

/// Curated subtle background/surface presets paired cleanly with Rooftop Obsidian and Paper.
/// Kept in exact parity with `PROFILE_BG_PRESETS` in `shared/profiles.ts`.
pub const PROFILE_BG_PRESETS: [(u32, &str, &str); 8] = [
    (0x171429, "Nuit violette", "Violet night"),
    (0x1B160D, "Parchemin", "Parchment"),
    (0x0C1924, "Abysse cyan", "Cyan abyss"),
    (0x1D121A, "Velours rose", "Rose velvet"),
    (0x102019, "Forêt sombre", "Deep forest"),
    (0x231317, "Braise rubis", "Ruby ember"),
    (0x1C1A17, "Bois chaud", "Warm timber"),
    (0x181B22, "Ardoise", "Slate"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ChatFont {
    #[default]
    Modern,
    Chronicle,
    Terminal,
    Msn,
    Impact,
}

impl ChatFont {
    pub const ALL: [ChatFont; 5] = [
        ChatFont::Modern,
        ChatFont::Chronicle,
        ChatFont::Terminal,
        ChatFont::Msn,
        ChatFont::Impact,
    ];

    /// Clean v2 editor fonts (4 readable voices; legacy `Impact` still renders on older messages).
    pub const EDITOR_ALL: [ChatFont; 4] = [
        ChatFont::Modern,
        ChatFont::Chronicle,
        ChatFont::Terminal,
        ChatFont::Msn,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ChatFont::Modern => "modern",
            ChatFont::Chronicle => "chronicle",
            ChatFont::Terminal => "terminal",
            ChatFont::Msn => "msn",
            ChatFont::Impact => "impact",
        }
    }

    pub fn label(self, is_en: bool) -> &'static str {
        match (self, is_en) {
            (ChatFont::Modern, false) => "Moderne",
            (ChatFont::Modern, true) => "Modern",
            (ChatFont::Chronicle, false) => "Chronique",
            (ChatFont::Chronicle, true) => "Chronicle",
            (ChatFont::Terminal, _) => "Terminal",
            (ChatFont::Msn, _) => "MSN",
            (ChatFont::Impact, _) => "Impact",
        }
    }

    /// Full GPUI font with safe cross-platform Latin fallbacks (`Barlow` before `Rooftop Emoji`)
    /// so custom writing styles never drop ASCII digits `0-9` / `#` / `*` into color emoji bitmaps
    /// when an optional OS font face is not installed locally.
    pub fn gpui_font_for_code(self, weight: gpui::FontWeight, lang_code: &str) -> Option<gpui::Font> {
        match self {
            ChatFont::Modern => None,
            ChatFont::Chronicle => Some(crate::theme::rooftop_chat_font(
                "Georgia",
                &["Liberation Serif", "Noto Serif", "Times New Roman"],
                weight,
                lang_code,
            )),
            ChatFont::Terminal => Some(crate::theme::rooftop_chat_font(
                "JetBrains Mono",
                &["Liberation Mono", "Consolas", "Menlo"],
                weight,
                lang_code,
            )),
            ChatFont::Msn => Some(crate::theme::rooftop_chat_font(
                "Trebuchet MS",
                &["Liberation Sans"],
                weight,
                lang_code,
            )),
            ChatFont::Impact => Some(crate::theme::rooftop_chat_font(
                "Anton",
                &["Arial Black"],
                weight,
                lang_code,
            )),
        }
    }

    pub fn gpui_font(self, weight: gpui::FontWeight, lang: crate::i18n::Lang) -> Option<gpui::Font> {
        self.gpui_font_for_code(weight, crate::i18n::active_code(lang))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ChatColorMode {
    #[default]
    Plain,
    Solid,
    AltChar,
    AltWord,
    Gradient,
    Pill,
}

impl ChatColorMode {
    pub const ALL: [ChatColorMode; 6] = [
        ChatColorMode::Plain,
        ChatColorMode::Solid,
        ChatColorMode::AltChar,
        ChatColorMode::AltWord,
        ChatColorMode::Gradient,
        ChatColorMode::Pill,
    ];

    /// Clean v2 editor color rhythms (legacy `AltChar` and `Pill` still render on older messages).
    pub const EDITOR_ALL: [ChatColorMode; 3] = [
        ChatColorMode::Solid,
        ChatColorMode::Gradient,
        ChatColorMode::AltWord,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ChatColorMode::Plain => "plain",
            ChatColorMode::Solid => "solid",
            ChatColorMode::AltChar => "alt_char",
            ChatColorMode::AltWord => "alt_word",
            ChatColorMode::Gradient => "gradient",
            ChatColorMode::Pill => "pill",
        }
    }

    pub fn label(self, is_en: bool) -> &'static str {
        match (self, is_en) {
            (ChatColorMode::Plain, false) => "Standard",
            (ChatColorMode::Plain, true) => "Plain",
            (ChatColorMode::Solid, false) => "Couleur unie",
            (ChatColorMode::Solid, true) => "Solid color",
            (ChatColorMode::AltChar, false) => "1 lettre sur 2",
            (ChatColorMode::AltChar, true) => "Alt letters",
            (ChatColorMode::AltWord, false) => "1 mot sur 2",
            (ChatColorMode::AltWord, true) => "Alt words",
            (ChatColorMode::Gradient, false) => "Dégradé",
            (ChatColorMode::Gradient, true) => "Gradient",
            (ChatColorMode::Pill, false) => "Pastille",
            (ChatColorMode::Pill, true) => "Highlight",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ChatFrame {
    #[default]
    None,
    Guillemets,
    Stars,
    Brackets,
    Slash,
    Quote,
    Bar,
}

impl ChatFrame {
    pub const ALL: [ChatFrame; 7] = [
        ChatFrame::None,
        ChatFrame::Guillemets,
        ChatFrame::Stars,
        ChatFrame::Brackets,
        ChatFrame::Slash,
        ChatFrame::Quote,
        ChatFrame::Bar,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ChatFrame::None => "none",
            ChatFrame::Guillemets => "guillemets",
            ChatFrame::Stars => "stars",
            ChatFrame::Brackets => "brackets",
            ChatFrame::Slash => "slash",
            ChatFrame::Quote => "quote",
            ChatFrame::Bar => "bar",
        }
    }

    pub fn glyphs(self) -> (&'static str, &'static str) {
        match self {
            ChatFrame::None => ("", ""),
            ChatFrame::Guillemets => ("« ", " »"),
            ChatFrame::Stars => ("✦ ", " ✦"),
            ChatFrame::Brackets => ("[ ", " ]"),
            ChatFrame::Slash => ("// ", ""),
            ChatFrame::Quote => ("» ", ""),
            ChatFrame::Bar => (":: ", " ::"),
        }
    }
}

/// Curated 1-click mIRC / MSN / RP style recipes mirrored 1:1 with `shared/profiles.ts::STYLE_PRESETS`.
#[derive(Debug, Clone, Copy)]
pub struct StylePreset {
    pub id: &'static str,
    pub fr: &'static str,
    pub en: &'static str,
    pub color: Option<u32>,
    pub font: Option<ChatFont>,
    pub mode: Option<ChatColorMode>,
    pub color2: Option<&'static str>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub frame: Option<ChatFrame>,
    /// Optional game ID whose achievement unlocks this reward chat style.
    pub reward_game: Option<&'static str>,
}

impl StylePreset {
    pub const ALL: [StylePreset; 9] = [
        StylePreset {
            id: "clean",
            fr: "Sobre",
            en: "Clean",
            color: None,
            font: None,
            mode: None,
            color2: None,
            bold: false,
            italic: false,
            underline: false,
            frame: None,
            reward_game: None,
        },
        StylePreset {
            id: "mirc",
            fr: "mIRC 2002",
            en: "mIRC 2002",
            color: Some(0x14B8A6),
            font: None,
            mode: Some(ChatColorMode::AltWord),
            color2: Some("#3B82F6"),
            bold: true,
            italic: false,
            underline: false,
            frame: Some(ChatFrame::Bar),
            reward_game: None,
        },
        StylePreset {
            id: "msn",
            fr: "MSN Plus!",
            en: "MSN Plus!",
            color: Some(0xEC4899),
            font: Some(ChatFont::Msn),
            mode: Some(ChatColorMode::Gradient),
            color2: Some("#8B5CF6"),
            bold: false,
            italic: true,
            underline: false,
            frame: Some(ChatFrame::Stars),
            reward_game: None,
        },
        StylePreset {
            id: "altchar",
            fr: "1 lettre / 2",
            en: "Alt letters",
            color: Some(0xF59E0B),
            font: None,
            mode: Some(ChatColorMode::AltChar),
            color2: Some("#A78BFA"),
            bold: false,
            italic: false,
            underline: true,
            frame: None,
            reward_game: None,
        },
        StylePreset {
            id: "chronicle",
            fr: "RP Chronique",
            en: "RP Chronicle",
            color: Some(0xEAB308),
            font: Some(ChatFont::Chronicle),
            mode: Some(ChatColorMode::Solid),
            color2: None,
            bold: false,
            italic: false,
            underline: false,
            frame: Some(ChatFrame::Guillemets),
            reward_game: None,
        },
        StylePreset {
            id: "terminal",
            fr: "Terminal //",
            en: "Terminal //",
            color: Some(0x10B981),
            font: Some(ChatFont::Terminal),
            mode: Some(ChatColorMode::Gradient),
            color2: Some("#38BDF8"),
            bold: false,
            italic: false,
            underline: false,
            frame: Some(ChatFrame::Slash),
            reward_game: None,
        },
        StylePreset {
            id: "pill",
            fr: "Surligné",
            en: "Highlight",
            color: None,
            font: None,
            mode: Some(ChatColorMode::Pill),
            color2: None,
            bold: true,
            italic: false,
            underline: false,
            frame: None,
            reward_game: None,
        },
        StylePreset {
            id: "o4b",
            fr: "Out 4 Blood",
            en: "Out 4 Blood",
            color: Some(0xE5DFD3),
            font: None,
            mode: Some(ChatColorMode::Gradient),
            color2: Some("#DC2626"),
            bold: true,
            italic: false,
            underline: false,
            frame: Some(ChatFrame::Slash),
            reward_game: Some("out-4-blood"),
        },
        StylePreset {
            id: "werewolf",
            fr: "Werewolf",
            en: "Werewolf",
            color: Some(0xC7D2FE),
            font: None,
            mode: Some(ChatColorMode::Gradient),
            color2: Some("#6366F1"),
            bold: true,
            italic: false,
            underline: false,
            frame: Some(ChatFrame::Stars),
            reward_game: Some("werewolf"),
        },
    ];

    pub fn to_chat_style(self) -> Option<ChatStyle> {
        ChatStyle {
            font: self.font,
            mode: self.mode,
            colors: None,
            color2: self.color2.map(str::to_string),
            bold: self.bold.then_some(true),
            italic: self.italic.then_some(true),
            underline: self.underline.then_some(true),
            strike: None,
            frame: self.frame,
            prefix: None,
            suffix: None,
            sign_color: None,
            paused: None,
        }
        .cleaned()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ChatStyleView {
    #[default]
    Full,
    Subtle,
    Sober,
}

impl ChatStyleView {
    pub fn as_str(self) -> &'static str {
        match self {
            ChatStyleView::Full => "full",
            ChatStyleView::Subtle => "subtle",
            ChatStyleView::Sober => "sober",
        }
    }

    pub fn from_opt_str(raw: Option<&str>) -> Self {
        match raw {
            Some("sober") => ChatStyleView::Sober,
            Some("subtle") => ChatStyleView::Subtle,
            _ => ChatStyleView::Full,
        }
    }

    fn rank(self) -> u8 {
        match self {
            ChatStyleView::Sober => 0,
            ChatStyleView::Subtle => 1,
            ChatStyleView::Full => 2,
        }
    }

    pub fn label(self, is_en: bool) -> &'static str {
        match (self, is_en) {
            (ChatStyleView::Full, false) => "Complet",
            (ChatStyleView::Full, true) => "Full",
            (ChatStyleView::Subtle, false) => "Subtil",
            (ChatStyleView::Subtle, true) => "Subtle",
            (ChatStyleView::Sober, false) => "Sobre",
            (ChatStyleView::Sober, true) => "Sober",
        }
    }
}

/// Combine reader comfort preference and channel policy: the stricter setting always wins.
pub fn effective_style_view(reader: ChatStyleView, channel_policy: ChatStyleView) -> ChatStyleView {
    if reader.rank() <= channel_policy.rank() {
        reader
    } else {
        channel_policy
    }
}

pub const STYLE_MAX_COLORS: usize = 3;
pub const STYLE_MAX_SAVED: usize = 3;

/// 16 clean typographic symbols for 1-tap prefix/suffix insertion (zero emojis, zero fake badges).
pub const STYLE_SIGN_SYMBOLS: [&str; 16] = [
    "✦", "✧", "»", "«", "~", "•", "|", "/", "[", "]", "‹", "›", "★", "◆", "◈", "→",
];

/// Auto-mirror a single-grapheme prefix into its matching suffix (`«` -> `»`, `✦` -> `✦`).
pub fn mirror_style_sign(sign: &str) -> String {
    match sign {
        "«" => "»",
        "»" => "«",
        "[" => "]",
        "]" => "[",
        "(" => ")",
        ")" => "(",
        "{" => "}",
        "}" => "{",
        "‹" => "›",
        "›" => "‹",
        "<" => ">",
        ">" => "<",
        "/" => "\\",
        "\\" => "/",
        "→" => "←",
        "←" => "→",
        other => other,
    }
    .to_string()
}

fn is_forbidden_sign_char(c: char) -> bool {
    let u = c as u32;
    c.is_control()
        || matches!(c, '@' | '#')
        || (0x200B..=0x200F).contains(&u)
        || (0x202A..=0x202E).contains(&u)
        || (0x2060..=0x206F).contains(&u)
        || u == 0xFEFF
        // Block color/pictographic emoji blocks (keep clean typographic symbols like ✦ ✧ ★ ◆ ◈ →)
        || (0x1F000..=0x1FAFF).contains(&u)
        || (0x231A..=0x231B).contains(&u)
        || (0x23E9..=0x23FA).contains(&u)
        || (0x26A1..=0x26A1).contains(&u)
        || (0x2700..=0x2704).contains(&u)
        || (0xFE0E..=0xFE0F).contains(&u)
}

fn is_combining_mark(c: char) -> bool {
    let u = c as u32;
    (0x0300..=0x036F).contains(&u)
        || (0x1AB0..=0x1AFF).contains(&u)
        || (0x1DC0..=0x1DFF).contains(&u)
        || (0x20D0..=0x20FF).contains(&u)
        || (0xFE20..=0xFE2F).contains(&u)
}

/// Sanitize a custom writing sign: strips controls, invisible/bidi chars, `@`/`#`, and emojis,
/// clamps to 1 visible cluster (max 2 combining marks, max 8 UTF-8 bytes).
pub fn clean_style_sign(raw: &str) -> Option<String> {
    let filtered: String = raw.chars().filter(|&c| !is_forbidden_sign_char(c)).collect();
    let trimmed = filtered.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut out = String::new();
    let mut marks = 0usize;
    let mut started = false;
    for ch in trimmed.chars() {
        if !started {
            if ch.is_whitespace() || is_combining_mark(ch) {
                continue;
            }
            out.push(ch);
            started = true;
        } else if is_combining_mark(ch) {
            marks += 1;
            if marks > 2 {
                return None;
            }
            out.push(ch);
        } else {
            break;
        }
    }
    if out.is_empty() || out.len() > 8 {
        return None;
    }
    Some(out)
}

pub fn clean_style_colors(raw: &[String]) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for item in raw {
        if let Some(hex) = clean_hex_str(item) {
            out.push(hex);
            if out.len() >= STYLE_MAX_COLORS {
                break;
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ChatStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<ChatFont>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<ChatColorMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color2: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<ChatFrame>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suffix: Option<String>,
    #[serde(default, rename = "signColor", skip_serializing_if = "Option::is_none")]
    pub sign_color: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
}

impl ChatStyle {
    pub fn has_saved_style(&self) -> bool {
        self.font.is_some_and(|f| f != ChatFont::Modern)
            || self.mode.is_some_and(|m| m != ChatColorMode::Plain)
            || self.colors.as_ref().is_some_and(|c| !c.is_empty())
            || self.bold == Some(true)
            || self.italic == Some(true)
            || self.underline == Some(true)
            || self.strike == Some(true)
            || self.frame.is_some_and(|f| f != ChatFrame::None)
            || self.prefix.as_deref().is_some_and(|s| !s.is_empty())
            || self.suffix.as_deref().is_some_and(|s| !s.is_empty())
    }

    pub fn is_expressive(&self) -> bool {
        if self.paused == Some(true) {
            return false;
        }
        self.font.is_some_and(|f| f != ChatFont::Modern)
            || self.mode.is_some_and(|m| m != ChatColorMode::Plain)
            || self.bold == Some(true)
            || self.italic == Some(true)
            || self.underline == Some(true)
            || self.strike == Some(true)
            || self.frame.is_some_and(|f| f != ChatFrame::None)
            || self.prefix.as_deref().is_some_and(|s| !s.is_empty())
            || self.suffix.as_deref().is_some_and(|s| !s.is_empty())
    }

    pub fn cleaned(&self) -> Option<ChatStyle> {
        let mut out = ChatStyle::default();
        if let Some(f) = self.font.filter(|&f| f != ChatFont::Modern) {
            out.font = Some(f);
        }
        if let Some(m) = self.mode.filter(|&m| m != ChatColorMode::Plain) {
            out.mode = Some(m);
        }
        if let Some(cols) = self.colors.as_deref().and_then(clean_style_colors) {
            out.colors = Some(cols);
        }
        if let Some(c2) = self.color2.as_deref().and_then(clean_hex_str) {
            out.color2 = Some(c2);
        }
        if self.bold == Some(true) {
            out.bold = Some(true);
        }
        if self.italic == Some(true) {
            out.italic = Some(true);
        }
        if self.underline == Some(true) {
            out.underline = Some(true);
        }
        if self.strike == Some(true) {
            out.strike = Some(true);
        }
        if let Some(fr) = self.frame.filter(|&f| f != ChatFrame::None) {
            out.frame = Some(fr);
        }
        if let Some(pre) = self.prefix.as_deref().and_then(clean_style_sign) {
            out.prefix = Some(pre);
        }
        if let Some(suf) = self.suffix.as_deref().and_then(clean_style_sign) {
            out.suffix = Some(suf);
        }
        if let Some(sc) = self.sign_color.filter(|&i| (i as usize) < STYLE_MAX_COLORS) {
            out.sign_color = Some(sc);
        }
        if self.paused == Some(true) {
            out.paused = Some(true);
        }
        if out.has_saved_style() || out.color2.is_some() || out.sign_color.is_some() || out.paused == Some(true) {
            Some(out)
        } else {
            None
        }
    }
}

/// Resolve the effective 1..3 color palette for a writing style without mutating `profile.color`.
pub fn resolve_style_palette(raw_style: Option<&ChatStyle>, primary_hex: Option<&str>) -> Vec<String> {
    if let Some(cols) = raw_style.and_then(ChatStyle::cleaned).and_then(|s| s.colors) {
        if !cols.is_empty() {
            return cols;
        }
    }
    let p = primary_hex.and_then(clean_hex_str).unwrap_or_else(default_color_hex);
    if let Some(c2) = raw_style.and_then(|s| s.color2.as_deref()).and_then(clean_hex_str) {
        vec![p, c2]
    } else {
        vec![p]
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    #[serde(default, rename = "profileBanner", skip_serializing_if = "Option::is_none")]
    pub profile_banner: Option<String>,
    pub id: String,
    #[serde(default, rename = "default", skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mood: Option<String>,
    #[serde(default = "default_color_hex")]
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<ChatStyle>,
}

fn default_color_hex() -> String {
    BannerAmbiance::default().code()
}

impl Profile {
    pub fn fallback_default(name: String, avatar: Option<String>, mood: Option<String>, color: String) -> Self {
        Self {
            profile_banner: None,
            id: DEFAULT_PROFILE_ID.to_string(),
            is_default: Some(true),
            name,
            avatar,
            mood: mood.filter(|m| !m.trim().is_empty()),
            color: clean_hex_str(&color).unwrap_or_else(default_color_hex),
            style: None,
        }
    }

    pub fn is_default_profile(&self) -> bool {
        self.id == DEFAULT_PROFILE_ID || self.is_default == Some(true)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessagePersona {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<ChatStyle>,
}

impl MessagePersona {
    /// The name it gives the line, if it has one: an encrypted message only brings its style.
    pub fn shown_name(&self) -> Option<&str> {
        Some(self.name.trim()).filter(|name| !name.is_empty())
    }

    /// Someone else than the account itself: without a name it is only a style.
    pub fn is_alt(&self) -> bool {
        self.shown_name().is_some() && self.id.as_deref() != Some(DEFAULT_PROFILE_ID)
    }
}

pub fn parse_hex(raw: &str) -> Option<u32> {
    let s = raw.trim().strip_prefix('#')?;
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(s, 16).ok()
}

pub fn clean_hex_str(raw: &str) -> Option<String> {
    parse_hex(raw).map(hex_string)
}

pub fn hex_string(code: u32) -> String {
    format!("#{:06X}", code & 0xFF_FFFF)
}

pub fn preset_avatar_index(raw: Option<&str>) -> Option<usize> {
    let rest = raw?.trim().strip_prefix("preset:")?;
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let idx: usize = rest.parse().ok()?;
    (idx < AVATAR_PRESET_COUNT).then_some(idx)
}

// ---- Adaptive WCAG contrast engine (exact HSL/RGB math mirrored with shared/profiles.ts) ----

/// Adapt any user-chosen RGB color so foreground text keeps at least 4.5:1 WCAG AA
/// on the reader's active surface (dark Obsidian or light Paper), preserving hue identity.
pub fn adapt_text_color(raw_hex: Option<&str>, is_light: bool, surface: Option<u32>) -> u32 {
    let bg = surface.unwrap_or(if is_light { LIGHT_SURFACE_REF } else { DARK_SURFACE_REF });
    adapt_text_color_on(raw_hex, is_light, &[bg])
}

/// Like `adapt_text_color`, but readable on every one of `surfaces` at once (the worst one decides).
/// An empty list means the theme's reference surface.
pub fn adapt_text_color_on(raw_hex: Option<&str>, is_light: bool, surfaces: &[u32]) -> u32 {
    let reference = [if is_light { LIGHT_SURFACE_REF } else { DARK_SURFACE_REF }];
    let surfaces = if surfaces.is_empty() { &reference[..] } else { surfaces };
    let base = raw_hex.and_then(parse_hex).unwrap_or(BannerAmbiance::default().0);
    let readable = |c: u32| surfaces.iter().all(|&bg| contrast(c, bg) >= TEXT_MIN_CONTRAST);
    if readable(base) {
        return base;
    }
    let (h, s0, l0) = rgb_hsl(code_rgb(base));
    let s = s0.min(1.0);
    if is_light {
        for step in 1..=48 {
            let l = (l0 - step as f64 * 0.02).max(0.06);
            let cand = rgb_code(hsl_rgb(h, s, l));
            if readable(cand) {
                return cand;
            }
        }
        return 0x14141A;
    }
    for step in 1..=48 {
        let l = (l0 + step as f64 * 0.02).min(0.95);
        let cand = rgb_code(hsl_rgb(h, s, l));
        if readable(cand) {
            return cand;
        }
    }
    0xF7F7FA
}

/// Every colour the words of a chat line can sit on, for a theme and a room's own tint: the theme's
/// surfaces, the room tint, the hover, the mention veil (and its hover), and both DM bubbles. Styled
/// text and names are made readable on all of them at once, so no line ever needs its own colour.
/// Mirrored in shared/profiles.ts (`chatTextSurfaces`).
pub fn chat_text_surfaces(t: &crate::theme::ThemeTokens, room_bg: Option<u32>) -> Vec<u32> {
    let mut bases = vec![t.s0, t.s1];
    bases.extend(room_bg);
    let mut out = Vec::with_capacity(bases.len() * 6 + 3);
    for &b in &bases {
        out.push(b);
        out.push(lerp_rgb(b, t.s2, 0xB0 as f64 / 255.0));
        for amber in [0xF59E0B, 0xD97706] {
            out.push(lerp_rgb(b, amber, 0.06));
            out.push(lerp_rgb(b, amber, 0.12));
        }
    }
    out.push(t.s2);
    out.push(lerp_rgb(t.s2, t.accent, 0.13));
    out.push(lerp_rgb(t.s2, t.accent, 0.25));
    out
}

thread_local! {
    static READABLE: std::cell::RefCell<(Vec<u32>, std::collections::HashMap<(u32, bool), u32>)> =
        std::cell::RefCell::new((Vec::new(), std::collections::HashMap::new()));
}

/// `adapt_text_color_on`, remembered per colour for one set of surfaces (one theme and room tint):
/// the set changing (theme or room tint) empties what was remembered.
pub fn readable_on(raw_hex: Option<&str>, is_light: bool, surfaces: &[u32]) -> u32 {
    let key = (raw_hex.and_then(parse_hex).unwrap_or(BannerAmbiance::default().0), is_light);
    READABLE.with(|cell| {
        let mut cache = cell.borrow_mut();
        if cache.0 != surfaces {
            cache.0 = surfaces.to_vec();
            cache.1.clear();
        }
        *cache.1.entry(key).or_insert_with(|| adapt_text_color_on(raw_hex, is_light, surfaces))
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdaptedBgSurface {
    pub bg: u32,
    pub border: u32,
    pub pill_bg: u32,
    pub pill_text: u32,
}

/// Derive a tasteful message/card background tint + border + highlight pill surface,
/// harmonized automatically for dark themes and light Paper.
pub fn adapt_bg_surface(raw_hex: Option<&str>, is_light: bool) -> AdaptedBgSurface {
    let base = raw_hex.and_then(parse_hex).unwrap_or(BannerAmbiance::default().0);
    let hex_str = hex_string(base);
    let (h, s0, _) = rgb_hsl(code_rgb(base));
    let s = (s0 * 0.72).clamp(0.14, 0.55);
    if is_light {
        let bg = rgb_code(hsl_rgb(h, s.min(0.52), 0.94));
        let border = rgb_code(hsl_rgb(h, s.min(0.50), 0.80));
        let pill_bg = rgb_code(hsl_rgb(h, s.min(0.55), 0.89));
        let pill_text = adapt_text_color(Some(&hex_str), true, Some(pill_bg));
        AdaptedBgSurface { bg, border, pill_bg, pill_text }
    } else {
        let bg = rgb_code(hsl_rgb(h, s, 0.11));
        let border = rgb_code(hsl_rgb(h, (s * 1.15).min(0.65), 0.28));
        let pill_bg = rgb_code(hsl_rgb(h, (s * 1.10).min(0.62), 0.17));
        let pill_text = adapt_text_color(Some(&hex_str), false, Some(pill_bg));
        AdaptedBgSurface { bg, border, pill_bg, pill_text }
    }
}

pub fn lerp_rgb(a: u32, b: u32, t: f64) -> u32 {
    let ca = code_rgb(a);
    let cb = code_rgb(b);
    let u = t.clamp(0.0, 1.0);
    rgb_code([
        ca[0] + (cb[0] - ca[0]) * u,
        ca[1] + (cb[1] - ca[1]) * u,
        ca[2] + (cb[2] - ca[2]) * u,
    ])
}

pub fn default_secondary_color(primary_hex: &str) -> String {
    let base = parse_hex(primary_hex).unwrap_or(BannerAmbiance::default().0);
    let (h, s, l) = rgb_hsl(code_rgb(base));
    hex_string(rgb_code(hsl_rgb(
        (h + 52.0) % 360.0,
        s.max(0.55),
        l.clamp(0.45, 0.68),
    )))
}

// ---- Expressive text & RP tokenization ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RpKind {
    Normal,
    Action,
    Ooc,
}

/// Byte-range RP segment over a UTF-8 slice: `(( out of character ))` -> Ooc, `*action*` -> Action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpSpan {
    pub start: usize,
    pub end: usize,
    pub kind: RpKind,
}

pub fn parse_rp_spans(text: &str) -> Vec<RpSpan> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut normal_start = 0;

    while i < len {
        // Check `(( ... ))` without embedded `(`, `)` or `\n`
        if i + 3 < len && bytes[i] == b'(' && bytes[i + 1] == b'(' {
            let mut j = i + 2;
            let mut valid = false;
            while j + 1 < len {
                if bytes[j] == b')' && bytes[j + 1] == b')' {
                    valid = true;
                    break;
                }
                if bytes[j] == b'(' || bytes[j] == b')' || bytes[j] == b'\n' {
                    break;
                }
                j += 1;
            }
            if valid {
                let inner = &text[i + 2..j];
                if !inner.trim().is_empty() {
                    if i > normal_start {
                        out.push(RpSpan { start: normal_start, end: i, kind: RpKind::Normal });
                    }
                    let end = j + 2;
                    out.push(RpSpan { start: i, end, kind: RpKind::Ooc });
                    i = end;
                    normal_start = end;
                    continue;
                }
            }
        }
        // Check `*...*` without embedded `*` or `\n`
        if bytes[i] == b'*' {
            let mut j = i + 1;
            let mut valid = false;
            while j < len {
                if bytes[j] == b'*' {
                    valid = true;
                    break;
                }
                if bytes[j] == b'\n' {
                    break;
                }
                j += 1;
            }
            if valid {
                let inner = &text[i + 1..j];
                if !inner.trim().is_empty() {
                    if i > normal_start {
                        out.push(RpSpan { start: normal_start, end: i, kind: RpKind::Normal });
                    }
                    let end = j + 1;
                    out.push(RpSpan { start: i, end, kind: RpKind::Action });
                    i = end;
                    normal_start = end;
                    continue;
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        i += ch.len_utf8();
    }
    if normal_start < len {
        out.push(RpSpan { start: normal_start, end: len, kind: RpKind::Normal });
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColoredSpan {
    pub start: usize,
    pub end: usize,
    pub color: Option<u32>,
}

pub fn lerp_palette_rgb(colors: &[u32], t: f64) -> u32 {
    if colors.is_empty() {
        return BannerAmbiance::default().0;
    }
    if colors.len() == 1 {
        return colors[0];
    }
    let u = t.clamp(0.0, 1.0);
    let scaled = u * (colors.len() - 1) as f64;
    let idx = (scaled.floor() as usize).min(colors.len() - 2);
    lerp_rgb(colors[idx], colors[idx + 1], scaled - idx as f64)
}

/// Produce byte-range color spans for `text` using a 1..3 color palette.
pub fn colorize_spans_with_palette(
    text: &str,
    base_offset: usize,
    mode: ChatColorMode,
    palette: &[String],
    is_light: bool,
    surfaces: &[u32],
) -> Vec<ColoredSpan> {
    if text.is_empty() {
        return Vec::new();
    }
    if mode == ChatColorMode::Plain {
        return vec![ColoredSpan {
            start: base_offset,
            end: base_offset + text.len(),
            color: None,
        }];
    }
    let adapted: Vec<u32> = if palette.is_empty() {
        vec![readable_on(None, is_light, surfaces)]
    } else {
        palette.iter().map(|hex| readable_on(Some(hex), is_light, surfaces)).collect()
    };
    let c1 = adapted[0];
    if matches!(mode, ChatColorMode::Solid | ChatColorMode::Pill) || adapted.len() == 1 {
        return vec![ColoredSpan {
            start: base_offset,
            end: base_offset + text.len(),
            color: Some(c1),
        }];
    }
    match mode {
        ChatColorMode::AltWord => {
            let mut out = Vec::new();
            let mut wi = 0usize;
            let mut i = 0;
            while i < text.len() {
                let ch = text[i..].chars().next().unwrap();
                let is_ws = ch.is_whitespace();
                let start = i;
                i += ch.len_utf8();
                while i < text.len() {
                    let next = text[i..].chars().next().unwrap();
                    if next.is_whitespace() != is_ws {
                        break;
                    }
                    i += next.len_utf8();
                }
                if is_ws {
                    out.push(ColoredSpan { start: base_offset + start, end: base_offset + i, color: None });
                } else {
                    let color = adapted[wi % adapted.len()];
                    wi += 1;
                    out.push(ColoredSpan { start: base_offset + start, end: base_offset + i, color: Some(color) });
                }
            }
            out
        }
        ChatColorMode::AltChar => {
            let mut out = Vec::new();
            let mut ci = 0usize;
            for (idx, ch) in text.char_indices() {
                let end = idx + ch.len_utf8();
                if ch.is_whitespace() {
                    out.push(ColoredSpan { start: base_offset + idx, end: base_offset + end, color: None });
                } else {
                    let color = adapted[ci % adapted.len()];
                    ci += 1;
                    out.push(ColoredSpan { start: base_offset + idx, end: base_offset + end, color: Some(color) });
                }
            }
            out
        }
        ChatColorMode::Gradient => {
            let visible = text.chars().filter(|c| !c.is_whitespace()).count();
            let denom = visible.saturating_sub(1).max(1) as f64;
            let mut out = Vec::new();
            let mut vi = 0usize;
            for (idx, ch) in text.char_indices() {
                let end = idx + ch.len_utf8();
                if ch.is_whitespace() {
                    out.push(ColoredSpan { start: base_offset + idx, end: base_offset + end, color: None });
                } else {
                    let mixed = hex_string(lerp_palette_rgb(&adapted, vi as f64 / denom));
                    let color = readable_on(Some(&mixed), is_light, surfaces);
                    vi += 1;
                    out.push(ColoredSpan { start: base_offset + idx, end: base_offset + end, color: Some(color) });
                }
            }
            out
        }
        _ => Vec::new(),
    }
}

/// Produce byte-range color spans for `text` (at byte offset `base_offset`), matching `shared/profiles.ts::colorizeRun`.
pub fn colorize_spans(
    text: &str,
    base_offset: usize,
    mode: ChatColorMode,
    primary: &str,
    secondary: &str,
    is_light: bool,
    surfaces: &[u32],
) -> Vec<ColoredSpan> {
    colorize_spans_with_palette(
        text,
        base_offset,
        mode,
        &[primary.to_string(), secondary.to_string()],
        is_light,
        surfaces,
    )
}

/// Canonical resolved rendering contract for one message's `persona.style` under an effective `ChatStyleView`.
/// Mirrored 1:1 with `shared/profiles.ts::resolveStyleForView`, Android `RooftopChatStyle.kt`, and iOS `RooftopChatStyle.swift`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedMessageStyle {
    pub view: ChatStyleView,
    pub expressive: bool,
    pub author_color: Option<u32>,
    pub font: ChatFont,
    pub mode: ChatColorMode,
    pub primary: u32,
    pub secondary: u32,
    pub accent: u32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub frame: ChatFrame,
    pub frame_open: String,
    pub frame_close: String,
    pub frame_color: u32,
    pub pill: Option<AdaptedBgSurface>,
    pub rp: bool,
}

pub fn resolve_style_for_view(
    raw_style: Option<&ChatStyle>,
    primary_hex: Option<&str>,
    view: ChatStyleView,
    is_light: bool,
    surfaces: &[u32],
) -> ResolvedMessageStyle {
    let author_str = primary_hex
        .and_then(clean_hex_str)
        .unwrap_or_else(default_color_hex);
    let author_accent = readable_on(Some(&author_str), is_light, surfaces);
    let cleaned = raw_style.and_then(ChatStyle::cleaned);
    let palette = resolve_style_palette(cleaned.as_ref(), primary_hex);
    let primary_str = palette.first().cloned().unwrap_or_else(|| author_str.clone());
    let primary = parse_hex(&primary_str).unwrap_or(BannerAmbiance::default().0);
    let accent = readable_on(Some(&primary_str), is_light, surfaces);
    let expressive = view != ChatStyleView::Sober
        && cleaned.as_ref().is_some_and(ChatStyle::is_expressive);
    let secondary_str = palette
        .get(1)
        .cloned()
        .or_else(|| cleaned.as_ref().and_then(|s| s.color2.as_deref()).and_then(clean_hex_str))
        .unwrap_or_else(|| default_secondary_color(&primary_str));
    let secondary = parse_hex(&secondary_str).unwrap_or(primary);
    let author_color = (view != ChatStyleView::Sober && primary_hex.is_some()).then_some(author_accent);

    let Some(st) = cleaned.filter(|_| expressive) else {
        return ResolvedMessageStyle {
            view,
            expressive: false,
            author_color,
            font: ChatFont::Modern,
            mode: ChatColorMode::Plain,
            primary,
            secondary,
            accent,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            frame: ChatFrame::None,
            frame_open: String::new(),
            frame_close: String::new(),
            frame_color: accent,
            pill: None,
            rp: false,
        };
    };

    let raw_mode = st.mode.unwrap_or(ChatColorMode::Plain);
    let mode = if view == ChatStyleView::Subtle {
        if raw_mode == ChatColorMode::Plain {
            ChatColorMode::Plain
        } else {
            ChatColorMode::Solid
        }
    } else {
        raw_mode
    };
    let font = if view == ChatStyleView::Full {
        st.font.unwrap_or(ChatFont::Modern)
    } else {
        ChatFont::Modern
    };
    let frame = if view == ChatStyleView::Full {
        st.frame.unwrap_or(ChatFrame::None)
    } else {
        ChatFrame::None
    };
    let has_custom_signs = view == ChatStyleView::Full && (st.prefix.is_some() || st.suffix.is_some());
    let (frame_open, frame_close) = if has_custom_signs {
        (
            st.prefix.as_deref().map(|s| format!("{s} ")).unwrap_or_default(),
            st.suffix.as_deref().map(|s| format!(" {s}")).unwrap_or_default(),
        )
    } else {
        let (o, c) = frame.glyphs();
        (o.to_string(), c.to_string())
    };
    let pill = (view == ChatStyleView::Full && mode == ChatColorMode::Pill)
        .then(|| adapt_bg_surface(Some(&primary_str), is_light));
    let sign_raw_hex = st.sign_color.and_then(|idx| palette.get(idx as usize));
    let frame_color = pill
        .map(|p| p.pill_text)
        .unwrap_or_else(|| {
            sign_raw_hex
                .map(|hex| readable_on(Some(hex), is_light, surfaces))
                .unwrap_or(accent)
        });

    ResolvedMessageStyle {
        view,
        expressive: true,
        author_color,
        font,
        mode,
        primary,
        secondary,
        accent,
        bold: st.bold == Some(true),
        italic: st.italic == Some(true),
        underline: st.underline == Some(true),
        strike: st.strike == Some(true),
        frame,
        frame_open,
        frame_close,
        frame_color,
        pill,
        rp: true,
    }
}

pub fn persona_from_profile(
    profile: &Profile,
    real_handle: &str,
    style_override: Option<Option<&ChatStyle>>,
) -> MessagePersona {
    let chosen_style = match style_override {
        Some(Some(s)) => s.cleaned(),
        Some(None) => None,
        None => profile.style.as_ref().and_then(ChatStyle::cleaned),
    }
    .filter(|s| s.paused != Some(true));
    MessagePersona {
        id: Some(profile.id.clone()),
        name: profile.name.clone(),
        handle: (!real_handle.trim().is_empty()).then(|| real_handle.to_string()),
        avatar: profile.avatar.clone(),
        color: Some(clean_hex_str(&profile.color).unwrap_or_else(default_color_hex)),
        style: chosen_style,
    }
}

#[cfg(test)]
mod tests {

    // Astra (fix/cadres-messages): a colour made readable against one surface failed on another
    // (room tint, DM bubble, mention veil, hover). Every preset colour, in every palette and room
    // tint, keeps at least 4.5:1 on every surface its words can sit on.
    #[test]
    fn chat_text_is_readable_on_every_surface_of_every_palette_and_room_tint() {
        use crate::theme::{PaletteId, ThemeTokens};
        let mut colours: Vec<String> = vec![hex_string(BannerAmbiance::default().0)];
        for p in StylePreset::ALL {
            if let Some(c) = p.color {
                colours.push(hex_string(c));
                colours.push(default_secondary_color(&hex_string(c)));
            }
            colours.extend(p.color2.map(str::to_string));
        }
        for pal in [PaletteId::Obsidian, PaletteId::Onyx, PaletteId::Sumi, PaletteId::Ruri, PaletteId::Hinoki, PaletteId::Paper] {
            let t = ThemeTokens::for_palette(pal);
            let tints = std::iter::once(None).chain(PROFILE_BG_PRESETS.iter().map(|(hex, _, _)| Some(adapt_bg_surface(Some(&hex_string(*hex)), t.is_light).bg)));
            for room in tints {
                let surfaces = chat_text_surfaces(&t, room);
                for c in &colours {
                    let shown = readable_on(Some(c), t.is_light, &surfaces);
                    for &bg in &surfaces {
                        let ratio = contrast(shown, bg);
                        assert!(ratio >= TEXT_MIN_CONTRAST, "{pal:?} room {room:06X?} {c} on {bg:06X}: {ratio:.2}:1");
                    }
                }
            }
        }
    }

    // A room changing its tint, with no new line, changes the colour of the words already there.
    #[test]
    fn a_new_room_tint_changes_the_colour_without_a_new_line() {
        use crate::theme::{PaletteId, ThemeTokens};
        let t = ThemeTokens::for_palette(PaletteId::Onyx);
        let plain = chat_text_surfaces(&t, None);
        let forest = chat_text_surfaces(&t, Some(adapt_bg_surface(Some("#102019"), false).bg));
        let before = readable_on(Some("#F7419B"), false, &plain);
        let after = readable_on(Some("#F7419B"), false, &forest);
        assert_ne!(before, after);
        assert!(forest.iter().all(|&bg| contrast(after, bg) >= TEXT_MIN_CONTRAST));
        assert_eq!(readable_on(Some("#F7419B"), false, &plain), before);
    }
    use super::*;

    #[test]
    fn adapted_text_passes_wcag_aa_on_obsidian_and_paper() {
        let samples = BannerAmbiance::COLORS
            .iter()
            .copied()
            .chain([0x000000, 0x111111, 0xFFFFFF, 0xFFFF00, 0x00FFFF, 0xFF00FF, 0x141414, 0xE8E8E8]);
        for code in samples {
            let hex = hex_string(code);
            let dark = adapt_text_color(Some(&hex), false, None);
            let light = adapt_text_color(Some(&hex), true, None);
            assert!(
                contrast(dark, DARK_SURFACE_REF) >= TEXT_MIN_CONTRAST,
                "dark contrast failed for {hex} -> #{dark:06X}"
            );
            assert!(
                contrast(light, LIGHT_SURFACE_REF) >= TEXT_MIN_CONTRAST,
                "light contrast failed for {hex} -> #{light:06X}"
            );
        }
    }

    #[test]
    fn rp_segments_and_alternating_colors() {
        let s = "Salut *sourit* (( hrp pause )) ok";
        let spans = parse_rp_spans(s);
        assert_eq!(spans.len(), 5);
        assert_eq!((&s[spans[0].start..spans[0].end], spans[0].kind), ("Salut ", RpKind::Normal));
        assert_eq!((&s[spans[1].start..spans[1].end], spans[1].kind), ("*sourit*", RpKind::Action));
        assert_eq!((&s[spans[2].start..spans[2].end], spans[2].kind), (" ", RpKind::Normal));
        assert_eq!((&s[spans[3].start..spans[3].end], spans[3].kind), ("(( hrp pause ))", RpKind::Ooc));
        assert_eq!((&s[spans[4].start..spans[4].end], spans[4].kind), (" ok", RpKind::Normal));

        let c_runs = colorize_spans("ab cd", 0, ChatColorMode::AltChar, "#FF0000", "#0000FF", false, &[]);
        let colored: Vec<u32> = c_runs.iter().filter_map(|r| r.color).collect();
        assert_eq!(colored.len(), 4);
        assert_eq!(colored[0], colored[2]);
        assert_eq!(colored[1], colored[3]);
        assert_ne!(colored[0], colored[1]);
    }

    #[test]
    fn inline_decorations_stay_single_line_and_presets_stay_clean() {
        for frame in ChatFrame::ALL {
            let (pre, suf) = frame.glyphs();
            assert!(!pre.contains('\n') && !pre.contains('\r'), "prefix must be inline for {frame:?}");
            assert!(!suf.contains('\n') && !suf.contains('\r'), "suffix must be inline for {frame:?}");
            let rendered = format!("{pre}mdr{suf}");
            assert!(!rendered.contains('\n'));
            match frame {
                ChatFrame::None => assert_eq!(rendered, "mdr"),
                ChatFrame::Guillemets => assert_eq!(rendered, "« mdr »"),
                ChatFrame::Stars => assert_eq!(rendered, "✦ mdr ✦"),
                ChatFrame::Brackets => assert_eq!(rendered, "[ mdr ]"),
                ChatFrame::Slash => assert_eq!(rendered, "// mdr"),
                ChatFrame::Quote => assert_eq!(rendered, "» mdr"),
                ChatFrame::Bar => assert_eq!(rendered, ":: mdr ::"),
            }
        }
        assert_eq!(StylePreset::ALL.len(), 9);
        assert!(StylePreset::ALL.iter().any(|p| p.id == "o4b" && p.reward_game == Some("out-4-blood")));
        assert!(StylePreset::ALL.iter().any(|p| p.id == "werewolf" && p.reward_game == Some("werewolf")));
        for preset in StylePreset::ALL {
            if let Some(st) = preset.to_chat_style() {
                assert_eq!(st.cleaned(), Some(st), "preset {} should already be clean", preset.id);
            }
            if let Some(col) = preset.color {
                let hex = hex_string(col);
                let dark = adapt_text_color(Some(&hex), false, None);
                assert!(contrast(dark, DARK_SURFACE_REF) >= TEXT_MIN_CONTRAST);
            }
        }
    }

    // Legacy message backgrounds on writing styles were removed: a persona or profile saved
    // with the old "bg" field still parses cleanly, dropping that field.
    #[test]
    fn an_old_persona_or_profile_with_a_background_still_reads() {
        let persona: MessagePersona =
            serde_json::from_str(r##"{"name":"Kael","color":"#E8C15A","bg":"#1B160D"}"##).expect("old persona reads");
        assert_eq!(persona.name, "Kael");
        assert!(!serde_json::to_string(&persona).unwrap().contains("bg"));
        let profile: Profile =
            serde_json::from_str(r##"{"id":"main","name":"Ayk","color":"#E8C15A","bg":"#1B160D"}"##).expect("old profile reads");
        assert_eq!(profile.name, "Ayk");
        assert!(!serde_json::to_string(&profile).unwrap().contains("bg"));
    }

    #[test]
    fn matches_shared_text_style_contract_json() {
        let raw = include_str!("../../../../../shared/text-style-contract.json");
        let contract: serde_json::Value =
            serde_json::from_str(raw).expect("shared/text-style-contract.json must parse");

        // 1. Contrast constants
        let contrast_cfg = &contract["contrast"];
        assert_eq!(contrast_cfg["darkSurfaceRef"].as_str(), Some(hex_string(DARK_SURFACE_REF).as_str()));
        assert_eq!(contrast_cfg["lightSurfaceRef"].as_str(), Some(hex_string(LIGHT_SURFACE_REF).as_str()));
        assert_eq!(contrast_cfg["minContrast"].as_f64(), Some(TEXT_MIN_CONTRAST));
        assert_eq!(contrast_cfg["bannerDefault"].as_str(), Some(BannerAmbiance::default().code().as_str()));

        // 2. Fonts, modes, frames, presets, style views, quick colors
        let fonts: Vec<&str> = contract["fonts"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap()).collect();
        let rs_fonts: Vec<&str> = ChatFont::ALL.iter().map(|f| f.as_str()).collect();
        assert_eq!(rs_fonts, fonts);

        let modes: Vec<&str> = contract["colorModes"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap()).collect();
        let rs_modes: Vec<&str> = ChatColorMode::ALL.iter().map(|m| m.as_str()).collect();
        assert_eq!(rs_modes, modes);

        for fr_val in contract["frames"].as_array().unwrap() {
            let id = fr_val["id"].as_str().unwrap();
            let fr = ChatFrame::ALL.iter().find(|f| f.as_str() == id).expect("frame present");
            let (open, close) = fr.glyphs();
            assert_eq!(open, fr_val["open"].as_str().unwrap(), "frame open mismatch for {id}");
            assert_eq!(close, fr_val["close"].as_str().unwrap(), "frame close mismatch for {id}");
        }

        let quick: Vec<String> = contract["quickColors"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        let rs_quick: Vec<String> = BannerAmbiance::COLORS.iter().take(12).map(|c| hex_string(*c)).collect();
        assert_eq!(rs_quick, quick);

        let presets = contract["presets"].as_array().unwrap();
        assert_eq!(StylePreset::ALL.len(), presets.len());
        for (rs_p, json_p) in StylePreset::ALL.iter().zip(presets.iter()) {
            assert_eq!(rs_p.id, json_p["id"].as_str().unwrap());
            assert_eq!(rs_p.reward_game, json_p["rewardGame"].as_str());
            assert_eq!(rs_p.color.map(hex_string).as_deref(), json_p["color"].as_str());
            let json_style: Option<ChatStyle> = serde_json::from_value(json_p["style"].clone()).unwrap();
            assert_eq!(rs_p.to_chat_style(), json_style.and_then(|s| s.cleaned()), "preset style mismatch for {}", rs_p.id);
        }

        // 3. Golden vectors
        let golden = &contract["golden"];
        for case in golden["effectiveStyleView"].as_array().unwrap() {
            let r = ChatStyleView::from_opt_str(case["reader"].as_str());
            let c = ChatStyleView::from_opt_str(case["channelPolicy"].as_str());
            let want = ChatStyleView::from_opt_str(case["expected"].as_str());
            assert_eq!(effective_style_view(r, c), want);
        }
        for case in golden["adaptTextColor"].as_array().unwrap() {
            let hex = case["hex"].as_str().unwrap();
            assert_eq!(hex_string(adapt_text_color(Some(hex), false, None)), case["dark"].as_str().unwrap(), "adapt dark {hex}");
            assert_eq!(hex_string(adapt_text_color(Some(hex), true, None)), case["light"].as_str().unwrap(), "adapt light {hex}");
        }
        for case in golden["adaptBgSurface"].as_array().unwrap() {
            let hex = case["hex"].as_str().unwrap();
            for (is_light, key) in [(false, "dark"), (true, "light")] {
                let got = adapt_bg_surface(Some(hex), is_light);
                let want = &case[key];
                assert_eq!(hex_string(got.bg), want["bg"].as_str().unwrap(), "bg {key} {hex}");
                assert_eq!(hex_string(got.border), want["border"].as_str().unwrap(), "border {key} {hex}");
                assert_eq!(hex_string(got.pill_bg), want["pillBg"].as_str().unwrap(), "pillBg {key} {hex}");
                assert_eq!(hex_string(got.pill_text), want["pillText"].as_str().unwrap(), "pillText {key} {hex}");
            }
        }
        for case in golden["defaultSecondaryColor"].as_array().unwrap() {
            let hex = case["hex"].as_str().unwrap();
            assert_eq!(default_secondary_color(hex), case["expected"].as_str().unwrap(), "secondary {hex}");
        }
        for case in golden["colorizeRun"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let mode: ChatColorMode = serde_json::from_value(case["mode"].clone()).unwrap();
            let primary = case["primary"].as_str().unwrap();
            let secondary = case["secondary"].as_str().unwrap();
            let is_light = case["isLight"].as_bool().unwrap();
            let spans = colorize_spans(text, 0, mode, primary, secondary, is_light, &[]);
            let expected = case["expected"].as_array().unwrap();
            assert_eq!(spans.len(), expected.len(), "colorize len mismatch for {text} ({mode:?})");
            for (got, want) in spans.iter().zip(expected.iter()) {
                assert_eq!(&text[got.start..got.end], want["text"].as_str().unwrap());
                assert_eq!(got.color.map(hex_string).as_deref(), want["color"].as_str());
            }
        }
        for case in golden["parseRpSegments"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let spans = parse_rp_spans(text);
            let expected = case["expected"].as_array().unwrap();
            assert_eq!(spans.len(), expected.len());
            for (got, want) in spans.iter().zip(expected.iter()) {
                let kind = match got.kind {
                    RpKind::Normal => "normal",
                    RpKind::Action => "action",
                    RpKind::Ooc => "ooc",
                };
                assert_eq!(kind, want["kind"].as_str().unwrap());
                assert_eq!(&text[got.start..got.end], want["text"].as_str().unwrap());
            }
        }
        for case in golden["resolveStyleForView"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let style: Option<ChatStyle> = serde_json::from_value(case["style"].clone()).unwrap();
            let primary = case["primary"].as_str();
            let view = ChatStyleView::from_opt_str(case["view"].as_str());
            let is_light = case["isLight"].as_bool().unwrap();
            let got = resolve_style_for_view(style.as_ref(), primary, view, is_light, &[]);
            let want = &case["expected"];
            assert_eq!(got.expressive, want["expressive"].as_bool().unwrap(), "{name} expressive");
            assert_eq!(got.author_color.map(hex_string).as_deref(), want["authorColor"].as_str(), "{name} authorColor");
            assert_eq!(got.font.as_str(), want["font"].as_str().unwrap(), "{name} font");
            assert_eq!(got.mode.as_str(), want["mode"].as_str().unwrap(), "{name} mode");
            assert_eq!(hex_string(got.accent), want["accent"].as_str().unwrap(), "{name} accent");
            assert_eq!(got.bold, want["bold"].as_bool().unwrap(), "{name} bold");
            assert_eq!(got.italic, want["italic"].as_bool().unwrap(), "{name} italic");
            assert_eq!(got.underline, want["underline"].as_bool().unwrap(), "{name} underline");
            assert_eq!(got.strike, want["strike"].as_bool().unwrap(), "{name} strike");
            assert_eq!(got.frame.as_str(), want["frame"].as_str().unwrap(), "{name} frame");
            assert_eq!(got.frame_open, want["frameOpen"].as_str().unwrap(), "{name} frameOpen");
            assert_eq!(got.frame_close, want["frameClose"].as_str().unwrap(), "{name} frameClose");
            assert_eq!(hex_string(got.frame_color), want["frameColor"].as_str().unwrap(), "{name} frameColor");
            assert_eq!(got.pill.is_some(), !want["pill"].is_null(), "{name} pill");
            assert_eq!(got.rp, want["rp"].as_bool().unwrap(), "{name} rp");
        }
    }

    #[test]
    fn only_a_named_profile_is_someone_else() {
        let persona = |id: Option<&str>, name: &str| MessagePersona {
            id: id.map(str::to_string), name: name.into(), handle: None, avatar: None, color: None, style: None,
        };
        assert!(!persona(None, "").is_alt() && !persona(Some("alt-1"), "  ").is_alt());
        assert!(!persona(Some(DEFAULT_PROFILE_ID), "Ayk").is_alt());
        assert!(persona(None, "Kael").is_alt() && persona(Some("alt-1"), "Kael").is_alt());
    }
}
