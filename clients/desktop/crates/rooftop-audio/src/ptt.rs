use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use crate::audio::AudioShared;

pub use rooftop_core::ptt_names::{
    HotkeyChord, PttBinding, RebindOutcome, VoiceToggleAction, canonical_chord_name,
    canonical_ptt_name, chord_from_parts, parse_hotkey_chord, parse_ptt_binding,
};

/// True when pressing this shortcut inside a focused text input would type or edit text.
pub fn chord_writes_text(chord: HotkeyChord) -> bool {
    if chord.ctrl || chord.alt || chord.meta {
        return false;
    }
    matches!(
        chord.key,
        PttBinding::Letter(_)
            | PttBinding::Digit(_)
            | PttBinding::Numpad(_)
            | PttBinding::Symbol(_)
            | PttBinding::Space
            | PttBinding::Backquote
            | PttBinding::Enter
            | PttBinding::Backspace
    )
}

/// Human-readable OS- and language-aware label for a chord (`Ctrl + Maj + M`, `F9`, `Souris 4`).
pub fn format_hotkey_label(raw: &str, is_en: bool) -> String {
    let canonical = canonical_chord_name(raw);
    if canonical.is_empty() {
        return String::new();
    }
    let mut out = Vec::new();
    for part in canonical.split('+') {
        let label = match part {
            "ctrl" | "control" => "Ctrl".to_string(),
            "shift" => if is_en { "Shift" } else { "Maj" }.to_string(),
            "alt" => {
                if cfg!(target_os = "macos") {
                    "Option"
                } else {
                    "Alt"
                }
                .to_string()
            }
            "meta" => {
                if cfg!(target_os = "macos") {
                    "Cmd"
                } else if cfg!(target_os = "windows") {
                    "Win"
                } else {
                    "Super"
                }
                .to_string()
            }
            "space" => if is_en { "Space" } else { "Espace" }.to_string(),
            "mouse3" => if is_en { "Mouse 3" } else { "Souris 3" }.to_string(),
            "mouse4" => if is_en { "Mouse 4" } else { "Souris 4" }.to_string(),
            "mouse5" => if is_en { "Mouse 5" } else { "Souris 5" }.to_string(),
            "capslock" => "Caps Lock".to_string(),
            "backquote" => "`".to_string(),
            "backspace" => if is_en { "Backspace" } else { "Retour" }.to_string(),
            "enter" => if is_en { "Enter" } else { "Entrée" }.to_string(),
            "delete" => if is_en { "Delete" } else { "Suppr" }.to_string(),
            "insert" => if is_en { "Insert" } else { "Inser" }.to_string(),
            "pageup" => "Page Up".to_string(),
            "pagedown" => "Page Down".to_string(),
            "up" => "↑".to_string(),
            "down" => "↓".to_string(),
            "left" => "←".to_string(),
            "right" => "→".to_string(),
            "plus" => "+".to_string(),
            "minus" => "-".to_string(),
            "multiply" => "*".to_string(),
            "slash" => "/".to_string(),
            "period" => ".".to_string(),
            "comma" => ",".to_string(),
            "semicolon" => ";".to_string(),
            "quote" => "'".to_string(),
            "equal" => "=".to_string(),
            "bracketleft" => "[".to_string(),
            "bracketright" => "]".to_string(),
            "backslash" => "\\".to_string(),
            s if s.starts_with("numpad") && s.len() == 7 => format!("Num {}", &s[6..]),
            other => {
                if other.chars().count() == 1 && !other.is_ascii() {
                    other.to_string()
                } else {
                    other.to_ascii_uppercase()
                }
            }
        };
        out.push(label);
    }
    out.join(" + ")
}

/// Conflict-checked rebind matching `shared/hotkeys.ts` (`rebind`):
/// - Push-to-Talk key is never stolen (`TakenByPtt`).
/// - Between Mute, Deafen, ToggleOverlay, and SaveClip, the newest choice wins and clears any conflicting row (`Moved`).
pub fn rebind_voice_hotkey(
    current_mute: &str,
    current_deafen: &str,
    current_overlay: &str,
    current_clip: &str,
    action: VoiceToggleAction,
    new_key: Option<&str>,
    active_ptt_key: Option<&str>,
) -> RebindOutcome {
    let mut mute = canonical_chord_name(current_mute);
    let mut deafen = canonical_chord_name(current_deafen);
    let mut overlay = canonical_chord_name(current_overlay);
    let mut clip = canonical_chord_name(current_clip);
    let candidate = new_key.map(canonical_chord_name).unwrap_or_default();
    if !candidate.is_empty()
        && let Some(ptt) = active_ptt_key.map(canonical_ptt_name)
        && !ptt.is_empty()
        && candidate == ptt
    {
        return RebindOutcome::TakenByPtt;
    }
    let mut stolen: Option<VoiceToggleAction> = None;
    for (owner, key) in [
        (VoiceToggleAction::Mute, &mut mute),
        (VoiceToggleAction::Deafen, &mut deafen),
        (VoiceToggleAction::ToggleOverlay, &mut overlay),
        (VoiceToggleAction::SaveClip, &mut clip),
    ] {
        if owner == action {
            *key = candidate.clone();
        } else if !candidate.is_empty() && *key == candidate {
            key.clear();
            stolen = Some(owner);
        }
    }
    if let Some(stolen_from) = stolen {
        RebindOutcome::Moved {
            mute,
            deafen,
            overlay,
            clip,
            stolen_from,
        }
    } else {
        RebindOutcome::Updated {
            mute,
            deafen,
            overlay,
            clip,
        }
    }
}

/// Spawn a lightweight global OS key watcher so Push-to-Talk and Mute/Deafen/Overlay/Clip shortcuts work seamlessly
/// in fullscreen games and unfocused windows across Windows (`GetAsyncKeyState`), macOS
/// (`CGEventSourceKeyState`), and Linux (X11/XWayland + evdev).
pub fn spawn_global_ptt(shared: Arc<AudioShared>) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = stop.clone();

    std::thread::Builder::new()
        .name("rooftop-global-ptt".to_string())
        .spawn(move || {
            let mut backend = GlobalBackend::init();
            shared
                .global_ptt_available
                .store(backend.is_available(), Ordering::Relaxed);
            if !backend.is_available() {
                return;
            }

            let mut was_ptt_held = false;
            let mut was_ptm_held = false;
            let mut was_mute_down = false;
            let mut was_deafen_down = false;
            let mut was_overlay_down = false;
            let mut was_clip_down = false;
            while !stop_flag.load(Ordering::Relaxed) {
                let ptt_on = shared.ptt_mode.load(Ordering::Relaxed);
                let ptt_name = if ptt_on {
                    shared.ptt_key.lock().clone()
                } else {
                    String::new()
                };
                let ptm_name = if !ptt_on {
                    shared.ptm_key.lock().clone()
                } else {
                    String::new()
                };
                let mute_name = shared.mute_hotkey.lock().clone();
                let deafen_name = shared.deafen_hotkey.lock().clone();
                let overlay_name = shared.overlay_hotkey.lock().clone();
                let clip_name = shared.clip_hotkey.lock().clone();

                let ptt_binding = if ptt_on {
                    parse_ptt_binding(&ptt_name)
                } else {
                    None
                };
                let ptm_binding = if !ptt_on {
                    parse_ptt_binding(&ptm_name)
                } else {
                    None
                };
                let mute_chord = parse_hotkey_chord(&mute_name);
                let deafen_chord = parse_hotkey_chord(&deafen_name);
                let overlay_chord = parse_hotkey_chord(&overlay_name);
                let clip_chord = parse_hotkey_chord(&clip_name);

                if ptt_binding.is_none() && was_ptt_held {
                    was_ptt_held = false;
                    shared.ptt_held.store(false, Ordering::Relaxed);
                }
                if ptm_binding.is_none() && was_ptm_held {
                    was_ptm_held = false;
                    shared.ptm_held.store(false, Ordering::Relaxed);
                }

                if ptt_binding.is_none()
                    && ptm_binding.is_none()
                    && mute_chord.is_none()
                    && deafen_chord.is_none()
                    && overlay_chord.is_none()
                    && clip_chord.is_none()
                {
                    was_mute_down = false;
                    was_deafen_down = false;
                    was_overlay_down = false;
                    was_clip_down = false;
                    std::thread::sleep(Duration::from_millis(80));
                    continue;
                }

                let focused = shared.hotkey_window_focused.load(Ordering::Relaxed);
                let capturing = shared.hotkey_capturing.load(Ordering::Relaxed);

                if let Some(binding) = ptt_binding {
                    let held = !capturing && backend.is_pressed(binding);
                    if held != was_ptt_held {
                        was_ptt_held = held;
                        let prev = shared.ptt_held.swap(held, Ordering::Relaxed);
                        if prev != held && shared.ptt_cue_enabled.load(Ordering::Relaxed) {
                            shared.sounds.play_cue(
                                if held { "pttOn" } else { "pttOff" },
                                shared.ptt_cue_volume_pct.load(Ordering::Relaxed) as f32 / 100.0,
                            );
                        }
                    }
                }

                if let Some(binding) = ptm_binding {
                    let held = !capturing && backend.is_pressed(binding);
                    if held != was_ptm_held {
                        was_ptm_held = held;
                        let prev = shared.ptm_held.swap(held, Ordering::Relaxed);
                        if prev != held && shared.ptt_cue_enabled.load(Ordering::Relaxed) {
                            shared.sounds.play_cue(
                                if held { "pttOff" } else { "pttOn" },
                                shared.ptt_cue_volume_pct.load(Ordering::Relaxed) as f32 / 100.0,
                            );
                        }
                    }
                }

                let mute_down = mute_chord.is_some_and(|c| backend.is_chord_pressed(c));
                if mute_down && !was_mute_down && !focused && !capturing {
                    shared.pending_hotkey_mute.fetch_add(1, Ordering::Relaxed);
                }
                was_mute_down = mute_down;

                let deafen_down = deafen_chord.is_some_and(|c| backend.is_chord_pressed(c));
                if deafen_down && !was_deafen_down && !focused && !capturing {
                    shared.pending_hotkey_deafen.fetch_add(1, Ordering::Relaxed);
                }
                was_deafen_down = deafen_down;

                let overlay_down = overlay_chord.is_some_and(|c| backend.is_chord_pressed(c));
                if overlay_down && !was_overlay_down && !focused && !capturing {
                    shared.pending_hotkey_overlay.fetch_add(1, Ordering::Relaxed);
                }
                was_overlay_down = overlay_down;

                let clip_down = clip_chord.is_some_and(|c| backend.is_chord_pressed(c));
                if clip_down && !was_clip_down && !focused && !capturing {
                    shared.pending_hotkey_clip.fetch_add(1, Ordering::Relaxed);
                }
                was_clip_down = clip_down;

                std::thread::sleep(Duration::from_millis(8));
            }
        })
        .ok();

    stop
}

impl GlobalBackend {
    fn is_chord_pressed(&mut self, chord: HotkeyChord) -> bool {
        if !self.is_pressed(chord.key) {
            return false;
        }
        let ctrl_req = chord.ctrl || chord.key == PttBinding::Control;
        let shift_req = chord.shift || chord.key == PttBinding::Shift;
        let alt_req = chord.alt || chord.key == PttBinding::Alt;
        let meta_req = chord.meta || chord.key == PttBinding::Meta;
        self.is_pressed(PttBinding::Control) == ctrl_req
            && self.is_pressed(PttBinding::Shift) == shift_req
            && self.is_pressed(PttBinding::Alt) == alt_req
            && self.is_pressed(PttBinding::Meta) == meta_req
    }
}

#[cfg(target_os = "windows")]
struct GlobalBackend;

#[cfg(target_os = "windows")]
impl GlobalBackend {
    fn init() -> Self {
        Self
    }

    fn is_available(&self) -> bool {
        true
    }

    fn is_pressed(&mut self, b: PttBinding) -> bool {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VkKeyScanW};
        let is_vk_down = |vk: i32| (unsafe { GetAsyncKeyState(vk) } as u16 & 0x8000) != 0;
        let vks: &[i32] = match b {
            PttBinding::Mouse3 => &[0x04],           // VK_MBUTTON
            PttBinding::Mouse4 => &[0x05],           // VK_XBUTTON1
            PttBinding::Mouse5 => &[0x06],           // VK_XBUTTON2
            PttBinding::Space => &[0x20],            // VK_SPACE
            PttBinding::Tab => &[0x09],              // VK_TAB
            PttBinding::CapsLock => &[0x14],         // VK_CAPITAL
            PttBinding::Backquote => {
                if is_vk_down(0xC0) {
                    return true;
                }
                let scan = unsafe { VkKeyScanW('`' as u16) };
                let vk = (scan & 0xFF) as i32;
                return scan != -1 && vk != 0xFF && is_vk_down(vk);
            }
            PttBinding::Control => &[0xA2, 0xA3],    // VK_LCONTROL / VK_RCONTROL
            PttBinding::Alt => &[0xA4, 0xA5],        // VK_LMENU / VK_RMENU
            PttBinding::Shift => &[0xA0, 0xA1],      // VK_LSHIFT / VK_RSHIFT
            PttBinding::Meta => &[0x5B, 0x5C],       // VK_LWIN / VK_RWIN
            PttBinding::Enter => &[0x0D],            // VK_RETURN
            PttBinding::Backspace => &[0x08],        // VK_BACK
            PttBinding::Insert => &[0x2D],           // VK_INSERT
            PttBinding::Delete => &[0x2E],           // VK_DELETE
            PttBinding::Home => &[0x24],             // VK_HOME
            PttBinding::End => &[0x23],              // VK_END
            PttBinding::PageUp => &[0x21],           // VK_PRIOR
            PttBinding::PageDown => &[0x22],         // VK_NEXT
            PttBinding::Up => &[0x26],               // VK_UP
            PttBinding::Down => &[0x28],             // VK_DOWN
            PttBinding::Left => &[0x25],             // VK_LEFT
            PttBinding::Right => &[0x27],            // VK_RIGHT
            PttBinding::Letter(c) => {
                let vk = (c.to_ascii_uppercase()) as i32;
                return is_vk_down(vk);
            }
            PttBinding::Digit(d) => {
                let top_vk = d as i32;
                let num_vk = 0x60 + (d - b'0') as i32; // VK_NUMPAD0..VK_NUMPAD9
                return is_vk_down(top_vk) || is_vk_down(num_vk);
            }
            PttBinding::Numpad(d) => {
                let num_vk = 0x60 + (d - b'0') as i32;
                return is_vk_down(num_vk);
            }
            PttBinding::Fn(n) => {
                let vk = 0x6F + (n as i32); // VK_F1 = 0x70
                return is_vk_down(vk);
            }
            PttBinding::Symbol(ch) => {
                let extra_vk = match ch {
                    '*' => Some(0x6A), // VK_MULTIPLY
                    '+' => Some(0x6B), // VK_ADD
                    '-' => Some(0x6D), // VK_SUBTRACT
                    '.' => Some(0x6E), // VK_DECIMAL
                    '/' => Some(0x6F), // VK_DIVIDE
                    _ => None,
                };
                if extra_vk.is_some_and(is_vk_down) {
                    return true;
                }
                if (ch as u32) <= u16::MAX as u32 {
                    let scan = unsafe { VkKeyScanW(ch as u16) };
                    let vk = (scan & 0xFF) as i32;
                    if scan != -1 && vk != 0xFF && is_vk_down(vk) {
                        return true;
                    }
                }
                return false;
            }
        };
        vks.iter().any(|&vk| is_vk_down(vk))
    }
}

#[cfg(target_os = "macos")]
struct GlobalBackend {
    layout_keycodes: std::collections::HashMap<char, Vec<u16>>,
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceKeyState(state_id: i32, key: u16) -> bool;
    fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: *const std::ffi::c_void;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> *const std::ffi::c_void;
    fn TISGetInputSourceProperty(
        input_source: *const std::ffi::c_void,
        property_key: *const std::ffi::c_void,
    ) -> *const std::ffi::c_void;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        key_layout_ptr: *const u8,
        virtual_key_code: u16,
        key_action: u16,
        modifier_key_state: u32,
        keyboard_type: u32,
        key_translate_options: u32,
        dead_key_state: *mut u32,
        max_string_length: usize,
        actual_string_length: *mut usize,
        unicode_string: *mut u16,
    ) -> i32;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFDataGetBytePtr(the_data: *const std::ffi::c_void) -> *const u8;
    fn CFRelease(cf: *const std::ffi::c_void);
}

#[cfg(target_os = "macos")]
fn build_macos_layout_keycodes() -> std::collections::HashMap<char, Vec<u16>> {
    use std::collections::HashMap;
    let mut map: HashMap<char, Vec<u16>> = HashMap::new();
    unsafe {
        let src = TISCopyCurrentKeyboardLayoutInputSource();
        if src.is_null() {
            return map;
        }
        let data = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData);
        if !data.is_null() {
            let layout_ptr = CFDataGetBytePtr(data);
            if !layout_ptr.is_null() {
                let kbd_type = LMGetKbdType() as u32;
                // Translate unshifted (0) and shifted (1<<1 = 2, shiftKey>>8) across keycodes 0..128.
                // Skip numpad keycodes (0x41..=0x5C) for letter mapping; numpad digits/operators have explicit codes.
                for mod_state in [0u32, 2u32] {
                    for kc in 0u16..128u16 {
                        if (0x41..=0x5C).contains(&kc) {
                            continue;
                        }
                        let mut dead: u32 = 0;
                        let mut len: usize = 0;
                        let mut buf = [0u16; 4];
                        let status = UCKeyTranslate(
                            layout_ptr,
                            kc,
                            0, // kUCKeyActionDown
                            mod_state,
                            kbd_type,
                            1, // kUCKeyTranslateNoDeadKeysBit
                            &mut dead,
                            buf.len(),
                            &mut len,
                            buf.as_mut_ptr(),
                        );
                        if status == 0 && len == 1 {
                            if let Some(ch) = char::from_u32(buf[0] as u32) {
                                let lower = ch.to_lowercase().next().unwrap_or(ch);
                                let entry = map.entry(lower).or_default();
                                if !entry.contains(&kc) {
                                    entry.push(kc);
                                }
                            }
                        }
                    }
                }
            }
        }
        CFRelease(src);
    }
    map
}

#[cfg(target_os = "macos")]
impl GlobalBackend {
    fn init() -> Self {
        Self {
            layout_keycodes: build_macos_layout_keycodes(),
        }
    }

    fn is_available(&self) -> bool {
        true
    }

    fn is_pressed(&mut self, b: PttBinding) -> bool {
        const COMBINED: i32 = 0; // kCGEventSourceStateCombinedSessionState
        let any_kc = |codes: &[u16]| -> bool {
            codes
                .iter()
                .any(|&c| unsafe { CGEventSourceKeyState(COMBINED, c) })
        };
        match b {
            PttBinding::Mouse3 => unsafe { CGEventSourceButtonState(COMBINED, 2) },
            PttBinding::Mouse4 => unsafe { CGEventSourceButtonState(COMBINED, 3) },
            PttBinding::Mouse5 => unsafe { CGEventSourceButtonState(COMBINED, 4) },
            PttBinding::Control => any_kc(&[0x3B, 0x3E]), // Left + Right Control
            PttBinding::Alt => any_kc(&[0x3A, 0x3D]),     // Left + Right Option
            PttBinding::Shift => any_kc(&[0x38, 0x3C]),   // Left + Right Shift
            PttBinding::Meta => any_kc(&[0x37, 0x36]),    // Left + Right Command
            PttBinding::Digit(d) => {
                // macOS reports numpad digits as plain "0".."9", so check both top-row and numpad codes.
                let codes: &[u16] = match d {
                    b'0' => &[0x1D, 0x52],
                    b'1' => &[0x12, 0x53],
                    b'2' => &[0x13, 0x54],
                    b'3' => &[0x14, 0x55],
                    b'4' => &[0x15, 0x56],
                    b'5' => &[0x17, 0x57],
                    b'6' => &[0x16, 0x58],
                    b'7' => &[0x1A, 0x59],
                    b'8' => &[0x1C, 0x5B],
                    b'9' => &[0x19, 0x5C],
                    _ => return false,
                };
                any_kc(codes)
            }
            PttBinding::Letter(c) => {
                let ch = (c as char).to_ascii_lowercase();
                if let Some(codes) = self.layout_keycodes.get(&ch) {
                    return any_kc(codes);
                }
                let kc = match c {
                    b'a' => 0x00, b's' => 0x01, b'd' => 0x02, b'f' => 0x03,
                    b'h' => 0x04, b'g' => 0x05, b'z' => 0x06, b'x' => 0x07,
                    b'c' => 0x08, b'v' => 0x09, b'b' => 0x0B, b'q' => 0x0C,
                    b'w' => 0x0D, b'e' => 0x0E, b'r' => 0x0F, b'y' => 0x10,
                    b't' => 0x11, b'o' => 0x1F, b'u' => 0x20, b'i' => 0x22,
                    b'p' => 0x23, b'l' => 0x25, b'j' => 0x26, b'k' => 0x28,
                    b'n' => 0x2D, b'm' => 0x2E,
                    _ => return false,
                };
                unsafe { CGEventSourceKeyState(COMBINED, kc) }
            }
            PttBinding::Symbol(ch) => {
                let lower = ch.to_lowercase().next().unwrap_or(ch);
                if let Some(codes) = self.layout_keycodes.get(&lower) {
                    if any_kc(codes) {
                        return true;
                    }
                }
                let extra: &[u16] = match ch {
                    '-' => &[0x4E],
                    '=' => &[0x51],
                    '.' => &[0x41],
                    '/' => &[0x4B],
                    '*' => &[0x43],
                    '+' => &[0x45],
                    '<' | '@' | '§' | '²' => &[0x0A, 0x32],
                    _ => &[],
                };
                if any_kc(extra) {
                    return true;
                }
                if !self.layout_keycodes.is_empty() {
                    return false;
                }
                let fallback: &[u16] = match ch {
                    '-' => &[0x1B],
                    '=' => &[0x18],
                    '[' => &[0x21],
                    ']' => &[0x1E],
                    '\\' => &[0x2A],
                    ';' => &[0x29],
                    '\'' => &[0x27],
                    ',' => &[0x2B],
                    '.' => &[0x2F],
                    '/' => &[0x2C],
                    _ => return false,
                };
                any_kc(fallback)
            }
            _ => {
                let kc = match b {
                    PttBinding::Space => 0x31,
                    PttBinding::Tab => 0x30,
                    PttBinding::CapsLock => 0x39,
                    PttBinding::Backquote => 0x32,
                    PttBinding::Enter => 0x24,
                    PttBinding::Backspace => 0x33,
                    PttBinding::Insert => 0x72,
                    PttBinding::Delete => 0x75,
                    PttBinding::Home => 0x73,
                    PttBinding::End => 0x77,
                    PttBinding::PageUp => 0x74,
                    PttBinding::PageDown => 0x79,
                    PttBinding::Up => 0x7E,
                    PttBinding::Down => 0x7D,
                    PttBinding::Left => 0x7B,
                    PttBinding::Right => 0x7C,
                    PttBinding::Numpad(d) => match d {
                        b'0' => 0x52, b'1' => 0x53, b'2' => 0x54, b'3' => 0x55,
                        b'4' => 0x56, b'5' => 0x57, b'6' => 0x58, b'7' => 0x59,
                        b'8' => 0x5B, b'9' => 0x5C,
                        _ => return false,
                    },
                    PttBinding::Fn(n) => match n {
                        1 => 0x7A, 2 => 0x78, 3 => 0x63, 4 => 0x76,
                        5 => 0x60, 6 => 0x61, 7 => 0x62, 8 => 0x64,
                        9 => 0x65, 10 => 0x6D, 11 => 0x67, 12 => 0x6F,
                        _ => return false,
                    },
                    _ => return false,
                };
                unsafe { CGEventSourceKeyState(COMBINED, kc) }
            }
        }
    }
}

#[cfg(target_os = "linux")]
struct GlobalBackend {
    x11: Option<(x11rb::rust_connection::RustConnection, u32, u8, u8, Vec<u32>)>,
    evdev_fds: Vec<std::fs::File>,
}

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn ioctl(fd: i32, request: u64, ...) -> i32;
}

#[cfg(target_os = "linux")]
fn open_linux_evdev_inputs() -> Vec<std::fs::File> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir("/dev/input") else {
        return out;
    };
    for ent in rd.flatten() {
        let name = ent.file_name();
        let s = name.to_string_lossy();
        if !s.starts_with("event") {
            continue;
        }
        if let Ok(file) = std::fs::OpenOptions::new().read(true).open(ent.path()) {
            out.push(file);
        }
    }
    out
}

#[cfg(target_os = "linux")]
impl GlobalBackend {
    fn init() -> Self {
        use x11rb::connection::Connection;
        use x11rb::protocol::xproto::ConnectionExt;
        let x11 = x11rb::connect(None).ok().and_then(|(conn, screen_num)| {
            let setup = conn.setup();
            let root = setup.roots.get(screen_num)?.root;
            let min_kc = setup.min_keycode;
            let max_kc = setup.max_keycode;
            let count = max_kc.saturating_sub(min_kc).saturating_add(1);
            let reply = conn.get_keyboard_mapping(min_kc, count).ok()?.reply().ok()?;
            Some((conn, root, min_kc, reply.keysyms_per_keycode, reply.keysyms))
        });
        let evdev_fds = open_linux_evdev_inputs();
        Self { x11, evdev_fds }
    }

    fn is_available(&self) -> bool {
        self.x11.is_some() || !self.evdev_fds.is_empty()
    }

    fn evdev_key_pressed(&self, code: usize) -> bool {
        use std::os::fd::AsRawFd;
        // Linux EVIOCGKEY(96): _IOC(_IOC_READ=2, 'E'=0x45, 0x18, 96) = 0x80604518
        const EVIOCGKEY_96: u64 = 0x8060_4518;
        let byte_idx = code / 8;
        let bit_mask = 1u8 << (code % 8);
        if byte_idx >= 96 {
            return false;
        }
        let mut bits = [0u8; 96];
        for f in &self.evdev_fds {
            bits.fill(0);
            let rc = unsafe { ioctl(f.as_raw_fd(), EVIOCGKEY_96, bits.as_mut_ptr()) };
            if rc >= 0 && (bits[byte_idx] & bit_mask) != 0 {
                return true;
            }
        }
        false
    }

    fn keycodes_for_keysyms(&self, wanted: &[u32]) -> Vec<u8> {
        let Some((_, _, min_kc, per_kc, ref syms)) = self.x11 else {
            return Vec::new();
        };
        let step = per_kc.max(1) as usize;
        let mut out = Vec::new();
        for (idx, chunk) in syms.chunks(step).enumerate() {
            if chunk.iter().any(|sym| wanted.contains(sym)) {
                out.push(min_kc.saturating_add(idx as u8));
            }
        }
        out
    }

    fn is_pressed(&mut self, b: PttBinding) -> bool {
        use x11rb::protocol::xproto::ConnectionExt;
        match b {
            PttBinding::Mouse3 => {
                if self.evdev_key_pressed(0x112) {
                    return true;
                }
                if let Some((ref conn, root, _, _, _)) = self.x11 {
                    return conn
                        .query_pointer(root)
                        .ok()
                        .and_then(|c| c.reply().ok())
                        .map(|r| (u16::from(r.mask) & (1 << 9)) != 0)
                        .unwrap_or(false);
                }
                false
            }
            PttBinding::Mouse4 => self.evdev_key_pressed(0x113), // BTN_SIDE
            PttBinding::Mouse5 => self.evdev_key_pressed(0x114), // BTN_EXTRA
            _ => {
                // For layout-dependent keys (letters & symbols), ALWAYS prefer the live X11/XWayland
                // keyboard mapping FIRST so AZERTY/QWERTZ/Colemak resolve to the real physical keycode
                // (X11 keycode = evdev_code + 8), instead of matching US-QWERTY evdev positions.
                let layout_dependent = matches!(b, PttBinding::Letter(_) | PttBinding::Symbol(_));
                if !layout_dependent || self.x11.is_none() {
                    for &ev_code in linux_evdev_codes(b) {
                        if self.evdev_key_pressed(ev_code) {
                            return true;
                        }
                    }
                }
                if self.x11.is_none() {
                    return false;
                }
                let syms: &[u32] = match b {
                    PttBinding::Space => &[0x0020],
                    PttBinding::Tab => &[0xFF09],
                    PttBinding::CapsLock => &[0xFFE5],
                    PttBinding::Backquote => &[0x0060],
                    PttBinding::Control => &[0xFFE3, 0xFFE4],
                    PttBinding::Alt => &[0xFFE9, 0xFFEA],
                    PttBinding::Shift => &[0xFFE1, 0xFFE2],
                    PttBinding::Meta => &[0xFFEB, 0xFFEC],
                    PttBinding::Enter => &[0xFF0D],
                    PttBinding::Backspace => &[0xFF08],
                    PttBinding::Insert => &[0xFF63],
                    PttBinding::Delete => &[0xFFFF],
                    PttBinding::Home => &[0xFF50],
                    PttBinding::End => &[0xFF57],
                    PttBinding::PageUp => &[0xFF55],
                    PttBinding::PageDown => &[0xFF56],
                    PttBinding::Up => &[0xFF52],
                    PttBinding::Down => &[0xFF54],
                    PttBinding::Left => &[0xFF51],
                    PttBinding::Right => &[0xFF53],
                    PttBinding::Letter(c) => return self.check_x11_syms(&[c as u32, c.to_ascii_uppercase() as u32]),
                    PttBinding::Digit(d) => return self.check_x11_syms(&[d as u32, 0xFFB0 + (d - b'0') as u32]),
                    PttBinding::Numpad(d) => return self.check_x11_syms(&[0xFFB0 + (d - b'0') as u32]),
                    PttBinding::Fn(n) => return self.check_x11_syms(&[0xFFBD + n as u32]),
                    PttBinding::Symbol(ch) => {
                        let sym = if (ch as u32) <= 0xFF { ch as u32 } else { 0x0100_0000 | (ch as u32) };
                        let kp = match ch {
                            '+' => Some(0xFFAB),
                            '-' => Some(0xFFAD),
                            '*' => Some(0xFFAA),
                            '/' => Some(0xFFAF),
                            '.' => Some(0xFFAE),
                            _ => None,
                        };
                        return match kp {
                            Some(k) => self.check_x11_syms(&[sym, k]),
                            None => self.check_x11_syms(&[sym]),
                        };
                    }
                    _ => return false,
                };
                self.check_x11_syms(syms)
            }
        }
    }

    fn check_x11_syms(&self, syms: &[u32]) -> bool {
        use x11rb::protocol::xproto::ConnectionExt;
        let Some((ref conn, _, _, _, _)) = self.x11 else {
            return false;
        };
        let kcs = self.keycodes_for_keysyms(syms);
        if kcs.is_empty() {
            return false;
        }
        // Check layout-mapped evdev codes (`X11 keycode - 8`) as well so Wayland global PTT works
        // even when XWayland does not receive background key state.
        if kcs.iter().any(|&kc| kc >= 8 && self.evdev_key_pressed((kc - 8) as usize)) {
            return true;
        }
        let Ok(cookie) = conn.query_keymap() else {
            return false;
        };
        let Ok(reply) = cookie.reply() else {
            return false;
        };
        kcs.into_iter().any(|kc| {
            let byte = (kc / 8) as usize;
            let bit = kc % 8;
            reply.keys.get(byte).map(|v| (v & (1 << bit)) != 0).unwrap_or(false)
        })
    }
}

#[cfg(target_os = "linux")]
fn linux_evdev_codes(b: PttBinding) -> &'static [usize] {
    match b {
        PttBinding::Space => &[57],
        PttBinding::Tab => &[15],
        PttBinding::CapsLock => &[58],
        PttBinding::Backquote => &[41],
        PttBinding::Control => &[29, 97],
        PttBinding::Alt => &[56, 100],
        PttBinding::Shift => &[42, 54],
        PttBinding::Meta => &[125, 126],
        PttBinding::Enter => &[28, 96],
        PttBinding::Backspace => &[14],
        PttBinding::Insert => &[110],
        PttBinding::Delete => &[111],
        PttBinding::Home => &[102],
        PttBinding::End => &[107],
        PttBinding::PageUp => &[104],
        PttBinding::PageDown => &[109],
        PttBinding::Up => &[103],
        PttBinding::Down => &[108],
        PttBinding::Left => &[105],
        PttBinding::Right => &[106],
        PttBinding::Fn(1) => &[59], PttBinding::Fn(2) => &[60], PttBinding::Fn(3) => &[61],
        PttBinding::Fn(4) => &[62], PttBinding::Fn(5) => &[63], PttBinding::Fn(6) => &[64],
        PttBinding::Fn(7) => &[65], PttBinding::Fn(8) => &[66], PttBinding::Fn(9) => &[67],
        PttBinding::Fn(10) => &[68], PttBinding::Fn(11) => &[87], PttBinding::Fn(12) => &[88],
        PttBinding::Fn(13) => &[183], PttBinding::Fn(14) => &[184], PttBinding::Fn(15) => &[185],
        PttBinding::Fn(16) => &[186], PttBinding::Fn(17) => &[187], PttBinding::Fn(18) => &[188],
        PttBinding::Fn(19) => &[189], PttBinding::Fn(20) => &[190], PttBinding::Fn(21) => &[191],
        PttBinding::Fn(22) => &[192], PttBinding::Fn(23) => &[193], PttBinding::Fn(24) => &[194],
        PttBinding::Letter(c) => match c {
            b'q' => &[16], b'w' => &[17], b'e' => &[18], b'r' => &[19], b't' => &[20], b'y' => &[21],
            b'u' => &[22], b'i' => &[23], b'o' => &[24], b'p' => &[25], b'a' => &[30], b's' => &[31],
            b'd' => &[32], b'f' => &[33], b'g' => &[34], b'h' => &[35], b'j' => &[36], b'k' => &[37],
            b'l' => &[38], b'z' => &[44], b'x' => &[45], b'c' => &[46], b'v' => &[47], b'b' => &[48],
            b'n' => &[49], b'm' => &[50],
            _ => &[],
        },
        PttBinding::Digit(d) => match d {
            b'1' => &[2, 79], b'2' => &[3, 80], b'3' => &[4, 81], b'4' => &[5, 75], b'5' => &[6, 76],
            b'6' => &[7, 77], b'7' => &[8, 71], b'8' => &[9, 72], b'9' => &[10, 73], b'0' => &[11, 82],
            _ => &[],
        },
        PttBinding::Numpad(d) => match d {
            b'0' => &[82], b'1' => &[79], b'2' => &[80], b'3' => &[81], b'4' => &[75],
            b'5' => &[76], b'6' => &[77], b'7' => &[71], b'8' => &[72], b'9' => &[73],
            _ => &[],
        },
        PttBinding::Symbol(ch) => match ch {
            '-' => &[12, 74],
            '=' => &[13],
            '[' => &[26],
            ']' => &[27],
            ';' => &[39],
            '\'' => &[40],
            '\\' => &[43],
            ',' => &[51],
            '.' => &[52, 83],
            '/' => &[53, 98],
            '*' => &[55],
            '+' => &[78],
            '<' => &[86],
            '²' => &[41],
            _ => &[],
        },
        _ => &[],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_electron_and_gpui_ptt_keys() {
        assert_eq!(parse_ptt_binding("KeyV"), Some(PttBinding::Letter(b'v')));
        assert_eq!(parse_ptt_binding("Digit4"), Some(PttBinding::Digit(b'4')));
        assert_eq!(parse_ptt_binding("ControlLeft"), Some(PttBinding::Control));
        assert_eq!(parse_ptt_binding("Mouse4"), Some(PttBinding::Mouse4));
        assert_eq!(parse_ptt_binding("Mouse5"), Some(PttBinding::Mouse5));
        assert_eq!(parse_ptt_binding("F8"), Some(PttBinding::Fn(8)));
        assert_eq!(parse_ptt_binding("Backquote"), Some(PttBinding::Backquote));
        // International / AZERTY / Numpad / Arrow keys (Windows/Linux/macOS voice bindings)
        assert_eq!(parse_ptt_binding("²"), Some(PttBinding::Symbol('²')));
        assert_eq!(parse_ptt_binding("twosuperior"), Some(PttBinding::Symbol('²')));
        assert_eq!(parse_ptt_binding("é"), Some(PttBinding::Symbol('é')));
        assert_eq!(parse_ptt_binding("&"), Some(PttBinding::Symbol('&')));
        assert_eq!(parse_ptt_binding("+"), Some(PttBinding::Symbol('+')));
        assert_eq!(canonical_ptt_name("+"), "plus");
        assert_eq!(chord_from_parts("+", true, false, false, false), "ctrl+plus");
        assert_eq!(parse_hotkey_chord("ctrl+plus").unwrap().key, PttBinding::Symbol('+'));
        assert_eq!(format_hotkey_label("ctrl+plus", false), "Ctrl + +");
        assert_eq!(parse_ptt_binding("Numpad0"), Some(PttBinding::Numpad(b'0')));
        assert_eq!(format_hotkey_label("numpad0", false), "Num 0");
        assert_eq!(parse_ptt_binding("ArrowUp"), Some(PttBinding::Up));
        assert_eq!(format_hotkey_label("up", false), "↑");
        assert_eq!(format_hotkey_label("²", false), "²");
        assert!(chord_writes_text(parse_hotkey_chord("²").unwrap()));
        assert!(!chord_writes_text(parse_hotkey_chord("ctrl+²").unwrap()));
        assert!(!chord_writes_text(parse_hotkey_chord("alt").unwrap()));
        assert!(!chord_writes_text(parse_hotkey_chord("capslock").unwrap()));
    }

    #[test]
    fn voice_hotkey_chords_labels_and_conflicts_match_spec() {
        assert_eq!(canonical_chord_name("Ctrl+Shift+KeyM"), "ctrl+shift+m");
        assert_eq!(canonical_chord_name("Shift+Ctrl+KeyM"), "ctrl+shift+m");
        assert_eq!(canonical_chord_name("F9"), "f9");
        assert_eq!(canonical_chord_name("Mouse4"), "mouse4");
        assert_eq!(chord_from_parts("m", true, true, false, false), "ctrl+shift+m");
        assert_eq!(chord_from_parts("control", true, false, false, false), "control");

        let m_chord = parse_hotkey_chord("Ctrl+Shift+KeyM").unwrap();
        assert!(m_chord.ctrl && m_chord.shift && !m_chord.alt && !m_chord.meta);
        assert_eq!(m_chord.key, PttBinding::Letter(b'm'));
        assert!(!chord_writes_text(m_chord));
        assert!(chord_writes_text(parse_hotkey_chord("m").unwrap()));
        assert!(chord_writes_text(parse_hotkey_chord("shift+m").unwrap()));
        assert!(!chord_writes_text(parse_hotkey_chord("f9").unwrap()));
        assert!(!chord_writes_text(parse_hotkey_chord("mouse4").unwrap()));

        assert_eq!(format_hotkey_label("ctrl+shift+m", false), "Ctrl + Maj + M");
        assert_eq!(format_hotkey_label("ctrl+shift+m", true), "Ctrl + Shift + M");
        assert_eq!(format_hotkey_label("mouse4", false), "Souris 4");
        assert_eq!(format_hotkey_label("f9", true), "F9");

        // PTT key cannot be stolen by Mute, Deafen, ToggleOverlay, or SaveClip.
        assert_eq!(
            rebind_voice_hotkey("", "", "", "", VoiceToggleAction::Mute, Some("Mouse4"), Some("mouse4")),
            RebindOutcome::TakenByPtt
        );
        assert_eq!(
            rebind_voice_hotkey("", "", "", "", VoiceToggleAction::ToggleOverlay, Some("Mouse4"), Some("mouse4")),
            RebindOutcome::TakenByPtt
        );
        assert_eq!(
            rebind_voice_hotkey("", "", "", "", VoiceToggleAction::SaveClip, Some("Mouse4"), Some("mouse4")),
            RebindOutcome::TakenByPtt
        );
        // Newest choice wins between Mute, Deafen, ToggleOverlay, and SaveClip.
        assert_eq!(
            rebind_voice_hotkey("f9", "", "", "", VoiceToggleAction::Deafen, Some("F9"), None),
            RebindOutcome::Moved {
                mute: String::new(),
                deafen: "f9".to_string(),
                overlay: String::new(),
                clip: String::new(),
                stolen_from: VoiceToggleAction::Mute,
            }
        );
        assert_eq!(
            rebind_voice_hotkey("f9", "f10", "", "", VoiceToggleAction::ToggleOverlay, Some("F10"), None),
            RebindOutcome::Moved {
                mute: "f9".to_string(),
                deafen: String::new(),
                overlay: "f10".to_string(),
                clip: String::new(),
                stolen_from: VoiceToggleAction::Deafen,
            }
        );
        assert_eq!(
            rebind_voice_hotkey("f9", "f10", "f11", "", VoiceToggleAction::SaveClip, Some("F11"), None),
            RebindOutcome::Moved {
                mute: "f9".to_string(),
                deafen: "f10".to_string(),
                overlay: String::new(),
                clip: "f11".to_string(),
                stolen_from: VoiceToggleAction::ToggleOverlay,
            }
        );
        // Clearing removes only the target action.
        assert_eq!(
            rebind_voice_hotkey("f9", "f10", "f11", "f12", VoiceToggleAction::Mute, None, None),
            RebindOutcome::Updated {
                mute: String::new(),
                deafen: "f10".to_string(),
                overlay: "f11".to_string(),
                clip: "f12".to_string(),
            }
        );
    }
}
