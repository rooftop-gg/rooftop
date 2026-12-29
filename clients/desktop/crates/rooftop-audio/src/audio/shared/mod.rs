//! What the microphone, the speaker and the interface share during a call.

mod incoming;
pub(super) mod mix;
mod mic_status;
mod own_voice;
mod soundbox;
mod suggestion;

use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, AtomicUsize, Ordering}},
    time::Instant,
};
use tokio::sync::mpsc;

use crate::{
    audio::{
        FRAME_SAMPLES, SAMPLE_RATE, mic::fallback::MicFlapTracker, peer::{PeerVoice, buffer::PeerAudioBuf},
        voice::denoiser::DFN3_ATTENUATION_LIM_DB,
    },
    recorder::CallRecorder, sounds::SoundPlayer,
};
use rooftop_core::store::ListenPrefs;
pub use mic_status::MicNotice;
use mic_status::MicStatus;
use own_voice::HEAR_SELF_DELAY_SAMPLES;

pub struct AudioShared {
    pub muted: AtomicBool,
    pub deafened: AtomicBool,
    pub server_deafened: AtomicBool,
    pub ai_noise_suppression: AtomicBool,
    pub std_noise_suppression: AtomicBool,
    pub ai_suppression_db_x10: AtomicU32,
    pub keyboard_filter: AtomicBool,
    pub gate_hold_ms: AtomicU32,
    pub mic_gain_pct: AtomicU32,
    pub echo_cancel: AtomicBool,
    pub auto_gain: AtomicBool,
    pub ptt_mode: AtomicBool,
    pub ptt_held: AtomicBool,
    pub ptt_release_ms: AtomicU32,
    pub ptm_held: AtomicBool,
    pub global_ptt_available: AtomicBool,
    pub ptt_cue_enabled: AtomicBool,
    pub ptt_cue_volume_pct: AtomicU32,
    pub hear_self: AtomicBool,
    pub test_tone: AtomicBool,
    pub transmitting: AtomicBool,
    pub noise_blocked: AtomicBool,
    pub mic_db_x10: AtomicI32,
    pub raw_mic_db_x10: AtomicI32,
    pub auto_sensitivity: AtomicBool,
    pub gate_db_x10: AtomicI32,
    pub vad_pct: AtomicU32,
    pub master_volume_pct: AtomicU32,
    pub speaker_rms_x1000: AtomicU32,
    pub frames_sent: AtomicU64,
    pub frames_recv: AtomicU64,
    pub remote_peak_pcm: AtomicU32,
    pub ptt_key: Mutex<String>,
    pub ptm_key: Mutex<String>,
    pub mute_hotkey: Mutex<String>,
    pub deafen_hotkey: Mutex<String>,
    pub overlay_hotkey: Mutex<String>,
    pub clip_hotkey: Mutex<String>,
    /// Pending rising-edge taps detected by the global OS watcher while unfocused.
    pub pending_hotkey_mute: AtomicU32,
    pub pending_hotkey_deafen: AtomicU32,
    pub pending_hotkey_overlay: AtomicU32,
    pub pending_hotkey_clip: AtomicU32,
    /// True while Rooftop's main window has focus so GPUI handles shortcuts without double-toggle.
    pub hotkey_window_focused: AtomicBool,
    /// True while Settings is recording a new key binding so the pressed key doesn't also fire.
    pub hotkey_capturing: AtomicBool,
    pub mic_label: Mutex<String>,
    /// Actual OS capture device name only while `stream.play()` is actively running (never UI status/error strings).
    pub active_mic_name: Mutex<Option<String>>,
    /// Actual OS output device name only while speaker playback is actively running.
    pub active_output_name: Mutex<Option<String>>,
    /// Actual OS output sample rate (Hz) and channel count while speaker playback is actively running.
    pub active_output_rate_hz: AtomicU32,
    pub active_output_channels: AtomicU32,
    /// True while a saved output device is unavailable and speaker output fell back to OS default.
    pub output_fallback_active: AtomicBool,
    /// Last fatal speaker open error while no speaker stream is active (cleared on successful play).
    pub output_error: Mutex<Option<String>>,
    pub selected_input: Mutex<String>,
    pub selected_output: Mutex<String>,
    /// `(input_device_gen, suggested_device_name)` — gen-tagged so stale probe writes can never survive a device switch.
    pub suggested_input: Mutex<Option<(u32, String)>>,
    /// Pending user-accepted suggestion switch validated asynchronously by the mic worker thread:
    /// `(expected_gen, candidate_name, prev_input, from_category)`.
    pub pending_suggestion_switch: Mutex<Option<(u32, String, String, &'static str)>>,
    /// Verified outcome of a pending suggestion switch (`(gen, Ok((name, prev_input)))` once
    /// `stream.play()` succeeded, `(gen, Err(name))` after rolling back to `prev_input`), drained on
    /// the UI thread.
    pub mic_switch_result: Mutex<Option<(u32, Result<(String, String), String>)>>,
    pub dismissed_inputs: Mutex<Vec<String>>,
    mic_status: Mutex<MicStatus>,
    /// How many times the app went from a microphone to another by itself.
    pub(super) mic_switches: AtomicU32,
    pub probe_cooldown_bump: AtomicBool,
    pub telemetry_queue: Mutex<VecDeque<(&'static str, String)>>,
    pub input_device_gen: AtomicU32,
    pub output_device_gen: AtomicU32,
    /// Monotonic generation bumped on every `start_mic_pipeline` and `AudioEngineHandle` teardown
    /// so a stopping DSP thread can never overwrite `AudioShared` state of a newer call or stopped state.
    pub mic_pipeline_gen: AtomicU64,
    /// Number of active live-call mic pipelines (`in_call=true` when > 0), used to suppress
    /// noisy HDMI monitor sleep / idle output disconnect alerts while keeping call alerts active.
    pub live_call_count: AtomicU32,
    /// Largest speaker output callback size observed (in 48 kHz frames) so large Linux ALSA periods
    /// never trigger `MAX_PEER_BUFFER_SAMPLES` trim starvation or premature re-priming.
    pub max_callback_frames: AtomicUsize,
    /// Diagnostic playout health telemetry (underrun transitions/samples, overflow trims, queue depth).
    pub peer_underrun_events: AtomicU64,
    pub peer_underrun_samples: AtomicU64,
    pub peer_trim_events: AtomicU64,
    pub peer_trim_samples: AtomicU64,
    pub peer_min_buf_frames: AtomicUsize,
    pub peer_max_buf_frames: AtomicUsize,
    pub mic_limiter_hits: AtomicU64,
    pub peer_listen: Mutex<HashMap<String, ListenPrefs>>,
    /// Voices of the people one blocked, in our call: silent whatever volume was chosen for them, which stays as it was.
    pub silenced_peers: Mutex<HashSet<String>>,
    /// Peer IDs whose screen share is currently being watched locally (defense-in-depth gate for screen audio).
    pub watched_streams: Mutex<HashSet<String>>,
    /// Publisher-side mute for our own outbound screen-share audio track.
    pub share_audio_muted: AtomicBool,
    /// User preference: use GPU hardware video encoders when available (default true).
    pub hw_video_encode: AtomicBool,
    /// User preference: opt-in experimental hardware AV1 encoding (default false).
    pub av1_encode: AtomicBool,
    pub sounds: Arc<SoundPlayer>,
    pub recorder: Arc<CallRecorder>,
    /// True while LiveKit holds a published local microphone audio track ready for voice & soundboard casting.
    pub mic_track_published: AtomicBool,
    /// Post-DSP Soundbox PCM broadcast queue (48 kHz mono) mixed directly into outgoing LiveKit frames.
    soundbox_tx_queue: Mutex<VecDeque<i16>>,
    soundbox_tx_tail_frames: AtomicU32,
    pub soundbox_tx_active: AtomicBool,
    soundbox_tx_wake_tx: Mutex<Option<mpsc::UnboundedSender<bool>>>,
    /// Optional raw 48 kHz mono mic tap for the in-app feedback modal (delivers samples even while muted/deafened in a call).
    pub feedback_mic_tx: Mutex<Option<mpsc::UnboundedSender<Vec<f32>>>>,
    /// Bounded non-blocking channel carrying exact 10 ms 48 kHz mono far-end playback frames
    /// from the speaker output thread to the mic DSP thread's WebRTC AEC3 reverse stream.
    pub(super) far_end_tx: Mutex<Option<(u64, std::sync::mpsc::SyncSender<[i16; FRAME_SAMPLES]>)>>,
    hear_self_buf: Mutex<VecDeque<f32>>,
    pub(super) mic_rec_buf: Mutex<VecDeque<f32>>,
    /// Sound of our own screen share, kept for local clips alone.
    share_clip_buf: Mutex<VecDeque<f32>>,
    mixer: Mutex<HashMap<String, PeerVoice>>,
    screen_mixer: Mutex<HashMap<String, PeerAudioBuf<2>>>,
    mic_flap_tracker: Mutex<MicFlapTracker>,
}

impl AudioShared {
    pub fn new(test_tone: bool, sounds: Arc<SoundPlayer>, recorder: Arc<CallRecorder>) -> Arc<Self> {
        Arc::new(Self {
            muted: AtomicBool::new(false),
            deafened: AtomicBool::new(false),
            server_deafened: AtomicBool::new(false),
            ai_noise_suppression: AtomicBool::new(true),
            std_noise_suppression: AtomicBool::new(false),
            ai_suppression_db_x10: AtomicU32::new((DFN3_ATTENUATION_LIM_DB * 10.0) as u32),
            keyboard_filter: AtomicBool::new(true),
            gate_hold_ms: AtomicU32::new(400),
            mic_gain_pct: AtomicU32::new(100),
            echo_cancel: AtomicBool::new(true),
            auto_gain: AtomicBool::new(true),
            ptt_mode: AtomicBool::new(false),
            ptt_held: AtomicBool::new(false),
            ptt_release_ms: AtomicU32::new(rooftop_core::store::PTT_RELEASE_MS_DEFAULT),
            ptm_held: AtomicBool::new(false),
            global_ptt_available: AtomicBool::new(false),
            ptt_cue_enabled: AtomicBool::new(true),
            ptt_cue_volume_pct: AtomicU32::new(75),
            hear_self: AtomicBool::new(false),
            test_tone: AtomicBool::new(test_tone),
            transmitting: AtomicBool::new(false),
            noise_blocked: AtomicBool::new(false),
            mic_db_x10: AtomicI32::new(-1000),
            raw_mic_db_x10: AtomicI32::new(-1000),
            auto_sensitivity: AtomicBool::new(true),
            gate_db_x10: AtomicI32::new(-500),
            vad_pct: AtomicU32::new(0),
            master_volume_pct: AtomicU32::new(100),
            speaker_rms_x1000: AtomicU32::new(0),
            frames_sent: AtomicU64::new(0),
            frames_recv: AtomicU64::new(0),
            remote_peak_pcm: AtomicU32::new(0),
            ptt_key: Mutex::new(String::new()),
            ptm_key: Mutex::new(String::new()),
            mute_hotkey: Mutex::new(String::new()),
            deafen_hotkey: Mutex::new(String::new()),
            overlay_hotkey: Mutex::new(String::new()),
            clip_hotkey: Mutex::new(String::new()),
            pending_hotkey_mute: AtomicU32::new(0),
            pending_hotkey_deafen: AtomicU32::new(0),
            pending_hotkey_overlay: AtomicU32::new(0),
            pending_hotkey_clip: AtomicU32::new(0),
            hotkey_window_focused: AtomicBool::new(true),
            hotkey_capturing: AtomicBool::new(false),
            mic_label: Mutex::new("Micro système".to_string()),
            active_mic_name: Mutex::new(None),
            active_output_name: Mutex::new(None),
            active_output_rate_hz: AtomicU32::new(0),
            active_output_channels: AtomicU32::new(0),
            output_fallback_active: AtomicBool::new(false),
            output_error: Mutex::new(None),
            selected_input: Mutex::new(String::new()),
            selected_output: Mutex::new(String::new()),
            suggested_input: Mutex::new(None),
            pending_suggestion_switch: Mutex::new(None),
            mic_switch_result: Mutex::new(None),
            dismissed_inputs: Mutex::new(Vec::new()),
            mic_status: Mutex::default(),
            mic_switches: AtomicU32::new(0),
            probe_cooldown_bump: AtomicBool::new(false),
            telemetry_queue: Mutex::new(VecDeque::with_capacity(16)),
            input_device_gen: AtomicU32::new(0),
            output_device_gen: AtomicU32::new(0),
            mic_pipeline_gen: AtomicU64::new(0),
            live_call_count: AtomicU32::new(0),
            max_callback_frames: AtomicUsize::new(FRAME_SAMPLES),
            peer_underrun_events: AtomicU64::new(0),
            peer_underrun_samples: AtomicU64::new(0),
            peer_trim_events: AtomicU64::new(0),
            peer_trim_samples: AtomicU64::new(0),
            peer_min_buf_frames: AtomicUsize::new(usize::MAX),
            peer_max_buf_frames: AtomicUsize::new(0),
            mic_limiter_hits: AtomicU64::new(0),
            peer_listen: Mutex::new(HashMap::new()),
            silenced_peers: Mutex::new(HashSet::new()),
            watched_streams: Mutex::new(HashSet::new()),
            share_audio_muted: AtomicBool::new(false),
            hw_video_encode: AtomicBool::new(true),
            av1_encode: AtomicBool::new(false),
            sounds,
            recorder,
            mic_track_published: AtomicBool::new(false),
            soundbox_tx_queue: Mutex::new(VecDeque::with_capacity(SAMPLE_RATE as usize * 5)),
            soundbox_tx_tail_frames: AtomicU32::new(0),
            soundbox_tx_active: AtomicBool::new(false),
            soundbox_tx_wake_tx: Mutex::new(None),
            feedback_mic_tx: Mutex::new(None),
            far_end_tx: Mutex::new(None),
            hear_self_buf: Mutex::new(VecDeque::with_capacity(HEAR_SELF_DELAY_SAMPLES + 1024)),
            mic_rec_buf: Mutex::new(VecDeque::with_capacity(SAMPLE_RATE as usize / 4)),
            share_clip_buf: Mutex::default(),
            mixer: Mutex::new(HashMap::new()),
            screen_mixer: Mutex::new(HashMap::new()),
            mic_flap_tracker: Mutex::new(MicFlapTracker::default()),
        })
    }

    pub fn set_feedback_mic_tap(&self, tx: Option<mpsc::UnboundedSender<Vec<f32>>>) {
        *self.feedback_mic_tx.lock() = tx;
    }

    pub fn has_active_mic_capture(&self) -> bool {
        self.active_mic_name.lock().is_some()
    }

    pub fn is_deafened(&self) -> bool {
        self.deafened.load(Ordering::Relaxed) || self.server_deafened.load(Ordering::Relaxed)
    }

    pub fn mic_blocked(&self) -> bool {
        self.muted.load(Ordering::Relaxed)
    }

    /// Should the microphone be heard right now: not muted, and the key held with push to talk?
    pub(super) fn is_voice_expected(&self) -> bool {
        !self.mic_blocked()
            && !self.is_deafened()
            && if self.ptt_mode.load(Ordering::Relaxed) {
                self.ptt_held.load(Ordering::Relaxed)
            } else {
                !self.ptm_held.load(Ordering::Relaxed)
            }
    }

    pub fn mic_db(&self) -> f32 {
        self.mic_db_x10.load(Ordering::Relaxed) as f32 / 10.0
    }

    pub fn raw_mic_db(&self) -> f32 {
        self.raw_mic_db_x10.load(Ordering::Relaxed) as f32 / 10.0
    }

    pub fn gate_db(&self) -> f32 {
        self.gate_db_x10.load(Ordering::Relaxed) as f32 / 10.0
    }

    pub fn ai_suppression_db(&self) -> f32 {
        (self.ai_suppression_db_x10.load(Ordering::Relaxed) as f32 / 10.0).clamp(15.0, 100.0)
    }

    pub fn gate_hold_frames(&self) -> u32 {
        (self.gate_hold_ms.load(Ordering::Relaxed) / 10).clamp(15, 80)
    }

    pub fn ptt_release_frames(&self) -> u32 {
        self.ptt_release_ms
            .load(Ordering::Relaxed)
            .min(rooftop_core::store::PTT_RELEASE_MS_MAX)
            / 10
    }

    pub fn mic_gain(&self) -> f32 {
        (self.mic_gain_pct.load(Ordering::Relaxed) as f32 / 100.0).clamp(0.5, 2.0)
    }

    pub fn push_telemetry(&self, event: &'static str, detail: String) {
        let mut q = self.telemetry_queue.lock();
        if q.len() >= 32 {
            q.pop_front();
        }
        q.push_back((event, detail));
    }

    pub fn drain_telemetry(&self) -> Vec<(&'static str, String)> {
        self.telemetry_queue.lock().drain(..).collect()
    }

    pub fn is_live_call_active(&self) -> bool {
        self.live_call_count.load(Ordering::Acquire) > 0
    }

    /// Emit an output health alert, suppressing transient device-disconnect / HDMI monitor sleep
    /// errors while idle (`in_call=false`) by logging locally to `diag::log` instead of firing
    /// noisy `report_error` / `audio_incident` reports. Always reports when `in_call=true`.
    pub fn report_output_health_alert(&self, event: &'static str, detail: String) {
        if !self.is_live_call_active()
            && matches!(
                event,
                "output_open_failed" | "output_stream_error" | "output_flapping"
            )
            && is_benign_idle_output_error(&detail)
        {
            rooftop_core::diag::log(format!(
                "speaker idle transient suppressed ({event}): {detail}"
            ));
            return;
        }
        self.push_telemetry(event, detail);
    }

    pub fn record_mic_flap_reopen(&self, now: Instant) {
        let alert = self.mic_flap_tracker.lock().record(now);
        if let Some((ev, detail)) = alert {
            if !self.is_live_call_active() {
                rooftop_core::diag::log(format!("mic flapping suppressed while idle: {detail}"));
                return;
            }
            rooftop_core::diag::log(format!("mic flapping detected: {detail}"));
            self.push_telemetry(ev, detail);
        }
    }
}

pub(super) struct LiveCallGuard(pub(super) Arc<AudioShared>);

impl Drop for LiveCallGuard {
    fn drop(&mut self) {
        self.0.live_call_count.fetch_sub(1, Ordering::AcqRel);
    }
}

fn is_benign_idle_output_error(detail: &str) -> bool {
    let low = detail.to_ascii_lowercase();
    low.contains("not available")
        || low.contains("disconnected")
        || low.contains("default_config")
        || low.contains("no longer valid")
        // AUDCLNT_E_DEVICE_INVALIDATED (0x88890004 / -2004287484): HDMI/DP monitor sleep or endpoint change
        || low.contains("0x88890004")
        || low.contains("-2004287484")
        // AUDCLNT_E_DEVICE_IN_USE (0x8889000A / -2004287478): exclusive-mode app/game holding audio endpoint
        || low.contains("0x8889000a")
        || low.contains("-2004287478")
        // AUDCLNT_E_ENDPOINT_CREATE_FAILED (0x8889000F / -2004287473)
        || low.contains("0x8889000f")
        || low.contains("-2004287473")
        // AUDCLNT_E_SERVICE_NOT_RUNNING (0x88890010 / -2004287472)
        || low.contains("0x88890010")
        || low.contains("-2004287472")
        // AUDCLNT_E_RESOURCES_INVALIDATED (0x88890026 / -2004287450)
        || low.contains("0x88890026")
        || low.contains("-2004287450")
        // ERROR_NOT_FOUND (0x80070490 / -2147023728)
        || low.contains("-2147023728")
        || low.contains("0x80070490")
        // CoreAudio/WASAPI idle display-sleep / Bluetooth standby / default-device change
        || low.contains("stalled:")
        || low.contains("device changed")
        || low.contains("default output")
        // PipeWire idle sink disappearance (HDMI monitor sleep / Bluetooth disconnect)
        || low.contains("no target node available")
        || low.contains("pipewire output stream errored")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_monitor_sleep_output_errors_suppressed_only_when_not_in_call() {
        let sounds = SoundPlayer::new();
        let recorder = CallRecorder::new(false, 0);
        let shared = AudioShared::new(true, sounds, recorder);
        assert!(!shared.is_live_call_active());

        // Idle (in_call=false): transient HDMI monitor sleep / device disconnect errors are suppressed
        shared.report_output_health_alert(
            "output_open_failed",
            "outage 3200ms: default_config".to_string(),
        );
        shared.report_output_health_alert(
            "output_stream_error",
            "The requested audio device is not available. It may have been disconnected."
                .to_string(),
        );
        shared.report_output_health_alert(
            "output_flapping",
            "flapping: 3/60s (last=cpal_stream: The stream configuration is no longer valid)"
                .to_string(),
        );
        shared.report_output_health_alert(
            "output_open_failed",
            "outage 3500ms: Failed to get current padding (os error -2147023728)".to_string(),
        );
        shared.report_output_health_alert(
            "output_open_failed",
            "outage 75210ms: cpal_stream: Failed to get current padding: OS Error -2004287484 (FormatMessageW() returned error 317) (os error -2004287484)".to_string(),
        );
        shared.report_output_health_alert(
            "output_stream_error",
            "pipewire_stream: no target node available".to_string(),
        );
        shared.report_output_health_alert(
            "output_open_failed",
            "pipewire_open: PipeWire output stream errored".to_string(),
        );
        shared.report_output_health_alert(
            "output_open_failed",
            "outage 3150ms: build(rate=48000,ch=2,fmt=F32): OS Error -2004287478".to_string(),
        );
        shared.report_output_health_alert(
            "output_flapping",
            "flapping: 3/60s (last=stalled: 3546ms)".to_string(),
        );
        // Idle mic flapping (Settings mic test) must stay suppressed until a live call starts.
        let t0 = Instant::now();
        shared.record_mic_flap_reopen(t0);
        shared.record_mic_flap_reopen(t0 + std::time::Duration::from_secs(1));
        shared.record_mic_flap_reopen(t0 + std::time::Duration::from_secs(2));
        assert!(
            shared.drain_telemetry().is_empty(),
            "idle transient output/mic errors must not fire telemetry/incidents"
        );

        // Idle (in_call=false): non-benign errors still report
        shared.report_output_health_alert(
            "output_open_failed",
            "outage 3200ms: play: unsupported format".to_string(),
        );
        let evs = shared.drain_telemetry();
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0].0, "output_open_failed");

        // Active call (in_call=true): ALWAYS report even transient disconnect / default_config errors
        shared.live_call_count.fetch_add(1, Ordering::AcqRel);
        let guard = LiveCallGuard(shared.clone());
        assert!(shared.is_live_call_active());

        shared.report_output_health_alert(
            "output_open_failed",
            "outage 3200ms: default_config".to_string(),
        );
        shared.report_output_health_alert(
            "output_flapping",
            "flapping: 3/60s (last=cpal_stream: disconnected)".to_string(),
        );
        let call_evs = shared.drain_telemetry();
        assert_eq!(call_evs.len(), 2);
        assert_eq!(call_evs[0].0, "output_open_failed");
        assert_eq!(call_evs[1].0, "output_flapping");

        // Dropping LiveCallGuard returns to idle cleanly
        drop(guard);
        assert!(!shared.is_live_call_active());
    }
}
