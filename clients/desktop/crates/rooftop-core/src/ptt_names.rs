/// Normalized key or mouse button compatible with both GPUI key names and Electron `KeyboardEvent.code` / `Mouse4` / `Mouse5`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PttBinding {
    Mouse3,
    Mouse4,
    Mouse5,
    Space,
    Tab,
    CapsLock,
    Backquote,
    Control,
    Alt,
    Shift,
    Meta,
    Enter,
    Backspace,
    Insert,
    Delete,
    Home,
    End,
    PageUp,
    PageDown,
    Up,
    Down,
    Left,
    Right,
    Letter(u8), // b'a'..=b'z'
    Digit(u8),  // b'0'..=b'9'
    Numpad(u8), // b'0'..=b'9'
    Fn(u8),     // 1..=24
    /// Layout-specific or punctuation key (`-`, `+`, `*`, `/`, `.`, `,`, `;`, `'`, `²`, `&`, `é`, ...).
    Symbol(char),
}

/// Toggle actions bound to system-wide voice/overlay/clip shortcuts (matching `shared/hotkeys.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceToggleAction {
    Mute,
    Deafen,
    ToggleOverlay,
    SaveClip,
}

/// A parsed key/mouse shortcut with optional modifiers (`Ctrl+Shift+M`, `F9`, `Mouse4`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HotkeyChord {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
    pub key: PttBinding,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RebindOutcome {
    TakenByPtt,
    Updated {
        mute: String,
        deafen: String,
        overlay: String,
        clip: String,
    },
    Moved {
        mute: String,
        deafen: String,
        overlay: String,
        clip: String,
        stolen_from: VoiceToggleAction,
    },
}

/// Normalize Electron (`KeyV`, `Digit1`, `ControlLeft`, `Mouse4`) or GPUI (`v`, `space`, `f4`, `mouse4`, `²`, `-`, `+`) names into a canonical token.
pub fn canonical_ptt_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let s = trimmed.to_lowercase();
    if let Some(ch) = s.strip_prefix("key") {
        if ch.len() == 1 && ch.as_bytes()[0].is_ascii_alphabetic() {
            return ch.to_string();
        }
    }
    if let Some(ch) = s.strip_prefix("digit") {
        if ch.len() == 1 && ch.as_bytes()[0].is_ascii_digit() {
            return ch.to_string();
        }
    }
    if let Some(ch) = s.strip_prefix("numpad").or_else(|| s.strip_prefix("kp_")) {
        if ch.len() == 1 && ch.as_bytes()[0].is_ascii_digit() {
            return format!("numpad{ch}");
        }
        match ch {
            "add" => return "plus".into(),
            "subtract" => return "minus".into(),
            "multiply" => return "multiply".into(),
            "divide" => return "slash".into(),
            "decimal" => return "period".into(),
            "enter" => return "enter".into(),
            _ => {}
        }
    }
    match s.as_str() {
        "controlleft" | "controlright" | "ctrl" | "control" => "control".into(),
        "altleft" | "altright" | "option" | "alt" | "altgraph" => "alt".into(),
        "shiftleft" | "shiftright" | "shift" => "shift".into(),
        "metaleft" | "metaright" | "cmd" | "command" | "super" | "superleft" | "superright"
        | "win" | "osleft" | "osright" | "meta" => "meta".into(),
        "caps_lock" | "capslock" => "capslock".into(),
        "`" | "grave" | "backquote" => "backquote".into(),
        " " | "spacebar" | "space" => "space".into(),
        "mouse4" | "xbutton1" | "back" => "mouse4".into(),
        "mouse5" | "xbutton2" | "forward" => "mouse5".into(),
        "mouse3" | "middle" => "mouse3".into(),
        "arrowup" | "up" => "up".into(),
        "arrowdown" | "down" => "down".into(),
        "arrowleft" | "left" => "left".into(),
        "arrowright" | "right" => "right".into(),
        "+" | "plus" | "add" => "plus".into(),
        "-" | "minus" | "subtract" => "minus".into(),
        "*" | "multiply" | "asterisk" => "multiply".into(),
        "/" | "slash" | "divide" => "slash".into(),
        "." | "period" | "decimal" => "period".into(),
        "," | "comma" => "comma".into(),
        ";" | "semicolon" => "semicolon".into(),
        "'" | "quote" | "apostrophe" => "quote".into(),
        "=" | "equal" => "equal".into(),
        "[" | "bracketleft" => "bracketleft".into(),
        "]" | "bracketright" => "bracketright".into(),
        "\\" | "backslash" => "backslash".into(),
        "twosuperior" | "²" => "²".into(),
        "section" | "§" => "§".into(),
        other => other.to_string(),
    }
}

pub fn parse_ptt_binding(raw: &str) -> Option<PttBinding> {
    let norm = canonical_ptt_name(raw);
    match norm.as_str() {
        "mouse3" => Some(PttBinding::Mouse3),
        "mouse4" => Some(PttBinding::Mouse4),
        "mouse5" => Some(PttBinding::Mouse5),
        "space" => Some(PttBinding::Space),
        "tab" => Some(PttBinding::Tab),
        "capslock" => Some(PttBinding::CapsLock),
        "backquote" => Some(PttBinding::Backquote),
        "control" => Some(PttBinding::Control),
        "alt" => Some(PttBinding::Alt),
        "shift" => Some(PttBinding::Shift),
        "meta" => Some(PttBinding::Meta),
        "enter" | "return" => Some(PttBinding::Enter),
        "backspace" => Some(PttBinding::Backspace),
        "insert" => Some(PttBinding::Insert),
        "delete" => Some(PttBinding::Delete),
        "home" => Some(PttBinding::Home),
        "end" => Some(PttBinding::End),
        "pageup" => Some(PttBinding::PageUp),
        "pagedown" => Some(PttBinding::PageDown),
        "up" => Some(PttBinding::Up),
        "down" => Some(PttBinding::Down),
        "left" => Some(PttBinding::Left),
        "right" => Some(PttBinding::Right),
        "plus" => Some(PttBinding::Symbol('+')),
        "minus" => Some(PttBinding::Symbol('-')),
        "multiply" => Some(PttBinding::Symbol('*')),
        "slash" => Some(PttBinding::Symbol('/')),
        "period" => Some(PttBinding::Symbol('.')),
        "comma" => Some(PttBinding::Symbol(',')),
        "semicolon" => Some(PttBinding::Symbol(';')),
        "quote" => Some(PttBinding::Symbol('\'')),
        "equal" => Some(PttBinding::Symbol('=')),
        "bracketleft" => Some(PttBinding::Symbol('[')),
        "bracketright" => Some(PttBinding::Symbol(']')),
        "backslash" => Some(PttBinding::Symbol('\\')),
        s if s.len() == 1 && s.as_bytes()[0].is_ascii_lowercase() => {
            Some(PttBinding::Letter(s.as_bytes()[0]))
        }
        s if s.len() == 1 && s.as_bytes()[0].is_ascii_digit() => {
            Some(PttBinding::Digit(s.as_bytes()[0]))
        }
        s if s.starts_with("numpad") && s.len() == 7 && s.as_bytes()[6].is_ascii_digit() => {
            Some(PttBinding::Numpad(s.as_bytes()[6]))
        }
        s if s.starts_with('f') && s.len() >= 2 && s[1..].bytes().all(|b| b.is_ascii_digit()) => {
            let n: u8 = s[1..].parse().ok()?;
            if (1..=24).contains(&n) {
                Some(PttBinding::Fn(n))
            } else {
                None
            }
        }
        s => {
            let mut chars = s.chars();
            let ch = chars.next()?;
            if chars.next().is_none() && !ch.is_control() && !ch.is_whitespace() && ch != '+' {
                Some(PttBinding::Symbol(ch))
            } else {
                None
            }
        }
    }
}

/// Build a canonical chord string (`ctrl+shift+m`, `f9`, `mouse4`) from GPUI keystroke components.
pub fn chord_from_parts(key: &str, ctrl: bool, shift: bool, alt: bool, meta: bool) -> String {
    let base = canonical_ptt_name(key);
    if base.is_empty() || parse_ptt_binding(&base).is_none() {
        return String::new();
    }
    let mut parts: Vec<&str> = Vec::with_capacity(5);
    if ctrl && base != "control" {
        parts.push("ctrl");
    }
    if shift && base != "shift" {
        parts.push("shift");
    }
    if alt && base != "alt" {
        parts.push("alt");
    }
    if meta && base != "meta" {
        parts.push("meta");
    }
    parts.push(&base);
    parts.join("+")
}

/// Normalize any stored or Electron chord string (`Ctrl+Shift+KeyM`, `F9`, `Mouse4`) into canonical spelling.
pub fn canonical_chord_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "+" {
        return "plus".to_string();
    }
    let segments: Vec<&str> = trimmed
        .split('+')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let Some((&last, mods)) = segments.split_last() else {
        return String::new();
    };
    let mut ctrl = false;
    let mut shift = false;
    let mut alt = false;
    let mut meta = false;
    for m in mods {
        match canonical_ptt_name(m).as_str() {
            "control" => ctrl = true,
            "shift" => shift = true,
            "alt" => alt = true,
            "meta" => meta = true,
            _ => {}
        }
    }
    chord_from_parts(last, ctrl, shift, alt, meta)
}

pub fn parse_hotkey_chord(raw: &str) -> Option<HotkeyChord> {
    let canonical = canonical_chord_name(raw);
    if canonical.is_empty() {
        return None;
    }
    let parts: Vec<&str> = canonical.split('+').collect();
    let (&last, mods) = parts.split_last()?;
    let key = parse_ptt_binding(last)?;
    let mut ctrl = false;
    let mut shift = false;
    let mut alt = false;
    let mut meta = false;
    for &m in mods {
        match m {
            "ctrl" => ctrl = true,
            "shift" => shift = true,
            "alt" => alt = true,
            "meta" => meta = true,
            _ => {}
        }
    }
    Some(HotkeyChord {
        ctrl,
        shift,
        alt,
        meta,
        key,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_standalone_numpad_operators_normalize_and_parse() {
        for (raw, expected_name, expected_ch) in [
            ("add", "plus", '+'),
            ("subtract", "minus", '-'),
            ("divide", "slash", '/'),
            ("decimal", "period", '.'),
        ] {
            assert_eq!(canonical_ptt_name(raw), expected_name);
            assert_eq!(parse_ptt_binding(raw), Some(PttBinding::Symbol(expected_ch)));
            assert_eq!(chord_from_parts(raw, false, false, false, false), expected_name);
        }
    }
}
