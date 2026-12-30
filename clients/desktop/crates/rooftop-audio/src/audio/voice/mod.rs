//! Cleans the voice, 10 ms at a time, and decides when it is sent.

pub(super) mod denoiser;
mod gate;
mod pause_gate;
mod post_gain;
mod pre_gain;
mod reference;
#[cfg(test)]
mod tests;

use livekit::webrtc::native::apm::AudioProcessingModule;
use std::{collections::VecDeque, sync::atomic::Ordering};

use crate::audio::{
    CHANNELS, FRAME_SAMPLES, SAMPLE_RATE,
    level::{HighPass80Hz, frame_rms, rms_to_db, sane},
    shared::AudioShared,
};
use denoiser::{DFN3_SPEECH_MAX_ATTEN_DB, MicDenoiser};
use gate::{Heard, NoiseFloor, VoiceGate};
use pause_gate::AiPauseGate;
use post_gain::MicPostGain;
use pre_gain::MicPreGain;

/// Default open-mic hold duration in automatic sensitivity mode (350 ms = 35 frames).
const AUTO_GATE_HOLD_FRAMES: u32 = 35;
/// Default acoustic render-to-capture delay hint for WebRTC AEC3 (refined continuously by AEC3's own delay estimator).
const AEC3_DEFAULT_DELAY_MS: i32 = 40;

type Frame = [f32; FRAME_SAMPLES];

pub(crate) struct FrameResult {
    pub(super) mic_db: f32,
    pub(super) raw_db: f32,
    pub(super) vad_pct: u32,
    /// Read by the tests only.
    #[cfg_attr(not(test), allow(dead_code))]
    gate_open: bool,
    pub(super) transmitting: bool,
    pub(super) noise_blocked: bool,
}

impl FrameResult {
    const SILENCE: Self = Self {
        mic_db: -100.0,
        raw_db: -100.0,
        vad_pct: 0,
        gate_open: false,
        transmitting: false,
        noise_blocked: false,
    };
}

/// What the settings ask for, read once per frame.
struct Settings {
    /// A real call, and not the test of the microphone in the settings.
    live: bool,
    test_tone: bool,
    ptt_mode: bool,
    muted: bool,
    use_ai: bool,
    use_std: bool,
    /// How far noise is brought down, and how much of it the denoiser does during speech.
    atten_db: f32,
    speech_atten_db: f32,
    auto_sensitivity: bool,
    gate_db: f32,
    hold_frames: u32,
    keyboard_filter: bool,
    mic_gain: f32,
    auto_gain: bool,
    echo_cancel: bool,
}

impl Settings {
    fn read(shared: &AudioShared, live: bool) -> Self {
        let ptt_mode = shared.ptt_mode.load(Ordering::Relaxed);
        let push_to_mute = !ptt_mode && shared.ptm_held.load(Ordering::Relaxed);
        let auto_sensitivity = shared.auto_sensitivity.load(Ordering::Relaxed);
        let atten_db = shared.ai_suppression_db();
        Self {
            live,
            test_tone: shared.test_tone.load(Ordering::Relaxed),
            ptt_mode,
            muted: push_to_mute
                || (live && (shared.mic_blocked() || shared.is_deafened())),
            use_ai: shared.ai_noise_suppression.load(Ordering::Relaxed),
            use_std: shared.std_noise_suppression.load(Ordering::Relaxed),
            atten_db,
            speech_atten_db: atten_db.min(DFN3_SPEECH_MAX_ATTEN_DB),
            auto_sensitivity,
            gate_db: shared.gate_db(),
            hold_frames: if auto_sensitivity {
                AUTO_GATE_HOLD_FRAMES
            } else {
                shared.gate_hold_frames()
            },
            keyboard_filter: shared.keyboard_filter.load(Ordering::Relaxed),
            mic_gain: shared.mic_gain(),
            auto_gain: shared.auto_gain.load(Ordering::Relaxed),
            echo_cancel: shared.echo_cancel.load(Ordering::Relaxed),
        }
    }

    /// What is left for the pause gate to bring down between two sentences.
    fn pause_atten_db(&self) -> f32 {
        (self.atten_db - self.speech_atten_db).max(0.0)
    }
}

/// What enters the chain on this frame.
#[derive(Clone, Copy, PartialEq)]
enum Feed {
    Mic,
    /// Silence, so that the end of a sentence still in the chain comes out after the key is released.
    Tail,
    Nothing,
}

/// Complete 48 kHz microphone DSP chain:
/// - Full-band 48 kHz Butterworth 80 Hz HPF when AEC & WebRTC NS are off, or WebRTC APM
///   (HPF + AEC3 kept continuously warm even while muted/PTT-idle + WebRTC NS fallback).
/// - Calm `MicPreGain` normalizer (ALWAYS cleanly inverted after `AiPauseGate`, never cascading
///   two AGCs) -> DeepFilterNet3 (`<= 25 dB`) -> `AiPauseGate` (10 ms, opened ahead by the denoiser)
///   -> single calm WebRTC-grade `MicPostGain` (`<= 6 dB/s` in speech) + continuous per-sample
///   `MonoSoftLimiter` -> time-aligned neural voice gate & clickless smooth-ramped envelope.
pub(super) struct MicDsp {
    apm: AudioProcessingModule,
    apm_cfg: (bool, bool), // (echo_cancel, webrtc_ns)
    hpf: HighPass80Hz,
    pre_gain: MicPreGain,
    /// The gains, levels and certainties of the frames still inside the chain.
    pre_gain_delay: VecDeque<f32>,
    raw_db_history: VecDeque<f32>,
    lsnr_history: VecDeque<f32>,
    denoiser: MicDenoiser,
    denoiser_idle: bool,
    pause_gate: AiPauseGate,
    /// The noise WebRTC leaves, when it replaces the neural denoiser.
    std_floor: NoiseFloor,
    /// Frames elapsed since the current WebRTC NS instance started, so `MicPostGain` waits for
    /// WebRTC NS's ~250 ms initial noise-floor convergence instead of boosting un-converged room noise.
    std_warmup_frames: u32,
    post_gain: MicPostGain,
    gate: VoiceGate,
    ptt_release_frames: u32,
    ptt_tail_frames: u8,
    last_mic_gain: f32,
}

impl MicDsp {
    pub(super) fn new() -> Self {
        let default_cfg = (true, false);
        let mut apm = AudioProcessingModule::new(default_cfg.0, false, true, default_cfg.1);
        let _ = apm.set_stream_delay_ms(AEC3_DEFAULT_DELAY_MS);
        Self {
            apm,
            apm_cfg: default_cfg,
            hpf: HighPass80Hz::new(SAMPLE_RATE as f64),
            pre_gain: MicPreGain::new(),
            pre_gain_delay: VecDeque::with_capacity(8),
            raw_db_history: VecDeque::with_capacity(8),
            lsnr_history: VecDeque::with_capacity(AiPauseGate::LOOKAHEAD_FRAMES + 2),
            denoiser: MicDenoiser::new(),
            denoiser_idle: false,
            pause_gate: AiPauseGate::new(),
            std_floor: NoiseFloor::default(),
            std_warmup_frames: 0,
            post_gain: MicPostGain::new(),
            gate: VoiceGate::default(),
            ptt_release_frames: 0,
            ptt_tail_frames: 0,
            last_mic_gain: 1.0,
        }
    }

    /// Another microphone: nothing learned from the previous one holds.
    pub(super) fn reset_for_device_switch(&mut self) {
        self.denoiser_idle = false;
        self.reset_idle();
        self.hpf.reset();
        self.pre_gain.reset();
        self.post_gain.reset();
        self.gate = VoiceGate::default();
        self.last_mic_gain = 1.0;
    }

    /// Nothing is sent. `pre_gain`, `post_gain`, the usual level of the voice and AEC3 stay warm
    /// across brief mutes and PTT releases.
    fn reset_idle(&mut self) {
        if !self.denoiser_idle {
            self.pre_gain_delay.clear();
            self.raw_db_history.clear();
            self.lsnr_history.clear();
            self.denoiser.reset();
            self.pause_gate.reset();
            self.denoiser_idle = true;
        }
        self.std_floor = NoiseFloor::default();
        self.gate.close();
        self.ptt_release_frames = 0;
        self.ptt_tail_frames = 0;
    }

    pub(super) fn process_frame(
        &mut self,
        frame_f32: &Frame,
        is_live_call: bool,
        shared: &AudioShared,
        pcm_out: &mut [i16; FRAME_SAMPLES],
    ) -> FrameResult {
        copy_to_feedback(frame_f32, shared);
        let set = Settings::read(shared, is_live_call);
        let ptt_active = self.push_to_talk(&set, shared);
        let feed = if set.muted { Feed::Nothing } else { self.feed(&set, ptt_active) };
        if feed == Feed::Nothing {
            // Never feed this audio into DeepFilterNet3's 30 ms lookahead buffer, so unmuting or
            // pressing the key can never leak what was said before; keep AEC3 warm in the background.
            if !set.test_tone && set.echo_cancel {
                self.sync_apm_config(true, self.apm_cfg.1);
                self.run_apm(&mut frame_f32.clone(), true);
            }
            self.reset_idle();
            pcm_out.fill(0);
            return FrameResult::SILENCE;
        }
        let tail = feed == Feed::Tail;

        let run_ai = !set.test_tone && set.use_ai && self.denoiser.can_run_ai();
        // Parity with web (`src/runtime/voice.ts:706`): WebRTC NS runs in Standard mode OR as automatic
        // fallback if DeepFilterNet3 overloads; never double-denoise while DFN3 is active.
        let webrtc_ns = !set.test_tone && (set.use_std || (set.use_ai && !run_ai));
        self.sync_apm_config(set.echo_cancel, webrtc_ns);

        let mut work = *frame_f32;
        let pre_apm_db = if webrtc_ns && !set.test_tone && !tail {
            // Measure pre-APM level through the 80 Hz HPF on a scratch copy so low-frequency
            // rumble or DC offset cannot inflate `pre_apm_db` vs APM's own high-pass-filtered
            // output, without double-high-passing the audio path fed into WebRTC APM.
            let mut pre = work;
            self.hpf.process_in_place(&mut pre);
            let g = set.mic_gain.max(1e-4);
            rms_to_db(frame_rms(&pre) * g)
        } else {
            -100.0
        };
        if !set.test_tone && !tail {
            // Run WebRTC APM when AEC3 or WebRTC NS is active; otherwise run pure-Rust 48 kHz 80 Hz
            // Butterworth HPF directly in f32 (preserving full 16-24 kHz spectrum with zero quantization).
            if set.echo_cancel || webrtc_ns {
                self.run_apm(&mut work, set.echo_cancel);
            } else {
                self.hpf.process_in_place(&mut work);
            }
        }
        self.apply_mic_gain(&mut work, set.mic_gain);
        let raw_db = rms_to_db(frame_rms(&work));
        let far_active = shared.speaker_rms_x1000.load(Ordering::Relaxed) > 20;

        let mut pre_gain = 1.0;
        if tail {
            work.fill(0.0);
        } else if run_ai {
            let block_far_boost = far_active && !set.echo_cancel;
            pre_gain = self.pre_gain.process(&mut work, block_far_boost, far_active);
        } else {
            self.pre_gain.reset();
            self.pre_gain_delay.clear();
        }
        let (mut voice, mut kept_by_denoiser, vad_pct, lsnr) = self.denoise(&work, &set, run_ai);
        let ai_live = run_ai && self.denoiser.can_run_ai();
        // In Standard mode (WebRTC NS), check whether NS strongly attenuated this frame against
        // the pre-APM level (mirroring DeepFilterNet3's `kept_by_denoiser` check in `AiPauseGate`)
        // so heavily suppressed AirPods/room noise is neither boosted by `MicPostGain` nor latched open.
        if webrtc_ns && !ai_live && !set.test_tone && !tail && pre_apm_db > -80.0 && !far_active {
            kept_by_denoiser = (raw_db - pre_apm_db) > -10.0;
        }
        let delay = if ai_live { self.delay_frames(&set) } else { 0 };
        self.undo_pre_gain(&mut voice, pre_gain, &set, run_ai, delay);

        let mut heard = Heard {
            post_db: rms_to_db(frame_rms(&voice)),
            raw_db: through_chain(&mut self.raw_db_history, raw_db, delay),
            lsnr: through_chain(&mut self.lsnr_history, lsnr, AiPauseGate::LOOKAHEAD_FRAMES),
            kept_by_denoiser,
            pause_open: self.pause_gate.gain_db > -2.0,
            ai_live,
            webrtc_ns,
            far_active,
            normal_mic: false,
            tail,
        };
        if !set.auto_gain {
            self.post_gain.reset();
        } else if !set.test_tone {
            self.level_voice(&mut voice, &heard, &set, shared);
            heard.post_db = rms_to_db(frame_rms(&voice));
        }
        heard.normal_mic = self
            .pre_gain
            .voice
            .db
            .or(self.post_gain.voice.db)
            .is_some_and(|v| v >= -34.0);

        let (gate_open, transmitting, open_db) = self.gate.decide(&set, &heard, ptt_active);
        self.gate.shape(gate_open, &voice, pcm_out);
        FrameResult {
            mic_db: heard.post_db,
            raw_db,
            vad_pct,
            gate_open,
            transmitting,
            noise_blocked: !set.ptt_mode
                && !gate_open
                && raw_db > open_db
                && (ai_live || ((set.auto_sensitivity || set.keyboard_filter) && webrtc_ns)),
        }
    }

    // ---- push to talk ----

    /// Is the key held, or released for less than `ptt_release_ms`, so that the last syllable is never clipped?
    fn push_to_talk(&mut self, set: &Settings, shared: &AudioShared) -> bool {
        if !set.ptt_mode {
            self.ptt_release_frames = 0;
            return false;
        }
        if shared.ptt_held.load(Ordering::Relaxed) {
            self.ptt_release_frames = shared.ptt_release_frames();
            return true;
        }
        let active = self.ptt_release_frames > 0;
        self.ptt_release_frames = self.ptt_release_frames.saturating_sub(1);
        active
    }

    /// In a call with push to talk, the microphone enters the chain only while the key is held.
    fn feed(&mut self, set: &Settings, ptt_active: bool) -> Feed {
        if set.test_tone || !set.live || !set.ptt_mode {
            self.ptt_tail_frames = 0;
            Feed::Mic
        } else if ptt_active {
            let pause_gate = set.use_ai
                && self.denoiser.can_run_ai()
                && (set.atten_db - DFN3_SPEECH_MAX_ATTEN_DB) > 0.5;
            self.ptt_tail_frames = self.denoiser.delay_frames(set.use_ai)
                + if pause_gate { AiPauseGate::LOOKAHEAD_FRAMES as u8 } else { 0 };
            Feed::Mic
        } else if self.ptt_tail_frames > 0 {
            self.ptt_tail_frames -= 1;
            Feed::Tail
        } else {
            Feed::Nothing
        }
    }

    // ---- echo and rumble ----

    /// Keep feeding AEC3 far-end reference frames continuously whenever echo cancellation is on
    /// (including while muted or PTT-idle) so AEC3 stays converged with zero echo on unmute/PTT.
    pub(super) fn will_run_apm(&self, shared: &AudioShared) -> bool {
        !shared.test_tone.load(Ordering::Relaxed) && shared.echo_cancel.load(Ordering::Relaxed)
    }

    pub(super) fn feed_far_end(&mut self, far_frame: &mut [i16; FRAME_SAMPLES]) {
        if self.apm_cfg.0 {
            let _ = self
                .apm
                .process_reverse_stream(far_frame, SAMPLE_RATE as i32, CHANNELS as i32);
        }
    }

    fn sync_apm_config(&mut self, echo: bool, webrtc_ns: bool) {
        if !echo && !webrtc_ns {
            // Pure-Rust 48 kHz HPF handles this mode; no need to tear down / rebuild APM.
            return;
        }
        let want = (echo, webrtc_ns);
        if want != self.apm_cfg {
            self.apm = AudioProcessingModule::new(echo, false, true, webrtc_ns);
            let _ = self.apm.set_stream_delay_ms(AEC3_DEFAULT_DELAY_MS);
            self.apm_cfg = want;
            self.hpf.reset();
            self.std_floor = NoiseFloor::default();
            self.std_warmup_frames = 0;
        }
    }

    fn run_apm(&mut self, frame: &mut Frame, echo_cancel: bool) {
        let mut pcm = frame.map(|s| (sane(s) * 32767.0) as i16);
        if echo_cancel {
            let _ = self.apm.set_stream_delay_ms(AEC3_DEFAULT_DELAY_MS);
        }
        let _ = self
            .apm
            .process_stream(&mut pcm, SAMPLE_RATE as i32, CHANNELS as i32);
        *frame = pcm.map(|s| s as f32 / 32768.0);
    }

    // ---- levels and noise ----

    fn apply_mic_gain(&mut self, work: &mut Frame, mic_gain: f32) {
        if (mic_gain - self.last_mic_gain).abs() > 0.15 {
            // User meaningfully moved the in-app mic gain slider: recalibrate voice baselines cleanly.
            self.last_mic_gain = mic_gain;
            self.pre_gain.voice.forget();
            self.post_gain.voice.forget();
            self.gate.own_voice.forget();
        }
        if (mic_gain - 1.0).abs() > 0.005 {
            for s in work {
                *s = (*s * mic_gain).clamp(-1.0, 1.0);
            }
        }
    }

    /// Takes the noise out of the voice, then brings the pauses down. Gives the voice, whether the
    /// denoiser kept it, and how sure it is that someone speaks (in percent, then in dB).
    fn denoise(&mut self, input: &Frame, set: &Settings, run_ai: bool) -> (Frame, bool, u32, f32) {
        self.denoiser_idle = false;
        if set.test_tone {
            self.pause_gate.reset();
            return (*input, true, 100, 20.0);
        }
        let mut clean = [0.0f32; FRAME_SAMPLES];
        let (vad_pct, lsnr) =
            self.denoiser.process_f32(input, run_ai, set.speech_atten_db, &mut clean);
        if !run_ai || !self.denoiser.can_run_ai() {
            self.pause_gate.reset();
            return (clean, true, vad_pct, lsnr);
        }
        let mut voice = [0.0f32; FRAME_SAMPLES];
        let kept = self
            .pause_gate
            .process(&clean, input, lsnr, set.pause_atten_db(), &mut voice);
        (voice, kept, vad_pct, lsnr)
    }

    /// How many frames late the voice comes out of the denoiser and the pause gate.
    fn delay_frames(&self, set: &Settings) -> usize {
        let pause_gate = if set.pause_atten_db() >= 0.5 { AiPauseGate::LOOKAHEAD_FRAMES } else { 0 };
        self.denoiser.delay_frames(true) as usize + pause_gate
    }

    /// Takes back the gain `MicPreGain` gave to this very frame, so that two AGCs never add up.
    fn undo_pre_gain(
        &mut self,
        voice: &mut Frame,
        applied: f32,
        set: &Settings,
        run_ai: bool,
        delay: usize,
    ) {
        if !run_ai {
            self.pre_gain_delay.clear();
            return;
        }
        self.pre_gain_delay.push_back(applied);
        let gain = if self.denoiser.can_run_ai() {
            if self.pre_gain_delay.len() > delay { self.pre_gain_delay.pop_front() } else { None }
        } else {
            // The denoiser gave up on this very frame, which it still cleaned.
            let delay = dfn3_rs::ALGORITHM_DELAY / FRAME_SAMPLES;
            let gain = self.pre_gain_delay.iter().rev().nth(delay).copied();
            self.pre_gain_delay.clear();
            if !set.auto_gain {
                self.pre_gain.reset();
            }
            gain
        }
        .unwrap_or(applied);
        if gain > 1e-4 {
            let inv = 1.0 / gain;
            for s in voice {
                // With `auto_gain`, keep unclamped f32 headroom straight into the single calm
                // `MicPostGain` + continuous `MonoSoftLimiter`.
                *s = if set.auto_gain { *s * inv } else { (*s * inv).clamp(-1.0, 1.0) };
            }
        }
    }

    /// Brings the cleaned voice to a steady loudness, and never the noise nor the friends it lets through.
    fn level_voice(&mut self, voice: &mut Frame, heard: &Heard, set: &Settings, shared: &AudioShared) {
        let level_db = heard.post_db;
        let is_speech = if heard.ai_live {
            let quiet_cold_start = self.post_gain.voice.db.is_none_or(|v| v < -34.0);
            heard.pause_open
                && ((heard.kept_by_denoiser && heard.lsnr >= -3.0)
                    || (quiet_cold_start && self.pause_gate.hangover > 0 && heard.lsnr >= -12.5))
        } else if heard.webrtc_ns {
            const STD_NS_WARMUP_FRAMES: u32 = 25;
            self.std_warmup_frames = self.std_warmup_frames.saturating_add(1);
            let warming = self.std_warmup_frames <= STD_NS_WARMUP_FRAMES;
            self.std_floor.follow_seeded(level_db, warming, false);
            let min_voice_db = if heard.far_active && !set.echo_cancel {
                -34.0
            } else {
                (self.std_floor.db + 9.0).clamp(-62.0, -22.0)
            };
            !warming && heard.kept_by_denoiser && level_db > min_voice_db
        } else {
            level_db > if heard.far_active { -28.0 } else { -40.0 }
        };
        if self
            .post_gain
            .process(voice, is_speech && !heard.tail, heard.far_active, heard.raw_db)
        {
            shared.mic_limiter_hits.fetch_add(1, Ordering::Relaxed);
        }
    }
}

/// The feedback window records the microphone as it is, even while muted in a call.
fn copy_to_feedback(frame: &Frame, shared: &AudioShared) {
    if let Some(mut tap) = shared.feedback_mic_tx.try_lock()
        && tap.as_ref().is_some_and(|tx| tx.send(frame.to_vec()).is_err())
    {
        *tap = None;
    }
}

/// Lines a value up with the voice that comes out `delay` frames later: the loudest of the two
/// moments, so that the first and the last syllable both match what was captured.
fn through_chain(history: &mut VecDeque<f32>, now: f32, delay: usize) -> f32 {
    history.push_back(now);
    while history.len() > delay + 1 {
        history.pop_front();
    }
    history.front().copied().unwrap_or(now).max(now)
}
