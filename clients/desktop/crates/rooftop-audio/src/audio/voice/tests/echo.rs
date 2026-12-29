//! What the speaker plays does not come back through the microphone.

use livekit::webrtc::native::apm::AudioProcessingModule;
use std::{collections::VecDeque, sync::atomic::Ordering};

use crate::{
    audio::{
        FRAME_SAMPLES, SAMPLE_RATE, level::frame_rms, shared::AudioShared,
        voice::{AEC3_DEFAULT_DELAY_MS, MicDsp, pre_gain::MicPreGain},
    },
    recorder::CallRecorder, sounds::SoundPlayer,
};

#[test]
fn webrtc_apm_cancels_far_end_echo_and_processes_standard_mode() {
    // Test real Google WebRTC AEC3 cancellation with broadband speech-like far-end audio
    // (AEC3's matched-filter delay estimator requires broadband non-periodic energy, just like real voice/games).
    let mut apm = AudioProcessingModule::new(true, true, true, false);
    assert!(apm.set_stream_delay_ms(AEC3_DEFAULT_DELAY_MS).is_ok());
    let mut far_history: VecDeque<[i16; FRAME_SAMPLES]> = VecDeque::new();
    let mut rng: u32 = 0xDEAD_BEEF;
    let mut lp = 0.0f32;
    let mut echo_in_rms = 0.0f64;
    let mut echo_out_rms = 0.0f64;
    for fidx in 0..150usize {
        let mut far = [0i16; FRAME_SAMPLES];
        for (i, dst) in far.iter_mut().enumerate() {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let white = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            lp += 0.25 * (white - lp); // speech-band pink-ish broadband spectrum
            let t = (fidx * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
            let syll = 0.35 + 0.65 * (2.0 * std::f32::consts::PI * 3.7 * t).sin().abs();
            *dst = ((lp * syll * 0.65).clamp(-1.0, 1.0) * 32767.0) as i16;
        }
        far_history.push_back(far);
        let mut far_proc = far;
        assert!(apm.process_reverse_stream(&mut far_proc, SAMPLE_RATE as i32, 1).is_ok());

        let delayed = if far_history.len() > 4 {
            far_history.pop_front().unwrap()
        } else {
            [0i16; FRAME_SAMPLES]
        };
        let mut near = [0i16; FRAME_SAMPLES];
        for (dst, &src) in near.iter_mut().zip(delayed.iter()) {
            *dst = (src as f32 * 0.45) as i16;
        }
        let in_rms = (near.iter().map(|&x| (x as f64).powi(2)).sum::<f64>()
            / FRAME_SAMPLES as f64)
            .sqrt();
        assert!(apm.set_stream_delay_ms(40).is_ok());
        assert!(apm.process_stream(&mut near, SAMPLE_RATE as i32, 1).is_ok());
        let out_rms = (near.iter().map(|&x| (x as f64).powi(2)).sum::<f64>()
            / FRAME_SAMPLES as f64)
            .sqrt();
        if fidx >= 100 {
            echo_in_rms += in_rms;
            echo_out_rms += out_rms;
        }
    }
    assert!(
        echo_out_rms < echo_in_rms * 0.15,
        "WebRTC AEC3 must strongly cancel delayed far-end echo (in={echo_in_rms:.1}, out={echo_out_rms:.1})"
    );

    // Also verify Standard mode (WebRTC built-in NS enabled) runs cleanly.
    let mut apm_std = AudioProcessingModule::new(true, true, true, true);
    let mut frame = [0i16; FRAME_SAMPLES];
    for (i, dst) in frame.iter_mut().enumerate() {
        let t = i as f32 / SAMPLE_RATE as f32;
        *dst = ((2.0 * std::f32::consts::PI * 300.0 * t).sin() * 6000.0) as i16;
    }
    assert!(apm_std.process_stream(&mut frame, SAMPLE_RATE as i32, 1).is_ok());
}

#[test]
fn aec3_cancels_far_end_echo_in_soundboard_mode_without_post_gain_bleed_boost() {
    for &delay_frames in &[4usize, 12usize] {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.ai_noise_suppression.store(false, Ordering::Relaxed);
        shared.std_noise_suppression.store(false, Ordering::Relaxed); // NoiseMode::Off (Soundboard / Music)
        shared.echo_cancel.store(true, Ordering::Relaxed);
        shared.auto_gain.store(true, Ordering::Relaxed);
        shared.speaker_rms_x1000.store(90, Ordering::Relaxed); // Far-end speaker actively talking

        let mut dsp = MicDsp::new();
        let mut pcm_out = [0i16; FRAME_SAMPLES];
        let mut far_history: VecDeque<[i16; FRAME_SAMPLES]> = VecDeque::new();
        let mut rng: u32 = 0xCAFE_BABE;
        let mut lp = 0.0f32;
        let mut echo_in_rms = 0.0f64;
        let mut echo_out_rms = 0.0f64;

        for fidx in 0..180usize {
            let mut far = [0i16; FRAME_SAMPLES];
            for (i, dst) in far.iter_mut().enumerate() {
                rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
                let white = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
                lp += 0.25 * (white - lp);
                let t = (fidx * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
                let syll = 0.35 + 0.65 * (2.0 * std::f32::consts::PI * 3.4 * t).sin().abs();
                *dst = ((lp * syll * 0.65).clamp(-1.0, 1.0) * 32767.0) as i16;
            }
            far_history.push_back(far);
            dsp.feed_far_end(&mut far);

            let delayed = if far_history.len() > delay_frames {
                far_history.pop_front().unwrap()
            } else {
                [0i16; FRAME_SAMPLES]
            };
            let mut near_f32 = [0.0f32; FRAME_SAMPLES];
            for (dst, &s) in near_f32.iter_mut().zip(delayed.iter()) {
                *dst = (s as f32 / 32768.0) * 0.35;
            }
            let in_rms = (near_f32.iter().map(|&x| (x as f64).powi(2)).sum::<f64>()
                / FRAME_SAMPLES as f64)
                .sqrt();
            let _ = dsp.process_frame(&near_f32, true, &shared, &mut pcm_out);
            let out_rms = (pcm_out
                .iter()
                .map(|&x| (x as f64 / 32768.0).powi(2))
                .sum::<f64>()
                / FRAME_SAMPLES as f64)
                .sqrt();
            if fidx >= 120 {
                echo_in_rms += in_rms;
                echo_out_rms += out_rms;
            }
        }
        assert!(
            echo_out_rms < echo_in_rms * 0.20,
            "AEC3 in Soundboard mode must cancel echo at {} ms delay (in={echo_in_rms:.4}, out={echo_out_rms:.4})",
            delay_frames * 10
        );
    }
}

#[test]
fn warm_aec3_stays_converged_while_muted_with_zero_mic_leak() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared.std_noise_suppression.store(false, Ordering::Relaxed);
    shared.echo_cancel.store(true, Ordering::Relaxed);
    shared.auto_gain.store(false, Ordering::Relaxed);
    shared.muted.store(true, Ordering::Relaxed);

    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut far_history: VecDeque<[i16; FRAME_SAMPLES]> = VecDeque::new();
    let mut rng: u32 = 0x1234_ABCD;
    let mut lp = 0.0f32;

    // Run 120 frames (1.2 s) WHILE MUTED: output must stay 100% digital zero, yet AEC3
    // converges in the background so unmuting has immediate echo suppression on frame 0!
    for fidx in 0..140usize {
        if fidx == 120 {
            shared.muted.store(false, Ordering::Relaxed);
        }
        let mut far = [0i16; FRAME_SAMPLES];
        for (i, dst) in far.iter_mut().enumerate() {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let w = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            lp += 0.25 * (w - lp);
            let t = (fidx * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
            let syll = 0.4 + 0.6 * (2.0 * std::f32::consts::PI * 3.1 * t).sin().abs();
            *dst = ((lp * syll * 0.65).clamp(-1.0, 1.0) * 32767.0) as i16;
        }
        far_history.push_back(far);
        assert!(dsp.will_run_apm(&shared), "AEC3 must stay fed while muted");
        dsp.feed_far_end(&mut far);
        let delayed = if far_history.len() > 4 {
            far_history.pop_front().unwrap()
        } else {
            [0i16; FRAME_SAMPLES]
        };
        let mut near = [0.0f32; FRAME_SAMPLES];
        for (dst, &s) in near.iter_mut().zip(delayed.iter()) {
            *dst = (s as f32 / 32768.0) * 0.35;
        }
        let _ = dsp.process_frame(&near, true, &shared, &mut pcm_out);
        if fidx < 120 {
            assert!(
                pcm_out.iter().all(|&s| s == 0),
                "muted frame {fidx} must NEVER leak any audio"
            );
        } else if fidx >= 125 {
            let in_rms = frame_rms(&near);
            let out_rms = (pcm_out
                .iter()
                .map(|&s| (s as f32 / 32768.0).powi(2))
                .sum::<f32>()
                / FRAME_SAMPLES as f32)
                .sqrt();
            assert!(
                out_rms < in_rms * 0.25,
                "unmuting after warm AEC3 must suppress echo immediately on frame {fidx} (in={in_rms:.4}, out={out_rms:.4})"
            );
        }
    }
}

#[test]
fn headset_bleed_and_residual_echo_stay_blocked_and_unboosted_after_normal_speech() {
    // Regression test for Rooftop 1158 headset-bleed amplification:
    // After a normal user speaks (~-22 dBFS) and listens silently for 15 seconds, acoustic
    // bleed from their headset (YouTube/game/friends at -52..-46 dBFS) must NOT be boosted
    // by MicPreGain/MicPostGain, must NOT open the open-mic gate, and must leave zero limiter
    // overload hits when the user speaks again.
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(true, Ordering::Relaxed);
    shared.auto_sensitivity.store(true, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0x5150_CAFE;
    let mut sample_idx: usize;

    // Realistic speech-like waveform matching DFN3's vowel formant/pitch modulation model
    // (same family as `mic_dsp_auto_gain_levels_studio_mic` & `quiet_voice_recovers`).
    let make_speech = |local_idx: &mut usize, base_f0: f32, scale: f32| -> [f32; FRAME_SAMPLES] {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for s in &mut frame {
            let t = *local_idx as f32 / SAMPLE_RATE as f32;
            let syll = 0.65 + 0.35 * (2.0 * std::f32::consts::PI * 3.5 * t).sin().max(-0.3);
            let f0 = base_f0 + 18.0 * (2.0 * std::f32::consts::PI * 1.3 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [
                (1.0, 0.35),
                (2.0, 0.30),
                (3.0, 0.25),
                (4.0, 0.45),
                (5.0, 0.20),
                (8.0, 0.18),
                (11.0, 0.16),
            ] {
                v += w * (2.0 * std::f32::consts::PI * f0 * h * t).sin();
            }
            *s = v * scale * syll;
            *local_idx += 1;
        }
        frame
    };
    let make_floor = |rng: &mut u32| -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            *rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((*rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0004; // -72 dBFS quiet room
        }
        f
    };

    // 1. User speaks normally (~-22 dBFS) for 1.0 s.
    sample_idx = 0;
    for _ in 0..100 {
        let f = make_speech(&mut sample_idx, 135.0, 0.16);
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    assert!(
        dsp.gate.own_voice.db.is_some()
            && dsp.pre_gain.voice.db.is_some()
            && dsp.post_gain.voice.db.is_some(),
        "normal 1 s speech must establish user voice references (user_v={:?}, pre_v={:?}, post_v={:?})",
        dsp.gate.own_voice.db,
        dsp.pre_gain.voice.db,
        dsp.post_gain.voice.db
    );

    // 2. User listens silently for 15.0 s on full MicDsp (and verify directly on MicPreGain
    //    over 5 full minutes = 30,000 frames that standby gain NEVER drifts up during silence!).
    for _ in 0..1500 {
        let f = make_floor(&mut rng);
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    assert!(
        dsp.pre_gain.gain_db <= 0.5,
        "MicPreGain must stay at 0 dB standby during silent listening on a normal mic (got {:.1} dB)",
        dsp.pre_gain.gain_db
    );
    let mut long_idle_pre = MicPreGain::new();
    sample_idx = 0;
    for _ in 0..100 {
        let mut f = make_speech(&mut sample_idx, 135.0, 0.16);
        let _ = long_idle_pre.process(&mut f, false, false);
    }
    for _ in 0..30_000 {
        let mut f = make_floor(&mut rng);
        let _ = long_idle_pre.process(&mut f, false, false);
    }
    assert!(
        long_idle_pre.gain_db <= 0.5 && long_idle_pre.voice.db.is_some_and(|v| v >= -28.0),
        "5 minutes of silent listening must NEVER erode normal-mic standby protection (gain_db={:.1}, ref={:?})",
        long_idle_pre.gain_db,
        long_idle_pre.voice.db
    );

    // 3. Speech-like headset bleed arrives at -57 dBFS (closed-back YouTube/game with
    //    far_active=false) then -46 dBFS (open-back / Rooftop far-end echo with far_active=true).
    //    Must NEVER boost or open the gate — even for sustained multi-second bleed.
    let post_gain_before_bleed = dsp.post_gain.gain_db;
    let mut bleed_tx_frames = 0usize;
    for &(scale, far_rms, label) in &[
        (0.0028f32, 0u32, "-57 dBFS YouTube/game bleed"),
        (0.0100f32, 120u32, "-46 dBFS Rooftop far-end bleed"),
    ] {
        shared.speaker_rms_x1000.store(far_rms, Ordering::Relaxed);
        sample_idx = 0;
        for _ in 0..150 {
            let f = make_speech(&mut sample_idx, 195.0, scale);
            let res = dsp.process_frame(&f, true, &shared, &mut pcm_out);
            if res.gate_open || res.transmitting {
                bleed_tx_frames += 1;
            }
        }
        let gain_delta = dsp.post_gain.gain_db - post_gain_before_bleed;
        assert!(
            gain_delta <= 0.1 && dsp.post_gain.gain_db <= 6.0,
            "MicPostGain must never boost {label} on a normal mic (gain_db={:.1}, delta={gain_delta:+.2})",
            dsp.post_gain.gain_db
        );
    }
    assert_eq!(
        bleed_tx_frames, 0,
        "headset bleed must stay 100% blocked from opening or transmitting (leaked {bleed_tx_frames} frames, post_gain={:.1} dB, pre_gain={:.1} dB)",
        dsp.post_gain.gain_db, dsp.pre_gain.gain_db
    );

    // 4. User resumes normal speech (-22 dBFS): must open promptly with ZERO limiter overload hits.
    shared.speaker_rms_x1000.store(0, Ordering::Relaxed);
    shared.mic_limiter_hits.store(0, Ordering::Relaxed);
    let mut reopened_at: Option<usize> = None;
    sample_idx = 0;
    for fidx in 0..60 {
        let f = make_speech(&mut sample_idx, 135.0, 0.16);
        let res = dsp.process_frame(&f, true, &shared, &mut pcm_out);
        if res.gate_open && res.transmitting && reopened_at.is_none() {
            reopened_at = Some(fidx);
        }
    }
    let lim_hits = shared.mic_limiter_hits.load(Ordering::Relaxed);
    assert!(
        reopened_at.is_some_and(|f| f <= 8),
        "normal voice must reopen immediately after silent listening + bleed (reopened_at={reopened_at:?})"
    );
    assert_eq!(
        lim_hits, 0,
        "resuming normal speech after headset bleed must produce zero limiter slam hits (got {lim_hits})"
    );

    // 5. Also verify Standard mode (WebRTC NS) blocks both -57 dBFS YouTube bleed and
    //    -46 dBFS Rooftop far-end bleed after normal speech.
    let shared_std = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared_std.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared_std.std_noise_suppression.store(true, Ordering::Relaxed);
    shared_std.echo_cancel.store(false, Ordering::Relaxed);
    let mut dsp_std = MicDsp::new();
    for _ in 0..40 {
        let f = make_floor(&mut rng);
        let _ = dsp_std.process_frame(&f, true, &shared_std, &mut pcm_out);
    }
    sample_idx = 0;
    for _ in 0..100 {
        let f = make_speech(&mut sample_idx, 135.0, 0.16);
        let _ = dsp_std.process_frame(&f, true, &shared_std, &mut pcm_out);
    }
    assert!(
        dsp_std.post_gain.voice.db.is_some() && dsp_std.gate.own_voice.db.is_some(),
        "Standard mode normal speech must establish voice references (post_v={:?}, user_v={:?})",
        dsp_std.post_gain.voice.db,
        dsp_std.gate.own_voice.db
    );
    for _ in 0..200 {
        let f = make_floor(&mut rng);
        let _ = dsp_std.process_frame(&f, true, &shared_std, &mut pcm_out);
    }
    let std_gain_before = dsp_std.post_gain.gain_db;
    let mut std_bleed_tx = 0usize;
    for &(scale, far_rms) in &[(0.0028f32, 0u32), (0.0100f32, 120u32)] {
        shared_std.speaker_rms_x1000.store(far_rms, Ordering::Relaxed);
        sample_idx = 0;
        for _ in 0..120 {
            let f = make_speech(&mut sample_idx, 195.0, scale);
            let res = dsp_std.process_frame(&f, true, &shared_std, &mut pcm_out);
            if res.gate_open || res.transmitting {
                std_bleed_tx += 1;
            }
        }
    }
    assert!(
        std_bleed_tx == 0 && (dsp_std.post_gain.gain_db - std_gain_before) <= 0.1,
        "Standard mode must also block and never boost headset bleed (tx={std_bleed_tx}, gain_delta={:+.2})",
        dsp_std.post_gain.gain_db - std_gain_before
    );
}
