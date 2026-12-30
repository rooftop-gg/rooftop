//! Choices of the « Choisir quoi partager » window: which tab opens, the running game, the source
//! to reshare, and which sound can go with the chosen source on this system.

use rooftop_audio::audio::{PipeWireAudioApp, ScreenAudioTarget};
use rooftop_core::store::{LastShare, ShareSound};
use crate::video::CaptureTarget;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickerTab {
    Games,
    Windows,
    Screens,
}

/// Games first when one runs, else windows (the usual share), else screens.
pub fn default_tab(targets: &[CaptureTarget]) -> PickerTab {
    if targets.iter().any(|t| t.is_game) {
        PickerTab::Games
    } else if targets.iter().any(|t| t.is_window) {
        PickerTab::Windows
    } else {
        PickerTab::Screens
    }
}

/// Sources of a tab whose name or app contains `query` (case ignored). Games also stay in Windows.
pub fn tab_targets<'a>(targets: &'a [CaptureTarget], tab: PickerTab, query: &str) -> Vec<&'a CaptureTarget> {
    let q = query.trim().to_lowercase();
    targets
        .iter()
        .filter(|t| match tab {
            PickerTab::Games => t.is_window && t.is_game,
            PickerTab::Windows => t.is_window,
            PickerTab::Screens => !t.is_window,
        })
        .filter(|t| q.is_empty() || t.name.to_lowercase().contains(&q) || t.app_name.to_lowercase().contains(&q))
        .collect()
}

pub fn running_game(targets: &[CaptureTarget]) -> Option<&CaptureTarget> {
    targets.iter().find(|t| t.is_window && t.is_game)
}

/// The open source matching the last share: same id first, then (ids change between runs) the
/// same app for a window, or the same name.
pub fn find_last_share<'a>(targets: &'a [CaptureTarget], last: &LastShare) -> Option<&'a CaptureTarget> {
    if last.portal {
        return None;
    }
    let same_kind = || targets.iter().filter(move |t| t.is_window == last.is_window);
    same_kind()
        .find(|t| Some(t.id) == last.id)
        .or_else(|| {
            same_kind().find(|t| last.is_window && !last.app_name.is_empty() && t.app_name == last.app_name)
        })
        .or_else(|| same_kind().find(|t| t.name == last.name))
}

/// Why « Le son de ce que je montre » cannot be heard for this source, in (French, English).
/// `None` means it can: a window's own app, or a whole screen's whole computer.
pub fn window_sound_blocker(target: Option<&CaptureTarget>) -> Option<(&'static str, &'static str)> {
    let Some(target) = target else {
        return Some(("Choisis d'abord une fenêtre.", "Pick a window first."));
    };
    if !target.is_window {
        return None;
    }
    match target.pid {
        None => {
            return Some((
                "Cette fenêtre ne dit pas à quelle appli elle appartient.",
                "This window does not say which app it belongs to.",
            ));
        }
        // Rooftop's own window would carry the call's voices back.
        Some(pid) if pid == std::process::id() => {
            return Some((
                "C'est la fenêtre de Rooftop : son son porterait les voix de l'appel.",
                "This is Rooftop's window: its sound would carry the call's voices.",
            ));
        }
        Some(_) => {}
    }
    #[cfg(target_os = "windows")]
    if !rooftop_audio::audio::windows_has_process_loopback() {
        return Some((
            "Il faut Windows 11 pour n'envoyer que le son d'une fenêtre.",
            "Sending only one window's sound needs Windows 11.",
        ));
    }
    if cfg!(not(any(target_os = "linux", target_os = "windows", target_os = "macos"))) {
        return Some(("Pas possible sur ce système.", "Not possible on this system."));
    }
    None
}

/// The sound actually used: the saved choice, except « Cette fenêtre seulement » goes without
/// sound where the window's own sound cannot be captured. The whole computer is never heard unless
/// chosen as such.
pub fn effective_sound(pref: ShareSound, window_sound_ok: bool) -> ShareSound {
    match pref {
        ShareSound::Window if !window_sound_ok => ShareSound::Off,
        other => other,
    }
}

/// What the media task captures for `sound` (`None` = picture only). The sound of what is shown is
/// the window's app for a window, and the whole computer (except Rooftop) for a whole screen. A
/// window's sound without a usable app (none known, or Rooftop itself) is no sound, never the
/// whole computer.
pub fn audio_target(sound: ShareSound, is_window: bool, pid: Option<u32>) -> Option<ScreenAudioTarget> {
    match (sound, is_window, pid) {
        (ShareSound::Off, _, _) => None,
        (ShareSound::System, _, _) | (ShareSound::Window, false, _) => Some(ScreenAudioTarget::System),
        (ShareSound::Window, true, Some(pid)) if pid != std::process::id() => Some(ScreenAudioTarget::App(pid)),
        (ShareSound::Window, true, _) => None,
    }
}

/// Linux: a whole screen chosen in the system's picker goes out with the whole computer's sound
/// (except Rooftop); a window keeps the sound guessed for it.
#[cfg(any(target_os = "linux", test))]
pub fn portal_sound(is_monitor: bool, guessed: Option<ScreenAudioTarget>) -> Option<ScreenAudioTarget> {
    if is_monitor { Some(ScreenAudioTarget::System) } else { guessed }
}

/// Linux: the sound that goes with what the system picker showed, guessed in this order — the app
/// kept for this share (« Repartager »), then the game (a program in a Steam or Proton folder)
/// among the apps playing, then the only app playing. `None` when nothing can be told apart: the
/// picture goes out silent and the tile asks « Quel son ? ». Never the whole computer.
pub fn guess_share_sound(kept_app: Option<&str>, playing: &[PipeWireAudioApp]) -> Option<ScreenAudioTarget> {
    let named = |app: &PipeWireAudioApp| ScreenAudioTarget::NamedApp {
        name: app.name.clone(),
        pid: app.pid,
    };
    if let Some(kept) = kept_app.filter(|k| !k.trim().is_empty()) {
        if let Some(app) = playing.iter().find(|a| a.name.eq_ignore_ascii_case(kept.trim())) {
            return Some(named(app));
        }
    }
    let mut games = playing.iter().filter(|a| a.is_game);
    if let (Some(game), None) = (games.next(), games.next()) {
        return Some(named(game));
    }
    match playing {
        [only] => Some(named(only)),
        _ => None,
    }
}

/// A restored source answers at once; past this, the portal showed its dialog again.
#[cfg(any(target_os = "linux", test))]
pub const PORTAL_ASKED_AGAIN_AFTER: std::time::Duration = std::time::Duration::from_millis(1500);

/// Wayland: « Repartager » gave the portal a restore token, and the system still asked (it took a
/// person's time to answer) or gave no new token to keep. Then the link does not work here.
#[cfg(any(target_os = "linux", test))]
pub fn portal_restore_refused(requested: bool, answered_after: std::time::Duration, new_token: bool) -> bool {
    requested && (answered_after >= PORTAL_ASKED_AGAIN_AFTER || !new_token)
}

/// A window closed since, or a slow portal, can ask again once: only twice in a row says the system
/// does not restore here.
pub const RESHARE_MISSES_TO_DROP: u8 = 2;

/// After a « Repartager »: the misses in a row (a restore clears them) and whether the link has
/// just been dropped by this answer.
pub fn reshare_misses_after(misses: u8, refused: bool) -> (u8, bool) {
    if !refused {
        return (0, false);
    }
    let next = misses.saturating_add(1);
    (next, next == RESHARE_MISSES_TO_DROP)
}

/// What « Repartager … » names, if it is offered: the last share, through the portal only while
/// its token is kept and the system has not refused it.
pub fn reshare_offer(last: Option<&LastShare>, wayland: bool, has_token: bool, misses: u8) -> Option<String> {
    let refused = misses >= RESHARE_MISSES_TO_DROP;
    let last = last?;
    if wayland != last.portal || (wayland && (!has_token || refused)) || last.name.trim().is_empty() {
        return None;
    }
    Some(last.name.clone())
}

/// How a running share takes a new size or frame rate from the Qualité menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QualityRestart {
    /// The same window or screen again, straight away (no system picker on this path).
    SameSource,
    /// Wayland: the system's portal again with its restore token, which reopens the same source
    /// without its picker.
    PortalToken,
    /// Wayland without a usable token: restarting would show the picker, so the choice waits for
    /// the next share.
    NextShare,
}

/// What a quality change does to a running share (`misses`: restores the system refused in a row).
pub fn quality_restart(use_portal: bool, has_token: bool, misses: u8) -> QualityRestart {
    if !use_portal {
        QualityRestart::SameSource
    } else if has_token && misses < RESHARE_MISSES_TO_DROP {
        QualityRestart::PortalToken
    } else {
        QualityRestart::NextShare
    }
}

/// The name a Wayland share is reshared under: its app, the screen, or the window.
pub fn portal_share_name(audio: Option<&ScreenAudioTarget>, en: bool) -> String {
    match audio {
        Some(ScreenAudioTarget::NamedApp { name, .. }) => name.clone(),
        Some(ScreenAudioTarget::System) => (if en { "your screen" } else { "ton écran" }).to_string(),
        _ => (if en { "your window" } else { "ta fenêtre" }).to_string(),
    }
}

/// The sound line of one's own tile: « Quel son ? » while nothing could be guessed, else what goes out.
pub fn sound_label(audio: Option<&ScreenAudioTarget>, ask: bool, share_label: &str, en: bool) -> String {
    let t = |fr: &str, en_s: &str| if en { en_s.to_string() } else { fr.to_string() };
    match audio {
        None if ask => t("Quel son ?", "Which sound?"),
        None => t("Sans son", "No sound"),
        Some(ScreenAudioTarget::System) => t("Tout le PC", "Whole PC"),
        Some(ScreenAudioTarget::NamedApp { name, .. }) => name.clone(),
        Some(ScreenAudioTarget::App(_)) if !share_label.is_empty() => share_label.to_string(),
        Some(ScreenAudioTarget::App(_)) => t("Fenêtre", "Window"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_change_restarts_a_wayland_share_with_its_token() {
        assert_eq!(quality_restart(false, false, 0), QualityRestart::SameSource);
        assert_eq!(quality_restart(true, true, 0), QualityRestart::PortalToken);
        assert_eq!(quality_restart(true, true, RESHARE_MISSES_TO_DROP - 1), QualityRestart::PortalToken);
        // No token, or a system that asks again every time: the picker would show, wait.
        assert_eq!(quality_restart(true, false, 0), QualityRestart::NextShare);
        assert_eq!(quality_restart(true, true, RESHARE_MISSES_TO_DROP), QualityRestart::NextShare);
    }

    fn target(id: u32, name: &str, is_window: bool, pid: Option<u32>, app: &str, is_game: bool) -> CaptureTarget {
        CaptureTarget {
            id,
            name: name.into(),
            is_window,
            width: 1920,
            height: 1080,
            pixel_height: 1080,
            thumbnail: None,
            pid,
            app_name: app.into(),
            is_game,
            is_primary: !is_window && id == 1,
            refresh_hz: if !is_window { Some(144) } else { None },
            x: 0,
            y: 0,
            minimized: false,
        }
    }

    fn sample() -> Vec<CaptureTarget> {
        vec![
            target(1, "Écran 1", false, None, "", false),
            target(10, "Navigateur", true, Some(100), "firefox", false),
            target(11, "Valorant", true, Some(200), "VALORANT", true),
        ]
    }

    #[test]
    fn opens_on_games_when_one_runs_else_windows_else_screens() {
        assert_eq!(default_tab(&sample()), PickerTab::Games);
        let no_game: Vec<_> = sample().into_iter().filter(|t| !t.is_game).collect();
        assert_eq!(default_tab(&no_game), PickerTab::Windows);
        assert_eq!(default_tab(&sample()[..1]), PickerTab::Screens);
        assert_eq!(running_game(&sample()).map(|t| t.id), Some(11));
    }

    #[test]
    fn tabs_split_sources_and_search_filters_name_or_app() {
        let all = sample();
        let names = |tab, q| tab_targets(&all, tab, q).iter().map(|t| t.id).collect::<Vec<_>>();
        assert_eq!(names(PickerTab::Games, ""), vec![11]);
        assert_eq!(names(PickerTab::Windows, ""), vec![10, 11]);
        assert_eq!(names(PickerTab::Screens, ""), vec![1]);
        assert_eq!(names(PickerTab::Windows, " FIRE"), vec![10]);
        assert!(names(PickerTab::Games, "notes").is_empty());
    }

    #[test]
    fn reshare_finds_the_last_source_by_id_then_app_then_name() {
        let all = sample();
        let mut last = LastShare {
            name: "Valorant".into(),
            is_window: true,
            id: Some(11),
            app_name: "VALORANT".into(),
            portal: false,
            sound_app: None,
        };
        assert_eq!(find_last_share(&all, &last).map(|t| t.id), Some(11));
        last.id = Some(999);
        last.name = "Valorant (old title)".into();
        assert_eq!(find_last_share(&all, &last).map(|t| t.id), Some(11), "same app, new window id");
        last.app_name = String::new();
        last.name = "Navigateur".into();
        assert_eq!(find_last_share(&all, &last).map(|t| t.id), Some(10), "same title");
        last.name = "Gone".into();
        assert!(find_last_share(&all, &last).is_none());
        last.portal = true;
        last.id = Some(11);
        assert!(find_last_share(&all, &last).is_none(), "portal shares come back through the portal");
    }

    #[test]
    fn window_sound_goes_silent_never_whole_computer_where_impossible() {
        let all = sample();
        assert_eq!(window_sound_blocker(Some(&all[2])), None);
        let no_pid = target(12, "X", true, None, "", false);
        assert!(window_sound_blocker(Some(&no_pid)).is_some());
        let rooftop = target(13, "Rooftop", true, Some(std::process::id()), "rooftop", false);
        assert!(window_sound_blocker(Some(&rooftop)).is_some(), "Rooftop's own window");

        // Choice × availability.
        assert_eq!(effective_sound(ShareSound::Window, true), ShareSound::Window);
        assert_eq!(effective_sound(ShareSound::Window, false), ShareSound::Off);
        assert_eq!(effective_sound(ShareSound::System, true), ShareSound::System);
        assert_eq!(effective_sound(ShareSound::System, false), ShareSound::System);
        assert_eq!(effective_sound(ShareSound::Off, true), ShareSound::Off);
        assert_eq!(effective_sound(ShareSound::Off, false), ShareSound::Off);

        assert_eq!(audio_target(ShareSound::Window, true, Some(200)), Some(ScreenAudioTarget::App(200)));
        assert_eq!(audio_target(ShareSound::Window, true, None), None);
        assert_eq!(audio_target(ShareSound::Window, true, Some(std::process::id())), None);
        assert_eq!(audio_target(ShareSound::System, true, Some(200)), Some(ScreenAudioTarget::System));
        assert_eq!(audio_target(ShareSound::System, false, None), Some(ScreenAudioTarget::System));
        assert_eq!(audio_target(ShareSound::Off, true, Some(200)), None);
        assert_eq!(audio_target(ShareSound::Off, false, None), None, "« Sans son » stays silent");
    }

    #[test]
    fn a_whole_screen_goes_out_with_the_whole_computer_except_rooftop() {
        let all = sample();
        assert_eq!(window_sound_blocker(Some(&all[0])), None, "a screen's sound is the whole computer");
        assert_eq!(audio_target(ShareSound::Window, false, None), Some(ScreenAudioTarget::System));
        let hades = ScreenAudioTarget::NamedApp { name: "Hades II".into(), pid: None };
        assert_eq!(portal_sound(true, Some(hades.clone())), Some(ScreenAudioTarget::System));
        assert_eq!(portal_sound(true, None), Some(ScreenAudioTarget::System));
        assert_eq!(portal_sound(false, Some(hades.clone())), Some(hades));
        assert_eq!(portal_sound(false, None), None, "a window with nothing guessed stays silent");
    }

    fn playing(name: &str, is_game: bool) -> PipeWireAudioApp {
        PipeWireAudioApp {
            name: name.into(),
            pid: Some(name.len() as u32),
            program: String::new(),
            is_game,
        }
    }

    fn guessed(kept: Option<&str>, apps: &[PipeWireAudioApp]) -> Option<String> {
        match guess_share_sound(kept, apps) {
            Some(ScreenAudioTarget::NamedApp { name, .. }) => Some(name),
            Some(other) => panic!("only one app is ever guessed, got {other:?}"),
            None => None,
        }
    }

    #[test]
    fn the_sound_follows_the_kept_app_then_the_game_then_the_only_app() {
        let spotify = playing("Spotify", false);
        let firefox = playing("Firefox", false);
        let hades = playing("Hades II", true);
        let all = [spotify.clone(), firefox.clone(), hades.clone()];
        assert_eq!(guessed(Some("spotify"), &all).as_deref(), Some("Spotify"), "the app kept for this share first");
        assert_eq!(guessed(Some("Gone"), &all).as_deref(), Some("Hades II"), "then the game");
        assert_eq!(guessed(None, &all).as_deref(), Some("Hades II"));
        assert_eq!(guessed(None, &[firefox.clone()]).as_deref(), Some("Firefox"), "then the only app playing");
        assert_eq!(guessed(None, &[spotify.clone(), firefox.clone()]), None, "two apps, no game: ask");
        let two_games = [hades.clone(), playing("Factorio", true), spotify];
        assert_eq!(guessed(None, &two_games), None, "two games: ask");
        assert_eq!(guessed(None, &[]), None, "nothing plays: silent");
    }

    #[test]
    fn the_tile_asks_which_sound_only_while_nothing_was_guessed() {
        assert_eq!(sound_label(None, true, "", false), "Quel son ?");
        assert_eq!(sound_label(None, true, "", true), "Which sound?");
        assert_eq!(sound_label(None, false, "", false), "Sans son");
        let hades = ScreenAudioTarget::NamedApp { name: "Hades II".into(), pid: None };
        assert_eq!(sound_label(Some(&hades), false, "", false), "Hades II");
        assert_eq!(sound_label(Some(&ScreenAudioTarget::System), false, "", false), "Tout le PC");
        assert_eq!(sound_label(Some(&ScreenAudioTarget::App(4)), false, "Valorant", false), "Valorant");
    }

    #[test]
    fn reshare_is_offered_only_where_it_works() {
        let portal = LastShare { name: "Hades II".into(), portal: true, sound_app: Some("Hades II".into()), ..LastShare::default() };
        assert_eq!(reshare_offer(Some(&portal), true, true, 0).as_deref(), Some("Hades II"));
        assert_eq!(reshare_offer(Some(&portal), true, true, 1).as_deref(), Some("Hades II"), "asked again once: kept");
        assert_eq!(reshare_offer(Some(&portal), true, false, 0), None, "no token kept");
        assert_eq!(reshare_offer(Some(&portal), true, true, 2), None, "the system asked again twice in a row");
        assert_eq!(reshare_offer(Some(&portal), false, true, 0), None, "a portal share is not reshared elsewhere");
        let window = LastShare { name: "Valorant".into(), is_window: true, id: Some(3), ..LastShare::default() };
        assert_eq!(reshare_offer(Some(&window), false, false, 0).as_deref(), Some("Valorant"));
        assert_eq!(reshare_offer(None, true, true, 0), None);
        assert_eq!(reshare_misses_after(0, true), (1, false), "one miss: a closed window, a slow portal");
        assert_eq!(reshare_misses_after(1, false), (0, false), "a restore clears the misses");
        assert_eq!(reshare_misses_after(1, true), (2, true), "twice in a row: dropped, said once");
        assert_eq!(reshare_misses_after(2, true), (3, false));
    }

    #[test]
    fn a_portal_that_asks_again_is_told_apart_from_a_restored_source() {
        use std::time::Duration;
        assert!(!portal_restore_refused(false, Duration::from_secs(9), true), "a fresh pick takes time");
        assert!(!portal_restore_refused(true, Duration::from_millis(180), true), "restored at once");
        assert!(portal_restore_refused(true, Duration::from_millis(2400), true), "the dialog came back");
        assert!(portal_restore_refused(true, Duration::from_millis(150), false), "no token to keep");
    }

    #[test]
    fn a_portal_share_is_named_after_its_sound() {
        let hades = ScreenAudioTarget::NamedApp { name: "Hades II".into(), pid: None };
        assert_eq!(portal_share_name(Some(&hades), false), "Hades II");
        assert_eq!(portal_share_name(Some(&ScreenAudioTarget::System), false), "ton écran");
        assert_eq!(portal_share_name(None, true), "your window");
    }
}
