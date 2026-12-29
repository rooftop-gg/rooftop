//! How loud the voice comes out, from a whisper to a shout.

use std::sync::atomic::Ordering;

use crate::{
    audio::{
        FRAME_SAMPLES, SAMPLE_RATE,
        level::power_db,
        shared::AudioShared,
        voice::{MicDsp, denoiser::DFN3_SPEECH_MAX_ATTEN_DB, post_gain::MicPostGain},
    },
    recorder::CallRecorder, sounds::SoundPlayer,
};

#[test]
fn mic_dsp_auto_gain_levels_studio_mic_without_clipping_and_relaxes_dfn3_on_speech() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(true, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];

    // Hot close USB studio condenser mic with realistic pitch-inflected vowel formants:
    // previously webrtc-sys AGC2 slammed +15 dB initial gain and hard-clipped peaks to 0 dBFS.
    // MicPostGain must keep zero clipped samples while relaxing DFN3 from 100 dB pause mode
    // to <= 28 dB on speech.
    let mut clipped_samples = 0usize;
    let mut max_abs = 0i16;
    for f in 0..160 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        let base = f * FRAME_SAMPLES;
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (base + i) as f32 / SAMPLE_RATE as f32;
            let syll = 0.55 + 0.45 * (2.0 * std::f32::consts::PI * 3.2 * t).sin().max(-0.4);
            let f0 = 130.0 + 18.0 * (2.0 * std::f32::consts::PI * 1.1 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [
                (1.0, 0.35),
                (2.0, 0.30),
                (3.0, 0.25),
                (4.0, 0.45),
                (5.0, 0.20),
                (8.0, 0.18),
                (11.0, 0.22),
                (16.0, 0.10),
            ] {
                v += w * (2.0 * std::f32::consts::PI * f0 * h * t).sin();
            }
            *s = (v * 0.32 * syll).clamp(-0.95, 0.95);
        }
        let _ = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        for &s in &pcm_out {
            let a = s.saturating_abs();
            if a > max_abs {
                max_abs = a;
            }
            if a >= 32_700 {
                clipped_samples += 1;
            }
        }
    }
    assert_eq!(
        clipped_samples, 0,
        "post-denoise auto-gain must never hard-clip studio microphones (max_abs={max_abs})"
    );
    assert!(
        dsp.denoiser.last_atten_db <= DFN3_SPEECH_MAX_ATTEN_DB + 0.1,
        "DFN3 must stay at constant warm <= {} dB limit on speech (got {:.1} dB)",
        DFN3_SPEECH_MAX_ATTEN_DB,
        dsp.denoiser.last_atten_db
    );
    assert!(
        dsp.pause_gate.gain_db > -1.0,
        "PauseGate must be fully open during active speech (got {:.1} dB)",
        dsp.pause_gate.gain_db
    );

    // After 500 ms of room silence, PauseGate must smoothly attenuate pauses while DFN3 stays warm <= 25 dB.
    let mut rng: u32 = 0x1357_9BDF;
    for _ in 0..50 {
        let mut floor = [0.0f32; FRAME_SAMPLES];
        for s in &mut floor {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            *s = (((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0) * 0.002;
        }
        let _ = dsp.process_frame(&floor, true, &shared, &mut pcm_out);
    }
    assert!(
        dsp.denoiser.last_atten_db <= DFN3_SPEECH_MAX_ATTEN_DB + 0.1,
        "DFN3 itself must stay at gentle <= 25 dB so word starts never crush"
    );
    assert!(
        dsp.pause_gate.gain_db <= -30.0,
        "PauseGate must smoothly attenuate pauses well below -30 dB (got {:.1} dB, pre_g={:.1}, floor={:.1}, pg_floor={:?}, pg_hang={})",
        dsp.pause_gate.gain_db,
        dsp.pre_gain.gain_db,
        dsp.pre_gain.noise_floor_db,
        dsp.pause_gate.floor_db,
        dsp.pause_gate.hangover,
    );
}

#[test]
fn quiet_headset_and_dynamic_mics_below_minus_45_dbfs_open_and_level_cleanly() {
    // Previously AiPauseGate hard-required `level_db > -45.0` and MicPostGain refused to boost
    // below -45 dBFS, permanently muting any quiet headset or dynamic XLR mic (-55..-46 dBFS).
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0x55AA_1234;
    let mut sample_idx: usize = 0;

    // Prime with 500 ms of very quiet room floor (-72 dBFS).
    for _ in 0..50 {
        let mut floor = [0.0f32; FRAME_SAMPLES];
        for s in &mut floor {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0004;
        }
        let res = dsp.process_frame(&floor, true, &shared, &mut pcm_out);
        assert!(!res.gate_open, "quiet room floor must stay closed");
    }

    // Speak with a quiet dynamic/headset mic around -52 dBFS raw RMS (~0.0025 RMS) for 800 ms.
    let mut opened_at: Option<usize> = None;
    let mut max_post_db = -100.0f32;
    let mut max_pcm = 0i16;
    for f in 0..80 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for s in &mut frame {
            let t = sample_idx as f32 / SAMPLE_RATE as f32;
            let voice = (2.0 * std::f32::consts::PI * 165.0 * t).sin() * 0.0018
                + (2.0 * std::f32::consts::PI * 330.0 * t).sin() * 0.0022
                + (2.0 * std::f32::consts::PI * 660.0 * t).sin() * 0.0016
                + (2.0 * std::f32::consts::PI * 1320.0 * t).sin() * 0.0010;
            *s = voice;
            sample_idx += 1;
        }
        let res = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        if res.gate_open && res.transmitting && opened_at.is_none() {
            opened_at = Some(f);
        }
        if res.mic_db > max_post_db {
            max_post_db = res.mic_db;
        }
        for &s in &pcm_out {
            max_pcm = max_pcm.max(s.saturating_abs());
        }
    }
    assert!(
        opened_at.is_some_and(|f| f <= 12),
        "quiet -52 dBFS voice must open Auto AI gate within 120 ms (opened_at={opened_at:?}, max_post_db={max_post_db:.1})"
    );
    assert!(
        max_post_db > -36.0 && max_pcm > 800,
        "MicPostGain must lift quiet -52 dBFS speech to an audible level (max_post_db={max_post_db:.1}, max_pcm={max_pcm})"
    );

    // Also verify Standard mode (WebRTC NS) detects and boosts the same quiet -52 dBFS mic
    // over a realistic non-zero -72 dBFS room floor (never latching open on the floor itself).
    let shared_std = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared_std.ai_noise_suppression.store(false, Ordering::Relaxed);
    shared_std.std_noise_suppression.store(true, Ordering::Relaxed);
    let mut dsp_std = MicDsp::new();
    for _ in 0..50 {
        let mut floor = [0.0f32; FRAME_SAMPLES];
        for s in &mut floor {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0004;
        }
        let res = dsp_std.process_frame(&floor, true, &shared_std, &mut pcm_out);
        assert!(!res.gate_open, "Standard mode quiet room floor must stay closed");
    }
    let mut std_opened = false;
    let mut std_max_db = -100.0f32;
    for _ in 0..60 {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for s in &mut frame {
            let t = sample_idx as f32 / SAMPLE_RATE as f32;
            *s = (2.0 * std::f32::consts::PI * 180.0 * t).sin() * 0.0020
                + (2.0 * std::f32::consts::PI * 360.0 * t).sin() * 0.0022
                + (2.0 * std::f32::consts::PI * 720.0 * t).sin() * 0.0014;
            sample_idx += 1;
        }
        let res = dsp_std.process_frame(&frame, true, &shared_std, &mut pcm_out);
        if res.gate_open && res.transmitting {
            std_opened = true;
        }
        if res.mic_db > std_max_db {
            std_max_db = res.mic_db;
        }
    }
    assert!(
        std_opened && std_max_db > -38.0,
        "Standard mode must also detect and lift quiet -52 dBFS speech (opened={std_opened}, max_db={std_max_db:.1})"
    );
}

#[test]
fn quiet_voice_recovers_immediately_after_loud_cough_and_works_while_friends_talk() {
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    let mut rng: u32 = 0x9988_7766;
    let mut sample_idx: usize = 0;

    let next_quiet_floor = |rng: &mut u32| -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            *rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((*rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0004; // -72 dBFS quiet room
        }
        f
    };
    let next_quiet_voice = |idx: &mut usize| -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            let t = *idx as f32 / SAMPLE_RATE as f32;
            let syll = 0.65 + 0.35 * (2.0 * std::f32::consts::PI * 3.5 * t).sin().max(-0.3);
            let f0 = 155.0 + 15.0 * (2.0 * std::f32::consts::PI * 1.3 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [(1.0, 0.35), (2.0, 0.30), (3.0, 0.25), (4.0, 0.40), (6.0, 0.20)] {
                v += w * (2.0 * std::f32::consts::PI * f0 * h * t).sin();
            }
            *s = v * 0.0065 * syll; // ~-50 dBFS quiet headset/dynamic voice
            *idx += 1;
        }
        f
    };

    // Case 1: Loud -6 dBFS cough / mic bump followed immediately by quiet -50 dBFS speech.
    // Previously `history_gain_cap` clamped `max_safe_gain` down to -11.8 dB for ~60 seconds!
    let sh = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    let mut dsp = MicDsp::new();
    for _ in 0..40 {
        let floor = next_quiet_floor(&mut rng);
        let _ = dsp.process_frame(&floor, true, &sh, &mut pcm_out);
    }
    // 150 ms loud -6 dBFS cough / mic arm bump
    for _ in 0..15 {
        let mut bump = [0.0f32; FRAME_SAMPLES];
        for s in &mut bump {
            let t = sample_idx as f32 / SAMPLE_RATE as f32;
            *s = (2.0 * std::f32::consts::PI * 240.0 * t).sin() * 0.65;
            sample_idx += 1;
        }
        let _ = dsp.process_frame(&bump, true, &sh, &mut pcm_out);
    }
    // 600 ms brief pause so gate closes after the cough
    for _ in 0..60 {
        let floor = next_quiet_floor(&mut rng);
        let _ = dsp.process_frame(&floor, true, &sh, &mut pcm_out);
    }
    // Now speak quietly at -50 dBFS: must recover and open within 250 ms (never muted for 60 s!).
    let mut opened_after_bump: Option<usize> = None;
    let mut max_db_after_bump = -100.0f32;
    for f in 0..50 {
        let voice = next_quiet_voice(&mut sample_idx);
        let res = dsp.process_frame(&voice, true, &sh, &mut pcm_out);
        if res.gate_open && res.transmitting && opened_after_bump.is_none() {
            opened_after_bump = Some(f);
        }
        if res.mic_db > max_db_after_bump {
            max_db_after_bump = res.mic_db;
        }
    }
    assert!(
        opened_after_bump.is_some_and(|f| f <= 25) && max_db_after_bump > -36.0,
        "quiet -50 dBFS voice must recover promptly after a loud cough/bump (opened={opened_after_bump:?}, max_db={max_db_after_bump:.1})"
    );

    // Case 2: Joining a lively voice call where friends are actively talking / streaming a game
    // (`speaker_rms_x1000 = 120` continuously) with echo cancellation ON (default).
    // Quiet -50 dBFS mic MUST still open and level cleanly in BOTH AI and Standard modes!
    for &(use_ai, use_std, label) in &[(true, false, "AI"), (false, true, "Standard")] {
        let sh_call = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        sh_call.ai_noise_suppression.store(use_ai, Ordering::Relaxed);
        sh_call.std_noise_suppression.store(use_std, Ordering::Relaxed);
        sh_call.echo_cancel.store(true, Ordering::Relaxed);
        sh_call.speaker_rms_x1000.store(120, Ordering::Relaxed);
        let mut dsp_call = MicDsp::new();
        for _ in 0..40 {
            let floor = next_quiet_floor(&mut rng);
            let _ = dsp_call.process_frame(&floor, true, &sh_call, &mut pcm_out);
        }
        let mut opened = false;
        let mut max_db = -100.0f32;
        for _ in 0..60 {
            let voice = next_quiet_voice(&mut sample_idx);
            let res = dsp_call.process_frame(&voice, true, &sh_call, &mut pcm_out);
            if res.gate_open && res.transmitting {
                opened = true;
            }
            if res.mic_db > max_db {
                max_db = res.mic_db;
            }
        }
        assert!(
            opened && max_db > -36.0,
            "quiet -50 dBFS mic must open and level cleanly in {label} mode while friends talk/stream (opened={opened}, max_db={max_db:.1})"
        );
    }
}

#[test]
fn single_calm_agc_avoids_block_stepping_and_honors_ai_suppression_setting() {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(true, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];

    // 1. Feed normal conversational speech (~-22 dBFS RMS) for 1.5 s and verify:
    //    - `MicPostGain` moves calmly (<= 0.10 dB/frame inside normal speech, never 3.5 dB/frame!).
    //    - Continuous `MonoSoftLimiter` never creates abrupt 100 Hz block steps.
    let mut max_gain_step_db = 0.0f32;
    let mut prev_post_gain = dsp.post_gain.gain_db;
    for f in 0..150usize {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        let base = f * FRAME_SAMPLES;
        for (i, s) in frame.iter_mut().enumerate() {
            let t = (base + i) as f32 / SAMPLE_RATE as f32;
            let syll = 0.55 + 0.45 * (2.0 * std::f32::consts::PI * 3.0 * t).sin();
            *s = ((2.0 * std::f32::consts::PI * 160.0 * t).sin() * 0.06
                + (2.0 * std::f32::consts::PI * 320.0 * t).sin() * 0.06
                + (2.0 * std::f32::consts::PI * 640.0 * t).sin() * 0.04)
                * syll;
        }
        let _ = dsp.process_frame(&frame, true, &shared, &mut pcm_out);
        let cur_post = dsp.post_gain.gain_db;
        if f >= 20 {
            max_gain_step_db = max_gain_step_db.max((cur_post - prev_post_gain).abs());
        }
        prev_post_gain = cur_post;
    }
    assert!(
        max_gain_step_db <= 0.11,
        "AGC must move calmly inside normal speech (max_step={max_gain_step_db:.3} dB/frame)"
    );

    // 2. Verify continuous MonoSoftLimiter produces zero frame-boundary gain steps even when
    //    loud peaks cross threshold mid-frame (old per-block `CEILING/peak` stepped at sample 0).
    let mut pg = MicPostGain::new();
    let mut last_out = 0.0f32;
    let mut max_boundary_step = 0.0f32;
    for f in 0..8usize {
        let mut blk = [0.0f32; FRAME_SAMPLES];
        for (i, s) in blk.iter_mut().enumerate() {
            let t = (f * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
            let base = (2.0 * std::f32::consts::PI * 220.0 * t).sin() * 0.45;
            // Inject a single 1.2 peak spike on odd frames at sample 300: old per-block limiter
            // snapped sample 0 down by 35% at the frame boundary; continuous limiter must not!
            *s = if f % 2 == 1 && i == 300 { 1.2 } else { base };
        }
        let level_db = power_db(&blk);
        let _ = pg.process(&mut blk, true, false, level_db);
        if f > 0 {
            let step = (blk[0] - last_out).abs();
            if step > max_boundary_step {
                max_boundary_step = step;
            }
        }
        last_out = blk[FRAME_SAMPLES - 1];
    }
    assert!(
        max_boundary_step < 0.05,
        "continuous limiter must eliminate 100 Hz frame-boundary steps (max_boundary_step={max_boundary_step:.4})"
    );

    // 3. Verify `ai_suppression_db` user setting is actually honored (e.g. 35 dB -> max extra pause = 10 dB).
    shared.ai_suppression_db_x10.store(350, Ordering::Relaxed);
    let silence = [0.0005f32; FRAME_SAMPLES];
    for _ in 0..60 {
        let _ = dsp.process_frame(&silence, true, &shared, &mut pcm_out);
    }
    assert!(
        dsp.pause_gate.gain_db >= -10.5 && dsp.pause_gate.gain_db <= -8.0,
        "ai_suppression_db=35 dB must cap PauseGate extra attenuation at -10 dB (got {:.1} dB)",
        dsp.pause_gate.gain_db
    );
}

#[test]
fn quiet_mic_survives_loud_shout_or_laugh_without_ratcheting_down() {
    // Adversarial regression test: a quiet -52 dBFS XLR/headset user shouting or laughing
    // loudly (-30..-34 dBFS) for ~1 s must NEVER permanently ratchet `voice_ref_db` above
    // their real speaking level or lock out pre-gain / post-gain / open-mic gate.
    let make_speech = |local_idx: &mut usize, scale: f32| -> [f32; FRAME_SAMPLES] {
        let mut frame = [0.0f32; FRAME_SAMPLES];
        for s in &mut frame {
            let t = *local_idx as f32 / SAMPLE_RATE as f32;
            let syll = 0.65 + 0.35 * (2.0 * std::f32::consts::PI * 3.5 * t).sin().max(-0.3);
            let f0 = 152.0 + 16.0 * (2.0 * std::f32::consts::PI * 1.3 * t).sin();
            let mut v = 0.0f32;
            for (h, w) in [
                (1.0, 0.35),
                (2.0, 0.30),
                (3.0, 0.25),
                (4.0, 0.40),
                (6.0, 0.20),
            ] {
                v += w * (2.0 * std::f32::consts::PI * f0 * h * t).sin();
            }
            *s = v * scale * syll;
            *local_idx += 1;
        }
        frame
    };
    let mut rng: u32 = 0xDEAD_BEEF;
    let mut make_floor = || -> [f32; FRAME_SAMPLES] {
        let mut f = [0.0f32; FRAME_SAMPLES];
        for s in &mut f {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            let u = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
            *s = u * 0.0004; // -72 dBFS quiet room
        }
        f
    };

    // Case 1: Established quiet -52 dBFS mic speaks normally, then shouts at -30 dBFS for 1.2 s,
    // pauses 0.6 s, and returns to normal -52 dBFS speech.
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.echo_cancel.store(false, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut pcm_out = [0i16; FRAME_SAMPLES];
    for _ in 0..40 {
        let f = make_floor();
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    let mut idx = 0usize;
    for _ in 0..100 {
        let f = make_speech(&mut idx, 0.0060); // ~-52 dBFS quiet voice
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    // 1.2 s loud shout/laugh at ~-30 dBFS
    idx = 0;
    for _ in 0..120 {
        let f = make_speech(&mut idx, 0.075);
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    assert!(
        dsp.pre_gain.voice.db.is_some_and(|v| v < -44.0)
            && dsp.post_gain.voice.db.is_some_and(|v| v < -44.0),
        "1.2 s shout must not ratchet quiet-mic voice_ref_db into normal-mic band (pre={:?}, post={:?})",
        dsp.pre_gain.voice.db,
        dsp.post_gain.voice.db
    );
    for _ in 0..60 {
        let f = make_floor();
        let _ = dsp.process_frame(&f, true, &shared, &mut pcm_out);
    }
    let mut opened_after_shout = false;
    let mut max_db_after_shout = -100.0f32;
    idx = 0;
    for _ in 0..80 {
        let f = make_speech(&mut idx, 0.0060); // back to normal -52 dBFS
        let res = dsp.process_frame(&f, true, &shared, &mut pcm_out);
        if res.gate_open && res.transmitting {
            opened_after_shout = true;
        }
        max_db_after_shout = max_db_after_shout.max(res.mic_db);
    }
    assert!(
        opened_after_shout && max_db_after_shout > -34.0,
        "quiet -52 dBFS mic must recover cleanly after 1.2 s shout (opened={opened_after_shout}, max_db={max_db_after_shout:.1})"
    );

    // Case 2: Cold-start shout/laugh at -30 dBFS for 1.0 s as the VERY FIRST sound in the call,
    // followed by normal -52 dBFS speech — `voice_ref_db` must adapt back down cleanly!
    let mut dsp2 = MicDsp::new();
    for _ in 0..40 {
        let f = make_floor();
        let _ = dsp2.process_frame(&f, true, &shared, &mut pcm_out);
    }
    idx = 0;
    for _ in 0..100 {
        let f = make_speech(&mut idx, 0.075); // ~-30 dBFS cold-start shout
        let _ = dsp2.process_frame(&f, true, &shared, &mut pcm_out);
    }
    for _ in 0..60 {
        let f = make_floor();
        let _ = dsp2.process_frame(&f, true, &shared, &mut pcm_out);
    }
    let mut cold_opened = false;
    let mut cold_max_db = -100.0f32;
    for chunk in 0..4 {
        idx = 0;
        for _ in 0..100 {
            let f = make_speech(&mut idx, 0.0060); // -52 dBFS normal speech (4 s total)
            let res = dsp2.process_frame(&f, true, &shared, &mut pcm_out);
            if chunk >= 1 && res.gate_open && res.transmitting {
                cold_opened = true;
            }
            if chunk >= 1 {
                cold_max_db = cold_max_db.max(res.mic_db);
            }
        }
    }
    assert!(
        cold_opened && cold_max_db > -34.0 && dsp2.post_gain.voice.db.is_some_and(|v| v < -40.0),
        "quiet -52 dBFS mic must recover even after a cold-start -30 dBFS shout (opened={cold_opened}, max_db={cold_max_db:.1}, post_v={:?}, pre_v={:?})",
        dsp2.post_gain.voice.db,
        dsp2.pre_gain.voice.db
    );

    // Case 3: Normal -22 dBFS user speaks 1.0 s, then lowers OS gain or moves the boom away
    // to -40 dBFS — open-mic gate must still open immediately and level smoothly (never muted!).
    let mut dsp3 = MicDsp::new();
    for _ in 0..40 {
        let f = make_floor();
        let _ = dsp3.process_frame(&f, true, &shared, &mut pcm_out);
    }
    idx = 0;
    for _ in 0..100 {
        let f = make_speech(&mut idx, 0.18); // ~-22 dBFS normal speech
        let _ = dsp3.process_frame(&f, true, &shared, &mut pcm_out);
    }
    for _ in 0..60 {
        let f = make_floor();
        let _ = dsp3.process_frame(&f, true, &shared, &mut pcm_out);
    }
    let mut moved_opened = false;
    let mut moved_max_db = -100.0f32;
    for chunk in 0..2 {
        idx = 0;
        for _ in 0..100 {
            let f = make_speech(&mut idx, 0.025); // ~-40 dBFS after moving boom / lowering OS gain
            let res = dsp3.process_frame(&f, true, &shared, &mut pcm_out);
            if res.gate_open && res.transmitting {
                moved_opened = true;
            }
            if chunk >= 1 {
                moved_max_db = moved_max_db.max(res.mic_db);
            }
        }
    }
    assert!(
        moved_opened && moved_max_db > -32.0,
        "normal -22 dBFS user moving boom / lowering OS gain to -40 dBFS must still open and level cleanly (opened={moved_opened}, max_db={moved_max_db:.1}, post_v={:?}, user_v={:?})",
        dsp3.post_gain.voice.db,
        dsp3.gate.own_voice.db
    );

    // Case 4: Cold-start 450 ms loud -20 dBFS laugh/bump on a quiet -52 dBFS mic (< 700 ms lock
    // window) must NOT lock voice_ref_db at all so normal -52 dBFS speech recovers immediately.
    let mut dsp4 = MicDsp::new();
    for _ in 0..40 {
        let f = make_floor();
        let _ = dsp4.process_frame(&f, true, &shared, &mut pcm_out);
    }
    idx = 0;
    for _ in 0..45 {
        let f = make_speech(&mut idx, 0.22); // ~-20 dBFS brief cold-start laugh
        let _ = dsp4.process_frame(&f, true, &shared, &mut pcm_out);
    }
    for _ in 0..60 {
        let f = make_floor();
        let _ = dsp4.process_frame(&f, true, &shared, &mut pcm_out);
    }
    let mut laugh_opened = false;
    let mut laugh_max_db = -100.0f32;
    idx = 0;
    for _ in 0..80 {
        let f = make_speech(&mut idx, 0.0060); // -52 dBFS quiet voice
        let res = dsp4.process_frame(&f, true, &shared, &mut pcm_out);
        if res.gate_open && res.transmitting {
            laugh_opened = true;
        }
        laugh_max_db = laugh_max_db.max(res.mic_db);
    }
    assert!(
        laugh_opened && laugh_max_db > -34.0,
        "450 ms cold-start -20 dBFS laugh must not lock a quiet -52 dBFS mic (opened={laugh_opened}, max_db={laugh_max_db:.1})"
    );

    // Case 5: Extreme 28 dB drop (-22 dBFS normal speech -> -50 dBFS after OS mic volume drop
    // or silent OS "Default" device swap with no in-app device switch): references MUST walk
    // down automatically so the user is NEVER permanently deadlocked!
    let mut dsp5 = MicDsp::new();
    for _ in 0..40 {
        let f = make_floor();
        let _ = dsp5.process_frame(&f, true, &shared, &mut pcm_out);
    }
    idx = 0;
    for _ in 0..100 {
        let f = make_speech(&mut idx, 0.18); // ~-22 dBFS normal speech
        let _ = dsp5.process_frame(&f, true, &shared, &mut pcm_out);
    }
    assert!(dsp5.pre_gain.voice.db.is_some() && dsp5.gate.own_voice.db.is_some());
    let mut recovered_opened = false;
    let mut recovered_max_db = -100.0f32;
    for chunk in 0..10 {
        idx = 0;
        for _ in 0..100 {
            let f = make_speech(&mut idx, 0.0075); // ~-50 dBFS after OS volume/device drop
            let res = dsp5.process_frame(&f, true, &shared, &mut pcm_out);
            if chunk >= 6 && res.gate_open && res.transmitting {
                recovered_opened = true;
            }
            if chunk >= 6 {
                recovered_max_db = recovered_max_db.max(res.mic_db);
            }
        }
        // Brief 200 ms natural breath pause between sentences so ambient floor stays anchored.
        for _ in 0..20 {
            let f = make_floor();
            let _ = dsp5.process_frame(&f, true, &shared, &mut pcm_out);
        }
    }
    assert!(
        recovered_opened && recovered_max_db > -34.0,
        "extreme 28 dB OS mic volume/device drop (-22 -> -50 dBFS) must recover automatically without permanent deadlock (opened={recovered_opened}, max_db={recovered_max_db:.1}, pre_v={:?}, post_v={:?}, user_v={:?})",
        dsp5.pre_gain.voice.db,
        dsp5.post_gain.voice.db,
        dsp5.gate.own_voice.db
    );
}
