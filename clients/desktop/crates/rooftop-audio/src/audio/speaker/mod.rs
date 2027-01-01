//! Plays the mixed sound on the chosen speaker, and follows it when it changes.

mod blocks;
mod fallback;
mod health;
mod silent;

use cpal::{
    BufferSize, SampleFormat, SupportedStreamConfig, SupportedStreamConfigRange,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use parking_lot::Mutex;
use std::{
    sync::{Arc, atomic::{AtomicBool, AtomicU32, Ordering}},
    time::{Duration, Instant, SystemTime},
};

use crate::audio::{
    FRAME_SAMPLES,
    device::{
        device_name, find_device, name::is_generic_output_name, resolve_default_output_device,
        saved::SavedDevice,
        stream::{self, Heartbeat, best_config, format_rank, is_rerouted, is_xrun, linux_block},
    },
    shared::AudioShared,
};
use blocks::SpeakerBlocks;
use fallback::find_working_fallback_output_device;
use health::{OutputHealthTracker, PlayoutLog};
use silent::SilentSpeaker;

/// Handle for the always-on output playback thread; guarantees clean WASAPI/CoreAudio
/// stream teardown (`IAudioClient::Stop` + drop) before process exit.
pub struct GlobalOutputHandle {
    stop: Arc<AtomicBool>,
    shared: Option<Arc<AudioShared>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl GlobalOutputHandle {
    /// Signals the speaker thread to stop and waits up to `timeout` for clean OS stream release.
    pub fn stop_and_join(&mut self, timeout: Duration) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(shared) = &self.shared {
            shared.wake_output();
        }
        let Some(handle) = self.thread.take() else {
            return;
        };
        let deadline = Instant::now() + timeout;
        while !handle.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        if handle.is_finished() {
            let _ = handle.join();
        } else {
            rooftop_core::diag::log(format!(
                "speaker thread did not finish within {}ms on shutdown; detaching",
                timeout.as_millis()
            ));
        }
    }
}

impl Drop for GlobalOutputHandle {
    fn drop(&mut self) {
        self.stop_and_join(Duration::from_millis(500));
    }
}

/// Start always-on output playback thread (for UI sound cues, Soundbox, HearSelf, and call voices).
pub fn start_global_output(shared: Arc<AudioShared>) -> GlobalOutputHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_out = stop.clone();
    let shared_out = shared.clone();
    let thread = std::thread::Builder::new()
        .name("rooftop-speaker".to_string())
        .spawn(move || {
            #[cfg(target_os = "linux")]
            if crate::pipewire_audio::run_pipewire_output_loop(shared_out.clone(), stop_out.clone()) {
                return;
            }
            Speaker::new(shared_out, stop_out).run();
        })
        .ok();
    GlobalOutputHandle { stop, shared: Some(shared), thread }
}

const SPEAKER_RETRY_MIN_MS: u64 = 250;
const SPEAKER_RETRY_MAX_MS: u64 = 4_000;
const IDLE_OUTPUT_SUSPEND: Duration = Duration::from_secs(4);
const ACTIVE_WATCH_INTERVAL: Duration = Duration::from_millis(100);
const IDLE_WAKE_PREROLL_MS: u32 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WatchExit {
    Reopen,
    Stalled,
    ParkedIdle,
}

/// Exponential retry backoff so a glitching driver or restarting Windows Audio Service
/// (`Audiosrv`) is never hammered with `IAudioClient::Initialize` loops.
fn next_speaker_retry_ms(current_ms: u64, heard_audio: bool) -> u64 {
    if heard_audio {
        SPEAKER_RETRY_MIN_MS
    } else {
        current_ms
            .max(SPEAKER_RETRY_MIN_MS)
            .saturating_mul(2)
            .min(SPEAKER_RETRY_MAX_MS)
    }
}

/// On Windows WASAPI shared mode and macOS CoreAudio AUHAL, always open the OS engine's
/// current mix format (`default_output_config`) first so Bluetooth HFP headsets (AirPods at
/// 24 kHz / 16 kHz during voice calls), virtual-surround headsets (7.1), and 44.1/96 kHz DACs
/// never hit `kAudioUnitErr_IllegalOperation` or APO/SRC driver resets.
#[inline]
const fn should_prefer_os_mix_format(is_windows_or_macos: bool) -> bool {
    is_windows_or_macos
}

/// Builds a deduplicated, ordered list of `(config, buffer_size)` open attempts for an output
/// device. Starts with `primary` (using `block`, then `BufferSize::Default`), falls back to the
/// OS `default` config, and finally includes other supported sample rates (notably 24 kHz / 16 kHz
/// Bluetooth HFP and 44.1 kHz / 48 kHz rates) so a stale CoreAudio `default_output_config` during
/// an AirPods A2DP <-> HFP profile switch recovers in the same millisecond instead of failing with
/// `Illegal operation`.
fn output_open_candidates(
    primary: &SupportedStreamConfig,
    default: &SupportedStreamConfig,
    supported: Option<impl Iterator<Item = SupportedStreamConfigRange>>,
    block: BufferSize,
) -> Vec<(SupportedStreamConfig, BufferSize)> {
    const MAX_ATTEMPTS: usize = 12;
    const FALLBACK_RATES: [u32; 6] = [48_000, 24_000, 16_000, 44_100, 32_000, 8_000];
    let mut out: Vec<(SupportedStreamConfig, BufferSize)> = Vec::new();
    let mut seen: Vec<(u32, u16, SampleFormat, BufferSize)> = Vec::new();
    let mut push = |cfg: SupportedStreamConfig, buf: BufferSize| -> bool {
        if out.len() >= MAX_ATTEMPTS {
            return true;
        }
        let key = (cfg.sample_rate(), cfg.channels(), cfg.sample_format(), buf);
        if !seen.contains(&key) {
            seen.push(key);
            out.push((cfg, buf));
        }
        out.len() >= MAX_ATTEMPTS
    };

    push(primary.clone(), block);
    if block != BufferSize::Default {
        push(primary.clone(), BufferSize::Default);
    }
    push(default.clone(), BufferSize::Default);

    let mut ranges: Vec<SupportedStreamConfigRange> = supported
        .into_iter()
        .flatten()
        .filter(|c| format_rank(c.sample_format(), default.sample_format()).is_some())
        .collect();
    ranges.sort_by_key(|c| {
        let ch_rank = match c.channels() {
            2 => 0,
            n if n == default.channels() => 1,
            1 => 2,
            _ => 3,
        };
        (ch_rank, format_rank(c.sample_format(), default.sample_format()))
    });

    'ranges: for range in ranges {
        let (min_r, max_r) = (range.min_sample_rate(), range.max_sample_rate());
        for rate in std::iter::once(default.sample_rate())
            .chain(FALLBACK_RATES)
            .chain(std::iter::once(min_r))
        {
            if (min_r..=max_r).contains(&rate)
                && push(range.with_sample_rate(rate), BufferSize::Default)
            {
                break 'ranges;
            }
        }
    }
    out
}

/// True when the OS audio engine reports an exclusive-mode lock (`AUDCLNT_E_DEVICE_IN_USE`),
/// endpoint invalidation (`AUDCLNT_E_DEVICE_INVALIDATED`), or active route change where retrying
/// the same broken endpoint will keep failing until we re-resolve or switch to a fallback output.
fn is_exclusive_or_invalidated_output_error(reason: &str) -> bool {
    let low = reason.to_ascii_lowercase();
    low.contains("-2004287478")
        || low.contains("0x8889000a")
        || low.contains("-2004287484")
        || low.contains("0x88890004")
        || low.contains("-2004287450")
        || low.contains("0x88890026")
        || low.contains("-2004287473")
        || low.contains("0x8889000f")
        || low.contains("no longer valid")
        || low.contains("not available")
        || low.contains("device changed")
        || low.contains("default output")
}

/// The speaker to play on.
struct Output {
    device: cpal::Device,
    name: String,
    default_config: SupportedStreamConfig,
    /// What the user chose in the settings, empty for the system's choice.
    wanted: String,
    /// It is the one the user chose, and not a replacement.
    is_saved: bool,
}

struct Speaker {
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
    health: Arc<Mutex<OutputHealthTracker>>,
    /// The choice being served: it changes when another speaker is chosen in the settings.
    device_gen: Option<u32>,
    saved: SavedDevice,
    force_default_buf: bool,
    config_fails: u32,
    open_fails: u32,
    last_open_err: String,
    stalls: u32,
    silent: SilentSpeaker,
    retry_ms: u64,
    woke_from_idle: bool,
}

impl Speaker {
    fn new(shared: Arc<AudioShared>, stop: Arc<AtomicBool>) -> Self {
        Self {
            shared,
            stop,
            health: Arc::new(Mutex::new(OutputHealthTracker::default())),
            device_gen: None,
            saved: SavedDevice::default(),
            force_default_buf: false,
            config_fails: 0,
            open_fails: 0,
            last_open_err: String::new(),
            stalls: 0,
            silent: SilentSpeaker::default(),
            retry_ms: SPEAKER_RETRY_MIN_MS,
            woke_from_idle: false,
        }
    }

    fn run(mut self) {
        while !self.stop.load(Ordering::Relaxed) {
            let device_gen = Some(self.shared.output_device_gen.load(Ordering::Acquire));
            if self.device_gen != device_gen {
                self = Self { device_gen, health: self.health, ..Self::new(self.shared, self.stop) };
                self.health.lock().on_healthy();
                self.shared.max_callback_frames.store(FRAME_SAMPLES, Ordering::Relaxed);
            }
            if let Some(out) = self.choose() {
                self.play(out);
            }
        }
        *self.shared.active_output_name.lock() = None;
    }

    fn is_current(&self) -> bool {
        !self.stop.load(Ordering::Relaxed)
            && Some(self.shared.output_device_gen.load(Ordering::Acquire)) == self.device_gen
    }

    /// Waits, unless another speaker is chosen in the meantime. The voices of friends that arrive are dropped.
    fn wait(&self, ms: u64) {
        let until = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < until && self.is_current() {
            self.shared.clear_playback_buffers();
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn alert(&self, alerts: impl IntoIterator<Item = (&'static str, String)>) {
        for (event, detail) in alerts {
            self.shared.report_output_health_alert(event, detail);
        }
    }

    fn cannot_play(&self, name: &str, message: String, reason: String) {
        *self.shared.active_output_name.lock() = None;
        *self.shared.output_error.lock() = Some(message);
        let mut health = self.health.lock();
        if !health.is_out() {
            rooftop_core::diag::log(format!("speaker cannot play on '{name}': {reason}"));
        }
        let alert = health.record_open_failure(Instant::now(), reason);
        drop(health);
        self.alert(alert);
    }

    // ---- which speaker ----

    /// The chosen speaker, or the system's one when there is no choice or when it does not work.
    fn choose(&mut self) -> Option<Output> {
        let host = cpal::default_host();
        let wanted = self.shared.selected_output.lock().clone();
        let mut saved = None;
        if !wanted.is_empty() && !self.saved.is_given_up() {
            saved = find_device(host.output_devices().ok(), &wanted, is_generic_output_name);
            match &saved {
                Some((device, true)) => rooftop_core::diag::log(format!(
                    "speaker rebound saved '{wanted}' -> '{}'",
                    device_name(device).unwrap_or_default()
                )),
                Some(_) => {}
                // Unplugged, or its driver is being installed again.
                None => self.saved.missing(),
            }
        }
        let is_saved = saved.is_some();
        let device = saved.map(|(d, _)| d).or_else(|| resolve_default_output_device(&host));
        let Some(device) = device else {
            *self.shared.active_output_name.lock() = None;
            *self.shared.output_error.lock() = Some("No audio output device".to_string());
            self.shared
                .output_fallback_active
                .store(!wanted.is_empty(), Ordering::Release);
            // Ask again every 500 ms, so that a Windows Audiosrv restart or the driver of a new headset
            // is enough to hear again.
            self.wait(500);
            return None;
        };

        let name = device_name(&device).unwrap_or_else(|| "default".to_string());
        if self.silent.rests(&name, Instant::now())
            && let Some((device, other, default_config)) =
                find_working_fallback_output_device(&host, &name)
        {
            rooftop_core::diag::log(format!("speaker '{name}' stays silent, playing on '{other}'"));
            return Some(Output { device, name: other, default_config, wanted, is_saved: false });
        }
        let fallback_threshold = if is_exclusive_or_invalidated_output_error(&self.last_open_err) {
            2
        } else {
            3
        };
        if self.open_fails >= fallback_threshold
            && let Some((fallback_dev, other, fallback_cfg)) =
                find_working_fallback_output_device(&host, &name)
        {
            rooftop_core::diag::log(format!(
                "speaker auto-fallback after {} open failures on '{}' ({}) -> '{other}'",
                self.open_fails, name, self.last_open_err
            ));
            if is_saved {
                self.saved.broken(Instant::now());
            }
            self.open_fails = 0;
            self.last_open_err.clear();
            return Some(Output {
                device: fallback_dev,
                name: other,
                default_config: fallback_cfg,
                wanted,
                is_saved: false,
            });
        }
        if let Ok(default_config) = device.default_output_config() {
            return Some(Output { device, name, default_config, wanted, is_saved });
        }
        self.config_fails = self.config_fails.saturating_add(1);
        if self.config_fails >= 3
            && let Some((device, other, default_config)) =
                find_working_fallback_output_device(&host, &name)
        {
            rooftop_core::diag::log(format!(
                "speaker auto-fallback from broken default '{name}' -> '{other}'"
            ));
            return Some(Output { device, name: other, default_config, wanted, is_saved: false });
        }
        self.cannot_play(&name, format!("Cannot configure '{name}'"), "default_config".to_string());
        if is_saved {
            self.saved.broken(Instant::now());
        }
        self.wait(500);
        None
    }

    // ---- playing ----

    fn play(&mut self, out: Output) {
        // On Windows WASAPI shared mode and macOS CoreAudio AUHAL, prefer the OS active mix format
        // (`default_output_config`) first so AirPods HFP (24 kHz / 16 kHz), virtual-surround
        // headsets, and non-48 kHz DACs open cleanly; SpeakerBlocks resamples any sample rate and
        // maps stereo to front-L/R. Always keep a multi-rate fallback chain from
        // `supported_output_configs()` so transient Bluetooth A2DP <-> HFP switches never get stuck
        // on `Illegal operation`.
        let default = &out.default_config;
        let primary = if should_prefer_os_mix_format(cfg!(any(
            target_os = "windows",
            target_os = "macos"
        ))) {
            default.clone()
        } else {
            best_config(out.device.supported_output_configs().ok(), default, |c| {
                let channels = match c.channels() {
                    2 => 0,
                    n if n == default.channels() => 1,
                    1 => 2,
                    _ => 3,
                };
                (channels, format_rank(c.sample_format(), default.sample_format()))
            })
        };
        let mut init_block = BufferSize::Default;
        if !self.force_default_buf {
            // 20 ms: crisp, and enough for the jitter of Linux.
            init_block = linux_block(&primary, (primary.sample_rate() / 50).clamp(256, 2048));
        }
        let candidates = output_open_candidates(
            &primary,
            default,
            out.device.supported_output_configs().ok(),
            init_block,
        );
        self.shared.max_callback_frames.store(FRAME_SAMPLES, Ordering::Relaxed);

        let mut started: Option<(cpal::Stream, Arc<Heartbeat>, SupportedStreamConfig, BufferSize)> =
            None;
        let mut last_err: Option<(String, String)> = None;
        for (cfg, block) in candidates {
            let (rate, channels, format) =
                (cfg.sample_rate(), cfg.channels(), cfg.sample_format());
            let open_res = self.open(&out.device, &cfg, block);
        self.woke_from_idle = false;
        match open_res {
                Err(err) => {
                    last_err = Some((
                        err.to_string(),
                        format!("build(rate={rate},ch={channels},fmt={format:?}): {err}"),
                    ));
                }
                Ok((stream, beat)) => match stream.play() {
                    Ok(()) => {
                        started = Some((stream, beat, cfg, block));
                        break;
                    }
                    Err(err) => {
                        if block != BufferSize::Default {
                            self.force_default_buf = true;
                        }
                        last_err = Some((
                            err.to_string(),
                            format!("play(rate={rate},ch={channels},fmt={format:?}): {err}"),
                        ));
                    }
                },
            }
        }

        let mut heard = false;
        let mut stalled = false;
        let mut lost = true;
        match started {
            None => {
                self.open_fails = self.open_fails.saturating_add(1);
                let (msg, reason) = last_err
                    .unwrap_or_else(|| ("No usable output config".into(), "no_candidates".into()));
                self.last_open_err = reason.clone();
                self.cannot_play(&out.name, msg, reason);
            }
            Some((stream, beat, cfg, block)) => {
                let (rate, channels, format) =
                    (cfg.sample_rate(), cfg.channels(), cfg.sample_format());
                self.config_fails = 0;
                self.open_fails = 0;
                self.last_open_err.clear();
                if out.is_saved {
                    self.saved = SavedDevice::default();
                }
                *self.shared.active_output_name.lock() = Some(out.name.clone());
                *self.shared.output_error.lock() = None;
                self.shared.active_output_rate_hz.store(rate, Ordering::Release);
                self.shared.active_output_channels.store(channels as u32, Ordering::Release);
                self.shared
                    .output_fallback_active
                    .store(!out.wanted.is_empty() && !out.is_saved, Ordering::Release);
                rooftop_core::diag::log(format!(
                    "speaker opened device='{}' rate={rate} ch={channels} fmt={format:?} buf={block:?}",
                    out.name
                ));
                let exit = self.watch(&out, &beat, &mut heard);
                drop(stream);
                if exit == WatchExit::ParkedIdle {
                    self.retry_ms = SPEAKER_RETRY_MIN_MS;
                    self.shared.wait_while_output_idle(
                        &self.stop,
                        self.device_gen.unwrap_or(0),
                    );
                    self.woke_from_idle = true;
                    return;
                }
                *self.shared.active_output_name.lock() = None;
                self.shared.active_output_rate_hz.store(0, Ordering::Release);
                self.shared.active_output_channels.store(0, Ordering::Release);
                stalled = exit == WatchExit::Stalled;
                lost = !heard || stalled || beat.has_failed();
            }
        }
        if !lost {
            self.retry_ms = SPEAKER_RETRY_MIN_MS;
            return;
        }
        if out.is_saved && (!heard || self.stalls >= 2) {
            rooftop_core::diag::log(format!(
                "speaker falling back from saved '{}' to system default output",
                out.wanted
            ));
            self.saved.broken(Instant::now());
            self.force_default_buf = false;
        }
        let delay = self.retry_ms;
        self.retry_ms = next_speaker_retry_ms(self.retry_ms, heard && !stalled);
        self.wait(delay);
    }

    fn open(
        &self,
        device: &cpal::Device,
        cfg: &SupportedStreamConfig,
        block: BufferSize,
    ) -> Result<(cpal::Stream, Arc<Heartbeat>), cpal::Error> {
        let beat = Heartbeat::new();
        let mut blocks = SpeakerBlocks::new(self.shared.clone(), cfg.sample_rate(), beat.clone());
        let mut preroll_left = if self.woke_from_idle && !self.shared.is_live_call_active() {
            (cfg.sample_rate() as usize * IDLE_WAKE_PREROLL_MS as usize) / 1000
        } else {
            0
        };
        let (shared, health, failed) = (self.shared.clone(), self.health.clone(), beat.clone());
        let xruns = AtomicU32::new(0);
        let on_error = move |err: cpal::Error| {
            if is_xrun(&err) {
                let n = xruns.fetch_add(1, Ordering::Relaxed) + 1;
                if n == 1 || n % 25 == 0 {
                    rooftop_core::diag::log(format!("speaker buffer xrun #{n}: {err}"));
                }
                let burst = health.lock().record_xrun(Instant::now());
                if let Some((event, detail)) = burst {
                    shared.push_telemetry(event, detail);
                }
                return;
            }
            rooftop_core::diag::log(format!("speaker stream error: {err}"));
            if is_rerouted(&err) {
                return;
            }
            if failed.fail() {
                let alerts = health
                    .lock()
                    .record_error_reopen(Instant::now(), &format!("cpal_stream: {err}"));
                for (event, detail) in alerts {
                    shared.report_output_health_alert(event, detail);
                }
            }
        };
        let beat_cb = beat.clone();
        let stream = stream::play(
            device,
            cfg,
            block,
            move |l, r| {
                let n = l.len().min(r.len());
                let silence = preroll_left.min(n);
                preroll_left -= silence;
                if silence > 0 {
                    l[..silence].fill(0.0);
                    r[..silence].fill(0.0);
                }
                if silence < n {
                    blocks.fill(&mut l[silence..n], &mut r[silence..n]);
                } else {
                    beat_cb.beat();
                }
            },
            on_error,
        )?;
        Ok((stream, beat))
    }

    /// Stays until the speaker fails, parks idle, or another one must be used.
    fn watch(&mut self, out: &Output, beat: &Heartbeat, heard: &mut bool) -> WatchExit {
        let mut last_check = Instant::now();
        let mut playout = PlayoutLog::new(&self.shared);
        let mut last_healthy_wall = SystemTime::now();
        let mut last_healthy_mono = Instant::now();
        let mut last_active_at = Instant::now();
        let mut recent_tick_jump_ms: Option<u64> = None;
        while self.is_current() && !beat.has_failed() {
            let healthy_now = beat.has_beaten() && beat.silent_ms() < 1_000;
            if !*heard && beat.has_beaten() {
                *heard = true;
                self.health.lock().on_healthy();
            } else if !*heard {
                let alert = self.health.lock().check_outage(Instant::now());
                self.alert(alert);
            }
            if healthy_now {
                // Keep wake baseline rolling while callbacks flow so an old NTP step cannot mask a later stall.
                last_healthy_wall = SystemTime::now();
                last_healthy_mono = Instant::now();
                recent_tick_jump_ms = None;
                if *heard && beat.age_ms() > 10_000 {
                    self.stalls = 0;
                    self.silent.plays(&out.name);
                    self.retry_ms = SPEAKER_RETRY_MIN_MS;
                }
            }
            if let Some(ms) = beat.stalled_ms() {
                if self.is_another_due(out) {
                    // System default output changed while callbacks stopped (e.g. macOS/Windows
                    // plugging/unplugging headphones): switch cleanly instead of logging a stall.
                    self.stalls = 0;
                    self.health.lock().on_healthy();
                    return WatchExit::Reopen;
                }
                let wake_ms = detect_wake_during_stall(
                    last_healthy_wall,
                    SystemTime::now(),
                    last_healthy_mono,
                    Instant::now(),
                    recent_tick_jump_ms,
                );
                if let Some(jump_ms) = wake_ms {
                    self.on_system_wake(jump_ms);
                } else {
                    self.on_stall(&out.name, ms);
                }
                return WatchExit::Stalled;
            }
            if self.shared.wants_output_active() {
                last_active_at = Instant::now();
            } else if *heard && last_active_at.elapsed() >= IDLE_OUTPUT_SUSPEND {
                rooftop_core::diag::log("speaker paused while idle");
                return WatchExit::ParkedIdle;
            }
            if last_check.elapsed() >= Duration::from_secs(1) {
                last_check = Instant::now();
                if self.is_another_due(out) {
                    break;
                }
            }
            playout.write_every_30s(&self.shared);
            let before_sleep = SystemTime::now();
            std::thread::sleep(ACTIVE_WATCH_INTERVAL);
            if let Some(jump_ms) = detect_sleep_tick_jump(before_sleep, SystemTime::now()) {
                // Record the suspend jump without cutting a healthy stream; only consumed if callbacks actually stalled.
                recent_tick_jump_ms = Some(recent_tick_jump_ms.map_or(jump_ms, |prev| prev.max(jump_ms)));
            }
        }
        WatchExit::Reopen
    }

    /// Reopen the CoreAudio/WASAPI stream cleanly after OS sleep/wake without escalating
    /// stall streaks or reporting a false output outage.
    fn on_system_wake(&mut self, jump_ms: u64) {
        self.stalls = 0;
        self.health.lock().on_healthy();
        rooftop_core::diag::log(format!(
            "speaker reopening after system wake ({jump_ms}ms), resetting stall streak"
        ));
    }

    /// Attempt one clean silent reopen on a single transient stall (sleep/wake, HDMI/USB
    /// renegotiation) before escalating telemetry/incidents.
    fn on_stall(&mut self, name: &str, ms: u64) {
        self.stalls = self.stalls.saturating_add(1);
        rooftop_core::diag::log(format!(
            "speaker stream stalled ({ms}ms, streak={}), reopening",
            self.stalls
        ));
        if self.stalls >= 2 {
            let reason = format!("stalled: {ms}ms");
            let reopened = self.health.lock().record_error_reopen(Instant::now(), &reason);
            self.alert([("output_stream_error", reason)].into_iter().chain(reopened));
        }
        if self.silent.stalled(name, self.stalls, Instant::now()) {
            self.stalls = 0;
        }
    }

    /// The chosen speaker is back, or the system now plays on another one.
    fn is_another_due(&mut self, out: &Output) -> bool {
        let host = cpal::default_host();
        self.silent.forget_unplugged(Instant::now(), |name| {
            host.output_devices().is_ok_and(|mut all| all.any(|device| device_name(&device).as_deref() == Some(name)))
        });
        if !out.wanted.is_empty() && self.saved.is_given_up() {
            let found = find_device(host.output_devices().ok(), &out.wanted, is_generic_output_name);
            let rests = found.as_ref().and_then(|(device, _)| device_name(device));
            let rests = rests.is_some_and(|name| self.silent.rests(&name, Instant::now()));
            if !rests && self.saved.should_return(Instant::now(), found.is_some()) {
                rooftop_core::diag::log(format!("saved speaker '{}' available again, switching back", out.wanted));
                self.force_default_buf = false;
                return true;
            }
        }
        let follows_system = out.wanted.is_empty() || self.saved.is_given_up();
        if cfg!(any(target_os = "windows", target_os = "macos"))
            && follows_system
            && let Some(default) = resolve_default_output_device(&host)
            && let Some(name) = device_name(&default).filter(|n| !n.is_empty() && *n != out.name)
            && !self.silent.rests(&name, Instant::now())
            && default.default_output_config().is_ok()
        {
            rooftop_core::diag::log(format!(
                "system default speaker changed '{}' -> '{name}', switching",
                out.name
            ));
            return true;
        }
        false
    }
}

const SYSTEM_WAKE_MIN_JUMP_MS: u64 = 5_000;

/// Detects OS sleep/wake when an audio callback stall coincides with either:
/// - wall clock advancing >= 5 s ahead of monotonic time since the last healthy callback (macOS
///   `mach_absolute_time` pauses during sleep while `SystemTime` continues), or
/// - a 25 ms watch-loop sleep tick spanning >= 5 s of wall time (Windows/Linux suspend).
/// Only consulted after `beat.stalled_ms()` triggers so a wall-clock step never cuts live audio.
fn detect_wake_during_stall(
    last_healthy_wall: SystemTime,
    now_wall: SystemTime,
    last_healthy_mono: Instant,
    now_mono: Instant,
    recent_tick_jump_ms: Option<u64>,
) -> Option<u64> {
    if let Some(wall_ms) = now_wall
        .duration_since(last_healthy_wall)
        .ok()
        .map(|d| d.as_millis() as u64)
    {
        let mono_ms = now_mono.saturating_duration_since(last_healthy_mono).as_millis() as u64;
        let drift_ms = wall_ms.saturating_sub(mono_ms);
        if drift_ms >= SYSTEM_WAKE_MIN_JUMP_MS {
            return Some(drift_ms);
        }
    }
    recent_tick_jump_ms.filter(|&ms| ms >= SYSTEM_WAKE_MIN_JUMP_MS)
}

/// Detects OS suspend/resume when a 25 ms sleep tick itself spans >= 5 s of wall-clock time.
fn detect_sleep_tick_jump(before_sleep: SystemTime, after_sleep: SystemTime) -> Option<u64> {
    let elapsed_ms = after_sleep.duration_since(before_sleep).ok()?.as_millis() as u64;
    (elapsed_ms >= SYSTEM_WAKE_MIN_JUMP_MS).then_some(elapsed_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_macos_sleep_wake_during_stall_without_masking_real_stalls_or_minor_ntp_steps() {
        let base_wall = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let base_mono = Instant::now();

        // Exact macOS sleep signature: 136 s wall time elapsed while monotonic time ticked only 4.9 s.
        let wake_wall = base_wall + Duration::from_secs(136);
        let wake_mono = base_mono + Duration::from_millis(4_900);
        let drift = detect_wake_during_stall(base_wall, wake_wall, base_mono, wake_mono, None);
        assert!(drift.is_some_and(|ms| ms >= 130_000));

        // Genuine real stall (no sleep): wall and monotonic both advanced 4.9 s -> must NOT be masked as wake.
        assert_eq!(
            detect_wake_during_stall(
                base_wall,
                base_wall + Duration::from_millis(4_903),
                base_mono,
                base_mono + Duration::from_millis(4_903),
                None,
            ),
            None
        );

        // Minor 2 s NTP step during a 5 s stall -> below 5 s wake threshold, still treated as real stall.
        assert_eq!(
            detect_wake_during_stall(
                base_wall,
                base_wall + Duration::from_secs(7),
                base_mono,
                base_mono + Duration::from_secs(5),
                None,
            ),
            None
        );

        // Backward NTP adjustment -> never panics and never false-triggers.
        assert_eq!(
            detect_wake_during_stall(
                base_wall,
                base_wall - Duration::from_secs(10),
                base_mono,
                base_mono + Duration::from_secs(5),
                None,
            ),
            None
        );

        // Windows/Linux suspend where monotonic advances with wall time, captured by a >= 5 s sleep tick jump.
        let tick_jump = detect_sleep_tick_jump(base_wall, base_wall + Duration::from_secs(15));
        assert_eq!(tick_jump, Some(15_000));
        assert_eq!(
            detect_wake_during_stall(
                base_wall,
                base_wall + Duration::from_secs(15),
                base_mono,
                base_mono + Duration::from_secs(15),
                tick_jump,
            ),
            Some(15_000)
        );
        // Normal 25 ms tick or 2 s scheduling pause -> None.
        assert_eq!(detect_sleep_tick_jump(base_wall, base_wall + Duration::from_millis(25)), None);
        assert_eq!(detect_sleep_tick_jump(base_wall, base_wall + Duration::from_secs(2)), None);
        assert_eq!(detect_sleep_tick_jump(base_wall, base_wall - Duration::from_secs(5)), None);
    }

    #[test]
    fn speaker_retry_backoff_caps_and_prefers_os_mix_format_on_windows_and_macos() {
        let mut ms = SPEAKER_RETRY_MIN_MS;
        let mut seq = Vec::new();
        for _ in 0..6 {
            seq.push(ms);
            ms = next_speaker_retry_ms(ms, false);
        }
        assert_eq!(seq, vec![250, 500, 1000, 2000, 4000, 4000]);
        assert_eq!(next_speaker_retry_ms(4000, true), SPEAKER_RETRY_MIN_MS);
        assert!(should_prefer_os_mix_format(true));
        assert!(!should_prefer_os_mix_format(false));
    }

    #[test]
    fn output_open_candidates_covers_airpods_hfp_24khz_and_stale_48khz_handoff() {
        let range = |rate: u32, ch: u16| {
            SupportedStreamConfigRange::new(
                ch,
                rate,
                rate,
                cpal::SupportedBufferSize::Unknown,
                SampleFormat::F32,
            )
        };
        // Case 1: macOS AirPods already in HFP (default = 24 kHz) while supported list still includes 48 kHz.
        let default_24k = range(24_000, 2).with_sample_rate(24_000);
        let supported = vec![range(48_000, 2), range(24_000, 2), range(16_000, 2)];
        let cands = output_open_candidates(
            &default_24k,
            &default_24k,
            Some(supported.clone().into_iter()),
            BufferSize::Default,
        );
        let rates: Vec<u32> = cands.iter().map(|(c, _)| c.sample_rate()).collect();
        assert_eq!(rates[0], 24_000, "macOS AirPods HFP must try active 24 kHz mix rate first");
        assert!(rates.contains(&48_000));
        assert!(rates.contains(&16_000));

        // Case 2: macOS AirPods mid-A2DP->HFP handoff where stale default reports 48 kHz and AUHAL rejects it.
        let stale_48k = range(48_000, 2).with_sample_rate(48_000);
        let cands_handoff = output_open_candidates(
            &stale_48k,
            &stale_48k,
            Some(supported.into_iter()),
            BufferSize::Default,
        );
        let handoff_rates: Vec<u32> = cands_handoff.iter().map(|(c, _)| c.sample_rate()).collect();
        assert_eq!(handoff_rates[0], 48_000);
        assert!(
            handoff_rates.contains(&24_000) && handoff_rates.contains(&16_000),
            "if stale 48 kHz fails with Illegal operation, 24 kHz / 16 kHz HFP fallback must run immediately"
        );
    }

    #[test]
    fn exclusive_and_invalidated_output_errors_are_detected() {
        assert!(is_exclusive_or_invalidated_output_error(
            "build(rate=48000,ch=2,fmt=F32): OS Error -2004287478"
        ));
        assert!(is_exclusive_or_invalidated_output_error(
            "build: AUDCLNT_E_DEVICE_INVALIDATED (0x88890004)"
        ));
        assert!(is_exclusive_or_invalidated_output_error(
            "default output device changed"
        ));
        assert!(!is_exclusive_or_invalidated_output_error(
            "build: unknown transient format error"
        ));
    }

    #[test]
    fn global_output_handle_stop_and_join_exits_promptly() {
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = stop.clone();
        let exited = Arc::new(AtomicBool::new(false));
        let exited_bg = exited.clone();
        let thread = std::thread::spawn(move || {
            while !stop_bg.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(5));
            }
            exited_bg.store(true, Ordering::Release);
        });
        let mut handle = GlobalOutputHandle { stop, shared: None, thread: Some(thread) };
        handle.stop_and_join(Duration::from_millis(300));
        assert!(exited.load(Ordering::Acquire));
        assert!(handle.thread.is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn idle_wake_preroll_drains_silence_before_pulling_short_cue() {
        let mut left = 2_880usize;
        assert_eq!(crate::pipewire_audio::consume_preroll(&mut left, 480), (480, 0));
        assert_eq!(left, 2_400);
        assert_eq!(crate::pipewire_audio::consume_preroll(&mut left, 2_560), (2_400, 160));
        assert_eq!(left, 0);
        assert_eq!(crate::pipewire_audio::consume_preroll(&mut left, 480), (0, 480));
    }
}
