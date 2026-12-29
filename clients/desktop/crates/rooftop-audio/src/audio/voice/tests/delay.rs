//! What the pause gate costs in delay, and what it takes off the start of words, on recorded speech.
//! `ROOFTOP_SPEECH=mono_48k.f32 cargo test -p rooftop-audio --lib word_starts -- --ignored --nocapture`

use std::sync::atomic::Ordering;

use crate::{
    audio::{FRAME_SAMPLES, level::{frame_rms, rms_to_db}, shared::AudioShared, voice::MicDsp},
    recorder::CallRecorder, sounds::SoundPlayer,
};

fn through_the_chain(input: &[f32]) -> Vec<f32> {
    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.echo_cancel.store(false, Ordering::Relaxed);
    shared.auto_gain.store(false, Ordering::Relaxed);
    let mut dsp = MicDsp::new();
    let mut pcm = [0i16; FRAME_SAMPLES];
    let mut out = Vec::with_capacity(input.len());
    for f in input.chunks_exact(FRAME_SAMPLES) {
        dsp.process_frame(f.try_into().unwrap(), true, &shared, &mut pcm);
        out.extend(pcm.iter().map(|&s| s as f32 / 32768.0));
    }
    out
}

fn db(frame: &[f32]) -> f32 {
    rms_to_db(frame_rms(frame.try_into().unwrap()))
}

fn energy(v: &[f32]) -> f32 {
    v.iter().map(|x| x * x).sum::<f32>()
}

#[test]
#[ignore = "needs a speech recording"]
fn word_starts_and_delay_on_recorded_speech() {
    let raw = std::fs::read(std::env::var("ROOFTOP_SPEECH").unwrap()).unwrap();
    let speech: Vec<f32> = raw.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    // One more second in every pause, for the gate to close fully before the next word.
    let (mut spaced, mut starts, mut quiet) = (Vec::new(), Vec::new(), 0);
    for f in speech.chunks_exact(FRAME_SAMPLES) {
        if db(f) < -45.0 {
            quiet += 1;
        } else {
            if quiet >= 15 {
                spaced.extend([0.0; FRAME_SAMPLES].repeat(100));
                starts.push(spaced.len());
            }
            quiet = 0;
        }
        spaced.extend(f);
    }
    for (gain_db, noise_db) in [(0.0f32, -65.0f32), (-15.0, -65.0), (0.0, -45.0)] {
        let (gain, amp) = (10f32.powf(gain_db / 20.0), 10f32.powf(noise_db / 20.0) * 3.4);
        let clean: Vec<f32> = spaced.iter().map(|s| s * gain).collect();
        let (mut rng, mut lp) = (7u32, 0.0f32);
        let mut noisy: Vec<f32> = clean.iter().map(|s| {
            rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
            lp += 0.3 * ((rng >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0 - lp);
            s + lp * amp
        }).collect();
        // A key struck in the middle of each pause.
        for &a in &starts {
            for i in 0..FRAME_SAMPLES {
                rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
                let white = (rng >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0;
                noisy[a - 40 * FRAME_SAMPLES + i] += white * 0.35 * (-(i as f32) / 140.0).exp();
            }
        }
        let out = through_the_chain(&noisy);
        let lag = (0..4800).step_by(24).max_by_key(|&lag| {
            (clean.iter().zip(&out[lag..]).step_by(7).map(|(a, b)| a * b).sum::<f32>() * 1000.0) as i64
        }).unwrap();
        for ms in [10, 40] {
            let span = ms * 48;
            let mut lost: Vec<f32> = starts.iter().filter(|&&a| a + lag + span < out.len()).map(|&a| {
                // A start is compared with how the same recording comes out once under way.
                10.0 * (energy(&clean[a..a + span]) / energy(&out[a + lag..a + lag + span]).max(1e-12)).log10()
            }).collect();
            lost.sort_by(f32::total_cmp);
            print!("first {ms} ms lose: median {:.2} worst {:.2} dB; ", lost[lost.len() / 2], lost[lost.len() - 1]);
        }
        let pauses: Vec<f32> = starts.iter().map(|&a| db(&out[a - 5 * FRAME_SAMPLES..a - 4 * FRAME_SAMPLES])).collect();
        let keys = starts.iter().map(|&a| {
            out[a - 40 * FRAME_SAMPLES..a - 25 * FRAME_SAMPLES].iter().fold(0.0f32, |m, v| m.max(v.abs()))
        }).fold(0.0f32, f32::max);
        println!("loudest key {:.0} dB; speech {gain_db} dB, noise {noise_db} dB: delay {:.1} ms, {} starts, pauses at {:.0} dB",
            rms_to_db(keys), lag as f32 / 48.0, starts.len(), pauses.iter().sum::<f32>() / pauses.len() as f32);
    }
}
