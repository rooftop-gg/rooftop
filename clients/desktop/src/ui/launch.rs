//! Opening the window (its frame, its handles to resize it) and closing it.
use super::*;
use std::sync::atomic::AtomicBool;

pub struct UiLaunchConfig {
    pub server_url: String,
    pub place_url: String,
    pub display_name: String,
    pub auto_connect: bool,
    pub auto_join_voice: bool,
    pub auto_share_screen: bool,
    pub synthetic_screen: bool,
    pub start_minimized: bool,
    pub start_view: Option<String>,
    pub scene: Option<String>,
    pub startup_instant: Instant,
    pub rt_handle: tokio::runtime::Handle,
}

/// Process-wide resources that must be torn down cleanly in order during `on_app_quit`
/// (critical on macOS where `-[NSApplication terminate:]` exits directly without returning
/// from `app.run(...)`) and idempotently after `launch_gpui` returns on Linux/Windows.
pub struct AppShutdownHooks {
    pub output_handle: Option<rooftop_audio::audio::GlobalOutputHandle>,
    pub ptt_stop: Option<Arc<AtomicBool>>,
    pub mark_clean_exit: bool,
    pub release_process_locks: Option<Box<dyn FnOnce() + Send>>,
}

impl AppShutdownHooks {
    pub fn run(mut self) {
        crate::watch::shutdown_all_cdp_browsers_sync();
        if let Some(mut out) = self.output_handle.take() {
            out.stop_and_join(Duration::from_millis(500));
        }
        if let Some(p) = self.ptt_stop.take() {
            p.store(true, Ordering::SeqCst);
        }
        if self.mark_clean_exit {
            crate::crash_guard::mark_clean_exit();
        }
        if let Some(release) = self.release_process_locks.take() {
            release();
        }
        use std::io::Write;
        let _ = std::io::stdout().flush();
        let _ = std::io::stderr().flush();
    }
}

pub(super) const MIN_WINDOW_W: f32 = 640.0;

pub(super) const MIN_WINDOW_H: f32 = 520.0;

/// Frameless client-side resize edges & corners on Linux CSD windows.
/// macOS (AppKit) and Windows (`WM_NCHITTEST`) provide native OS resize borders;
/// maximized, fullscreen, server-decorated, and tiled edges never steal pointer hits.
pub(super) fn with_frameless_resize_handles(root: gpui::Div, window: &Window) -> gpui::Div {
    if !cfg!(target_os = "linux") || window.is_maximized() || window.is_fullscreen() {
        return root;
    }
    let tiling = match window.window_decorations() {
        gpui::Decorations::Client { tiling } => tiling,
        gpui::Decorations::Server => return root,
    };
    let edge = px(5.);
    let corner = px(10.);
    let mut el = root;
    if !tiling.top {
        el = el.child(
            div()
                .absolute()
                .top_0()
                .left(corner)
                .right(corner)
                .h(edge)
                .cursor(CursorStyle::ResizeUpDown)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::Top);
                }),
        );
    }
    if !tiling.bottom {
        el = el.child(
            div()
                .absolute()
                .bottom_0()
                .left(corner)
                .right(corner)
                .h(edge)
                .cursor(CursorStyle::ResizeUpDown)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::Bottom);
                }),
        );
    }
    if !tiling.left {
        el = el.child(
            div()
                .absolute()
                .left_0()
                .top(corner)
                .bottom(corner)
                .w(edge)
                .cursor(CursorStyle::ResizeLeftRight)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::Left);
                }),
        );
    }
    if !tiling.right {
        el = el.child(
            div()
                .absolute()
                .right_0()
                .top(corner)
                .bottom(corner)
                .w(edge)
                .cursor(CursorStyle::ResizeLeftRight)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::Right);
                }),
        );
    }
    if !tiling.top && !tiling.left {
        el = el.child(
            div()
                .absolute()
                .top_0()
                .left_0()
                .w(corner)
                .h(corner)
                .cursor(CursorStyle::ResizeUpLeftDownRight)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::TopLeft);
                }),
        );
    }
    if !tiling.top && !tiling.right {
        el = el.child(
            div()
                .absolute()
                .top_0()
                .right_0()
                .w(corner)
                .h(corner)
                .cursor(CursorStyle::ResizeUpRightDownLeft)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::TopRight);
                }),
        );
    }
    if !tiling.bottom && !tiling.left {
        el = el.child(
            div()
                .absolute()
                .bottom_0()
                .left_0()
                .w(corner)
                .h(corner)
                .cursor(CursorStyle::ResizeUpRightDownLeft)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::BottomLeft);
                }),
        );
    }
    if !tiling.bottom && !tiling.right {
        el = el.child(
            div()
                .absolute()
                .bottom_0()
                .right_0()
                .w(corner)
                .h(corner)
                .cursor(CursorStyle::ResizeUpLeftDownRight)
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    cx.stop_propagation();
                    window.start_window_resize(ResizeEdge::BottomRight);
                }),
        );
    }
    el
}

#[allow(clippy::too_many_arguments)]
pub fn launch_gpui(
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
    os_cmd_tx: mpsc::UnboundedSender<OsCommand>,
    os_cmd_rx: mpsc::UnboundedReceiver<OsCommand>,
    shutdown_hooks: Arc<parking_lot::Mutex<Option<AppShutdownHooks>>>,
) {
    let initial_status = store.status;
    let launch_minimized = cfg.start_minimized
        && cfg.scene.is_none()
        && !store.ephemeral
        && store.account_cookie.is_some();
    os_shell::register_os_cmd_sender(os_cmd_tx.clone());
    let os_tx_urls = os_cmd_tx.clone();
    let os_tx_reopen = os_cmd_tx.clone();
    let app = gpui_platform::application()
        .with_assets(RooftopAssets)
        .with_quit_mode(QuitMode::LastWindowClosed);
    app.on_open_urls(move |urls| {
        for raw in urls {
            if let Some(norm) = os_shell::parse_rooftop_deep_link(&raw) {
                let _ = os_tx_urls.send(OsCommand::DeepLink(norm));
            }
        }
    });
    app.on_reopen(move |_cx| {
        let _ = os_tx_reopen.send(OsCommand::Focus);
    });
    app.run(move |cx: &mut App| {
            // Hold a weak handle to the opened `RooftopApp` so Dock Quit / macOS menu bar Quit /
            // auto-update restart (`applicationWillTerminate:` -> `on_app_quit`) runs the exact
            // same idempotent voice/media/tray teardown even when `on_window_should_close` did not fire.
            let app_entity_slot: std::rc::Rc<std::cell::RefCell<Option<WeakEntity<RooftopApp>>>> =
                std::rc::Rc::new(std::cell::RefCell::new(None));
            let quit_entity_slot = app_entity_slot.clone();
            let quit_hooks = shutdown_hooks.clone();
            register_app_quit_cleanup_with_cx(cx, move |cx| {
                if let Some(ent) = quit_entity_slot.borrow().as_ref().and_then(WeakEntity::upgrade) {
                    let _ = ent.update(cx, |this, cx| {
                        this.flush_active_draft(cx);
                        this.prepare_clean_quit_without_window(cx);
                    });
                }
                if let Some(hooks) = quit_hooks.lock().take() {
                    hooks.run();
                } else {
                    crate::watch::shutdown_all_cdp_browsers_sync();
                    crate::crash_guard::mark_clean_exit();
                }
                // On macOS, AppKit `-[NSApplication terminate:]` calls C `exit(0)` right after
                // `applicationWillTerminate:`, running C++ `__cxa_finalize` static destructors on
                // libwebrtc singletons while libwebrtc background threads are still alive (SIGSEGV/SIGABRT
                // when quitting during or after a voice call). Every resource (call leave, room.close,
                // CoreAudio mic & speaker streams, tray, disk store, clean-exit marker, process locks,
                // and stdio) is already cleanly flushed above, so exit directly via `_exit(0)`.
                #[cfg(target_os = "macos")]
                {
                    unsafe extern "C" {
                        fn _exit(code: i32) -> !;
                    }
                    unsafe { _exit(0) }
                }
            });
            os_shell::spawn_system_tray(initial_status, os_cmd_tx);
            load_rooftop_fonts(cx);
            register_global_app_actions(cx, app_entity_slot.clone());
            cx.bind_keys([
                // Global shortcuts
                KeyBinding::new("cmd-q", QuitApp, None),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-h", HideApp, None),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-cmd-h", HideOtherApps, None),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-m", MinimizeWindow, None),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-w", CloseWindow, None),
                #[cfg(target_os = "macos")]
                KeyBinding::new("ctrl-cmd-f", ToggleFullscreen, None),
                #[cfg(not(target_os = "macos"))]
                KeyBinding::new("ctrl-q", QuitApp, None),
                KeyBinding::new("ctrl-shift-c", InstantClip, None),
                KeyBinding::new("cmd-shift-c", InstantClip, None),
                KeyBinding::new("escape", ClosePop, None),
                KeyBinding::new("ctrl-k", OpenSwitcher, None),
                KeyBinding::new("cmd-k", OpenSwitcher, None),
                // Clean native text editing bindings (never steals Escape, Shift+Enter = newline, Enter = submit)
                KeyBinding::new("backspace", edit_actions::DeleteLeft, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("delete", edit_actions::DeleteRight, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-backspace", edit_actions::DeleteWordLeft, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-delete", edit_actions::DeleteWordRight, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-shift-backspace", edit_actions::DeleteToLineStart, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-shift-delete", edit_actions::DeleteToLineEnd, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-backspace", edit_actions::DeleteWordLeft, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-delete", edit_actions::DeleteWordRight, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-backspace", edit_actions::DeleteToLineStart, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-delete", edit_actions::DeleteToLineEnd, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-left", edit_actions::NavWordLeft, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-right", edit_actions::NavWordRight, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-shift-left", edit_actions::SelectWordLeft, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("alt-shift-right", edit_actions::SelectWordRight, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-left", edit_actions::NavLineStart, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-right", edit_actions::NavLineEnd, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-up", edit_actions::NavDocumentStart, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-down", edit_actions::NavDocumentEnd, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-shift-up", edit_actions::SelectDocumentStart, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-shift-down", edit_actions::SelectDocumentEnd, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("left", edit_actions::NavLeft, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("right", edit_actions::NavRight, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("up", edit_actions::NavUp, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("down", edit_actions::NavDown, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("home", edit_actions::NavLineStart, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("end", edit_actions::NavLineEnd, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-home", edit_actions::NavDocumentStart, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-end", edit_actions::NavDocumentEnd, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-left", edit_actions::NavWordLeft, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-right", edit_actions::NavWordRight, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("secondary-a", edit_actions::SelectAll, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-left", edit_actions::SelectLeft, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-right", edit_actions::SelectRight, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-up", edit_actions::SelectUp, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-down", edit_actions::SelectDown, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-home", SelectLineStart, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-end", SelectLineEnd, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-shift-left", SelectLineStart, Some(DEFAULT_INPUT_CONTEXT)),
                #[cfg(target_os = "macos")]
                KeyBinding::new("cmd-shift-right", SelectLineEnd, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-shift-home", edit_actions::SelectDocumentStart, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-shift-end", edit_actions::SelectDocumentEnd, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-shift-left", edit_actions::SelectWordLeft, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-shift-right", edit_actions::SelectWordRight, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("secondary-c", edit_actions::Copy, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("secondary-x", edit_actions::Cut, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("secondary-v", PasteContent, None),
                KeyBinding::new("secondary-v", edit_actions::Paste, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("secondary-z", edit_actions::Undo, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("secondary-shift-z", edit_actions::Redo, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("ctrl-y", edit_actions::Redo, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("shift-enter", edit_actions::Enter, Some(DEFAULT_INPUT_CONTEXT)),
                KeyBinding::new("enter", SubmitInput, Some(DEFAULT_INPUT_CONTEXT)),
                // Chat composer: Ctrl+V pastes images, rich HTML as Markdown, or plain text; Ctrl+Shift+V pastes plain text.
                KeyBinding::new("secondary-v", ChatPaste, Some("ChatComposer && EditableText")),
                KeyBinding::new("secondary-shift-v", edit_actions::Paste, Some("ChatComposer && EditableText")),
                KeyBinding::new("tab", ChatCompleteMention, Some("ChatComposer && EditableText")),
                // Up/Down in chat composers check open @mention/#channel/:emoji: popups first without waiting
                // for a ChatMentionOpen key_context re-render; Up falls back to editing the last own line when
                // empty, and both fall back to standard caret movement otherwise.
                KeyBinding::new("up", ChatMentionPrev, Some("ChatComposer && EditableText")),
                KeyBinding::new("down", ChatMentionNext, Some("ChatComposer && EditableText")),
                // Open @mention popup: Up/Down navigate, Enter/Tab complete, Escape dismisses
                KeyBinding::new("up", ChatMentionPrev, Some("ChatMentionOpen && ChatComposer && EditableText")),
                KeyBinding::new("down", ChatMentionNext, Some("ChatMentionOpen && ChatComposer && EditableText")),
                KeyBinding::new("enter", ChatEnterOrMention, Some("ChatMentionOpen && ChatComposer && EditableText")),
                KeyBinding::new("tab", ChatCompleteMention, Some("ChatMentionOpen && ChatComposer && EditableText")),
                KeyBinding::new("escape", ChatDismissMention, Some("ChatMentionOpen && ChatComposer && EditableText")),
                // Inline message edit: full @mention / #channel / :emoji: autocomplete without submitting or cancelling edit.
                KeyBinding::new("tab", ChatCompleteMention, Some("ChatEditComposer && EditableText")),
                KeyBinding::new("up", ChatMentionPrev, Some("ChatEditComposer && EditableText")),
                KeyBinding::new("down", ChatMentionNext, Some("ChatEditComposer && EditableText")),
                KeyBinding::new("up", ChatMentionPrev, Some("ChatMentionOpen && ChatEditComposer && EditableText")),
                KeyBinding::new("down", ChatMentionNext, Some("ChatMentionOpen && ChatEditComposer && EditableText")),
                KeyBinding::new("enter", ChatEnterOrMention, Some("ChatMentionOpen && ChatEditComposer && EditableText")),
                KeyBinding::new("tab", ChatCompleteMention, Some("ChatMentionOpen && ChatEditComposer && EditableText")),
                KeyBinding::new("escape", ChatDismissMention, Some("ChatMentionOpen && ChatEditComposer && EditableText")),
                // Feedback textarea: Enter inserts newline, Ctrl+Enter submits, Ctrl+V pastes image or text
                KeyBinding::new("enter", edit_actions::Enter, Some("FeedbackInput && EditableText")),
                KeyBinding::new("secondary-enter", SubmitInput, Some("FeedbackInput && EditableText")),
                KeyBinding::new("secondary-v", FeedbackPaste, Some("FeedbackInput && EditableText")),
                // A server's rules: one per line, Enter starts the next.
                KeyBinding::new("enter", edit_actions::Enter, Some("RulesInput && EditableText")),
            ]);
            cx.spawn(async move |cx| {
                cx.update(|cx| {
                    // Register macOS menus AFTER binding keys (so NSMenuItem displays every key
                    // equivalent) and inside `cx.spawn` rather than synchronously in `app.run(...)`:
                    // `gpui_ce_macos`'s `did_finish_launching` holds `MacPlatformState`'s mutex
                    // across the `finish_launching` callback (`if let Some(cb) = platform.0.lock()...`),
                    // so calling `cx.set_menus` synchronously inside `app.run` self-deadlocks startup.
                    #[cfg(target_os = "macos")]
                    cx.set_menus(macos_app_menus());
                    let settle = window_place::Settle::now(&store, cx);
                    let mut win_opts = WindowOptions::default()
                        .window_bounds(if settle.maximized && !launch_minimized && !cfg!(windows) {
                            WindowBounds::Maximized(settle.bounds)
                        } else {
                            WindowBounds::Windowed(settle.bounds)
                        })
                        .window_decorations(Some(WindowDecorations::Client))
                        .window_min_size(Some(size(px(MIN_WINDOW_W), px(MIN_WINDOW_H))))
                        .titlebar(Some(TitlebarOptions {
                            title: Some("Rooftop".into()),
                            appears_transparent: true,
                            traffic_light_position: Some(point(px(14.), px(14.))),
                        }))
                        .icon(crate::os_shell::app_window_icon())
                        .app_id(Some("gg.rooftop.Rooftop".to_string()));
                    win_opts.display_id = settle.display;
                    win_opts.show = !launch_minimized;
                    win_opts.focus = !launch_minimized;
                    match cx.open_window(
                        win_opts,
                        |window, cx| {
                            let entity = cx.new(|cx| {
                                let mut app = RooftopApp::new(
                                    cfg,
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
                                    window,
                                    cx,
                                );
                                app.settle_when_shown = launch_minimized;
                                if !launch_minimized && cfg!(windows) {
                                    settle.apply(window, cx);
                                }
                                app
                            });
                            let weak = entity.downgrade();
                            *app_entity_slot.borrow_mut() = Some(weak.clone());
                            window.on_window_should_close(cx, move |window, cx| {
                                let Some(ent) = weak.upgrade() else { return true };
                                ent.update(cx, |this, cx| {
                                    if matches!(this.update_status, UpdateStatus::Installing { .. }) {
                                        return true;
                                    }
                                    match this.close_step_now() {
                                        CloseStep::Minimize => {
                                            window.minimize_window();
                                            return false;
                                        }
                                        CloseStep::Quit => {}
                                    }
                                    // Held while the server may ask for a rating; the pump quits after.
                                    if this.hold_exit_for_rating(crate::rate::ExitKind::Quit, cx) {
                                        cx.notify();
                                        false
                                    } else {
                                        this.flush_active_draft(cx);
                                        this.prepare_clean_quit(window, cx);
                                        true
                                    }
                                })
                            });
                            entity
                        },
                    ) {
                        Ok(win_handle) => {
                            let _ = win_handle;
                            crate::crash_guard::note_window_open();
                            if !launch_minimized {
                                cx.activate(true);
                            }
                        }
                        Err(err) => {
                            crate::diag::log(format!("unable to open GPUI window: {err:#}"));
                            eprintln!("[rooftop-native] unable to open GPUI window: {err:#}");
                            cx.quit();
                        }
                    }
                })
            })
            .detach();
        });
}

/// What the window's cross leads to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseStep {
    /// Into the taskbar.
    Minimize,
    Quit,
}

/// The cross: an update being installed, and the windows nobody watches (ephemeral test profiles,
/// audit scenes), always quit; otherwise what the settings say.
pub fn close_step(choice: CloseAction, installing: bool, unattended: bool) -> CloseStep {
    if installing || unattended {
        return CloseStep::Quit;
    }
    match choice {
        CloseAction::Minimize => CloseStep::Minimize,
        CloseAction::Quit => CloseStep::Quit,
    }
}

/// Registers a one-shot cleanup callback on GPUI's `on_app_quit` hook so clean shutdown runs
/// even on platforms (macOS `NSApplication::terminate:`) where `app.run(...)` never returns.
fn register_app_quit_cleanup_with_cx(cx: &mut App, cleanup: impl FnOnce(&mut App) + 'static) {
    let mut cleanup = Some(cleanup);
    cx.on_app_quit(move |cx| {
        if let Some(f) = cleanup.take() {
            f(cx);
        }
        async {}
    })
    .detach();
}

#[cfg(test)]
fn register_app_quit_cleanup(cx: &mut App, cleanup: impl FnOnce() + 'static) {
    register_app_quit_cleanup_with_cx(cx, move |_cx| cleanup());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_quit_hook_marks_clean_exit_before_run_returns() {
        let dir = std::env::temp_dir().join(format!(
            "rooftop-launch-quit-{}-{}",
            std::process::id(),
            crate::crash_guard::now_epoch_secs()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let now = 1_800_000_000;
        let first =
            crate::crash_guard::init_session_in(&dir, "3268", "rust-macos-aarch64", now);
        assert!(!first.had_prior_crash);
        assert!(dir.join(crate::crash_guard::SESSION_ALIVE_FILE).exists());

        let mut app = gpui::TestApp::new();
        let quit_dir = dir.clone();
        app.update(|cx| {
            register_app_quit_cleanup(cx, move || {
                crate::crash_guard::mark_clean_exit_in(&quit_dir);
            });
        });
        // Simulate macOS `applicationWillTerminate:` -> GPUI `App::shutdown()` before `exit(0)`.
        app.update(|cx| cx.shutdown());

        assert!(!dir.join(crate::crash_guard::SESSION_ALIVE_FILE).exists());
        let next =
            crate::crash_guard::init_session_in(&dir, "3268", "rust-macos-aarch64", now + 30);
        assert!(!next.had_prior_crash);
        assert!(crate::crash_guard::read_valid_pending_crash(&dir, now + 30).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shutdown_hooks_run_ordered_teardown_once_and_release_locks() {
        let ptt_stop = Arc::new(AtomicBool::new(false));
        let lock_released = Arc::new(AtomicBool::new(false));
        let lock_flag = lock_released.clone();
        let hooks = Arc::new(parking_lot::Mutex::new(Some(AppShutdownHooks {
            output_handle: None,
            ptt_stop: Some(ptt_stop.clone()),
            mark_clean_exit: false,
            release_process_locks: Some(Box::new(move || {
                lock_flag.store(true, Ordering::SeqCst);
            })),
        })));

        let mut app = gpui::TestApp::new();
        let quit_hooks = hooks.clone();
        app.update(|cx| {
            register_app_quit_cleanup_with_cx(cx, move |_cx| {
                if let Some(h) = quit_hooks.lock().take() {
                    h.run();
                }
            });
        });
        app.update(|cx| cx.shutdown());

        assert!(ptt_stop.load(Ordering::SeqCst), "global PTT listener must be signalled to stop");
        assert!(lock_released.load(Ordering::SeqCst), "single-instance/process locks must be released on quit");
        assert!(hooks.lock().is_none(), "shutdown hooks must be consumed exactly once");
    }

    #[test]
    fn macos_app_menus_routes_paste_and_includes_hide_and_close_items() {
        let menus = macos_app_menus();
        let names: Vec<&str> = menus.iter().map(|m| m.name.as_ref()).collect();
        assert_eq!(names, vec!["Rooftop", "Edit", "Window"]);
        let app_menu = &menus[0];
        assert!(app_menu.items.iter().any(|item| matches!(item, gpui::MenuItem::Action { name, .. } if name.as_ref() == "Hide Rooftop")));
        assert!(app_menu.items.iter().any(|item| matches!(item, gpui::MenuItem::Action { name, .. } if name.as_ref() == "Hide Others")));
        let edit_menu = &menus[1];
        assert!(
            edit_menu.items.iter().any(|item| matches!(
                item,
                gpui::MenuItem::Action { name, os_action: Some(gpui::OsAction::Paste), action, .. }
                    if name.as_ref() == "Paste" && action.as_any().is::<PasteContent>()
            )),
            "Edit -> Paste must route through PasteContent so Chat/Feedback image paste is never bypassed"
        );
        let window_menu = &menus[2];
        assert!(window_menu.items.iter().any(|item| matches!(item, gpui::MenuItem::Action { name, .. } if name.as_ref() == "Close Window")));
    }

    #[test]
    fn global_window_and_paste_actions_stay_available_and_dispatch_with_stale_focus() {
        let mut app = gpui::TestApp::new();
        let slot: std::rc::Rc<std::cell::RefCell<Option<WeakEntity<RooftopApp>>>> =
            std::rc::Rc::new(std::cell::RefCell::new(None));
        app.update(|cx| {
            register_global_app_actions(cx, slot.clone());
        });

        struct EphemeralFocusHost {
            show_child: bool,
            child_focus: FocusHandle,
        }
        impl Render for EphemeralFocusHost {
            fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
                let mut root = div().size_full();
                if self.show_child {
                    root = root.child(div().track_focus(&self.child_focus));
                }
                root
            }
        }

        let mut child_focus = None;
        let mut window = app.open_window(|_window, cx| {
            let f = cx.focus_handle();
            child_focus = Some(f.clone());
            EphemeralFocusHost { show_child: true, child_focus: f }
        });
        let child_focus = child_focus.unwrap();
        window.draw();
        // Focus child, then unmount it so `window.focused(cx)` becomes a stale FocusHandle (DispatchNodeId(0)).
        window.update(|host, window, cx| {
            window.focus(&child_focus, cx);
            host.show_child = false;
            cx.notify();
        });
        window.draw();

        app.update(|cx| {
            assert!(cx.is_action_available(&MinimizeWindow));
            assert!(cx.is_action_available(&ZoomWindow));
            assert!(cx.is_action_available(&ToggleFullscreen));
            assert!(cx.is_action_available(&CloseWindow));
            assert!(cx.is_action_available(&HideApp));
            assert!(cx.is_action_available(&HideOtherApps));
            assert!(cx.is_action_available(&ShowAllApps));
            assert!(cx.is_action_available(&QuitApp));
            assert!(cx.is_action_available(&PasteContent));
        });
        assert!(!window.update(|_, window, _| window.is_fullscreen()));
        window.update(|_, window, cx| {
            window.dispatch_action(Box::new(ToggleFullscreen), cx);
            window.dispatch_action(Box::new(PasteContent), cx);
        });
        app.run_until_parked();
        assert!(
            window.update(|_, window, _| window.is_fullscreen()),
            "ToggleFullscreen must reach active window via global cx.on_action + cx.defer even with stale focus"
        );
        window.update(|_, window, cx| {
            window.dispatch_action(Box::new(CloseWindow), cx);
        });
        app.run_until_parked();
        assert!(
            app.update(|cx| cx.windows().is_empty()),
            "CloseWindow must close active window via global cx.on_action + cx.defer even with stale focus"
        );
    }

    #[test]
    fn focused_text_input_covers_every_editable_text_state_field() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let state_src = std::fs::read_to_string(manifest.join("src/ui/state.rs"))
            .expect("native/src/ui/state.rs must be readable");
        let focus_src = std::fs::read_to_string(manifest.join("src/ui/app/focus.rs"))
            .expect("native/src/ui/app/focus.rs must be readable");
        let mut missing = Vec::new();
        for line in state_src.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("pub ") {
                if let Some((field, ty)) = rest.split_once(':') {
                    let field = field.trim();
                    let ty = ty.trim();
                    if ty.starts_with("Entity<EditableTextState>")
                        && !focus_src.contains(&format!("&self.{field}"))
                    {
                        missing.push(field.to_string());
                    }
                }
            }
        }
        assert!(
            missing.is_empty(),
            "Every Entity<EditableTextState> field in state.rs must be registered in focus.rs::focused_text_input; missing: {missing:?}"
        );
    }

    #[test]
    fn macos_set_menus_is_deferred_past_app_run_finish_launching_lock() {
        let src = include_str!("launch.rs");
        let run_idx = src.find("app.run(move |cx: &mut App|").expect("app.run callback");
        let spawn_idx = src[run_idx..].find("cx.spawn(async move |cx|").expect("cx.spawn inside app.run") + run_idx;
        let menu_idx = src[run_idx..].find("cx.set_menus(macos_app_menus())").expect("cx.set_menus inside app.run") + run_idx;
        assert!(
            menu_idx > spawn_idx,
            "cx.set_menus must run inside cx.spawn (after gpui_ce_macos did_finish_launching drops MacPlatformState mutex), not synchronously in app.run"
        );
    }

    #[test]
    fn macos_dist_script_forbids_game_mode_keys() {
        let dist_mac = include_str!("../../tools/dist-mac.sh");
        assert!(!dist_mac.contains("public.app-category.games"));
        assert!(!dist_mac.contains("LSSupportsGameMode"));
        assert!(dist_mac.contains("public.app-category.social-networking"));
    }
}

/// Registers app-level fallback handlers for menu and window actions so macOS menu items
/// stay enabled and work even when focus points at a recently unmounted input or modal.
/// Window-touching handlers defer via `cx.defer` to avoid re-entrant `&mut Window` borrows.
pub(super) fn register_global_app_actions(
    cx: &mut App,
    app_entity_slot: std::rc::Rc<std::cell::RefCell<Option<WeakEntity<RooftopApp>>>>,
) {
    cx.on_action(|_: &HideApp, cx| cx.hide());
    cx.on_action(|_: &HideOtherApps, cx| cx.hide_other_apps());
    cx.on_action(|_: &ShowAllApps, cx| cx.unhide_other_apps());
    {
        let slot = app_entity_slot.clone();
        cx.on_action(move |_: &QuitApp, cx| {
            let slot = slot.clone();
            cx.defer(move |cx| {
                let win = cx.active_window().or_else(|| cx.windows().first().copied());
                if let (Some(win), Some(ent)) =
                    (win, slot.borrow().as_ref().and_then(WeakEntity::upgrade))
                {
                    let _ = win.update(cx, |_, window, cx| {
                        ent.update(cx, |this, cx| this.request_quit(window, cx));
                    });
                } else {
                    cx.quit();
                }
            });
        });
    }
    {
        let slot = app_entity_slot.clone();
        cx.on_action(move |_: &CloseWindow, cx| {
            let slot = slot.clone();
            cx.defer(move |cx| {
                let Some(win) = cx.active_window().or_else(|| cx.windows().first().copied()) else {
                    return;
                };
                if let Some(ent) = slot.borrow().as_ref().and_then(WeakEntity::upgrade) {
                    let _ = win.update(cx, |_, window, cx| {
                        ent.update(cx, |this, cx| this.handle_window_close(window, cx));
                    });
                } else {
                    let _ = win.update(cx, |_, window, _| window.remove_window());
                }
            });
        });
    }
    {
        let slot = app_entity_slot.clone();
        cx.on_action(move |_: &MinimizeWindow, cx| {
            let slot = slot.clone();
            cx.defer(move |cx| {
                let Some(win) = cx.active_window().or_else(|| cx.windows().first().copied()) else {
                    return;
                };
                if let Some(ent) = slot.borrow().as_ref().and_then(WeakEntity::upgrade) {
                    let _ = win.update(cx, |_, window, cx| {
                        ent.update(cx, |this, cx| this.handle_window_minimize(window, cx));
                    });
                } else {
                    let _ = win.update(cx, |_, window, _| window.minimize_window());
                }
            });
        });
    }
    cx.on_action(|_: &ZoomWindow, cx| {
        cx.defer(|cx| {
            if let Some(win) = cx.active_window().or_else(|| cx.windows().first().copied()) {
                let _ = win.update(cx, |_, window, _| window.zoom_window());
            }
        });
    });
    cx.on_action(|_: &ToggleFullscreen, cx| {
        cx.defer(|cx| {
            if let Some(win) = cx.active_window().or_else(|| cx.windows().first().copied()) {
                let _ = win.update(cx, |_, window, _| window.toggle_fullscreen());
            }
        });
    });
    {
        let slot = app_entity_slot;
        cx.on_action(move |_: &PasteContent, cx| {
            let slot = slot.clone();
            cx.defer(move |cx| {
                let Some(win) = cx.active_window().or_else(|| cx.windows().first().copied()) else {
                    return;
                };
                if let Some(ent) = slot.borrow().as_ref().and_then(WeakEntity::upgrade) {
                    let _ = win.update(cx, |_, window, cx| {
                        ent.update(cx, |this, cx| this.handle_paste_content(window, cx));
                    });
                }
            });
        });
    }
}

/// Standard macOS application menu bar.
/// Registering a `"Window"` menu makes `gpui_ce_macos` call `NSApplication::setWindowsMenu`,
/// which lets macOS Sequoia attach Move & Resize (`Fn+Ctrl+C` Center, `Fn+Ctrl+F` Fill, halves)
/// and standard Window shortcuts automatically.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn macos_app_menus() -> Vec<gpui::Menu> {
    use gpui::{Menu, MenuItem, OsAction, SystemMenuType};
    vec![
        Menu::new("Rooftop").items([
            MenuItem::os_submenu("Services", SystemMenuType::Services),
            MenuItem::separator(),
            MenuItem::action("Hide Rooftop", HideApp),
            MenuItem::action("Hide Others", HideOtherApps),
            MenuItem::action("Show All", ShowAllApps),
            MenuItem::separator(),
            MenuItem::action("Quit Rooftop", QuitApp),
        ]),
        Menu::new("Edit").items([
            MenuItem::os_action("Undo", edit_actions::Undo, OsAction::Undo),
            MenuItem::os_action("Redo", edit_actions::Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action("Cut", edit_actions::Cut, OsAction::Cut),
            MenuItem::os_action("Copy", edit_actions::Copy, OsAction::Copy),
            MenuItem::os_action("Paste", PasteContent, OsAction::Paste),
            MenuItem::os_action("Select All", edit_actions::SelectAll, OsAction::SelectAll),
        ]),
        Menu::new("Window").items([
            MenuItem::action("Minimize", MinimizeWindow),
            MenuItem::action("Zoom", ZoomWindow),
            MenuItem::action("Toggle Full Screen", ToggleFullscreen),
            MenuItem::separator(),
            MenuItem::action("Close Window", CloseWindow),
        ]),
    ]
}
