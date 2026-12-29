//! The window's start: everything it loads and opens before the first frame; toasts and interface sounds.
use crate::ui::*;

// One file per subject (they were here: what was private is pub(super)).
mod initial_state;
mod inputs;
mod launch;
mod cues;
use self::{
    inputs::*,
};

impl RooftopApp {
    #[allow(clippy::too_many_arguments)]
    pub(in crate::ui) fn new(
        cfg: UiLaunchConfig,
        store: AppStateStore,
        http: RooftopHttp,
        images: Arc<ImageLibrary>,
        sounds: Arc<SoundPlayer>,
        recorder: Arc<CallRecorder>,
        audio_shared: Arc<AudioShared>,
        video_stats: Arc<VideoStats>,
        net_cmd_tx: mpsc::UnboundedSender<NetCommand>,
        net_evt_rx: mpsc::UnboundedReceiver<NetEvent>,
        home_cmd_tx: mpsc::UnboundedSender<HomeCommand>,
        home_evt_rx: mpsc::UnboundedReceiver<HomeEvent>,
        media_cmd_tx: mpsc::UnboundedSender<MediaCommand>,
        media_evt_rx: mpsc::UnboundedReceiver<MediaEvent>,
        os_cmd_rx: mpsc::UnboundedReceiver<OsCommand>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let (async_tx, async_rx) = mpsc::unbounded_channel();

        // Sync stored audio settings to shared atomic state
        Self::sync_audio_shared_with_store(&audio_shared, &store);

        let (inputs, chat_fh, init_name) = Self::create_text_inputs(&cfg, &store, cx);

        let subs = Self::subscribe_text_inputs(&inputs, &chat_fh, window, cx);

        let initial_view = match cfg.start_view.as_deref() {
            Some("door") => ActiveView::Door,
            Some("settings") => ActiveView::Settings,
            Some("home") => ActiveView::Home,
            _ if !cfg.auto_connect && store.account_cookie.is_none() && store.custom_servers.is_empty() => ActiveView::Door,
            _ if cfg.scene.is_some() => ActiveView::Home,
            // Messages, with `LeftTab::Friends`: where Rooftop opens, on the web and the phone too.
            _ => ActiveView::Place,
        };

        let (input_devices, output_devices) = list_audio_devices();
        let overlay_state = Arc::new(Mutex::new(OverlaySnapshot {
            settings: store.overlay.clone(),
            ..Default::default()
        }));

        let launch_hidden = cfg.start_minimized
            && cfg.scene.is_none()
            && !store.ephemeral
            && store.account_cookie.is_some();

        sounds
            .radio
            .set_initial_volume(store.sounds.radio_volume);
        let (popout_cmd_tx, popout_cmd_rx) = mpsc::unbounded_channel();
        let initial_cam_bg_blur = store.cam_bg_blur;
        let parts = StartParts {
            store,
            http,
            images,
            sounds,
            recorder,
            audio_shared,
            video_stats,
            net_cmd_tx,
            net_evt_rx,
            home_cmd_tx,
            home_evt_rx,
            media_cmd_tx,
            media_evt_rx,
            os_cmd_rx,
            async_tx,
            async_rx,
            inputs,
            subs,
            initial_view,
            input_devices,
            output_devices,
            overlay_state,
            launch_hidden,
            popout_cmd_tx,
            popout_cmd_rx,
            initial_cam_bg_blur,
        };
        let mut app = Self::build_initial_state(parts, &cfg, cx);

        if !app.store.ephemeral {
            let os_enabled = crate::autostart::is_enabled();
            app.store.launch_at_startup = os_enabled;
            if os_enabled {
                app.store.start_minimized = crate::autostart::is_minimized();
            }
        }

        // Single-use update-restart resume snapshot.
        // Hydrate persisted per-channel drafts on startup.
        if !app.store.ephemeral && !app.store.drafts.is_empty() {
            app.chat_drafts = crate::store::cap_drafts(&app.store.drafts);
        }

        // Loaded BEFORE startup cache so `apply_startup_cache` never overrides a pending update resume.
        app.restore_update_resume(&cfg);

        // Local-first startup hydration: paint the user's real cached rooms, friends,
        // and recent messages on frame 1 so there is zero blank loading screen while WebSockets connect.
        app.hydrate_from_startup_cache(&cfg);
        app.hydrate_outbox(&cfg);

        // Post-quit updater install failure detector: if the previous session launched an update
        // installer and exited, verify we actually booted into >= target version.
        app.check_previous_update_install(&cfg);

        // immediate startup update gate (bounded to 3.5s on check so slow/offline
        // boots enter normally; packs all missed releases into a single download & restart).
        app.maybe_start_startup_update_gate(&cfg);

        app.connect_at_launch(&cfg, init_name);

        // Cold launch from a self-hosted `rooftop://` deep link without a Rooftop cloud account:
        // open the saved self-hosted server or focused AddSpace confirmation sheet immediately.
        if app.store.account_cookie.is_none() {
            if let Some(raw_link) = app.pending_deep_link.clone() {
                if matches!(
                    crate::os_shell::resolve_deep_link(&raw_link, &app.http.front_url),
                    Some(crate::os_shell::ResolvedDeepLink::Server { ref base, .. })
                        if !app.is_place_server(base)
                ) {
                    app.pending_deep_link = None;
                    app.handle_deep_link(&raw_link, cx);
                }
            }
        }

        // Deterministic scene setup for automated Electron vs Rust UI ISO visual audits
        if let Some(scene) = cfg.scene.as_deref() {
            app.apply_audit_scene(scene);
        }

        // Prevent Windows system error ding on Alt-modified Mute/Deafen hotkeys.
        crate::os_shell::install_windows_hotkey_beep_guard(window);

        // Adaptive background pump waking GPUI at 60 Hz during active video/popouts, 30 Hz when
        // focused without video, 60 ms when only the in-game overlay is up, 100 ms unfocused idle,
        // and 250 ms hidden to tray so gaming pays near-zero main-thread wakeups.
        Self::spawn_event_pump(window, cx);

        // Seed modifier & CapsLock baseline from the real OS window state before any event arrives.
        app.last_modifiers = window.modifiers();
        app.last_capslock = window.capslock().on;

        // Resync modifiers & CapsLock on every window focus transition without firing toggle hotkeys
        // (prevents phantom mute/unmute when CapsLock changed in a game or Alt+Tab returned focus).
        app._subs.push(cx.observe_window_activation(window, |this, window, _cx| {
            this.last_modifiers = window.modifiers();
            this.last_capslock = window.capslock().on;
            this.in_window_pending_mod = None;
            this.hotkey_capture_pending_mod = None;
        }));

        // Intercept keystrokes BEFORE GPUI action dispatch so bound combos (Ctrl+C, Ctrl+V, Ctrl+K)
        // both cancel any pending standalone modifier shortcut and remain capturable in Settings.
        // Skip GPUI's synthesized bare-modifier-release keystrokes (`ModifiersChangedEvent` release)
        // so standalone modifier shortcuts still flow cleanly through `shell_modifiers_changed`.
        let weak_app = cx.weak_entity();
        app._subs.push(cx.intercept_keystrokes(move |ev, _window, cx| {
            if ev.keystroke.key.is_empty()
                || crate::ui::app::shell_input::is_synthesized_bare_modifier_keystroke(
                    &ev.keystroke,
                )
            {
                return;
            }
            let captured = weak_app
                .update(cx, |this, cx| {
                    this.in_window_pending_mod = None;
                    if let Some(target) = this.hotkey_capture {
                        this.hotkey_capture_pending_mod = None;
                        crate::ui::app::shell_input::capture_hotkey_keystroke(
                            this,
                            target,
                            &ev.keystroke,
                            cx,
                        );
                        true
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            if captured {
                cx.stop_propagation();
            }
        }));

        cx.observe_window_bounds(window, |this, window, _| {
            this.window_moved_at = Some(Instant::now());
            if this.video_viewer_os_fullscreen && !window.is_fullscreen() {
                this.video_viewer_os_fullscreen = false;
            }
        })
        .detach();

        app
    }

}

/// What `new` prepares (its arguments, channels, text inputs, subscriptions) before it builds the window's state.
struct StartParts {
    store: AppStateStore,
    http: RooftopHttp,
    images: Arc<ImageLibrary>,
    sounds: Arc<SoundPlayer>,
    recorder: Arc<CallRecorder>,
    audio_shared: Arc<AudioShared>,
    video_stats: Arc<VideoStats>,
    net_cmd_tx: mpsc::UnboundedSender<NetCommand>,
    net_evt_rx: mpsc::UnboundedReceiver<NetEvent>,
    home_cmd_tx: mpsc::UnboundedSender<HomeCommand>,
    home_evt_rx: mpsc::UnboundedReceiver<HomeEvent>,
    media_cmd_tx: mpsc::UnboundedSender<MediaCommand>,
    media_evt_rx: mpsc::UnboundedReceiver<MediaEvent>,
    os_cmd_rx: mpsc::UnboundedReceiver<OsCommand>,
    async_tx: mpsc::UnboundedSender<AsyncResult>,
    async_rx: mpsc::UnboundedReceiver<AsyncResult>,
    inputs: StartInputs,
    subs: Vec<Subscription>,
    initial_view: ActiveView,
    input_devices: Vec<String>,
    output_devices: Vec<String>,
    overlay_state: Arc<Mutex<OverlaySnapshot>>,
    launch_hidden: bool,
    popout_cmd_tx: mpsc::UnboundedSender<PopoutCommand>,
    popout_cmd_rx: mpsc::UnboundedReceiver<PopoutCommand>,
    initial_cam_bg_blur: bool,
}

