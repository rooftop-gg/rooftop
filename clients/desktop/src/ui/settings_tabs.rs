//! Settings: which tab, by its name; a key being captured.
use super::*;

pub(super) fn settings_tab_to_str(tab: SettingsTab) -> &'static str {
    match tab {
        SettingsTab::Profile => "profile",
        SettingsTab::AudioVideo => "audio_video",
        SettingsTab::Notifications => "notifications",
        SettingsTab::Appearance => "appearance",
        SettingsTab::Agent => "agent",
        SettingsTab::Account => "account",
    }
}

pub(super) fn settings_tab_from_str(s: &str) -> SettingsTab {
    match s {
        "audio_video" | "voice" => SettingsTab::AudioVideo,
        "notifications" | "sounds" | "notifs" => SettingsTab::Notifications,
        "appearance" | "prefs" | "overlay" => SettingsTab::Appearance,
        "agent" => SettingsTab::Agent,
        "account" => SettingsTab::Account,
        _ => SettingsTab::Profile,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyCapture {
    Ptt,
    Ptm,
    Mute,
    Deafen,
    Overlay,
    SaveClip,
}
