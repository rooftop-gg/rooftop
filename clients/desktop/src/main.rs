#![cfg_attr(all(target_os = "windows", not(debug_assertions)), windows_subsystem = "windows")]

// Request the discrete high-performance GPU on hybrid Windows laptops (NVIDIA Optimus and
// AMD Switchable Graphics). Exported into the PE export table by `native/build.rs`.
#[cfg(target_os = "windows")]
#[allow(non_upper_case_globals)]
#[used]
#[unsafe(no_mangle)]
pub static NvOptimusEnablement: u32 = 1;

#[cfg(target_os = "windows")]
#[allow(non_upper_case_globals)]
#[used]
#[unsafe(no_mangle)]
pub static AmdPowerXpressRequestHighPerformance: u32 = 1;

#[allow(unused_imports)]
pub(crate) use rooftop_audio::{
    audio, feedback_voice, ptt, radio, recorder, sounds, voice_note,
};
#[allow(unused_imports)]
pub(crate) use rooftop_core::{
    autostart, crash_guard, diag, emoji_catalog, emoji_shortcodes, format, i18n,
    identity, metrics, outbox, profiles, protocol, rate, roles, screen_quality, store, theme,
};
#[allow(unused_imports)]
pub(crate) use rooftop_embed::watch;
#[allow(unused_imports)]
pub(crate) use rooftop_net::{account, home, net, startup_cache, translate, updater, ws};
#[allow(unused_imports)]
pub(crate) use rooftop_platform::{
    assets, inline_video, os_shell, overlay, local_file, pdf_viewer, stream_popout,
};
#[allow(unused_imports)]
pub(crate) use rooftop_rtc::{livekit_client, video};

mod parity;
mod search;
mod ui;
mod version;

use std::{
    sync::{Arc, atomic::Ordering},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use crate::{
    account::RooftopHttp,
    assets::ImageLibrary,
    audio::{AudioShared, start_global_output},
    home::spawn_home_task,
    identity::Identity,
    livekit_client::{MediaCommand, MediaEvent, spawn_media_task},
    metrics::MetricsSampler,
    net::{ConnStatus, NetCommand, NetEvent, spawn_net_task},
    protocol::VoiceState,
    recorder::CallRecorder,
    sounds::SoundPlayer,
    store::AppStateStore,
    ui::{AppShutdownHooks, UiLaunchConfig, launch_gpui},
    video::VideoStats,
};

fn sanitize_release_endpoint(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    #[cfg(not(debug_assertions))]
    {
        if let Ok(parsed) = url::Url::parse(trimmed) {
            let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
            let is_loopback = host == "localhost" || host == "127.0.0.1" || host == "[::1]" || host == "::1";
            if parsed.scheme() == "https" || (parsed.scheme() == "http" && is_loopback) {
                return trimmed.to_string();
            }
        }
        return fallback.to_string();
    }
    #[cfg(debug_assertions)]
    {
        trimmed.to_string()
    }
}

struct CliArgs {
    server_url: String,
    /// The common place: the only server the app lives on (`ROOFTOP_HUB`, `--server`), never a link's.
    place_url: String,
    name: String,
    email: String,
    deep_link: Option<String>,
    auto_connect: bool,
    auto_join_voice: bool,
    share_screen: bool,
    sharp_screen: bool,
    synthetic_screen: bool,
    test_tone: bool,
    start_muted: bool,
    start_minimized: bool,
    cast_sound: Option<String>,
    ephemeral_identity: bool,
    start_view: Option<String>,
    scene: Option<String>,
    theme_override: Option<String>,
    lang_override: Option<String>,
    headless_bench_secs: Option<u64>,
}

impl CliArgs {
    fn parse() -> Self {
        let raw_place_url =
            std::env::var("ROOFTOP_HUB").unwrap_or_else(|_| "https://hub.rooftop.gg".to_string());
        let place_url = sanitize_release_endpoint(&raw_place_url, "https://hub.rooftop.gg");
        let mut out = Self {
            server_url: place_url.clone(),
            place_url,
            name: String::new(),
            email: String::new(),
            deep_link: None,
            auto_connect: false,
            auto_join_voice: false,
            share_screen: false,
            sharp_screen: false,
            synthetic_screen: false,
            test_tone: false,
            start_muted: false,
            start_minimized: false,
            cast_sound: None,
            ephemeral_identity: false,
            start_view: None,
            scene: None,
            theme_override: None,
            lang_override: None,
            headless_bench_secs: None,
        };
        let args: Vec<String> = std::env::args().skip(1).collect();
        let mut i = 0;
        while i < args.len() {
            match args[i].as_str() {
                "--server" if i + 1 < args.len() => {
                    let safe = sanitize_release_endpoint(&args[i + 1], &out.place_url);
                    out.server_url = safe.clone();
                    out.place_url = safe;
                    i += 1;
                }
                "--name" if i + 1 < args.len() => {
                    out.name = args[i + 1].clone();
                    i += 1;
                }
                "--email" if i + 1 < args.len() => {
                    out.email = args[i + 1].clone();
                    i += 1;
                }
                "--view" if i + 1 < args.len() => {
                    out.start_view = Some(args[i + 1].clone());
                    i += 1;
                }
                "--scene" if i + 1 < args.len() => {
                    out.scene = Some(args[i + 1].clone());
                    i += 1;
                }
                "--theme" if i + 1 < args.len() => {
                    out.theme_override = Some(args[i + 1].clone());
                    i += 1;
                }
                "--lang" if i + 1 < args.len() => {
                    out.lang_override = Some(args[i + 1].clone());
                    i += 1;
                }
                "--connect" => out.auto_connect = true,
                "--join-voice" => {
                    out.auto_connect = true;
                    out.auto_join_voice = true;
                }
                "--share-screen" => {
                    out.auto_connect = true;
                    out.auto_join_voice = true;
                    out.share_screen = true;
                }
                "--sharp" => out.sharp_screen = true,
                "--synthetic-screen" => out.synthetic_screen = true,
                "--test-tone" => out.test_tone = true,
                "--start-muted" => out.start_muted = true,
                "--minimized" => out.start_minimized = true,
                "--cast-sound" if i + 1 < args.len() => {
                    out.cast_sound = Some(args[i + 1].clone());
                    i += 1;
                }
                "--ephemeral" => out.ephemeral_identity = true,
                "--headless-bench" if i + 1 < args.len() => {
                    out.headless_bench_secs = args[i + 1].parse().ok();
                    out.auto_connect = true;
                    out.auto_join_voice = true;
                    out.ephemeral_identity = true;
                    i += 1;
                }
                arg if arg.starts_with("rooftop://") => {
                    if let Some(url) = os_shell::parse_rooftop_deep_link(arg) {
                        out.deep_link = Some(url.clone());
                        out.server_url = url;
                        out.auto_connect = true;
                    }
                }
                _ => {}
            }
            i += 1;
        }
        out
    }
}

/// Wait up to 3 seconds for an exiting predecessor PID (`ROOFTOP_REPLACES`) to release single-instance locks
/// (matches `electron/main.ts:72-76`).
fn wait_for_replaced_pid(pid: u32) {
    let deadline = Instant::now() + Duration::from_secs(3);
    #[cfg(unix)]
    {
        unsafe extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        while Instant::now() < deadline {
            let alive = unsafe { kill(pid as i32, 0) } == 0;
            if !alive {
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
        const PROCESS_SYNCHRONIZE: u32 = 0x0010_0000;
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if !handle.is_null() {
            let rem_ms = deadline
                .saturating_duration_since(Instant::now())
                .as_millis()
                .min(3000) as u32;
            unsafe {
                WaitForSingleObject(handle, rem_ms);
                CloseHandle(handle);
            }
        }
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        let _ = (pid, deadline);
        std::thread::sleep(Duration::from_millis(350));
    }
}

/// Opt out of Windows 11 Efficiency Mode (EcoQoS) and timer-resolution throttling at the process
/// level, and raise the process priority class slightly so background desktop scheduling never
/// starves live voice audio when the user alt-tabs into a full-screen game.
#[cfg(target_os = "windows")]
fn configure_windows_audio_scheduling() {
    use std::ffi::c_void;
    use windows::Win32::System::Threading::{
        ABOVE_NORMAL_PRIORITY_CLASS, GetCurrentProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_STATE,
        ProcessPowerThrottling, SetPriorityClass, SetProcessInformation,
    };

    unsafe {
        let proc = GetCurrentProcess();
        let full = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
            StateMask: 0,
        };
        match SetProcessInformation(
            proc,
            ProcessPowerThrottling,
            (&raw const full).cast::<c_void>(),
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        ) {
            Ok(()) => {
                crate::diag::log(
                    "win-sched: EcoQoS + timer-resolution throttling disabled (process)",
                );
            }
            Err(first_err) => {
                let fallback = PROCESS_POWER_THROTTLING_STATE {
                    Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                    ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                    StateMask: 0,
                };
                match SetProcessInformation(
                    proc,
                    ProcessPowerThrottling,
                    (&raw const fallback).cast::<c_void>(),
                    std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
                ) {
                    Ok(()) => {
                        crate::diag::log(format!(
                            "win-sched: EcoQoS disabled (fallback without timer-res flag; full failed: {first_err})"
                        ));
                    }
                    Err(fb_err) => {
                        crate::diag::log(format!(
                            "win-sched: SetProcessInformation(ProcessPowerThrottling) failed: full={first_err}, fallback={fb_err}"
                        ));
                    }
                }
            }
        }

        if let Err(err) = SetPriorityClass(proc, ABOVE_NORMAL_PRIORITY_CLASS) {
            crate::diag::log(format!(
                "win-sched: SetPriorityClass(ABOVE_NORMAL) failed: {err}"
            ));
        }
    }
}

#[cfg(target_os = "windows")]
fn boost_windows_rt_thread() {
    use std::ffi::c_void;
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadInformation, SetThreadPriority,
        THREAD_POWER_THROTTLING_CURRENT_VERSION, THREAD_POWER_THROTTLING_EXECUTION_SPEED,
        THREAD_POWER_THROTTLING_STATE, THREAD_PRIORITY_ABOVE_NORMAL, ThreadPowerThrottling,
    };

    unsafe {
        let thread = GetCurrentThread();
        let state = THREAD_POWER_THROTTLING_STATE {
            Version: THREAD_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: THREAD_POWER_THROTTLING_EXECUTION_SPEED,
            StateMask: 0,
        };
        let _ = SetThreadInformation(
            thread,
            ThreadPowerThrottling,
            (&raw const state).cast::<c_void>(),
            std::mem::size_of::<THREAD_POWER_THROTTLING_STATE>() as u32,
        );
        let _ = SetThreadPriority(thread, THREAD_PRIORITY_ABOVE_NORMAL);
    }
}

#[cfg(not(target_os = "windows"))]
fn boost_windows_rt_thread() {}

/// Declare Per-Monitor V2 DPI awareness before any Win32/GPUI window or tray API runs so
/// 2K/4K/HiDPI displays render at native physical pixels instead of DWM bitmap upscaling
/// (also covers dev/unpacked runs alongside the embedded `rooftop.manifest`).
#[cfg(target_os = "windows")]
fn enable_windows_dpi_awareness() {
    use windows_sys::Win32::UI::HiDpi::{
        DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        SetProcessDpiAwarenessContext,
    };
    unsafe {
        if SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) == 0 {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn enable_windows_dpi_awareness() {}

fn main() {
    rooftop_core::store::this_is_the_app();
    enable_windows_dpi_awareness();
    os_shell::raise_open_file_limit();
    rooftop_core::protocol::init_app_version(crate::version::pkg_version());
    let startup_instant = Instant::now();
    // If launched by an updating previous instance (Electron or Rust), wait for the old PID to exit cleanly.
    if let Ok(pid_str) = std::env::var("ROOFTOP_REPLACES") {
        if let Ok(pid) = pid_str.trim().parse::<u32>() {
            if pid > 0 && pid != std::process::id() {
                wait_for_replaced_pid(pid);
            }
        }
    }
    let args = CliArgs::parse();
    diag::install_webrtc_log_bridge();
    let headless = args.headless_bench_secs.is_some();

    let mut store = if args.ephemeral_identity {
        let mut s = AppStateStore::default();
        s.ephemeral = true;
        s
    } else {
        let mut s = AppStateStore::load();
        // The texts the Studio made, before it left.
        if crate::recorder::keep_saved_texts(&mut s.clips, s.lang) {
            s.save();
        }
        s
    };
    if let Some(ref code) = args.lang_override {
        store.lang = crate::i18n::locale_of_tag(code).0;
    }
    if let Some(ref th) = args.theme_override {
        store.theme = match th.as_str() {
            "onyx" => crate::theme::ThemeChoice::Onyx,
            "sumi" => crate::theme::ThemeChoice::Sumi,
            "ruri" => crate::theme::ThemeChoice::Ruri,
            "hinoki" => crate::theme::ThemeChoice::Hinoki,
            "paper" => crate::theme::ThemeChoice::Paper,
            "system" => crate::theme::ThemeChoice::System,
            _ => crate::theme::ThemeChoice::Obsidian,
        };
    }
    if store.account_cookie.is_none()
        && !store
            .recent_emails
            .iter()
            .any(|r| r.eq_ignore_ascii_case(&store.saved_email))
    {
        store.saved_email.clear();
    }
    if !args.email.is_empty() {
        store.saved_email = args.email.clone();
    }

    if cfg!(target_os = "windows")
        && !headless
        && !args.ephemeral_identity
        && crate::updater::leaves_place_to_installer(
            store.pending_update_target.as_deref(),
            crate::version::pkg_version(),
            os_shell::installer_at_work,
        )
    {
        diag::log("opened during its own update: the installer opens the new version");
        return;
    }

    let (os_cmd_tx, os_cmd_rx) = mpsc::unbounded_channel();
    os_shell::register_os_cmd_sender(os_cmd_tx.clone());
    os_shell::init_desktop_notifications();
    let single_instance = if !headless && !args.ephemeral_identity {
        match os_shell::acquire_single_instance(args.deep_link.as_deref(), os_cmd_tx.clone()) {
            Some(guard) => {
                watch::reap_orphaned_cdp_browsers();
                Some(guard)
            }
            None => {
                // Existing Rooftop instance received our focus/deep-link message.
                return;
            }
        }
    } else {
        None
    };

    diag::log(format!(
        "startup version={} os={} arch={} simd={} noise_mode={:?} ai_atten_db={:.0} kb_filter={}",
        crate::version::app_version(),
        std::env::consts::OS,
        std::env::consts::ARCH,
        diag::dfn3_simd_label(),
        store.noise_mode,
        store.ai_suppression_db,
        store.keyboard_filter,
    ));

    let identity = if args.ephemeral_identity {
        Identity::generate_ephemeral()
    } else {
        Identity::load_or_create().unwrap_or_else(|_| Identity::generate_ephemeral())
    };

    let env_endpoint = |key: &str, default: &str, allow_in_release: bool| -> String {
        #[cfg(not(debug_assertions))]
        if !allow_in_release {
            return default.to_string();
        }
        let Ok(raw) = std::env::var(key) else {
            return default.to_string();
        };
        let trimmed = raw.trim().trim_end_matches('/').to_string();
        if trimmed.is_empty() {
            return default.to_string();
        }
        #[cfg(not(debug_assertions))]
        if !trimmed.starts_with("https://") {
            diag::log(format!("ignored non-HTTPS {key} override in release build"));
            return default.to_string();
        }
        let _ = allow_in_release;
        trimmed
    };
    let site_url = env_endpoint("ROOFTOP_ACCOUNT", "https://rooftop.gg", false);
    let front_url = env_endpoint("ROOFTOP_FRONT", "https://new.rooftop.gg", false);
    let updates_url = env_endpoint("ROOFTOP_UPDATES", "https://dl.rooftop.gg", false);

    let crash_session_outcome = if !headless && !args.ephemeral_identity {
        crash_guard::init_runtime_session(&crate::version::app_version().to_string())
    } else {
        crash_guard::SessionStartOutcome {
            had_prior_crash: false,
            crashed_watching: false,
        }
    };
    #[cfg(target_os = "windows")]
    if crash_session_outcome.crashed_watching {
        diag::log("last run crashed while showing a share: this one decodes without the graphics card");
        // SAFETY: on Windows the environment may be changed at any time.
        unsafe { std::env::set_var("LK_DISABLE_MF_HW_DEC", "1") };
    }

    if !args.ephemeral_identity {
        let panic_front = front_url.clone();
        let prev_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let loc = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".to_string());
            let payload = info
                .payload()
                .downcast_ref::<&str>()
                .copied()
                .or_else(|| info.payload().downcast_ref::<String>().map(|s| s.as_str()))
                .unwrap_or("panic");
            let ctx = crash_guard::context_summary();
            let msg = format!("{loc}: {payload} | {ctx}");
            diag::log(format!("PANIC {msg}"));
            crate::watch::shutdown_all_cdp_browsers_from_panic();
            crate::account::send_panic_report_sync(&panic_front, &msg);
            prev_hook(info);
        }));
    }

    #[cfg(target_os = "windows")]
    configure_windows_audio_scheduling();

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("rooftop-rt")
        .on_thread_start(boost_windows_rt_thread)
        .build()
        .expect("build tokio runtime");

    let sounds = SoundPlayer::new();
    sounds.set_pack(store.sounds.pack);
    let recorder = CallRecorder::new(store.clip_buffer_enabled, store.clip_duration_secs);
    let audio_shared = AudioShared::new(args.test_tone, sounds.clone(), recorder.clone());
    *audio_shared.selected_output.lock() = store.output_device.clone();
    let video_stats = VideoStats::new();
    let mut output_handle = start_global_output(audio_shared.clone());
    let ptt_stop = if !headless {
        Some(ptt::spawn_global_ptt(audio_shared.clone()))
    } else {
        None
    };
    if !headless && !args.ephemeral_identity {
        os_shell::ensure_protocol_registered();
    }

    let (net_cmd_tx, net_cmd_rx) = mpsc::unbounded_channel();
    let (net_evt_tx, net_evt_rx) = mpsc::unbounded_channel();
    let (home_cmd_tx, home_cmd_rx) = mpsc::unbounded_channel();
    let (home_evt_tx, home_evt_rx) = mpsc::unbounded_channel();
    let (media_cmd_tx, media_cmd_rx) = mpsc::unbounded_channel();
    let (media_evt_tx, media_evt_rx) = mpsc::unbounded_channel();

    let _net_guard = rt.enter();
    let http = RooftopHttp::new(site_url, front_url, updates_url, store.account_cookie.clone());
    if !headless && !args.ephemeral_identity {
        http.flush_pending_crash_async();
        let boot_http = http.clone();
        let boot_detail = if crash_session_outcome.had_prior_crash {
            "after_crash"
        } else {
            "clean"
        };
        tokio::spawn(async move {
            boot_http.send_telemetry("app_session_start", boot_detail).await;
        });
    }
    #[cfg(unix)]
    if !headless && !args.ephemeral_identity {
        tokio::spawn(end_with_the_session());
    }
    spawn_net_task(identity, http.clone(), net_cmd_rx, net_evt_tx);
    spawn_home_task(http.clone(), home_cmd_rx, home_evt_tx);
    spawn_media_task(
        audio_shared.clone(),
        video_stats.clone(),
        !headless,
        media_cmd_rx,
        media_evt_tx,
    );

    if let Some(secs) = args.headless_bench_secs {
        drop(single_instance);
    drop(_net_guard);
        rt.block_on(run_headless_bench(
            args,
            secs,
            startup_instant,
            sounds,
            net_cmd_tx,
            net_evt_rx,
            media_cmd_tx,
            media_evt_rx,
            audio_shared,
            video_stats,
        ));
        output_handle.stop_and_join(Duration::from_millis(500));
        return;
    }

    let images = ImageLibrary::with_default_disk_cache();
    let launch_cfg = UiLaunchConfig {
        server_url: args.server_url,
        place_url: args.place_url,
        display_name: args.name,
        auto_connect: args.auto_connect,
        auto_join_voice: args.auto_join_voice,
        auto_share_screen: args.share_screen,
        synthetic_screen: args.synthetic_screen,
        start_minimized: args.start_minimized,
        start_view: args.start_view,
        scene: args.scene,
        startup_instant,
        rt_handle: rt.handle().clone(),
    };

    let shutdown_hooks = Arc::new(parking_lot::Mutex::new(Some(AppShutdownHooks {
        output_handle: Some(output_handle),
        ptt_stop,
        mark_clean_exit: !headless && !args.ephemeral_identity,
        release_process_locks: Some(Box::new(move || {
            drop(single_instance);
        })),
    })));

    launch_gpui(
        launch_cfg,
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
        os_cmd_tx,
        os_cmd_rx,
        shutdown_hooks.clone(),
    );

    if let Some(hooks) = shutdown_hooks.lock().take() {
        hooks.run();
    }
    drop(_net_guard);
    rt.shutdown_timeout(Duration::from_millis(500));
}

/// The computer is turned off or the session closed with the app open: the system asks with this signal, then kills. It is
/// a normal end, not a crash (Windows and macOS already close the app the ordinary way).
#[cfg(unix)]
async fn end_with_the_session() {
    use tokio::signal::unix::{SignalKind, signal};
    let Ok(mut asked) = signal(SignalKind::terminate()) else {
        return;
    };
    if asked.recv().await.is_some() {
        crash_guard::mark_clean_exit();
        watch::shutdown_all_cdp_browsers_sync();
        // At once: `exit` would take apart what the other threads still use, and crash.
        unsafe extern "C" {
            fn _exit(code: i32) -> !;
        }
        unsafe { _exit(0) }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_headless_bench(
    args: CliArgs,
    duration_secs: u64,
    startup_instant: Instant,
    sounds: Arc<SoundPlayer>,
    net_cmd_tx: mpsc::UnboundedSender<NetCommand>,
    mut net_evt_rx: mpsc::UnboundedReceiver<NetEvent>,
    media_cmd_tx: mpsc::UnboundedSender<MediaCommand>,
    mut media_evt_rx: mpsc::UnboundedReceiver<MediaEvent>,
    audio_shared: Arc<AudioShared>,
    video_stats: Arc<VideoStats>,
) {
    let mut sampler = MetricsSampler::new();
    let idle_rss = sampler.sample().rss_mb;
    let connect_start = Instant::now();

    if args.start_muted {
        audio_shared.muted.store(true, Ordering::Relaxed);
    }

    let name = if args.name.is_empty() {
        "Tester".to_string()
    } else {
        args.name.clone()
    };

    let _ = net_cmd_tx.send(NetCommand::Connect {
        conn_id: 1,
        server_url: args.server_url.clone(),
        name: name.clone(),
        password: None,
        invite: None,
        admin: None,
        account_pass: None,
        use_account_pass: false,
        local_cookie: None,
        rejoin: false,
    });

    let mut welcome_ms = 0.0;
    let mut livekit_ms = 0.0;
    let mut joined_channel: Option<String> = None;
    let mut livekit_ready = false;
    let mut screen_started = false;
    let mut remote_peers = 0usize;
    let mut peer_seen_at: Option<Instant> = None;
    let mut sound_cast_sent = false;
    let mut sound_ui_dc = 0u32;
    let mut sound_ui_ws = 0u32;
    let mut sound_legacy_dc = 0u32;
    let mut sound_legacy_ws = 0u32;
    let mut pre_sound_peak_pcm = 0u32;
    let mut overall_peak_pcm = 0u32;
    let mut cpu_samples: Vec<f64> = Vec::new();
    let mut peak_rss = idle_rss;

    let deadline = Instant::now() + Duration::from_secs(duration_secs);
    let mut tick = tokio::time::interval(Duration::from_millis(100));

    while Instant::now() < deadline {
        tokio::select! {
            _ = tick.tick() => {
                let m = sampler.sample();
                if m.rss_mb > peak_rss {
                    peak_rss = m.rss_mb;
                }
                if livekit_ready && m.cpu_percent > 0.0 {
                    cpu_samples.push(m.cpu_percent);
                }
                let cur_peak = audio_shared.remote_peak_pcm.swap(0, Ordering::Relaxed);
                if cur_peak > overall_peak_pcm {
                    overall_peak_pcm = cur_peak;
                }
                if sound_ui_dc == 0 && sound_ui_ws == 0 && cur_peak > pre_sound_peak_pcm {
                    pre_sound_peak_pcm = cur_peak;
                }
                if !sound_cast_sent
                    && livekit_ready
                    && audio_shared.mic_track_published.load(Ordering::Relaxed)
                    && peer_seen_at.is_some_and(|t| t.elapsed() >= Duration::from_millis(1200))
                {
                    if let (Some(box_id), Some(ch)) = (&args.cast_sound, &joined_channel) {
                        if let Some(pcm) = sounds.pcm_for_cue(&format!("box/{box_id}")) {
                            let snd = crate::protocol::PlayedSound {
                                id: Some(box_id.clone()),
                                file: None,
                                name: box_id.clone(),
                                emoji: None,
                            }
                            .canonical();
                            audio_shared.enqueue_soundbox_tx(&pcm, 0.85);
                            let _ = media_cmd_tx.send(MediaCommand::SendSound {
                                sound: snd.clone(),
                                ui_only: true,
                            });
                            let _ = net_cmd_tx.send(NetCommand::PlaySound {
                                channel: ch.clone(),
                                sound: snd,
                                streamed: true,
                            });
                            sound_cast_sent = true;
                        }
                    }
                }
            }
            Some(ev) = net_evt_rx.recv() => {
                let ev = match ev {
                    NetEvent::From { event, .. } => *event,
                    other => other,
                };
                match ev {
                    NetEvent::Welcome { channels, .. } => {
                        welcome_ms = connect_start.elapsed().as_secs_f64() * 1000.0;
                        if let Some(vc) = channels.iter().find(|c| c.kind == "voice") {
                            joined_channel = Some(vc.id.clone());
                            let _ = net_cmd_tx.send(NetCommand::Voice(Some(VoiceState {
                                channel: vc.id.clone(),
                                muted: args.start_muted,
                                deafened: false,
                                server_deafened: None,
                                listen: None,
                                cam: None,
                                screen: Some(args.share_screen),
                                layers: None,
                                reconnecting: None,
                                no_clips: None,
                                recording: None,
                            })));
                        }
                    }
                    NetEvent::MediaPass { channel, livekit_url, token, e2ee_suite } => {
                        let _ = media_cmd_tx.send(MediaCommand::Join {
                            channel,
                            is_home: false,
                            livekit_url,
                            token,
                            bitrate: None,
                            e2ee_identity: None,
                            e2ee_origin: None,
                            e2ee_suite,
                        });
                    }
                    NetEvent::SoundUi { .. } => {
                        sound_ui_ws += 1;
                    }
                    NetEvent::Sound { .. } => {
                        sound_legacy_ws += 1;
                    }
                    NetEvent::Status { state: ConnStatus::Refused, detail, .. } => {
                        eprintln!("[bench] refused: {detail}");
                        break;
                    }
                    _ => {}
                }
            }
            Some(ev) = media_evt_rx.recv() => {
                match ev {
                    MediaEvent::Connected { .. } => {
                        livekit_ms = connect_start.elapsed().as_secs_f64() * 1000.0;
                        livekit_ready = true;
                        if args.start_muted {
                            let _ = media_cmd_tx.send(MediaCommand::SetMicMuted(true));
                        }
                        if args.share_screen && !screen_started {
                            screen_started = true;
                            let _ = media_cmd_tx.send(MediaCommand::StartScreenShare {
                                target_id: None,
                                is_window: false,
                                use_portal: false,
                                // --sharp: text at 1440p30; else the default game send.
                                send: if args.sharp_screen {
                                    crate::screen_quality::ScreenSend { choice: crate::screen_quality::Choice { size: 1440, fps: 30 }, motion: false, fps_picked: false }
                                } else {
                                    crate::screen_quality::ScreenSend { choice: crate::screen_quality::default_choice(), motion: true, fps_picked: false }
                                },
                                synthetic: args.synthetic_screen,
                                audio: Some(crate::audio::ScreenAudioTarget::System),
                                portal_restore_token: None,
                            });
                        }
                    }
                    MediaEvent::PeersChanged(peers) => {
                        remote_peers = remote_peers.max(peers.len());
                        if !peers.is_empty() && peer_seen_at.is_none() {
                            peer_seen_at = Some(Instant::now());
                        }
                        let live_screens: std::collections::HashSet<String> = peers
                            .iter()
                            .filter(|p| p.sharing_screen)
                            .map(|p| p.id.clone())
                            .collect();
                        if !live_screens.is_empty() {
                            let _ = media_cmd_tx.send(MediaCommand::SetWatchedStreams(live_screens));
                        }
                    }
                    MediaEvent::SoundReceived { play_audio, .. } => {
                        if play_audio {
                            sound_legacy_dc += 1;
                        } else {
                            sound_ui_dc += 1;
                        }
                    }
                    MediaEvent::Error(err) => {
                        eprintln!("[bench] media error: {err}");
                    }
                    _ => {}
                }
            }
        }
    }

    let final_m = sampler.sample();
    let avg_cpu = if cpu_samples.is_empty() {
        final_m.cpu_percent
    } else {
        cpu_samples.iter().sum::<f64>() / cpu_samples.len() as f64
    };

    let summary = serde_json::json!({
        "name": name,
        "startup_ms": (startup_instant.elapsed().as_secs_f64() * 1000.0).min(welcome_ms),
        "ws_welcome_ms": (welcome_ms * 10.0).round() / 10.0,
        "livekit_connected_ms": (livekit_ms * 10.0).round() / 10.0,
        "livekit_ready": livekit_ready,
        "channel": joined_channel,
        "remote_peers_seen": remote_peers,
        "idle_rss_mb": (idle_rss * 10.0).round() / 10.0,
        "final_rss_mb": (final_m.rss_mb * 10.0).round() / 10.0,
        "peak_rss_mb": (peak_rss * 10.0).round() / 10.0,
        "avg_cpu_percent_1core": (avg_cpu * 10.0).round() / 10.0,
        "audio_frames_sent": audio_shared.frames_sent.load(Ordering::Relaxed),
        "audio_frames_recv": audio_shared.frames_recv.load(Ordering::Relaxed),
        "sound_cast_sent": sound_cast_sent,
        "sound_ui_dc": sound_ui_dc,
        "sound_ui_ws": sound_ui_ws,
        "sound_legacy_dc": sound_legacy_dc,
        "sound_legacy_ws": sound_legacy_ws,
        "pre_sound_peak_pcm": pre_sound_peak_pcm,
        "remote_peak_pcm": overall_peak_pcm,
        "video_outbound_frames": video_stats.outbound_frames.load(Ordering::Relaxed),
        "video_outbound_fps": video_stats.outbound_fps.load(Ordering::Relaxed),
        "video_inbound_frames": video_stats.inbound_frames.load(Ordering::Relaxed),
        "video_inbound_fps": video_stats.inbound_fps.load(Ordering::Relaxed),
        "video_width": video_stats.last_width.load(Ordering::Relaxed),
        "video_height": video_stats.last_height.load(Ordering::Relaxed),
    });

    let _ = media_cmd_tx.send(MediaCommand::Leave);
    let _ = net_cmd_tx.send(NetCommand::Disconnect);
    tokio::time::sleep(Duration::from_millis(200)).await;

    println!("BENCH_JSON:{}", summary);
}

#[cfg(test)]
mod manifest_tests {
    /// Signing out, which the tests here do, erases every key in these folders.
    #[test]
    fn only_the_app_opens_the_folders_of_the_person_at_this_computer() {
        let of_its_own = std::env::temp_dir();
        for root in [crate::store::config_root(), crate::store::data_root(), crate::store::cache_root()] {
            let root = root.expect("a folder");
            let chosen = std::env::var_os("ROOFTOP_CONFIG_DIR").filter(|d| !d.is_empty());
            assert!(chosen.is_some_and(|c| root == std::path::Path::new(&c)) || root.starts_with(&of_its_own), "{}", root.display());
        }
        let main = include_str!("main.rs").split_once("\nfn main() {\n").expect("main").1;
        assert!(main.trim_start().starts_with("rooftop_core::store::this_is_the_app();"), "the app says so before it opens anything");
    }

    #[test]
    fn windows_installer_declares_dpi_awareness() {
        let nsi = include_str!("../tools/installer.nsi");
        assert!(
            nsi.contains("ManifestDPIAware true"),
            "Windows NSIS installer must declare ManifestDPIAware true for crisp 2K/4K UI"
        );
    }

    #[test]
    fn windows_hidpi_swapchain_patch_syncs_physical_client_rect() {
        let patch = include_str!("../patches/gpui_ce_windows-0.3.0-hidpi-swapchain.patch");
        assert!(
            patch.contains("GetClientRect(handle, &mut client_rect)"),
            "WM_DPICHANGED patch must size swap chain from GetClientRect, never outer work_area"
        );
        assert!(
            patch.contains("GetClientRect(self.hwnd, &mut client_rect)"),
            "DirectXRenderer::draw patch must verify 1:1 physical client pixels before DirectComposition present"
        );
        let stager = include_str!("../tools/stage-gpui-patches.sh");
        assert!(
            stager.contains("gpui_ce_windows") && stager.contains("hidpi-swapchain"),
            "native/tools/stage-gpui-patches.sh must stage gpui_ce_windows HiDPI swapchain patch"
        );
    }

    /// Jan. 2027: minimized, Rooftop took more of the processor than in front, 6 to 8 % of a core instead of 1.
    #[test]
    fn a_minimized_window_is_not_asked_to_draw() {
        let patch = include_str!("../patches/gpui_ce_windows-0.3.0-hidpi-swapchain.patch");
        let platform = patch.split("diff -ruN ").find(|d| d.starts_with("a/src/platform.rs")).expect("platform.rs is patched");
        let added: Vec<&str> = platform.lines().filter_map(|l| l.strip_prefix('+')).map(str::trim).collect();
        let at = |line: &str| added.iter().position(|l| *l == line).unwrap_or_else(|| panic!("the patch lost `{line}`"));
        assert!(at("|| IsIconic(hwnd.as_raw()).as_bool()") < at("continue;"), "skipped before it is invalidated");
        assert!(at("continue;") < at("is_drawing |= hwnd.frame_demand.is_on();"), "and the vsync thread rests too");
    }

    /// Jan. 2027: with nothing moving, the window was redrawn at each refresh of the screen, 143 times a second on one:
    /// 5 to 7 % of a core with a chat open, instead of 2.
    #[test]
    fn a_still_window_is_not_drawn_at_each_refresh_of_the_screen() {
        let patch = include_str!("../patches/gpui_ce_windows-0.3.0-hidpi-swapchain.patch");
        let asks = |file: &str, line: &str| {
            let change = patch.split("diff -ruN ").find(|d| d.starts_with(&format!("a/src/{file} ")));
            let is_there = change.is_some_and(|c| c.lines().any(|l| l.strip_prefix('+').is_some_and(|l| l.trim() == line)));
            assert!(is_there, "the patch of {file} lost `{line}`");
        };
        asks("platform.rs", "was_asked = wait_for_demand(STILL_INTERVAL);");
        asks("window.rs", "Some(Rc::new(move || demand.want()))");
        // What moves without a change in the app: the second after an input, and a gesture on the touchpad.
        asks("events.rs", "self.state.frame_demand.keep_for(AFTER_INPUT);");
        asks("events.rs", "self.state.frame_demand.keep_for(AFTER_TOUCH);");
        asks("events.rs", "if self.state.direct_manipulation.is_moving() {");
    }
}
