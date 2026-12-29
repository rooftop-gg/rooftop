use zenhook_feedback::{Ear, wav};

const RATE: u32 = 48_000;

fn tone(seconds: f32, loud: f32) -> Vec<f32> {
    (0..(seconds * RATE as f32) as usize)
        .map(|i| if i / 100 % 2 == 0 { loud } else { -loud })
        .collect()
}

fn seconds(samples: &[f32]) -> f32 {
    samples.len() as f32 / RATE as f32
}

/// The same sound in buffers of `size`, as a device would give it.
fn hear(ear: &mut Ear, sound: &[f32], size: usize) -> Vec<Vec<f32>> {
    sound.chunks(size).flat_map(|b| ear.hear(b)).collect()
}

#[test]
fn a_sentence_is_found_with_what_came_just_before() {
    // Whatever the buffers of the device are, the sentence is the same.
    let mut found = Vec::new();
    for size in [128, 480, 2048, 9600] {
        let mut ear = Ear::new(RATE, 1);
        assert!(hear(&mut ear, &tone(2.0, 0.002), size).is_empty());
        assert!(!ear.talking());
        assert!(hear(&mut ear, &tone(1.0, 0.2), size).is_empty());
        assert!(ear.talking());
        assert!(
            hear(&mut ear, &tone(0.6, 0.002), size).is_empty(),
            "a breath"
        );
        let ended = hear(&mut ear, &tone(0.4, 0.002), size);
        assert_eq!(ended.len(), 1);
        assert!(!ear.talking());
        found.push(ended[0].len());
        // 0.35 before, 1 said, 0.7 of silence, each to a block of 43 ms.
        assert!(
            (seconds(&ended[0]) - 2.05).abs() < 0.13,
            "{}",
            seconds(&ended[0])
        );
    }
    assert!(found.windows(2).all(|w| w[0] == w[1]), "{found:?}");
}

#[test]
fn a_quiet_voice_is_heard() {
    let mut ear = Ear::new(RATE, 1);
    hear(&mut ear, &tone(1.0, 0.001), 480);
    hear(&mut ear, &tone(0.5, 0.012), 480);
    assert!(ear.talking());
}

#[test]
fn noise_that_lasts_is_not_a_voice() {
    let mut ear = Ear::new(RATE, 1);
    // The floor follows a room that gets louder: 0.007 is under the first threshold,
    // then 0.015 is under 2.6 times the floor.
    hear(&mut ear, &tone(8.0, 0.007), 480);
    hear(&mut ear, &tone(2.0, 0.015), 480);
    assert!(!ear.talking());
    hear(&mut ear, &tone(0.2, 0.1), 480);
    assert!(ear.talking());
}

#[test]
fn a_long_sentence_is_cut_at_fifteen_seconds() {
    let mut ear = Ear::new(RATE, 1);
    let ended = hear(&mut ear, &tone(16.0, 0.2), 480);
    assert_eq!(ended.len(), 1);
    assert!((seconds(&ended[0]) - 15.0).abs() < 0.05);
    assert!(ear.talking(), "the rest is the next sentence");
}

#[test]
fn a_microphone_on_one_side_keeps_its_strength() {
    let mut ear = Ear::new(RATE, 2);
    let right: Vec<f32> = tone(0.5, 0.2).iter().flat_map(|s| [0.0, *s]).collect();
    ear.hear(&right);
    assert!(ear.so_far().iter().skip(4096).all(|s| s.abs() == 0.2));
}

#[test]
fn a_broken_sample_breaks_nothing() {
    let mut ear = Ear::new(RATE, 1);
    ear.hear(&vec![f32::NAN; 4096]);
    assert_eq!(ear.level(), 0.0);
    hear(&mut ear, &tone(0.2, 0.2), 480);
    assert!(ear.talking());
}

fn samples(wav: &[u8]) -> Vec<i16> {
    wav[44..]
        .chunks(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect()
}

#[test]
fn the_wav_is_16_khz_mono_16_bit() {
    let wav = wav(&tone(1.0, 0.5), RATE);
    let int = |at: usize| u32::from_le_bytes(wav[at..at + 4].try_into().unwrap());
    assert_eq!(
        (&wav[..4], &wav[8..16], &wav[36..40]),
        (&b"RIFF"[..], &b"WAVEfmt "[..], &b"data"[..])
    );
    assert_eq!((int(4) as usize, int(40)), (wav.len() - 8, 32_000));
    assert_eq!(
        (int(16), int(20), int(24), int(28), int(32)),
        (16, 1 | (1 << 16), 16_000, 32_000, 2 | (16 << 16))
    );
    assert_eq!(wav.len(), 44 + 32_000);
}

#[test]
fn resampling_takes_the_mean_and_folds_nothing_back() {
    // Three samples make one: their mean, not the first.
    assert_eq!(
        samples(&wav(&[0.0, 0.3, 0.6, 0.9, 0.9, 0.9], RATE)),
        [9830, 29490]
    );
    // A hiss at 16 kHz is inaudible once at 16 kHz. Picking one of three would make it a full hum.
    let hiss: Vec<f32> = (0..4800).map(|i| [1.0, -0.5, -0.5][i % 3]).collect();
    assert!(samples(&wav(&hiss, RATE)).iter().all(|s| s.abs() <= 1));
    // 44.1 kHz does not divide: the length holds, and what is loud never wraps.
    let loud = samples(&wav(&vec![2.0; 44_100], 44_100));
    assert_eq!(loud.len(), 16_000);
    assert!(loud.iter().all(|s| *s == 32_767));
    // A headset at 8 kHz is stretched, and nothing at all is an empty WAV.
    assert_eq!(samples(&wav(&[0.5; 8], 8000)).len(), 16);
    assert_eq!(wav(&[], RATE).len(), 44);
}
