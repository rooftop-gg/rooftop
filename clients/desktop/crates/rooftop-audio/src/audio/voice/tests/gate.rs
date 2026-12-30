//! When the voice is sent: the gate, push to talk and push to mute.

use std::sync::atomic::Ordering;
use tokio::sync::mpsc;

use crate::{
    audio::{FRAME_SAMPLES, SAMPLE_RATE, shared::AudioShared, voice::{FrameResult, MicDsp}},
    recorder::CallRecorder, sounds::SoundPlayer,
};

#[test]
fn open_mic_speaking_stays_off_on_ambient_noise_and_dc_offset_then_opens_on_speech() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0xCAFE_BABE;
    let mut sample_idx: usize = 0;

    let next_noise_frame = |rng: &mut u32, idx: &mut usize| -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            *rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((*rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            let t = *idx as f32 / SAMPLE_RATE as f32;
            // Realistic USB condenser mic idle floor: 0.006 DC offset + 50 Hz mains hum + -42 dBFS broadband fan hiss
            *s = 0.006
                + (2.0 * std::f32::consts::PI * 50.0 * t).sin() * 0.008
                + u * 0.012;
            *idx += 1;
        }
        f
    };

    // Feed 1.2 s of steady desk/fan noise + DC offset (must stay quiet and closed).
    let mut last = FrameResult {
        mic_db: 0.0,
        raw_db: 0.0,
        vad_pct: 0,
        gate_open: true,
        transmitting: true,
        noise_blocked: false,
    };
    for _ in 0..120 {
        let frame = next_noise_frame(&mut rng, &mut sample_idx);
        last = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
    }
    assert!(
        !last.transmitting && !last.gate_open,
        "ambient room noise + DC offset must NOT keep speaking ring lit (post_db={:.1})",
        last.mic_db
    );
    assert!(
        last.mic_db < -50.0,
        "post-denoise ambient floor should sit below -50 dB gate (got {:.1} dB)",
        last.mic_db
    );
    assert_eq!(dsp.gate.env, 0.0, "closed gate envelope must reach 0.0");

    // Now speak a voiced multi-formant syllable burst (-22 dBFS) for 300 ms.
    let mut opened = false;
    for _ in 0..30 {
        let mut frame = next_noise_frame(&mut rng, &mut sample_idx);
        let base = sample_idx - FRAME_SAMPLES;
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (base + i) as f32 / SAMPLE_RATE as f32;
            let voice = (2.0 * std::f32::consts::PI * 160.0 * t).sin() * 0.05
                + (2.0 * std::f32::consts::PI * 320.0 * t).sin() * 0.06
                + (2.0 * std::f32::consts::PI * 640.0 * t).sin() * 0.05
                + (2.0 * std::f32::consts::PI * 1280.0 * t).sin() * 0.03;
            *s += voice;
        }
        last = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        if last.transmitting && last.gate_open {
            opened = true;
        }
    }
    assert!(opened, "real speech burst must light up speaking ring and open gate");
    assert!(dsp.gate.env > 0.99, "open gate envelope must smoothly reach 1.0");

    // Return to ambient noise: speaking ring and smooth gate must close cleanly.
    for _ in 0..80 {
        let frame = next_noise_frame(&mut rng, &mut sample_idx);
        last = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
    }
    assert!(
        !last.transmitting && !last.gate_open,
        "speaking ring and gate must close cleanly after speech stops (post_db={:.1})",
        last.mic_db
    );
    assert_eq!(dsp.gate.env, 0.0, "gate envelope must smoothly fade back to 0.0");
}

#[test]
fn ptt_silent_hold_does_not_light_speaking_ring() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.ptt_mode.store(true, Ordering::Relaxed);
    shared.ptt_held.store(true, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let silent = [0.0f32; FRAME_SAMPLES];
    let res = dsp.process_frame(&silent, true, &shared, &mut pcm_out);
    assert!(res.gate_open, "PTT hold should keep transmit path open");
    assert!(
        !res.transmitting,
        "holding PTT in silence should not light up the speaking ring"
    );
}

#[test]
fn keyboard_clicks_stay_blocked_while_real_speech_opens_gate() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0xDEAD_BEEF;

    // Prime denoiser with 400 ms of quiet room floor.
    for _ in 0..40 {
        let mut floor = [0.0f32; FRAME_SAMPLES];
        for s in &mut floor {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.002;
        }
        let _ = dsp.process_frame(&floor, true, &shared, &mut pcm_out);
    }

    // Simulate 5 crisp mechanical keyboard clacks (10 ms loud broadband transients spaced 150 ms apart).
    let mut any_click_leaked = false;
    let mut saw_noise_blocked = false;
    for tap in 0..5 {
        for f in 0..15 {
            let mut frame = [0.0f32; FRAME_SAMPLES];
            for (i, s) in frame.iter_mut().enumerate() {
                rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
                let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
                if f == 0 {
                    // Sharp 5 ms mechanical switch impulse peaking around -10 dBFS
                    let decay = (-(i as f32) / 140.0).exp();
                    *s = u * 0.35 * decay;
                } else {
                    *s = u * 0.002;
                }
            }
            let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
            if res.gate_open {
                any_click_leaked = true;
            }
            if res.noise_blocked {
                saw_noise_blocked = true;
            }
        }
        let _ = tap;
    }
    assert!(
        !any_click_leaked,
        "sharp mechanical keyboard clicks must NOT open the open-mic gate in AI + keyboard-filter mode"
    );
    assert!(
        saw_noise_blocked,
        "keyboard click should be flagged as blocked noise for live meter feedback"
    );

    // Verify real speech still opens the gate cleanly right after typing.
    let mut speech_opened = false;
    for f in 0..25 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        let base = f * FRAME_SAMPLES;
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (base + i) as f32 / SAMPLE_RATE as f32;
            *s = (2.0 * std::f32::consts::PI * 155.0 * t).sin() * 0.06
                + (2.0 * std::f32::consts::PI * 310.0 * t).sin() * 0.07
                + (2.0 * std::f32::consts::PI * 620.0 * t).sin() * 0.05
                + (2.0 * std::f32::consts::PI * 1240.0 * t).sin() * 0.03;
        }
        let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        if res.gate_open && res.transmitting {
            speech_opened = true;
        }
    }
    assert!(speech_opened, "human speech must open the gate cleanly after keyboard taps");
}

#[test]
fn external_soundboard_passes_cleanly_in_noise_mode_off_with_keyboard_filter_on() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared.std_noise_suppression.store(false, Ordering::Relaxed); // NoiseMode::Off ("Soundboard / Music mode")
    shared.keyboard_filter.store(true, Ordering::Relaxed);
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(false, Ordering::Relaxed);

    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    // Short impulsive / musical soundboard burst (30 ms high-frequency brass/synth chord like Soundpad).
    let mut loud_frames = 0usize;
    for f in 0..8 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        let base = f * FRAME_SAMPLES;
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (base + i) as f32 / SAMPLE_RATE as f32;
            *s = (2.0 * std::f32::consts::PI * 1850.0 * t).sin() * 0.28
                + (2.0 * std::f32::consts::PI * 2470.0 * t).sin() * 0.22;
        }
        let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        let peak = pcm_out.iter().map(|s| s.saturating_abs()).max().unwrap_or(0);
        if res.transmitting && peak > 3000 {
            loud_frames += 1;
        }
    }
    assert!(
        loud_frames >= 6,
        "Soundboard / Music mode (NoiseMode::Off) must pass non-speech soundboard audio without keyboard_filter gating (got {loud_frames}/8)"
    );
}

#[test]
fn manual_threshold_below_minus_45_db_and_settings_test_while_muted_both_work() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.auto_sensitivity.store(false, Ordering::Relaxed);
    shared.gate_db_x10.store(-580, Ordering::Relaxed); // -58 dB manual threshold
    shared.auto_gain.store(false, Ordering::Relaxed);
    shared.muted.store(true, Ordering::Relaxed);

    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut sample_idx: usize = 0;

    // First verify a live call while muted STILL outputs strict digital zeros.
    let loud = [0.2f32; FRAME_SAMPLES];
    let live_muted = dsp.process_frame(&loud, true, &shared, &mut pcm_out);
    assert!(!live_muted.transmitting && pcm_out.iter().all(|&s| s == 0));

    // Now verify local Settings test (`is_live_call == false`) still measures & opens even
    // when `muted == true` AND with a quiet -48 dBFS voice (below the old -45 dBFS deadlock!)
    // against a -58 dB manual gate.
    let mut rng: u32 = 0x7777_3333;
    for _ in 0..30 {
        let mut floor = [0.0f32; FRAME_SAMPLES];
        for s in &mut floor {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0003;
        }
        let _ = dsp.process_frame(&floor, false, &shared, &mut pcm_out);
    }
    let mut test_opened = false;
    let mut last_res_dbg = String::new();
    for f in 0..45 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for s in &mut frame {
            let t = sample_idx as f32 / SAMPLE_RATE as f32;
            // Realistic pitch-inflected quiet vowel formants peaking around -48 dBFS RMS.
            let syll = 0.60 + 0.40 * (2.0 * std::f32::consts::PI * 3.5 * t).sin().max(-0.3);
            let f0 = 140.0 + 16.0 * (2.0 * std::f32::consts::PI * 1.4 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [
                (1.0, 0.35),
                (2.0, 0.30),
                (3.0, 0.25),
                (4.0, 0.40),
                (6.0, 0.20),
                (9.0, 0.16),
            ] {
                v += w * (2.0 * std::f32::consts::PI * f0 * h * t).sin();
            }
            *s = v * 0.008 * syll;
            sample_idx += 1;
        }
        let res = dsp.process_frame(&frame, false, &shared, &mut pcm_out);
        if res.gate_open && res.transmitting {
            test_opened = true;
        }
        if f == 10 || f == 20 || f == 44 {
            last_res_dbg.push_str(&format!(
                "[f={f} raw={:.1} post={:.1} pre_g={:.1} pg_g={:.1} vad={} open={} tx={}] ",
                res.raw_db, res.mic_db, dsp.pre_gain.gain_db, dsp.pause_gate.gain_db, res.vad_pct, res.gate_open, res.transmitting
            ));
        }
    }
    assert!(
        test_opened,
        "Settings mic test (is_live_call=false) must detect quiet -48 dBFS voice with manual -58 dB gate even if mic_muted was left on ({last_res_dbg})"
    );
}

#[test]
fn ptt_release_tail_and_dfn3_overload_preserve_unity_gain_when_auto_gain_off() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.auto_gain.store(false, Ordering::Relaxed);
    shared.ptt_mode.store(true, Ordering::Relaxed);
    shared.ptt_held.store(true, Ordering::Relaxed);

    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut sample_idx: usize = 0;

    let make_quiet_voice = |idx: &mut usize| -> [f32; FRAME_SAMPLES] {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for s in &mut frame {
            let t = *idx as f32 / SAMPLE_RATE as f32;
            let syll = 0.65 + 0.35 * (2.0 * std::f32::consts::PI * 3.4 * t).sin().max(-0.3);
            let f0 = 150.0 + 14.0 * (2.0 * std::f32::consts::PI * 1.2 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [(1.0, 0.35), (2.0, 0.30), (3.0, 0.25), (4.0, 0.40), (6.0, 0.20)] {
                v += w * (2.0 * std::f32::consts::PI * f0 * h * t).sin();
            }
            *s = v * 0.008 * syll; // ~-48 dBFS raw
            *idx += 1;
        }
        frame
    };

    // Prime and talk while holding PTT so MicPreGain ramps up (+20..26 dB) internally.
    for _ in 0..35 {
        let f = make_quiet_voice(&mut sample_idx);
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    assert!(
        dsp.pre_gain.gain_db > 10.0,
        "pre_gain should lift quiet voice internally for DFN3 (got {:.1} dB)",
        dsp.pre_gain.gain_db
    );

    // Release PTT: flushing frames MUST invert pre_gain cleanly (no +26 dB tail burst!).
    shared.ptt_held.store(false, Ordering::Relaxed);
    let mut max_tail_db = -100.0f32;
    for _ in 0..8 {
        let f = make_quiet_voice(&mut sample_idx);
        let res = dsp.process_frame(&f, true, &shared, &mut pcm_out);
        if res.mic_db > max_tail_db {
            max_tail_db = res.mic_db;
        }
    }
    assert!(
        max_tail_db < -40.0,
        "PTT release tail with auto_gain=false must never burst louder than raw -48 dBFS voice (max_tail_db={max_tail_db:.1})"
    );

    // Now force DFN3 CPU overload handoff to WebRTC NS with auto_gain=false:
    // MicPreGain must NOT boost quiet input when DFN3 is unavailable.
    shared.ptt_mode.store(false, Ordering::Relaxed);
    dsp.denoiser.overloaded = true;
    dsp.denoiser.dfn3 = None;
    let mut max_fallback_db = -100.0f32;
    for _ in 0..30 {
        let f = make_quiet_voice(&mut sample_idx);
        let res = dsp.process_frame(&f, true, &shared, &mut pcm_out);
        if res.mic_db > max_fallback_db {
            max_fallback_db = res.mic_db;
        }
    }
    assert!(
        max_fallback_db < -40.0,
        "DFN3 overload fallback with auto_gain=false must NOT boost raw -48 dBFS input (max_fallback_db={max_fallback_db:.1})"
    );
}

#[test]
fn steady_room_noise_stays_closed_in_standard_raw_and_dfn3_overload_modes_with_auto_sensitivity() {
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0xABCD_1234;
    let next_hiss = |rng: &mut u32, amp: f32| -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            *rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((*rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * amp;
        }
        f
    };

    // 1. Standard mode (WebRTC NS) + auto_gain=true + auto_sensitivity=true on steady -52 dBFS room hiss:
    //    must stay closed (never standby-boosted into a hot mic), then open cleanly on speech.
    let sh_std = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    sh_std.ai_noise_suppression.store(false, Ordering::Relaxed);
    sh_std.std_noise_suppression.store(true, Ordering::Relaxed);
    let mut dsp_std = MicDsp::new();
    let mut last_std_open = true;
    for _ in 0..160 {
        let hiss = next_hiss(&mut rng, 0.0045); // ~-52 dBFS broadband hiss
        let res = dsp_std.process_frame(&hiss, true, &sh_std, &mut pcm_out);
        last_std_open = res.gate_open;
    }
    assert!(
        !last_std_open,
        "Standard mode with auto_sensitivity + auto_gain must stay closed on steady -52 dBFS room hiss"
    );

    // 2. Raw / Off mode + auto_sensitivity=true on steady -50 dBFS fan hiss:
    //    minimum-statistics floor window must catch up within ~1.5 s and close the gate (never latch forever).
    let sh_off = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    sh_off.ai_noise_suppression.store(false, Ordering::Relaxed);
    sh_off.std_noise_suppression.store(false, Ordering::Relaxed);
    let mut dsp_off = MicDsp::new();
    let mut last_off_open = true;
    for _ in 0..180 {
        let fan = next_hiss(&mut rng, 0.0055); // ~-50 dBFS steady fan
        let res = dsp_off.process_frame(&fan, true, &sh_off, &mut pcm_out);
        last_off_open = res.gate_open;
    }
    assert!(
        !last_off_open,
        "Raw/Off mode with auto_sensitivity must adapt to steady -50 dBFS fan noise and close cleanly"
    );

    // 3. DFN3 CPU overload fallback with auto_gain=true + auto_sensitivity=true on steady -52 dBFS hiss:
    //    must hand off to WebRTC NS without standby pre-gain noise amplification.
    let sh_ov = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    let mut dsp_ov = MicDsp::new();
    dsp_ov.denoiser.overloaded = true;
    dsp_ov.denoiser.dfn3 = None;
    let mut last_ov_open = true;
    for _ in 0..160 {
        let hiss = next_hiss(&mut rng, 0.0045);
        let res = dsp_ov.process_frame(&hiss, true, &sh_ov, &mut pcm_out);
        last_ov_open = res.gate_open;
    }
    assert!(
        !last_ov_open,
        "DFN3 overload fallback with auto_gain=true + auto_sensitivity=true must keep steady room hiss closed"
    );
}

#[test]
fn feedback_mic_tap_receives_raw_samples_while_muted_and_keeps_livekit_pcm_zero() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.muted.store(true, Ordering::Relaxed);
    assert!(!shared.has_active_mic_capture());
    *shared.active_mic_name.lock() = Some("Test Mic".to_string());
    assert!(shared.has_active_mic_capture());

    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<f32>>();
    shared.set_feedback_mic_tap(Some(tx));

    let mut dsp = MicDsp::new();
    let mut frame = [0.0f32; FRAME_SAMPLES];
    for (i, s) in frame.iter_mut().enumerate() {
        let t = i as f32 / SAMPLE_RATE as f32;
        *s = (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.25;
    }
    let mut pcm_out = [1234i16; FRAME_SAMPLES];
    let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);

    assert!(!res.transmitting, "muted call must not transmit to LiveKit");
    assert!(
        pcm_out.iter().all(|&s| s == 0),
        "pcm_out must remain 100% zeroed when muted"
    );
    let tapped = rx
        .try_recv()
        .expect("feedback_mic_tx must still receive raw 48 kHz mono samples while muted");
    assert_eq!(tapped.len(), FRAME_SAMPLES);
    let peak = tapped.iter().fold(0.0f32, |acc, &s| acc.max(s.abs()));
    assert!(
        peak > 0.2,
        "tapped feedback samples must carry non-zero mic audio (peak={peak})"
    );

    // Dropping the receiver automatically clears feedback_mic_tx on the next frame.
    drop(rx);
    let _ = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
    assert!(shared.feedback_mic_tx.lock().is_none());
}

#[test]
fn ptt_release_delay_holds_gate_open_and_closes_after_configured_ms() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared.std_noise_suppression.store(false, Ordering::Relaxed);
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(false, Ordering::Relaxed);
    shared.ptt_mode.store(true, Ordering::Relaxed);
    shared.ptt_release_ms.store(100, Ordering::Relaxed); // 10 frames @ 10 ms

    let mut dsp = MicDsp::new();
    let mut out = [0i16; FRAME_SAMPLES];
    let mut speech = [0.0f32; FRAME_SAMPLES];
    for (i, s) in speech.iter_mut().enumerate() {
        *s = (std::f32::consts::TAU * 300.0 * i as f32 / SAMPLE_RATE as f32).sin() * 0.25;
    }

    // Before pressing PTT: gate is closed
    let r0 = dsp.process_frame(&speech, true, &shared, &mut out);
    assert!(!r0.gate_open);

    // Press PTT for 5 frames
    shared.ptt_held.store(true, Ordering::Relaxed);
    for _ in 0..5 {
        let r = dsp.process_frame(&speech, true, &shared, &mut out);
        assert!(r.gate_open);
    }

    // Release PTT: gate must remain open for 10 frames (100 ms)
    shared.ptt_held.store(false, Ordering::Relaxed);
    for f in 0..10 {
        let r = dsp.process_frame(&speech, true, &shared, &mut out);
        assert!(r.gate_open, "expected gate open on release frame {f}");
        assert!(
            out.iter().any(|&s| s != 0),
            "expected real audio during PTT release delay on frame {f}"
        );
    }

    // After release delay expires (no denoiser delay when AI/std off), gate closes immediately
    let r_after = dsp.process_frame(&speech, true, &shared, &mut out);
    assert!(!r_after.gate_open, "expected gate closed after 100 ms release delay");
    assert!(out.iter().all(|&s| s == 0));

    // With ptt_release_ms == 0, releasing PTT closes immediately on the very next frame
    shared.ptt_release_ms.store(0, Ordering::Relaxed);
    shared.ptt_held.store(true, Ordering::Relaxed);
    assert!(dsp.process_frame(&speech, true, &shared, &mut out).gate_open);
    shared.ptt_held.store(false, Ordering::Relaxed);
    assert!(!dsp.process_frame(&speech, true, &shared, &mut out).gate_open);
}

#[test]
fn push_to_mute_temporarily_mutes_open_mic_and_restores_on_release() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared.std_noise_suppression.store(false, Ordering::Relaxed);
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(false, Ordering::Relaxed);
    shared.auto_sensitivity.store(false, Ordering::Relaxed);
    shared.gate_db_x10.store(-500, Ordering::Relaxed);
    shared.ptt_mode.store(false, Ordering::Relaxed);

    let mut dsp = MicDsp::new();
    let mut out = [0i16; FRAME_SAMPLES];
    let mut speech = [0.0f32; FRAME_SAMPLES];
    for (i, s) in speech.iter_mut().enumerate() {
        *s = (std::f32::consts::TAU * 300.0 * i as f32 / SAMPLE_RATE as f32).sin() * 0.25;
    }

    // Open mic transmits normally
    let r_open = dsp.process_frame(&speech, true, &shared, &mut out);
    assert!(r_open.gate_open);
    assert!(out.iter().any(|&s| s != 0));

    // Holding Push-to-Mute silences outgoing PCM cleanly
    shared.ptm_held.store(true, Ordering::Relaxed);
    let r_ptm = dsp.process_frame(&speech, true, &shared, &mut out);
    assert!(!r_ptm.gate_open);
    assert!(!r_ptm.transmitting);
    assert!(out.iter().all(|&s| s == 0));

    // Releasing Push-to-Mute restores open-mic transmission automatically
    shared.ptm_held.store(false, Ordering::Relaxed);
    let r_restored = dsp.process_frame(&speech, true, &shared, &mut out);
    assert!(r_restored.gate_open);
    assert!(out.iter().any(|&s| s != 0));
}

#[test]
fn bluetooth_hfp_loud_room_noise_stays_closed_and_unboosted_in_ai_and_standard_modes() {
    // Regression test for open-mic Bluetooth HFP / AirPods noise leakage:
    // Band-limited (~7.5 kHz, 16 kHz HFP upsampled) loud room noise around -32 dBFS (AC/fan +
    // fluctuating room rumble) previously breached AiPauseGate's -52 dB floor cap and NoiseFloor's
    // -42 dB cap, caused MicPostGain to amplify the room noise, and latched the gate open in both
    // AI and Standard modes.
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let make_hfp_room_noise = |rng: &mut u32, lp: &mut f32, idx: &mut usize| -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            *rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let white = ((*rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            // First-order low-pass (~5.5 kHz cutoff) mimicking 16 kHz Bluetooth HFP bandwidth
            *lp += 0.55 * (white - *lp);
            let t = *idx as f32 / SAMPLE_RATE as f32;
            // Mild non-stationary modulation (room HVAC/street/fan drift around -32 dBFS)
            let drift = 0.78 + 0.22 * (std::f32::consts::TAU * 2.1 * t).sin();
            *s = *lp * 0.055 * drift;
            *idx += 1;
        }
        f
    };
    let add_speech = |frame: &mut [f32; FRAME_SAMPLES], base_idx: usize| {
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (base_idx + i) as f32 / SAMPLE_RATE as f32;
            let syll = 0.65 + 0.35 * (std::f32::consts::TAU * 3.4 * t).sin().max(-0.3);
            let f0 = 148.0 + 16.0 * (std::f32::consts::TAU * 1.3 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [(1.0, 0.35), (2.0, 0.32), (3.0, 0.28), (4.0, 0.42), (6.0, 0.22)] {
                v += w * (std::f32::consts::TAU * f0 * h * t).sin();
            }
            *s += v * 0.16 * syll; // ~-20 dBFS active voice over -32 dBFS background noise
        }
    };

    for &(use_ai, use_std, label) in &[(true, false, "AI"), (false, true, "Standard")] {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.ai_noise_suppression.store(use_ai, Ordering::Relaxed);
        shared.std_noise_suppression.store(use_std, Ordering::Relaxed);
        shared.auto_sensitivity.store(true, Ordering::Relaxed);
        shared.auto_gain.store(true, Ordering::Relaxed);
        let mut dsp = MicDsp::new();
        let mut rng: u32 = 0x51A7_A120;
        let mut lp = 0.0f32;
        let mut idx = 0usize;

        // 1. Feed 2.0 s of loud -32 dBFS HFP ambient noise: gate must adapt and stay closed,
        //    MicPostGain must not amplify the room noise, and in AI mode PauseGate must attenuate.
        let mut open_after_adapt = 0usize;
        let mut last = FrameResult {
            mic_db: 0.0,
            raw_db: 0.0,
            vad_pct: 0,
            gate_open: true,
            transmitting: true,
            noise_blocked: false,
        };
        for f in 0..200 {
            let frame = make_hfp_room_noise(&mut rng, &mut lp, &mut idx);
            last = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
            if f >= 140 && (last.gate_open || last.transmitting) {
                open_after_adapt += 1;
            }
        }
        assert_eq!(
            open_after_adapt, 0,
            "{label} mode must keep loud -32 dBFS Bluetooth HFP room noise closed after adaptation (post_db={:.1}, post_gain={:.1}, pg_gain={:.1})",
            last.mic_db, dsp.post_gain.gain_db, dsp.pause_gate.gain_db
        );
        assert!(
            dsp.post_gain.gain_db <= 1.0,
            "{label} mode MicPostGain must not boost loud room noise (gain_db={:.1})",
            dsp.post_gain.gain_db
        );
        if use_ai {
            assert!(
                dsp.pause_gate.gain_db <= -20.0,
                "AI PauseGate must attenuate loud -32 dBFS HFP room noise pauses (got {:.1} dB)",
                dsp.pause_gate.gain_db
            );
        }

        // 2. Speak over the same loud HFP noise floor: gate must open cleanly.
        let mut opened_on_speech = false;
        for _ in 0..40 {
            let base = idx;
            let mut frame = make_hfp_room_noise(&mut rng, &mut lp, &mut idx);
            add_speech(&mut frame, base);
            let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
            if res.gate_open && res.transmitting {
                opened_on_speech = true;
            }
        }
        assert!(
            opened_on_speech,
            "{label} mode must still open promptly on speech over -32 dBFS HFP background noise"
        );

        // 3. Stop speaking back into the same -32 dBFS HFP room noise: gate must close cleanly.
        let mut still_open_tail = true;
        for _ in 0..100 {
            let frame = make_hfp_room_noise(&mut rng, &mut lp, &mut idx);
            let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
            still_open_tail = res.gate_open || res.transmitting;
        }
        assert!(
            !still_open_tail,
            "{label} mode must close cleanly when speech ends back into -32 dBFS HFP room noise (pg_gain={:.1}, post_db={:.1})",
            dsp.pause_gate.gain_db, last.mic_db
        );
    }
}

#[test]
fn standard_mode_handles_low_rumble_sustained_speech_and_mute_warmup() {
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared.std_noise_suppression.store(true, Ordering::Relaxed);
    shared.auto_sensitivity.store(true, Ordering::Relaxed);
    shared.auto_gain.store(true, Ordering::Relaxed);
    let mut dsp = MicDsp::new();

    // Let WebRTC NS warm up on quiet room silence (with auto_gain ON so `std_warmup_frames` advances).
    let quiet = [0.0005f32; FRAME_SAMPLES];
    for _ in 0..40 {
        dsp.process_frame(&quiet, true, &shared, &mut pcm_out);
    }
    let warmup_before_mute = dsp.std_warmup_frames;
    assert!(warmup_before_mute >= 40);

    // Muting and unmuting without rebuilding APM must NOT reset `std_warmup_frames`.
    shared.muted.store(true, Ordering::Relaxed);
    dsp.process_frame(&quiet, true, &shared, &mut pcm_out);
    shared.muted.store(false, Ordering::Relaxed);
    assert_eq!(
        dsp.std_warmup_frames, warmup_before_mute,
        "reset_idle on mute must not reset Standard-mode APM warmup counter"
    );

    // Sustained 2.0 s speech over heavy 40 Hz rumble (12 dB louder than speech) with auto_gain OFF:
    shared.auto_gain.store(false, Ordering::Relaxed);
    // HPF runs BEFORE `pre_apm_db` so rumble never falsely marks speech as NS-removed noise,
    // and Standard-mode speech freezes the adaptive floor so 2.0 s speech never cuts off on itself.
    let mut open_frames = 0usize;
    let mut open_late_frames = 0usize;
    for f in 0..200 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (f * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
            let rumble_40hz = 0.28 * (std::f32::consts::TAU * 40.0 * t).sin();
            let f0 = 155.0 + 12.0 * (std::f32::consts::TAU * 1.4 * t).sin();
            let voice = (0.35 * (std::f32::consts::TAU * f0 * t).sin()
                + 0.30 * (std::f32::consts::TAU * f0 * 2.0 * t).sin()
                + 0.25 * (std::f32::consts::TAU * f0 * 3.0 * t).sin())
                * 0.08;
            *s = (rumble_40hz + voice).clamp(-0.98, 0.98);
        }
        let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        if res.gate_open {
            open_frames += 1;
            if f >= 150 {
                open_late_frames += 1;
            }
        }
    }
    assert!(
        open_frames >= 160 && open_late_frames >= 45,
        "Standard mode must open cleanly and stay open during 2.0 s speech over 40 Hz rumble (open={open_frames}/200, late={open_late_frames}/50)"
    );
}

#[test]
fn ai_auto_gain_with_200pct_mic_does_not_boost_keyboard_clicks_above_voice() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.auto_sensitivity.store(true, Ordering::Relaxed);
    shared.auto_gain.store(true, Ordering::Relaxed);
    shared.keyboard_filter.store(true, Ordering::Relaxed);
    shared.mic_gain_pct.store(200, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0xCAFE_BABE;

    // Establish normal voice baseline first (0.6 s speech)
    let mut speech_peak_rms = 0.0f32;
    for i in 0..60 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for (j, s) in frame.iter_mut().enumerate() {
            let t = (i * FRAME_SAMPLES + j) as f32 / SAMPLE_RATE as f32;
            *s = 0.06 * (2.0 * std::f32::consts::PI * 190.0 * t).sin()
                + 0.03 * (2.0 * std::f32::consts::PI * 410.0 * t).sin();
        }
        let res = dsp.process_frame(&frame, true, &shared, &mut out);
        if res.transmitting {
            let r = (out.iter().map(|&v| (v as f32 / 32768.0).powi(2)).sum::<f32>() / FRAME_SAMPLES as f32).sqrt();
            speech_peak_rms = speech_peak_rms.max(r);
        }
    }
    assert!(speech_peak_rms > 0.01, "speech must transmit cleanly");

    // 1 s quiet room floor so gate closes cleanly
    for _ in 0..100 {
        let mut floor = [0.0f32; FRAME_SAMPLES];
        for s in &mut floor {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0015;
        }
        let _ = dsp.process_frame(&floor, true, &shared, &mut out);
    }
    let gain_before_typing = dsp.post_gain.gain_db;

    // Repeated mechanical keyboard clicks (10 ms sharp broadband impulses spaced 160 ms apart)
    let mut click_transmitted_rms = 0.0f32;
    for step in 0..80 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for (j, s) in frame.iter_mut().enumerate() {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            if step % 16 == 0 {
                let decay = (-(j as f32) / 140.0).exp();
                *s = u * 0.30 * decay;
            } else {
                *s = u * 0.0015;
            }
        }
        let res = dsp.process_frame(&frame, true, &shared, &mut out);
        if res.gate_open {
            let r = (out.iter().map(|&v| (v as f32 / 32768.0).powi(2)).sum::<f32>() / FRAME_SAMPLES as f32).sqrt();
            click_transmitted_rms = click_transmitted_rms.max(r);
        }
    }
    assert!(
        dsp.post_gain.gain_db <= gain_before_typing + 1.0,
        "keyboard clicks must never pump post_gain upward (before={gain_before_typing:.1} after={:.1})",
        dsp.post_gain.gain_db
    );
    assert!(
        click_transmitted_rms < speech_peak_rms * 0.5,
        "keyboard clicks must stay well below voice (click_rms={click_transmitted_rms:.4} speech_rms={speech_peak_rms:.4})"
    );
}
