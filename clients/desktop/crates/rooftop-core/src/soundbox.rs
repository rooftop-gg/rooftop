#[derive(Debug, Clone)]
pub struct SoundboxStarter {
    pub id: &'static str,
    pub label_fr: &'static str,
    pub label_en: &'static str,
    pub emoji: &'static str,
    pub group: &'static str,
}

pub const SOUNDBOX_STARTERS: &[SoundboxStarter] = &[
    SoundboxStarter { id: "airhorn", label_fr: "Klaxon", label_en: "Air horn", emoji: "📯", group: "rooftop" },
    SoundboxStarter { id: "rimshot", label_fr: "Ba dum tss", label_en: "Ba dum tss", emoji: "🥁", group: "rooftop" },
    SoundboxStarter { id: "applause", label_fr: "Bravo", label_en: "Applause", emoji: "👏", group: "rooftop" },
    SoundboxStarter { id: "laugh", label_fr: "Rires", label_en: "Laughs", emoji: "😂", group: "rooftop" },
    SoundboxStarter { id: "trombone", label_fr: "Raté", label_en: "Sad trombone", emoji: "🎺", group: "rooftop" },
    SoundboxStarter { id: "boo", label_fr: "Hou", label_en: "Boo", emoji: "👎", group: "rooftop" },
    SoundboxStarter { id: "crickets", label_fr: "Grillons", label_en: "Crickets", emoji: "🦗", group: "rooftop" },
    SoundboxStarter { id: "levelup", label_fr: "Level up", label_en: "Level up", emoji: "⬆️", group: "rooftop" },
];
