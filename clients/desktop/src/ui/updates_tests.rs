use super::*;

#[test]
fn the_cross_does_what_the_settings_say() {
    assert_eq!(close_step(CloseAction::Minimize, false, false), CloseStep::Minimize);
    assert_eq!(close_step(CloseAction::Quit, false, false), CloseStep::Quit);
}

#[test]
fn the_cross_quits_while_an_update_installs() {
    for choice in [CloseAction::Minimize, CloseAction::Quit] {
        assert_eq!(close_step(choice, true, false), CloseStep::Quit, "{choice:?}");
        assert_eq!(close_step(choice, false, true), CloseStep::Quit, "unattended {choice:?}");
    }
}

#[test]
fn an_old_store_quits_at_the_cross() {
    let old: AppStateStore = serde_json::from_str(r#"{"close_to_tray":true,"tray_hide_notice_seen":true}"#).unwrap();
    assert_eq!(close_step(old.close_action, false, false), CloseStep::Quit);
}

#[test]
fn the_desk_is_told_again_on_a_new_state_or_a_fresh_hand() {
    assert!(desk_news(None, "unknown", 0));
    assert!(desk_news(Some(("active", 0)), "locked", 5));
    assert!(!desk_news(Some(("active", 0)), "active", 20_000));
    assert!(desk_news(Some(("active", 0)), "active", 31_000));
    assert!(!desk_news(Some(("locked", 0)), "locked", 90_000));
    assert_eq!(crate::os_shell::desk_state(Some(true), 4000, Some(1)), ("locked", 4000));
    assert_eq!(crate::os_shell::desk_state(Some(false), 0, Some(3)), ("active", 3000));
    // Wayland: no idle time, not locked: it cannot tell, the phone rings.
    assert_eq!(crate::os_shell::desk_state(Some(false), 0, None), ("unknown", 0));
    assert_eq!(crate::os_shell::desk_state(None, 0, None), ("unknown", 0));
}

#[test]
fn an_update_comes_back_where_one_was_and_a_start_opens_messages() {
    let resume_home = view_while_resuming("home");
    assert_eq!(resume_home, ActiveView::Home);
    assert!(!should_auto_open_lobby(&resume_home, LeftTab::Rooms, true));

    // Legacy snapshots saved before `"home"` existed used `"hall"` for Home: must also stay on Home.
    let resume_legacy_hall = view_while_resuming("hall");
    assert_eq!(resume_legacy_hall, ActiveView::Home);
    assert!(!should_auto_open_lobby(&resume_legacy_hall, LeftTab::Rooms, true));

    assert_eq!(view_while_resuming("dm"), ActiveView::Home);
    assert_eq!(view_while_resuming("settings"), ActiveView::Settings);
    assert_eq!(view_while_resuming("room_voice"), ActiveView::Place);

    // A plain start opens on Messages: the conversation left open comes back, neither Home nor a room does.
    assert_eq!(startup_cache_open_dm("dm", Some("lya")).as_deref(), Some("lya"));
    assert_eq!(startup_cache_open_dm("home", Some("lya")), None);
    assert_eq!(startup_cache_open_dm("room", Some("lya")), None);
    assert_eq!(startup_cache_open_dm("dm", Some("")), None);
    assert_eq!(startup_cache_open_dm("dm", None), None);

    // Post-update resume to a non-hub space never hydrates hub rooms/members over the target space.
    assert!(app::window::startup_cache_matches_target(
        "",
        "https://hub.rooftop.gg"
    ));
    assert!(app::window::startup_cache_matches_target(
        "https://hub.rooftop.gg/",
        "https://hub.rooftop.gg"
    ));
    assert!(!app::window::startup_cache_matches_target(
        "https://nuts.rooftop.gg",
        "https://hub.rooftop.gg"
    ));
}

#[test]
fn updater_supersedes_older_staged_release_for_single_jump() {
    let ready_9998 = UpdateStatus::Ready {
        version: "9998.0.0".into(),
        artifact_path: std::path::PathBuf::from("/tmp/rooftop-9998.AppImage"),
    };
    // Newer release 9999 supersedes staged 9998 -> single restart jump.
    assert!(should_supersede_update(&ready_9998, "9999.0.0"));
    // Same or older release never re-downloads over staged 9998.
    assert!(!should_supersede_update(&ready_9998, "9998.0.0"));
    assert!(!should_supersede_update(&ready_9998, "9997.0.0"));
    // Idle state accepts any version newer than running binary.
    assert!(should_supersede_update(&UpdateStatus::Idle, "9999.0.0"));
    assert!(!should_supersede_update(&UpdateStatus::Idle, crate::version::pkg_version()));
    assert!(should_skip_auto_failed_update(Some("1332.0.0"), "1332.0.0", false));
    assert!(should_skip_auto_failed_update(Some("1332.0.0"), "1330.0.0", false));
    assert!(!should_skip_auto_failed_update(Some("1332.0.0"), "1332.0.0", true));
    assert!(!should_skip_auto_failed_update(Some("1332.0.0"), "1334.0.0", false));
    assert!(!should_skip_auto_failed_update(None, "1332.0.0", false));
}

#[test]
fn an_update_file_gone_is_reported_only_when_it_happens_again() {
    let gone = "download failed: HTTP 403 Forbidden";
    assert!(!should_report_update_failure(gone, true, false));
    assert!(should_report_update_failure(gone, true, true));
    assert!(should_report_update_failure("Mise à jour corrompue (SHA-512 invalide)", false, false));
    assert!(!should_report_update_failure("download https://dl.rooftop.gg/x timed out", false, true));
}

#[test]
fn startup_gate_recheck_toast_cooldown_and_whats_new_rules() {
    // Normal release boot activates the startup update gate.
    assert!(should_run_startup_update_gate(false, false, false, false, false, false, false, false));
    // Debug, ephemeral, scene, minimized, auto-join, skip-env, and just-updated boots skip it.
    assert!(!should_run_startup_update_gate(false, false, false, false, false, true, false, false));
    assert!(should_run_startup_update_gate(false, false, false, false, false, true, false, true));
    assert!(!should_run_startup_update_gate(true, false, false, false, false, false, false, true));
    assert!(!should_run_startup_update_gate(false, true, false, false, false, false, false, true));
    assert!(!should_run_startup_update_gate(false, false, true, false, false, false, false, false));
    assert!(!should_run_startup_update_gate(false, false, false, true, false, false, false, false));
    assert!(!should_run_startup_update_gate(false, false, false, false, true, false, false, false));
    assert!(!should_run_startup_update_gate(false, false, false, false, false, false, true, true));

    // Pre-install freshness check avoids stale staged restarts, capped at MAX_UPDATE_RECHECK_HOPS.
    assert!(should_recheck_before_install(None, false, 0));
    assert!(!should_recheck_before_install(Some(Duration::from_secs(3)), false, 0));
    assert!(should_recheck_before_install(Some(Duration::from_secs(3)), true, 0));
    assert!(should_recheck_before_install(Some(Duration::from_secs(12)), false, 1));
    assert!(!should_recheck_before_install(Some(Duration::from_secs(60)), true, MAX_UPDATE_RECHECK_HOPS));

    // Toast respects door screen, dedup, and 15-minute dismissal cooldown.
    assert!(should_show_update_toast(true, None, "1420.0.0", None));
    assert!(!should_show_update_toast(false, None, "1420.0.0", None));
    assert!(!should_show_update_toast(true, Some("1420.0.0"), "1420.0.0", None));
    assert!(!should_show_update_toast(true, Some("1419.0.0"), "1420.0.0", Some(Duration::from_secs(120))));
    assert!(should_show_update_toast(true, Some("1419.0.0"), "1420.0.0", Some(Duration::from_secs(1000))));

    // Packed What's New waits until settled in the app outside calls/modals/gate.
    assert!(should_auto_open_whats_new(true, false, false, StartupUpdateGate::Done, &ActiveView::Home, false, false, false));
    assert!(!should_auto_open_whats_new(true, false, false, StartupUpdateGate::Checking, &ActiveView::Home, false, false, false));
    assert!(!should_auto_open_whats_new(true, false, false, StartupUpdateGate::Done, &ActiveView::Door, false, false, false));
    assert!(!should_auto_open_whats_new(true, false, false, StartupUpdateGate::Done, &ActiveView::Home, false, true, false));
    assert!(!should_auto_open_whats_new(true, false, false, StartupUpdateGate::Done, &ActiveView::Home, false, false, true));

    // Startup check must preserve an existing Failed status (overlay tracks its own gate); Manual clears it.
    let failed = UpdateStatus::Failed("err".into());
    assert!(!should_enter_checking_status(UpdateCheckKind::Startup, &failed));
    assert!(should_enter_checking_status(UpdateCheckKind::Manual, &failed));
    assert!(should_enter_checking_status(UpdateCheckKind::Startup, &UpdateStatus::Idle));
}

#[test]
fn transient_app_borrow_error_detected_without_masking_lifecycle_errors() {
    let cell = std::cell::RefCell::new(0u8);
    let _guard = cell.borrow_mut();
    let raw: anyhow::Error = cell.try_borrow_mut().unwrap_err().into();
    assert!(is_transient_app_borrow_error(&raw));

    let wrapped = raw.context("updating window");
    assert!(is_transient_app_borrow_error(&wrapped));

    assert!(!is_transient_app_borrow_error(&anyhow::anyhow!("app was released")));
    assert!(!is_transient_app_borrow_error(&anyhow::anyhow!("app is quitting")));
    assert!(!is_transient_app_borrow_error(&anyhow::anyhow!("window not found")));
}

#[test]
fn a_failed_download_is_told_in_plain_words() {
    let cut = "read download chunk: request or response body error: end of file before message length reached";
    let say = |err: &str, lang| said_of_update_failure(err, Words::new(lang));
    assert_eq!(say(cut, Lang::En), "No server response: check your connection.");
    assert_eq!(say(cut, Lang::Fr), "Pas de réponse du serveur : vérifie ta connexion.");
    assert_eq!(say("finalize update artifact after 8 attempts", Lang::En), "", "the pill already says it failed");
}
