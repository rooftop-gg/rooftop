use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    #[default]
    Fr,
    En,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::Fr => "fr",
            Lang::En => "en",
        }
    }

    pub fn t<'a>(self, fr: &'a str, en: &'a str) -> &'a str {
        match self {
            Lang::Fr => fr,
            Lang::En => say(en),
        }
    }
}

/// The languages someone can read, other than French and English: each is made from the English,
/// one text after the other (`shared/lang/<code>.json`); what its file does not give stays in English.
/// The code still speaks French or English (`Lang`): someone who reads Spanish has `Lang::En`.
/// `es` is the Spanish of Spain, `es-419` the one of Latin America;
/// `pt` is the Portuguese of Brazil, `pt-PT` the one of Portugal.
pub const EXTRA_LANGS: &[(&str, &str)] = &[
    ("es", "Español (España)"),
    ("es-419", "Español (Latinoamérica)"),
    ("pt", "Português (Brasil)"),
    ("pt-PT", "Português (Portugal)"),
    ("de", "Deutsch"),
    ("ja", "日本語"),
    ("zh-CN", "简体中文"),
    ("zh-TW", "繁體中文"),
    ("ar", "العربية"),
];

/// Every language someone can pick, in the order shown: French, English, then `EXTRA_LANGS`.
pub fn read_langs() -> impl Iterator<Item = (&'static str, &'static str)> {
    [("fr", "Français"), ("en", "English")].into_iter().chain(EXTRA_LANGS.iter().copied())
}

/// A language's name in its own words ("fr" -> "Français"); the code when it is not known.
pub fn lang_name(code: &str) -> &str {
    read_langs().find(|(one, _)| *one == code).map_or(code, |(_, name)| name)
}

static EXTRA: AtomicU8 = AtomicU8::new(0);

/// One file of texts, read the first time it is needed.
type Catalog = LazyLock<HashMap<String, String>>;

macro_rules! catalog_file {
    ($file:literal) => {
        LazyLock::new(|| serde_json::from_str(include_str!(concat!("../../../../../shared/lang/", $file))).unwrap_or_default())
    };
}

static ES: Catalog = catalog_file!("es.json");
static ES_419: Catalog = catalog_file!("es-419.json");
static PT: Catalog = catalog_file!("pt.json");
static PT_PT: Catalog = catalog_file!("pt-PT.json");
static DE: Catalog = catalog_file!("de.json");
static JA: Catalog = catalog_file!("ja.json");
static ZH_CN: Catalog = catalog_file!("zh-CN.json");
static ZH_TW: Catalog = catalog_file!("zh-TW.json");
static AR: Catalog = catalog_file!("ar.json");

/// Which other language is read now (`None`: the English stays English).
pub fn set_extra(code: Option<&str>) {
    let at = code.and_then(|c| EXTRA_LANGS.iter().position(|(one, _)| *one == c)).map_or(0, |i| i as u8 + 1);
    EXTRA.store(at, Ordering::Relaxed);
}

pub fn extra() -> Option<&'static str> {
    match EXTRA.load(Ordering::Relaxed) {
        0 => None,
        at => EXTRA_LANGS.get(at as usize - 1).map(|(code, _)| *code),
    }
}

/// Maps an OS or BCP-47 locale tag (e.g. `"ja-JP"`, `"fr_FR.UTF-8"`, `"es-MX"`, `"zh-Hant-TW"`)
/// into Desktop's `(Lang, Option<&'static str>)` pair matching Web's `localeOf()`.
pub fn locale_of_tag(raw: &str) -> (Lang, Option<&'static str>) {
    let trimmed = raw
        .trim()
        .split('.')
        .next()
        .unwrap_or("")
        .split('@')
        .next()
        .unwrap_or("")
        .trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("c")
        || trimmed.eq_ignore_ascii_case("posix")
    {
        return (Lang::En, None);
    }
    let code = trimmed.to_ascii_lowercase().replace('_', "-");
    if code == "fr" || code.starts_with("fr-") {
        return (Lang::Fr, None);
    }
    if code == "en" || code.starts_with("en-") {
        return (Lang::En, None);
    }
    if code.starts_with("es-") && code != "es-es" && !code.starts_with("es-es-") {
        return (Lang::En, Some("es-419"));
    }
    if code == "es" || code.starts_with("es-") {
        return (Lang::En, Some("es"));
    }
    if code == "pt-pt" || code.starts_with("pt-pt-") {
        return (Lang::En, Some("pt-PT"));
    }
    if code == "pt" || code.starts_with("pt-") {
        return (Lang::En, Some("pt"));
    }
    if code == "de" || code.starts_with("de-") {
        return (Lang::En, Some("de"));
    }
    if code == "ja" || code.starts_with("ja-") {
        return (Lang::En, Some("ja"));
    }
    if code == "zh-tw"
        || code.starts_with("zh-tw-")
        || code == "zh-hk"
        || code.starts_with("zh-hk-")
        || code == "zh-mo"
        || code.starts_with("zh-mo-")
        || code == "zh-hant"
        || code.starts_with("zh-hant-")
    {
        return (Lang::En, Some("zh-TW"));
    }
    if code == "zh" || code.starts_with("zh-") {
        return (Lang::En, Some("zh-CN"));
    }
    if code == "ar" || code.starts_with("ar-") {
        return (Lang::En, Some("ar"));
    }
    (Lang::En, None)
}

/// Detects the OS UI locale on first boot so Japanese, English, German, Spanish, etc. users
/// never land in hardcoded French on a fresh Desktop install.
pub fn detect_system_locale() -> Option<(Lang, Option<&'static str>)> {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetUserDefaultLocaleName(lp_locale_name: *mut u16, cch_locale_name: i32) -> i32;
        }
        let mut buf = [0u16; 85];
        // SAFETY: `buf` is valid writable storage of length 85 (LOCALE_NAME_MAX_LENGTH).
        let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
        if len > 1 {
            let tag = String::from_utf16_lossy(&buf[..(len as usize).saturating_sub(1)]);
            if !tag.trim().is_empty() {
                return Some(locale_of_tag(&tag));
            }
        }
    }
    for key in ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"] {
        if let Ok(val) = std::env::var(key) {
            for part in val.split(':') {
                let trimmed = part.trim();
                if trimmed.is_empty()
                    || trimmed.eq_ignore_ascii_case("c")
                    || trimmed.to_ascii_uppercase().starts_with("C.")
                    || trimmed.eq_ignore_ascii_case("posix")
                {
                    continue;
                }
                return Some(locale_of_tag(trimmed));
            }
        }
    }
    None
}

/// Active UI language code (`"ja"`, `"zh-CN"`, `"zh-TW"`, `"ar"`, `"es"`, `"de"`, `"pt"`, `"pt-PT"`, or `"fr"`/`"en"`).
pub fn active_code(lang: Lang) -> &'static str {
    extra().unwrap_or_else(|| lang.code())
}

/// Whether a UI language code uses right-to-left layout (`ar`).
pub fn is_rtl_code(code: &str) -> bool {
    let lower = code.trim().to_ascii_lowercase();
    lower == "ar" || lower.starts_with("ar-") || lower.starts_with("ar_")
}

/// Whether the active UI language uses right-to-left layout.
pub fn is_rtl(lang: Lang) -> bool {
    is_rtl_code(active_code(lang))
}

fn catalog(code: &str) -> Option<&'static HashMap<String, String>> {
    match code {
        "es" => Some(&ES),
        "es-419" => Some(&ES_419),
        "pt" => Some(&PT),
        "pt-PT" => Some(&PT_PT),
        "de" => Some(&DE),
        "ja" => Some(&JA),
        "zh-CN" => Some(&ZH_CN),
        "zh-TW" => Some(&ZH_TW),
        "ar" => Some(&AR),
        _ => None,
    }
}

/// An English text in the language read now.
pub fn say(en: &str) -> &str {
    extra().map_or(en, |code| say_in(code, en))
}

/// An English text in one language; the English when its file does not give it.
pub fn say_in<'a>(code: &str, en: &'a str) -> &'a str {
    catalog(code).and_then(|cat| cat.get(en)).map_or(en, |there| there.as_str())
}

#[derive(Debug, Clone, Copy)]
pub struct Words {
    pub lang: Lang,
}

impl Words {
    pub fn new(lang: Lang) -> Self {
        Self { lang }
    }

    pub fn t<'a>(&self, fr: &'a str, en: &'a str) -> &'a str {
        self.lang.t(fr, en)
    }

    // Door / Auth
    pub fn account_title(&self) -> &'static str { self.t("Entre ton e-mail", "Enter your email") }
    pub fn email_placeholder(&self) -> &'static str { self.t("ton@email.com", "you@example.com") }
    pub fn send_code(&self) -> &'static str { self.t("Continuer", "Continue") }
    pub fn code_title(&self) -> &'static str { self.t("Vérifie ta boîte mail", "Check your inbox") }
    pub fn code_line(&self) -> &'static str { self.t("Entre le code à 6 chiffres reçu par e-mail.", "Enter the 6-digit code from your email.") }
    pub fn account_line(&self) -> &'static str {
        self.t("Première fois ? Le même code crée ton compte.", "First time? The same code makes your account.")
    }
    pub fn choose_name(&self) -> &'static str { self.t("Choisis ton pseudo", "Choose your handle") }
    pub fn name_rule(&self) -> &'static str { self.t("3 à 16 lettres, chiffres, _ . -", "3 to 16 letters, digits, _ . -") }
    pub fn enter(&self) -> &'static str { self.t("Entrer sur Rooftop", "Enter Rooftop") }
    pub fn back(&self) -> &'static str { self.t("Retour", "Back") }

    // Top bar & Navigation
    pub fn friends(&self) -> &'static str { self.t("Amis", "Friends") }
    pub fn invite(&self) -> &'static str { self.t("Inviter", "Invite") }
    pub fn copy_my_link(&self) -> &'static str { self.t("Copier mon lien d'ami", "Copy my friend link") }
    pub fn invite_to(&self, room: &str) -> String {
        match self.lang {
            Lang::Fr => format!("Inviter dans {room}"),
            Lang::En => format!("Invite to {room}"),
        }
    }
    pub fn copy_room_link(&self) -> &'static str { self.t("Copier le lien du salon", "Copy room link") }
    pub fn copied(&self) -> &'static str { self.t("Copié", "Copied") }
    pub fn add_friend(&self) -> &'static str { self.t("Ajouter", "Add") }
    pub fn add_friend_hint(&self) -> &'static str { self.t("Ajoute un ami pour discuter", "Add a friend to chat") }
    pub fn friend_pseudo(&self) -> &'static str { self.t("Son pseudo (@nom)", "Their handle (@name)") }

    // MSN Presence
    pub fn status_online(&self) -> &'static str { self.t("En ligne", "Online") }
    pub fn status_away(&self) -> &'static str { self.t("Absent", "Away") }
    pub fn status_busy(&self) -> &'static str { self.t("Occupé", "Busy") }
    pub fn status_busy_about(&self) -> &'static str { self.t("Sans alertes, sons ni wizz", "No alerts, sounds or wizz") }
    pub fn status_invisible(&self) -> &'static str { self.t("Invisible", "Invisible") }
    pub fn status_invisible_about(&self) -> &'static str { self.t("Apparaître hors ligne pour tes amis", "Appear offline to friends") }
    pub fn mood_placeholder(&self) -> &'static str { self.t("Ajouter un message perso", "Add a personal message") }
    pub fn profile_and_settings(&self) -> &'static str { self.t("Profil et réglages", "Profile & settings") }

    // Hall & Room
    pub fn read(&self) -> &'static str { self.t("Lire", "Read") }
    pub fn add_topic(&self) -> &'static str { self.t("+ Ajouter un sujet", "+ Add a topic") }
    /// The same on a narrow stage.
    pub fn add_topic_short(&self) -> &'static str { self.t("+ Sujet", "+ Topic") }
    pub fn write(&self) -> &'static str { self.t("Écrire", "Write") }
    pub fn solo_ready(&self) -> &'static str {
        self.t(
            "Ton micro est prêt. Partage le lien pour faire venir tes amis.",
            "Your mic is ready. Share the link to bring your friends in.",
        )
    }
    pub fn mic_switch_detected(&self, label: &str) -> String {
        match self.lang {
            Lang::Fr => format!("Voix détectée sur « {label} »"),
            Lang::En => format!("Voice detected on “{label}”"),
        }
    }
    pub fn mic_switch_btn(&self) -> &'static str {
        self.t("Utiliser", "Switch")
    }
    pub fn mic_switched_toast(&self, label: &str) -> String {
        match self.lang {
            Lang::Fr => format!("Micro activé : {label}"),
            Lang::En => format!("Switched mic to {label}"),
        }
    }
    pub fn mic_switch_failed(&self) -> &'static str {
        self.t("Impossible d'activer ce micro.", "Could not switch to that microphone.")
    }
    pub fn mic_unheard(&self) -> &'static str {
        self.t("Ton micro n'envoie aucun son", "Your mic sends no sound")
    }
    pub fn undo(&self) -> &'static str {
        self.t("Annuler", "Undo")
    }
    /// « 5 546 / 4 000 »: how long the words are against the limit, grouped as each language writes numbers.
    pub fn count_of(&self, count: usize, max: usize) -> String {
        format!("{} / {}", self.number(count), self.number(max))
    }
    pub fn number(&self, n: usize) -> String {
        let digits = n.to_string();
        let sep = match self.lang {
            Lang::Fr => '\u{202f}',
            _ => ',',
        };
        let mut out = String::new();
        for (i, ch) in digits.chars().enumerate() {
            if i > 0 && (digits.len() - i) % 3 == 0 {
                out.push(sep);
            }
            out.push(ch);
        }
        out
    }
    pub fn chat_empty(&self) -> &'static str {
        self.t(
            "Les messages du salon restent ici, même hors vocal.",
            "Room messages stay here, even out of voice.",
        )
    }

    // Status bar
    pub fn connected(&self) -> &'static str { self.t("Connecté", "Connected") }
    pub fn feedback(&self) -> &'static str { self.t("Feedback", "Feedback") }
    pub fn whats_new(&self) -> &'static str { self.t("Quoi de neuf", "What's new") }

    // Settings
    pub fn settings(&self) -> &'static str { self.t("Réglages", "Settings") }
    pub fn applies_now(&self) -> &'static str {
        self.t(
            "Appliqué en direct (sauf champs avec bouton Enregistrer).",
            "Applies live (except fields with a Save button).",
        )
    }
    pub fn sec_profile(&self) -> &'static str { self.t("Profil", "Profile") }
    pub fn sec_audio_video(&self) -> &'static str { self.t("Audio & Vidéo", "Audio & Video") }
    pub fn sec_notifications(&self) -> &'static str { self.t("Notifications & Sons", "Notifications & Sounds") }
    pub fn sec_appearance(&self) -> &'static str { self.t("Apparence et langue", "Appearance & language") }
    pub fn sec_agent(&self) -> &'static str { self.t("Agent IA", "AI Agent") }
    pub fn sec_account(&self) -> &'static str { self.t("Compte", "Account") }
    pub fn profile_sub(&self) -> &'static str {
        self.t("Ta carte, comme les autres la voient. Clique sur ce que tu veux changer.", "Your card, as others see it. Click what you want to change.")
    }
    pub fn my_status(&self) -> &'static str { self.t("Mon statut", "My status") }
    pub fn auto_away(&self) -> &'static str { self.t("Passage auto en absent", "Auto-away when idle") }
    pub fn auto_away_about(&self) -> &'static str {
        self.t(
            "Quand tu es En ligne, passe en Absent après 5 min d'inactivité et revient En ligne dès ton retour (conserve Occupé).",
            "While Online, switches to Away after 5 min idle and returns Online as soon as you are back (keeps Busy).",
        )
    }
    pub fn upload_photo(&self) -> &'static str { self.t("Importer une photo", "Upload photo") }
    pub fn card_ambiance(&self) -> &'static str { self.t("Couleur de ta carte et de ton nom", "Color of your card and name") }
    pub fn other_color(&self) -> &'static str { self.t("Couleur libre", "Custom color") }
    pub fn preview_speaking(&self) -> &'static str { self.t("Aperçu · En train de parler", "Preview · Speaking") }
    pub fn in_voice_count(&self, n: usize) -> String {
        match self.lang {
            Lang::Fr => format!("{n} en vocal"),
            Lang::En => format!("{n} in voice"),
        }
    }
    pub fn theme_name(&self, choice: crate::theme::ThemeChoice) -> &'static str {
        use crate::theme::ThemeChoice;
        match choice {
            ThemeChoice::Obsidian => "Obsidian",
            ThemeChoice::Onyx => "Onyx",
            ThemeChoice::Sumi => "Sumi",
            ThemeChoice::Ruri => "Ruri",
            ThemeChoice::Hinoki => "Hinoki",
            ThemeChoice::Paper => self.t("Papier", "Paper"),
            ThemeChoice::System => self.t("Système", "System"),
        }
    }

    // Launch at startup & system tray (first-launch prompt & Settings)
    pub fn group_startup(&self) -> &'static str {
        self.t("Démarrage & Barre système", "Startup & System tray")
    }
    pub fn launch_at_startup(&self) -> &'static str {
        self.t("Lancer Rooftop au démarrage", "Launch Rooftop at startup")
    }
    pub fn launch_at_startup_on(&self) -> &'static str {
        self.t(
            "Rooftop démarre automatiquement avec ton ordinateur.",
            "Rooftop opens automatically when your computer starts.",
        )
    }
    pub fn launch_at_startup_off(&self) -> &'static str {
        self.t(
            "Tu lances Rooftop manuellement.",
            "You launch Rooftop manually.",
        )
    }
    pub fn start_minimized(&self) -> &'static str {
        self.t(
            "Démarrer réduit dans la barre système",
            "Start minimized to system tray",
        )
    }
    pub fn start_minimized_on(&self) -> &'static str {
        self.t(
            "S'ouvre en arrière-plan au démarrage pour un accès instantané.",
            "Starts quietly in the background at login for instant opening.",
        )
    }
    pub fn start_minimized_off(&self) -> &'static str {
        self.t(
            "Affiche la fenêtre au premier plan quand l'ordinateur démarre.",
            "Shows the window in front when your computer starts.",
        )
    }
    pub fn minimize_to_tray(&self) -> &'static str {
        self.t(
            "Réduire dans la barre système",
            "Minimize to system tray",
        )
    }
    pub fn minimize_to_tray_on(&self) -> &'static str {
        self.t(
            "Le bouton réduire cache aussi la fenêtre dans la barre système.",
            "The minimize button also hides the window in the system tray.",
        )
    }
    pub fn minimize_to_tray_off(&self) -> &'static str {
        self.t(
            "Le bouton réduire garde Rooftop dans la barre des tâches.",
            "The minimize button keeps Rooftop in the taskbar.",
        )
    }
    pub fn tray_bg_notice_title(&self) -> &'static str {
        self.t("Rooftop reste en arrière-plan", "Rooftop stays in the background")
    }
    pub fn tray_bg_notice_body(&self) -> &'static str {
        self.t(
            "Clique sur l'icône dans la barre système pour rouvrir, ou clic droit › Quitter pour fermer.",
            "Click the tray icon to reopen, or right-click › Quit to exit completely.",
        )
    }
}

#[cfg(test)]
mod count_tests {
    use super::*;

    #[test]
    fn the_count_of_words_reads_as_each_language_writes_numbers() {
        assert_eq!(Words::new(Lang::Fr).count_of(5546, 4000), "5\u{202f}546 / 4\u{202f}000");
        assert_eq!(Words::new(Lang::En).count_of(5546, 4000), "5,546 / 4,000");
        assert_eq!(Words::new(Lang::En).number(999), "999");
        assert_eq!(Words::new(Lang::En).number(1_234_567), "1,234,567");
    }
}

#[cfg(test)]
mod other_language_tests {
    use super::*;

    #[test]
    fn spanish_is_made_from_the_english_and_what_it_lacks_stays_english() {
        assert_eq!(say_in("es", "Copied"), "Copiado");
        assert_eq!(say_in("es", "A text the app never says"), "A text the app never says");
        assert_eq!(say_in("xx", "Copied"), "Copied");
    }

    #[test]
    fn latin_american_spanish_is_its_own_file() {
        assert!(ES_419.len() > 1000, "shared/lang/es-419.json is read");
        assert_eq!(say_in("es-419", "Copied"), "Copiado");
        assert_eq!(lang_name("es"), "Español (España)");
        assert_eq!(lang_name("es-419"), "Español (Latinoamérica)");
    }

    #[test]
    fn every_spanish_text_keeps_the_holes_of_its_english() {
        fn holes(s: &str) -> Vec<&str> {
            let mut found: Vec<&str> = s.match_indices('{').filter_map(|(i, _)| s[i..].find('}').map(|j| &s[i..=i + j])).collect();
            found.sort_unstable();
            found
        }
        assert!(ES.len() > 1000, "shared/lang/es.json is read");
        for (en, es) in ES.iter() {
            assert!(!es.is_empty(), "{en:?} has no Spanish");
            assert_eq!(holes(en), holes(es), "{en:?} -> {es:?}");
        }
    }

    #[test]
    fn every_other_language_has_its_texts() {
        for (code, _) in EXTRA_LANGS {
            let cat = catalog(code).unwrap_or_else(|| panic!("{code} has no catalog"));
            assert!(!cat.is_empty(), "shared/lang/{code}.json is read");
        }
    }

    // Through `say_in`, not `set_extra` + `say`: the language read now is shared by every test running at once.
    #[test]
    fn japanese_is_made_from_the_english() {
        let copied = say_in("ja", "Copied");
        assert_ne!(copied, "Copied");
        assert!(copied.chars().any(|c| c > '\u{3000}'), "{copied:?} is not Japanese");
    }

    #[test]
    fn simplified_chinese_is_made_from_the_english_and_keeps_holes() {
        fn holes(s: &str) -> Vec<&str> {
            let mut found: Vec<&str> = s.match_indices('{').filter_map(|(i, _)| s[i..].find('}').map(|j| &s[i..=i + j])).collect();
            found.sort_unstable();
            found
        }
        assert!(ZH_CN.len() > 2500, "shared/lang/zh-CN.json is read");
        for (en, zh) in ZH_CN.iter() {
            assert!(!zh.is_empty(), "{en:?} has no Simplified Chinese");
            assert_eq!(holes(en), holes(zh), "{en:?} -> {zh:?}");
        }
        let copied = say_in("zh-CN", "Copied");
        assert_ne!(copied, "Copied");
        assert!(copied.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c)), "{copied:?} is not Simplified Chinese");
    }

    #[test]
    fn every_language_has_a_name() {
        assert_eq!(read_langs().count(), 2 + EXTRA_LANGS.len());
        assert_eq!(lang_name("fr"), "Français");
        assert_eq!(lang_name("ja"), "日本語");
        assert_eq!(lang_name("zh-CN"), "简体中文");
        assert_eq!(lang_name("zh-TW"), "繁體中文");
        assert_eq!(lang_name("ar"), "العربية");
        assert_eq!(lang_name("xx"), "xx");
        assert!(is_rtl_code("ar"));
        assert!(is_rtl_code("ar-SA"));
        assert!(!is_rtl_code("en"));
        assert!(!is_rtl_code("fr"));
    }

    #[test]
    fn traditional_chinese_is_made_from_the_english_and_keeps_holes() {
        fn holes(s: &str) -> Vec<&str> {
            let mut found: Vec<&str> = s.match_indices('{').filter_map(|(i, _)| s[i..].find('}').map(|j| &s[i..=i + j])).collect();
            found.sort_unstable();
            found
        }
        assert!(ZH_TW.len() > 2500, "shared/lang/zh-TW.json is read");
        for (en, zh) in ZH_TW.iter() {
            assert!(!zh.is_empty(), "{en:?} has no Traditional Chinese");
            assert_eq!(holes(en), holes(zh), "{en:?} -> {zh:?}");
        }
        let copied = say_in("zh-TW", "Copied");
        assert_ne!(copied, "Copied");
        assert!(copied.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c)), "{copied:?} is not Traditional Chinese");
    }

    #[test]
    fn arabic_is_made_from_the_english_and_keeps_holes() {
        fn holes(s: &str) -> Vec<&str> {
            let mut found: Vec<&str> = s.match_indices('{').filter_map(|(i, _)| s[i..].find('}').map(|j| &s[i..=i + j])).collect();
            found.sort_unstable();
            found
        }
        assert!(AR.len() > 2500, "shared/lang/ar.json is read");
        for (en, ar) in AR.iter() {
            assert!(!ar.is_empty(), "{en:?} has no Arabic");
            assert_eq!(holes(en), holes(ar), "{en:?} -> {ar:?}");
        }
        let copied = say_in("ar", "Copied");
        assert_ne!(copied, "Copied");
        assert!(copied.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)), "{copied:?} is not Arabic");
    }

    #[test]
    fn maps_os_locale_tags_to_rooftop_ui_languages() {
        assert_eq!(locale_of_tag("ja-JP"), (Lang::En, Some("ja")));
        assert_eq!(locale_of_tag("ja_JP.UTF-8"), (Lang::En, Some("ja")));
        assert_eq!(locale_of_tag("fr-FR"), (Lang::Fr, None));
        assert_eq!(locale_of_tag("en-US"), (Lang::En, None));
        assert_eq!(locale_of_tag("es-ES"), (Lang::En, Some("es")));
        assert_eq!(locale_of_tag("es-MX"), (Lang::En, Some("es-419")));
        assert_eq!(locale_of_tag("pt-BR"), (Lang::En, Some("pt")));
        assert_eq!(locale_of_tag("pt-PT"), (Lang::En, Some("pt-PT")));
        assert_eq!(locale_of_tag("zh-Hant-TW"), (Lang::En, Some("zh-TW")));
        assert_eq!(locale_of_tag("zh-CN"), (Lang::En, Some("zh-CN")));
        assert_eq!(locale_of_tag("ar-SA"), (Lang::En, Some("ar")));
        assert_eq!(locale_of_tag("ko-KR"), (Lang::En, None));
    }
}
