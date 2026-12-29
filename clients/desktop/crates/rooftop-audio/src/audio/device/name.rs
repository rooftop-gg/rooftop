//! Reads the name of a device: what it is, and whether two names are the same one.

fn is_real_audio_device_for_platform(name: &str, is_linux: bool) -> bool {
    let l = name.trim().to_ascii_lowercase();
    if l.is_empty() {
        return false;
    }
    if !is_linux {
        // Windows WASAPI / macOS CoreAudio only expose real OS endpoints; never hide HDMI monitor
        // headphone jacks, SPDIF optical gaming DACs (Astro MixAmp, GameDAC), or 7.1 headsets.
        return l != "null" && !l.contains("discard all samples");
    }
    let skip = [
        "discard all samples",
        "rate converter",
        "plugin for channel",
        "plugin using speex",
        "surround output",
        "open sound system",
        "jack audio",
        "iec958",
        "spdif",
        "hdmi",
        "usb stream output",
        "front output",
        "default audio device",
        "default alsa",
        "dmix",
        "dsnoop",
        "null",
    ];
    !skip.iter().any(|bad| l.contains(bad))
}

pub(crate) fn is_real_audio_device(name: &str) -> bool {
    is_real_audio_device_for_platform(name, cfg!(target_os = "linux"))
}

pub(in crate::audio) fn is_generic_output_name(norm: &str) -> bool {
    let trimmed = norm
        .trim_start_matches("speakers ")
        .trim_start_matches("haut-parleurs ")
        .trim_start_matches("headphones ")
        .trim_start_matches("casque ")
        .trim_start_matches("headset earphone ")
        .trim_start_matches("headset ")
        .trim_start_matches("écouteurs ")
        .trim_start_matches("ecouteurs ")
        .trim_start_matches("audio output ")
        .trim_matches(|c| c == '(' || c == ')' || c == ' ');
    matches!(
        trimmed,
        "usb audio"
            | "usb audio device"
            | "usb pnp sound device"
            | "high definition audio"
            | "high definition audio device"
            | "audio device"
            | "digital audio"
            | "external headphones"
            | "speakers"
            | "headphones"
    )
}

/// Resolve a saved output device name against live OS output names:
/// 1. Exact trimmed match (`rebound = false`)
/// 2. Unique normalized match stripping Windows USB-port prefixes like `"2- "` (`rebound = true`),
///    refusing generic labels so twin devices never false-match.
pub(in crate::audio) fn match_device_index(
    wanted: &str,
    candidates: &[String],
    is_generic: fn(&str) -> bool,
) -> Option<(usize, bool)> {
    let wanted_trim = wanted.trim();
    if wanted_trim.is_empty() {
        return None;
    }
    if let Some(idx) = candidates.iter().position(|c| c.trim() == wanted_trim) {
        return Some((idx, false));
    }
    let wanted_norm = normalize_mic_name(wanted_trim);
    if wanted_norm.is_empty() || is_generic(&wanted_norm) {
        return None;
    }
    let mut matched: Option<usize> = None;
    for (idx, c) in candidates.iter().enumerate() {
        if normalize_mic_name(c) == wanted_norm {
            if matched.is_some() {
                return None;
            }
            matched = Some(idx);
        }
    }
    matched.map(|idx| (idx, true))
}

/// Bubble OS default and Communications endpoints to the top of a device list without hiding or
/// duplicating any device, so headsets stay immediately visible even on PCs with 10+ endpoints.
pub(super) fn prioritize_default_devices(mut list: Vec<String>, preferred: &[Option<&str>]) -> Vec<String> {
    let mut insert_at = 0usize;
    for pref in preferred.iter().flatten() {
        let p = pref.trim();
        if p.is_empty() {
            continue;
        }
        if let Some(pos) = list.iter().position(|x| x.eq_ignore_ascii_case(p)) {
            if pos >= insert_at {
                let item = list.remove(pos);
                list.insert(insert_at, item);
                insert_at += 1;
            }
        }
    }
    list
}

pub fn is_generic_mic_name(norm: &str) -> bool {
    let trimmed = norm
        .trim_start_matches("microphone ")
        .trim_start_matches("micro ")
        .trim_start_matches("headset microphone ")
        .trim_start_matches("headset ")
        .trim_start_matches("audio input ")
        .trim_matches(|c| c == '(' || c == ')' || c == ' ');
    matches!(
        trimmed,
        "usb audio"
            | "usb audio device"
            | "usb pnp sound device"
            | "high definition audio"
            | "high definition audio device"
            | "audio device"
            | "digital audio"
            | "external microphone"
    )
}

pub(crate) fn is_safe_unknown_combo_input(norm: &str) -> bool {
    [
        "usb",
        "realtek",
        "built-in",
        "internal",
        "intégré",
        "integre",
        "high definition",
        "hda",
        "analog",
        "smart sound",
        "focusrite",
        "scarlett",
        "goxlr",
        "elgato",
        "quadcast",
        "solocast",
        "yeti",
        "rode",
        "shure",
    ]
    .iter()
    .any(|t| norm.contains(t))
}

pub fn is_loopback_input_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    [
        "monitor of",
        "moniteur de",
        "monitor von",
        "monitor de",
        "stereo mix",
        "stereomix",
        "mixage stéréo",
        "mixage stereo",
        "mezcla estéreo",
        "mezcla estereo",
        "missaggio stereo",
        "mixagem estéreo",
        "mixagem stereo",
        "miks stereo",
        "what u hear",
        "loopback",
        "soundflower",
        "blackhole",
        ".monitor",
    ]
    .iter()
    .any(|bad| l.contains(bad))
}

/// The sound of the computer or of a console rather than someone's voice: virtual cables and mixers,
/// « Stereo Mix » in the language of the system, capture cards.
fn is_not_a_voice(name: &str) -> bool {
    let mut l = name.to_lowercase();
    // Real headsets and mixing desks say these.
    for real in ["virtual surround", "mixamp", "mixpre", "mixer"] {
        l = l.replace(real, "");
    }
    let has = |terms: &[&str]| terms.iter().any(|t| l.contains(t));
    let is_virtual = has(&[
        "virtual", "vb-audio", "cable", "voicemeeter", "vaio", "broadcast", "sonar", "wave link", "krisp",
        "zoomaudio", "teams audio", "background music", "easyeffects", "noisetorch", "steam streaming",
        "remote audio", "moonlight",
    ]);
    // Two words in an order that changes with the language.
    let is_stereo_mix = has(&[
        "stereo", "stéréo", "estéreo", "sztereó", "стерео", "ステレオ", "立体声", "立體聲", "스테레오",
        "στερεο", "ستيريو",
    ]) && has(&[
        "mix", "miks", "mezcla", "mistura", "měš", "směš", "keverő", "karış", "микш", "мікш", "ミキサ",
        "ミックス", "混音", "믹스", "μίξη", "μείξη", "مزج", "مزيج", "ميكس",
    ]);
    let is_capture_card = has(&[
        "capture", "digital audio interface", "usb digital audio", "cam link", "live gamer",
        "macrosilicon", "hdmi", "spdif", "s/pdif", "hd60", "4k60",
    ]) || (has(&["usb video", "4k x", "4k pro"]) && !is_named_mic(&l) && !l.contains("webcam"));
    is_virtual || is_stereo_mix || is_capture_card || has(&["wave out mix", "what you hear"]) || is_loopback_input_name(name)
}

/// Does the name, in lower case, say « microphone » in the language of the system?
fn is_named_mic(l: &str) -> bool {
    [
        "microph", "micróf", "microf", "mikro", "micro ", "mic ", "マイク", "микрофон", "мікрофон", "麦克风",
        "麥克風", "마이크", "ميكروفون", "μικρόφωνο",
    ]
    .iter()
    .any(|t| l.contains(t))
        || l.ends_with(" mic")
}

/// How likely someone speaks into this input: it stands in for a silent one in that order, the names
/// that prove nothing last. None for what is not a voice, which only the user or the system can pick.
pub(crate) fn stand_in_rank(name: &str) -> Option<u8> {
    if !is_real_audio_device(name) || is_not_a_voice(name) {
        return None;
    }
    let l = name.to_lowercase();
    if ["line in", "sample"].iter().any(|t| l == *t || l.starts_with(&format!("{t} "))) {
        // What a mixing desk plays, or an empty jack: after its microphone.
        return Some(5);
    }
    let is_named_mic = is_named_mic(&l);
    Some(match classify_mic_label(name) {
        "headset" => 0,
        "usb" if is_named_mic || USB_MICS.iter().any(|t| l.contains(t)) => 0,
        "builtin" => 1,
        "webcam" => 2,
        "bluetooth" => 4,
        _ if is_named_mic => 3,
        _ => 5,
    })
}

/// The same with what the system says of the input, which passes before its name: a microphone or a
/// headset, then what it does not tell, then a line or a virtual input. A digital or a network one never is.
/// Windows gives both types; macOS only tells an aggregate, and Linux nothing.
pub(in crate::audio) fn typed_stand_in_rank(
    name: &str,
    kind: cpal::DeviceType,
    interface: cpal::InterfaceType,
) -> Option<(u8, u8)> {
    use cpal::{DeviceType, InterfaceType::*};
    let by_name = stand_in_rank(name)?;
    let by_type = match (kind, interface) {
        (_, Spdif | Hdmi | DisplayPort | Network) => return None,
        (_, Bluetooth) => return Some((1, 4)),
        (_, Line | Virtual | Aggregate) => 2,
        (DeviceType::Microphone | DeviceType::Headset | DeviceType::Handset, _) => 0,
        (DeviceType::Speaker | DeviceType::Headphones | DeviceType::Tuner | DeviceType::Virtual, _) => 2,
        _ => 1,
    };
    Some((by_type, by_name))
}

/// Strip transient OS / USB-port prefixes so saved mic names survive reboots and port changes,
/// including Windows WASAPI names like `"Microphone (2- HyperX Cloud II)"`.
pub fn normalize_mic_name(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    for prefix in ["default - ", "par défaut - ", "par defaut - ", "communications - "] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.trim().to_string();
        }
    }
    // Strip leading `<digits>- ` (e.g. "2- hyperx cloud ii").
    if let Some(dash_idx) = s.find("- ") {
        if dash_idx > 0 && s[..dash_idx].bytes().all(|b| b.is_ascii_digit()) {
            s = s[dash_idx + 2..].trim().to_string();
        }
    }
    // Strip embedded `(<digits>- ` (e.g. "microphone (2- hyperx cloud ii)" -> "microphone (hyperx cloud ii)").
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'(' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > i + 1 && j + 1 < bytes.len() && bytes[j] == b'-' && bytes[j + 1] == b' ' {
                out.push('(');
                i = j + 2;
                while i < bytes.len() && bytes[i] == b' ' {
                    i += 1;
                }
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out.trim().to_string()
}

/// Microphones and interfaces one plugs in, by what their name says.
const USB_MICS: &[&str] = &[
    "yeti", "shure", "mv7", "sm7", "rode", "quadcast", "solocast", "elgato", "wave:", "fifine", "at2020",
    "focusrite", "scarlett", "goxlr", "presonus", "behringer", "tonor", "maono", "samson", "snowball",
    "condenser",
];

/// Coarse anonymous hardware category for telemetry (zero personal device names).
pub fn classify_mic_label(raw: &str) -> &'static str {
    let l = normalize_mic_name(raw);
    if l.is_empty() {
        return "unknown";
    }
    if is_not_a_voice(raw) {
        return "virtual";
    }
    let has = |terms: &[&str]| terms.iter().any(|t| l.contains(t));
    if has(&[
        "airpods",
        "bluetooth",
        "bluez",
        "hands-free",
        "handsfree",
        "ag audio",
        "bthhfenum",
        "hfp",
        "a2dp",
        "buds",
        "earbuds",
        "freebuds",
        "wh-",
        "wf-",
        "bose",
        "quietcomfort",
        "jabra",
        "beats",
        "powerbeats",
        "soundcore",
        "anker",
        "aeroclip",
        "aerofit",
    ]) {
        return "bluetooth";
    }
    if has(&["webcam", "camera", "c920", "c922", "brio", "streamcam", "facecam", "facetime", "hd pro"]) {
        return "webcam";
    }
    if has(&[
        "headset",
        "casque",
        "hyperx",
        "cloud",
        "logitech g",
        "razer",
        "corsair",
        "arctis",
        "steelseries",
        "sennheiser",
        "epos",
        "astro",
        "turtle",
        "plantronics",
        "beyerdynamic",
    ]) {
        return "headset";
    }
    if has(&[
        "built-in",
        "internal",
        "intégré",
        "integre",
        "array",
        "realtek",
        "smart sound",
        "macbook",
        "laptop",
        "display audio",
        "digital mic",
    ]) {
        return "builtin";
    }
    if l.contains("usb") || has(USB_MICS) {
        return "usb";
    }
    "other"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mic_label_normalization_and_classification() {
        assert_eq!(normalize_mic_name("Default - 2- HyperX Cloud II"), "hyperx cloud ii");
        assert_eq!(
            normalize_mic_name("Microphone (2- HyperX Cloud II)"),
            normalize_mic_name("Microphone (HyperX Cloud II)")
        );
        assert_eq!(
            normalize_mic_name("Headset Microphone (12- SteelSeries Arctis 7)"),
            "headset microphone (steelseries arctis 7)"
        );
        assert_eq!(normalize_mic_name("Communications - Logitech C920"), "logitech c920");
        assert_eq!(classify_mic_label("HyperX Cloud II Wireless"), "headset");
        assert_eq!(classify_mic_label("Logitech HD Pro Webcam C920"), "webcam");
        assert_eq!(classify_mic_label("Shure MV7 USB"), "usb");
        assert_eq!(classify_mic_label("AirPods Pro Hands-Free"), "bluetooth");
        assert_eq!(classify_mic_label("Headset (WH-1000XM4)"), "bluetooth");
        assert_eq!(classify_mic_label("Headphones (Sony WF-1000XM5 AG Audio)"), "bluetooth");
        assert_eq!(classify_mic_label("Realtek High Definition Audio"), "builtin");
        assert_eq!(classify_mic_label("Microphone Array (Intel(R) Smart Sound Technology)"), "builtin");
        assert_eq!(classify_mic_label("Microphone (Realtek(R) Audio)"), "builtin");
        assert_eq!(classify_mic_label("CABLE Output (VB-Audio Virtual Cable)"), "virtual");
        assert_eq!(classify_mic_label("Steam Streaming Microphone"), "virtual");
        assert!(is_loopback_input_name("Monitor of Built-in Audio Analog Stereo"));
        assert!(is_loopback_input_name("Mixage stéréo (Realtek Audio)"));
        assert!(!is_loopback_input_name("HyperX QuadCast S"));
    }

    #[test]
    fn the_sound_of_the_computer_or_of_a_console_never_stands_in_for_a_microphone() {
        for name in [
            "CABLE Output (VB-Audio Virtual Cable)",
            "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)",
            "SteelSeries Sonar - Microphone (SteelSeries Sonar Virtual Audio Device)",
            "Microfono (Steam Streaming Microphone)",
            "BlackHole 2ch",
            "Stereo Mix (Realtek(R) Audio)",
            "ステレオ ミキサー (Realtek(R) Audio)",
            "立体声混音 (Realtek(R) Audio)",
            "立體聲混音 (Realtek(R) Audio)",
            "Стерео микшер (Realtek(R) Audio)",
            "스테레오 믹스(Realtek(R) Audio)",
            "Stereo Karışımı (Realtek(R) Audio)",
            "Mistura estéreo (Realtek(R) Audio)",
            "MIXAGE STÉRÉO (Realtek(R) Audio)",
            "Digital Audio Interface (USB3.0 HD Audio Capture)",
            "Digital Audio Interface (USB Digital Audio)",
            "Game Capture HD60 X (Elgato)",
            "Digital Audio Interface (Cam Link 4K)",
            "Elgato 4K Pro",
            "USB Video",
            "Broadcast Stream Mix (TC-HELICON GoXLR)",
            "",
        ] {
            assert_eq!(stand_in_rank(name), None, "{name}");
        }
        for name in [
            "Microphone (HyperX Virtual Surround Sound)",
            "Microphone (Logitech 4K Pro Webcam)",
            "Microphone (USB Video Device)",
            "Astro MixAmp Pro Analog Stereo",
            "Yamaha AG06 Mixer Analog Stereo",
        ] {
            assert!(stand_in_rank(name).is_some(), "{name}");
        }
        let goxlr = stand_in_rank("Chat Mic (TC-HELICON GoXLR)");
        for name in ["Sample (TC-HELICON GoXLR)", "Line In (GoXLR)"] {
            assert!(stand_in_rank(name) > goxlr, "{name}");
        }
        let mut names = [
            "In 1-2 (MOTU M Series)",
            "USB Audio Device",
            "Headset (WH-1000XM4 Hands-Free)",
            "Microphone (Unheard Of)",
            "マイク (Unheard Of)",
            "Logitech C920 Webcam",
            "Microphone Array (Realtek Audio)",
            "Microphone (USB PnP Sound Device)",
            "Elgato Wave:3",
            "Stereo Microphone (Zoom H2n)",
        ];
        names.sort_by_key(|name| stand_in_rank(name).expect(name));
        assert_eq!(names[..2], ["Microphone (USB PnP Sound Device)", "Elgato Wave:3"]);
        assert_eq!(names[8..], ["In 1-2 (MOTU M Series)", "USB Audio Device"], "in doubt, last");
    }

    #[test]
    fn what_the_system_says_of_an_input_passes_before_its_name() {
        use cpal::{DeviceType::{Headset, Microphone, Unknown}, InterfaceType::{self, Aggregate, Bluetooth, BuiltIn, DisplayPort, Hdmi, Line, Network, Spdif, Usb}};
        let rank = typed_stand_in_rank;
        // Best first: names that prove nothing or that deceive.
        let ranked = [
            rank("Blue Yeti", Microphone, Usb),
            rank("Analogue 1 + 2", Microphone, Usb),
            rank("Yeti Aux", Unknown, BuiltIn),
            rank("Headset (Unheard Of)", Headset, Bluetooth),
            rank("Yeti Line", Unknown, Line),
        ];
        assert!(ranked.is_sorted() && ranked[0].is_some(), "{ranked:?}");
        assert_eq!(rank("Yeti Mix", Unknown, Aggregate).unwrap().0, 2);
        for digital in [Spdif, Hdmi, DisplayPort, Network] {
            assert_eq!(rank("Microphone (Unheard Of)", Unknown, digital), None);
        }
        // A virtual cable says it is a microphone.
        assert_eq!(rank("CABLE Output (VB-Audio Virtual Cable)", Microphone, InterfaceType::Unknown), None);
    }

    #[test]
    fn windows_audio_filter_keeps_hdmi_spdif_and_virtual_headsets_while_linux_filters_alsa_plugins() {
        // Real Windows WASAPI endpoints that gamers use (HDMI monitor jacks, optical DACs, Sonar)
        assert!(is_real_audio_device_for_platform(
            "DELL U2720Q (NVIDIA High Definition Audio HDMI)",
            false
        ));
        assert!(is_real_audio_device_for_platform(
            "Digital Audio (S/PDIF) (Astro MixAmp Pro)",
            false
        ));
        assert!(is_real_audio_device_for_platform(
            "Realtek SPDIF Optical Output",
            false
        ));
        assert!(is_real_audio_device_for_platform(
            "SteelSeries Sonar - Gaming (SteelSeries Sonar Virtual Audio Device)",
            false
        ));
        assert!(is_real_audio_device_for_platform(
            "7.1 Surround Output (Logitech G PRO X)",
            false
        ));
        assert!(!is_real_audio_device_for_platform("null", false));
        assert!(!is_real_audio_device_for_platform("", false));

        // Linux ALSA virtual plugins stay filtered out
        assert!(!is_real_audio_device_for_platform("hdmi:CARD=NVidia,DEV=0", true));
        assert!(!is_real_audio_device_for_platform("iec958:CARD=Generic,DEV=0", true));
        assert!(!is_real_audio_device_for_platform("dmix:CARD=PCH,DEV=0", true));
        assert!(is_real_audio_device_for_platform("HyperX Cloud II Wireless", true));
    }

    #[test]
    fn output_device_matching_handles_windows_usb_port_renames_and_blocks_generic_collisions() {
        let devices = vec![
            "Speakers (Realtek(R) Audio)".to_string(),
            "Headphones (2- HyperX Cloud II Wireless)".to_string(),
            "SteelSeries Sonar - Chat (SteelSeries Sonar Virtual Audio Device)".to_string(),
        ];
        // Exact match (with stray whitespace tolerated)
        assert_eq!(
            match_device_index("  SteelSeries Sonar - Chat (SteelSeries Sonar Virtual Audio Device) ", &devices, is_generic_output_name),
            Some((2, false))
        );
        // Windows USB port / driver reinstall prefix rename ("Headphones (HyperX...)" -> "Headphones (2- HyperX...)")
        assert_eq!(
            match_device_index("Headphones (HyperX Cloud II Wireless)", &devices, is_generic_output_name),
            Some((1, true))
        );
        // Generic devices never false-rebind onto a different generic USB endpoint
        let generics = vec![
            "Speakers (2- USB Audio Device)".to_string(),
            "Speakers (High Definition Audio Device)".to_string(),
        ];
        assert_eq!(
            match_device_index("Speakers (USB Audio Device)", &generics, is_generic_output_name),
            None
        );
        // Ambiguous normalized matches (two identically-named ports) return None rather than guessing
        let twins = vec![
            "Headphones (2- HyperX Cloud II)".to_string(),
            "Headphones (3- HyperX Cloud II)".to_string(),
        ];
        assert_eq!(
            match_device_index("Headphones (HyperX Cloud II)", &twins, is_generic_output_name),
            None
        );
    }

    #[test]
    fn prioritize_default_devices_bubbles_os_default_and_communications_to_top() {
        let raw = vec![
            "Monitor 1 (NVIDIA High Definition Audio)".to_string(),
            "Monitor 2 (NVIDIA High Definition Audio)".to_string(),
            "Monitor 3 (NVIDIA High Definition Audio)".to_string(),
            "Realtek Digital Output".to_string(),
            "Speakers (Realtek(R) Audio)".to_string(),
            "SteelSeries Sonar - Media".to_string(),
            "SteelSeries Sonar - Aux".to_string(),
            "SteelSeries Sonar - Chat".to_string(),
            "Headphones (Logitech G PRO X)".to_string(),
        ];
        let ordered = prioritize_default_devices(
            raw.clone(),
            &[
                Some("Headphones (Logitech G PRO X)"),
                Some("SteelSeries Sonar - Chat"),
            ],
        );
        assert_eq!(ordered.len(), raw.len());
        assert_eq!(ordered[0], "Headphones (Logitech G PRO X)");
        assert_eq!(ordered[1], "SteelSeries Sonar - Chat");
        // Duplicate preference entries do not reorder twice or drop items
        let deduped = prioritize_default_devices(
            raw.clone(),
            &[
                Some("SteelSeries Sonar - Chat"),
                Some("SteelSeries Sonar - Chat"),
            ],
        );
        assert_eq!(deduped.len(), raw.len());
        assert_eq!(deduped[0], "SteelSeries Sonar - Chat");
    }
}
