use super::*;

#[test]
fn decodes_bundled_mp3_cues_and_soundbox_cleanly() {
    let player = SoundPlayer::new();
    for cue in ["join", "enter", "leave", "out", "message", "chat", "mention", "wizz"] {
        let pcm = player
            .get_or_decode(cue)
            .unwrap_or_else(|| panic!("embedded cue '{cue}' must decode cleanly"));
        assert!(
            pcm.len() >= (SAMPLE_RATE as usize) / 8,
            "embedded cue '{cue}' decoded too short ({} samples)",
            pcm.len()
        );
        let energy: f64 = pcm.iter().map(|&s| (s as f64) * (s as f64)).sum();
        assert!(energy > 1e5, "embedded cue '{cue}' must be audible");
    }
    assert!(cue_trim("chat") >= 0.75, "room chat cue trim must be clearly audible");
    assert!(cue_trim("message") >= 0.70, "DM message cue trim must be clearly audible");
    assert!(cue_trim("mention") >= 0.80, "mention cue trim must stand out");
    for st in SOUNDBOX_STARTERS {
        let key = format!("box/{}", st.id);
        let pcm = player
            .get_or_decode(&key)
            .unwrap_or_else(|| panic!("embedded soundbox starter '{key}' must decode cleanly"));
        assert!(
            pcm.len() >= (SAMPLE_RATE as usize) / 4,
            "embedded soundbox starter '{key}' decoded too short ({} samples)",
            pcm.len()
        );
        let energy: f64 = pcm.iter().map(|&s| (s as f64) * (s as f64)).sum();
        assert!(energy > 1e6, "embedded soundbox starter '{key}' must be audible");
    }
    let kick = player.get_or_decode("kick").expect("kick sniper MP3 cue must decode cleanly");
    assert!(
        kick.len() >= (SAMPLE_RATE as usize) * 8 / 10,
        "kick sniper cue decoded too short ({} samples)",
        kick.len()
    );
    let energy: f64 = kick.iter().map(|&s| (s as f64) * (s as f64)).sum();
    assert!(energy > 1e6, "kick sniper cue must be audible");

    let ban = player.get_or_decode("ban").expect("ban bomb MP3 cue must decode cleanly");
    assert!(
        ban.len() >= (SAMPLE_RATE as usize) * 2,
        "ban bomb cue decoded too short ({} samples)",
        ban.len()
    );
    let ban_energy: f64 = ban.iter().map(|&s| (s as f64) * (s as f64)).sum();
    assert!(ban_energy > 1e6, "ban bomb cue must be audible");
}

#[test]
fn encode_soundbox_wav_produces_valid_5s_capped_wav_under_server_limit() {
    let mp3 = SOUND_ASSETS
        .iter()
        .find(|(k, _)| *k == "box/airhorn")
        .map(|(_, b)| *b)
        .unwrap();
    let wav = encode_soundbox_wav(mp3, "mp3").expect("should transcode mp3 to soundbox wav");
    assert!(wav.len() > 44 && wav.len() <= 520_000);
    assert_eq!(&wav[0..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    let roundtrip = decode_audio_bytes(&wav, "wav").expect("encoded wav must decode cleanly");
    assert!(roundtrip.len() >= (SAMPLE_RATE as usize) / 10);
    assert!(roundtrip.len() <= (SAMPLE_RATE as usize) * 5);
}

#[test]
fn encode_soundbox_wav_rejects_noise_floor_with_silent_code_and_accepts_quiet_clip() {
    let make_mono_wav = |amp: f32, frames: usize| -> Vec<u8> {
        let data_bytes = (frames * 2) as u32;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
        wav.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for i in 0..frames {
            let t = i as f32 / SAMPLE_RATE as f32;
            let s = ((std::f32::consts::TAU * 440.0 * t).sin() * amp * 32767.0).round() as i16;
            wav.extend_from_slice(&s.to_le_bytes());
        }
        wav
    };
    let frames = SAMPLE_RATE as usize / 2;
    // Pure dither/noise floor (0.001 < 0.0015) must fail with stable SOUND_SILENT_CODE.
    let noise_wav = make_mono_wav(0.001, frames);
    assert_eq!(encode_soundbox_wav(&noise_wav, "wav").unwrap_err(), SOUND_SILENT_CODE);
    // Legitimately quiet clip (0.002 >= 0.0015) must encode cleanly.
    let quiet_wav = make_mono_wav(0.002, frames);
    assert!(encode_soundbox_wav(&quiet_wav, "wav").is_ok());
}

#[test]
fn soundbox_queue_is_isolated_from_ui_cues_and_stops_cleanly() {
    let player = SoundPlayer::new();
    player.play_cue("join", 0.8);
    player.play_soundbox_cue("box/airhorn", 0.8);
    assert!(player.is_soundbox_playing());

    player.stop_soundbox();
    assert!(!player.is_soundbox_playing());

    // Stopping Soundbox must leave active UI cues intact.
    let mut block = vec![0.0f32; 4800];
    player.pull_block(&mut block);
    let energy: f32 = block.iter().map(|s| s * s).sum();
    assert!(energy > 1e-4, "UI cue must continue playing after stop_soundbox()");
}

fn make_stereo_wav(frames: usize) -> Vec<u8> {
    let data_bytes = (frames * 4) as u32;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36u32 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&2u16.to_le_bytes()); // stereo
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE * 4).to_le_bytes());
    wav.extend_from_slice(&4u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        let t = i as f32 / SAMPLE_RATE as f32;
        let l = ((std::f32::consts::TAU * 440.0 * t).sin() * 0.6 * 32767.0) as i16;
        let r = ((std::f32::consts::TAU * 880.0 * t).sin() * 0.3 * 32767.0) as i16;
        wav.extend_from_slice(&l.to_le_bytes());
        wav.extend_from_slice(&r.to_le_bytes());
    }
    wav
}

fn make_ogg_opus_bytes() -> Vec<u8> {
    let frame = 960usize;
    let ch = 2usize;
    let mut enc = opus_pure::OpusEncoder::new(SAMPLE_RATE as i32, ch, opus_pure::Application::Audio).unwrap();
    let head = opus_pure::OpusHead::for_encoder(&enc, SAMPLE_RATE);
    let mut writer = opus_pure::OggOpusWriter::new(Vec::new(), head).unwrap();
    let mut pkt = vec![0u8; opus_pure::MAX_PACKET_BYTES];
    for blk in 0..25 {
        let mut pcm = vec![0.0f32; frame * ch];
        for i in 0..frame {
            let t = (blk * frame + i) as f32 / SAMPLE_RATE as f32;
            pcm[i * 2] = (std::f32::consts::TAU * 520.0 * t).sin() * 0.5;
            pcm[i * 2 + 1] = (std::f32::consts::TAU * 780.0 * t).sin() * 0.4;
        }
        let n = enc.encode(&pcm, frame, &mut pkt).unwrap();
        writer.write_packet(&pkt[..n]).unwrap();
    }
    writer.finish().unwrap()
}

#[test]
fn decode_clip_audio_handles_mp3_stereo_wav_and_ogg_opus() {
    let leave_mp3 = SOUND_ASSETS
        .iter()
        .find(|(k, _)| *k == "leave")
        .map(|(_, b)| *b)
        .unwrap();
    let mp3_clip = decode_clip_audio(leave_mp3, "mp3").expect("mp3 must decode");
    assert!(mp3_clip.meta.duration_ms >= 150);
    assert!(mp3_clip.meta.waveform.iter().any(|&v| v > 100));

    // Stereo WAV must preserve distinct L/R channels.
    let wav = make_stereo_wav(SAMPLE_RATE as usize / 2);
    let wav_clip = decode_clip_audio(&wav, "wav").expect("stereo wav must decode");
    assert_eq!(wav_clip.channels, 2);
    assert!((wav_clip.meta.duration_ms as i64 - 500).abs() <= 5);
    let lr_diff: f64 = wav_clip
        .samples
        .chunks_exact(2)
        .map(|lr| (lr[0] as f64 - lr[1] as f64).abs())
        .sum();
    assert!(lr_diff > 1e6, "stereo L/R channels must stay distinct");

    // Ogg Opus must decode with .opus, .ogg, and magic-only empty extension.
    let ogg_opus = make_ogg_opus_bytes();
    for ext in ["opus", "ogg", ""] {
        let opus_clip = decode_clip_audio(&ogg_opus, ext)
            .unwrap_or_else(|| panic!("ogg opus must decode with ext='{ext}'"));
        assert_eq!(opus_clip.channels, 2);
        assert!(opus_clip.meta.duration_ms >= 350);
        let energy: f64 = opus_clip.samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
        assert!(energy > 1e6, "ogg opus decoded audio must be audible");
    }

    // Garbage bytes must cleanly return None.
    assert!(decode_clip_audio(b"not-audio-at-all", "mp3").is_none());
}

#[test]
fn decode_clip_audio_handles_all_real_ffmpeg_audio_formats() {
    let has_ffmpeg = std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !has_ffmpeg {
        return;
    }
    let dir = std::env::temp_dir().join(format!("rooftop-audio-fmt-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let encoders = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-encoders"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let ogg_args: &[&str] = if encoders.contains("libvorbis") {
        &["-c:a", "libvorbis", "-q:a", "4"]
    } else {
        &["-c:a", "vorbis", "-strict", "-2", "-b:a", "128k"]
    };
    let cases: &[(&str, &[&str])] = &[
        ("clip.mp3", &["-c:a", "libmp3lame", "-b:a", "128k"]),
        ("clip.wav", &["-c:a", "pcm_s16le"]),
        ("clip.flac", &["-c:a", "flac"]),
        ("clip.ogg", ogg_args),
        ("clip.opus", &["-c:a", "libopus", "-b:a", "64k"]),
        ("clip.weba", &["-f", "webm", "-c:a", "libopus", "-b:a", "64k"]),
        ("clip.m4a", &["-c:a", "aac", "-b:a", "128k"]),
        ("clip.aac", &["-f", "adts", "-c:a", "aac", "-b:a", "128k"]),
        ("clip.aiff", &["-c:a", "pcm_s16be"]),
    ];
    for (fname, enc_args) in cases {
        let path = dir.join(fname);
        let mut cmd = std::process::Command::new("ffmpeg");
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100:duration=0.4",
            "-ac",
            "2",
        ]);
        cmd.args(*enc_args);
        cmd.arg(&path);
        let st = cmd.status().expect("spawn ffmpeg");
        assert!(st.success(), "ffmpeg failed to synthesize {fname}");
        let bytes = std::fs::read(&path).expect("read synthesized audio");
        let ext = fname.rsplit('.').next().unwrap_or("");
        let decoded = decode_clip_audio(&bytes, ext)
            .unwrap_or_else(|| panic!("decode_clip_audio failed for real {fname} ({} bytes)", bytes.len()));
        assert_eq!(decoded.channels, 2, "{fname} must preserve stereo");
        assert!(
            decoded.meta.duration_ms >= 250 && decoded.meta.duration_ms <= 800,
            "{fname} duration_ms={} out of expected range",
            decoded.meta.duration_ms
        );
        let energy: f64 = decoded.samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
        assert!(energy > 1e6, "{fname} decoded audio must be audible (energy={energy})");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn clip_player_play_pause_seek_replay_volume_mute_and_race_safety() {
    let player = SoundPlayer::new();
    let wav = make_stereo_wav(SAMPLE_RATE as usize / 4); // 250 ms
    let clip_a = decode_clip_audio(&wav, "wav").unwrap();
    let clip_b = decode_clip_audio(&wav, "wav").unwrap();

    // Start loading A, then switch to B before A completes: stale A completion must be ignored.
    let gen_a = player.clip_toggle_or_begin_load("https://test/a.wav").unwrap();
    let gen_b = player.clip_toggle_or_begin_load("https://test/b.wav").unwrap();
    assert!(!player.clip_finish_load("https://test/a.wav", gen_a, Ok(clip_a), true));
    assert!(player.clip_finish_load("https://test/b.wav", gen_b, Ok(clip_b), true));
    assert!(player.is_clip_playing());
    assert_eq!(player.clip_snapshot().active_url.as_deref(), Some("https://test/b.wav"));

    // Pull stereo output and verify audible non-identical L/R channels.
    let mut l = vec![0.0f32; 2400];
    let mut r = vec![0.0f32; 2400];
    player.pull_clip_stereo(&mut l, &mut r);
    let el: f32 = l.iter().map(|s| s * s).sum();
    let er: f32 = r.iter().map(|s| s * s).sum();
    assert!(el > 1e-3 && er > 1e-4);

    // Mute zeroes output while still advancing playback; unmute restores it.
    player.clip_toggle_mute();
    l.fill(0.0);
    r.fill(0.0);
    player.pull_clip_stereo(&mut l, &mut r);
    assert_eq!(l.iter().map(|s| s.abs()).sum::<f32>(), 0.0);
    player.clip_toggle_mute();

    // Pause -> toggle again resumes.
    assert!(player.clip_toggle_or_begin_load("https://test/b.wav").is_none());
    assert!(!player.is_clip_playing());
    assert!(player.clip_toggle_or_begin_load("https://test/b.wav").is_none());
    assert!(player.is_clip_playing());

    // Seek to 50%, drain past end, verify auto-stop and replay from 0 on next toggle.
    assert!(player.clip_seek_fraction("https://test/b.wav", 0.5));
    let mut drain_l = vec![0.0f32; SAMPLE_RATE as usize / 2];
    let mut drain_r = vec![0.0f32; SAMPLE_RATE as usize / 2];
    player.pull_clip_stereo(&mut drain_l, &mut drain_r);
    assert!(!player.is_clip_playing());
    assert!(player.clip_toggle_or_begin_load("https://test/b.wav").is_none());
    assert!(player.is_clip_playing());
    assert_eq!(player.clip_snapshot().position_ms, 0);

    player.clip_stop();
    assert!(!player.is_clip_playing());
    assert!(player.clip_snapshot().active_url.is_none());
}

#[test]
fn clip_begin_load_at_coalesces_repeated_drags_while_loading() {
    let player = SoundPlayer::new();
    let url = "https://test/drag-unloaded.wav";
    let first_gen = player.clip_begin_load_at(url, 0.1).expect("first scrub starts one load");
    // Subsequent mouse-move scrubs while loading must NOT spawn extra loads or bump generation.
    for step in 2..=20 {
        let frac = step as f32 / 25.0;
        assert!(
            player.clip_begin_load_at(url, frac).is_none(),
            "scrub step {step} while loading must coalesce"
        );
    }
    // Final pending seek fraction (20/25 = 0.8) must apply cleanly when the single load finishes.
    let wav = make_stereo_wav(SAMPLE_RATE as usize); // 1000 ms
    let clip = decode_clip_audio(&wav, "wav").unwrap();
    assert!(player.clip_finish_load(url, first_gen, Ok(clip), true));
    let snap = player.clip_snapshot();
    assert!(snap.playing);
    assert!(
        (snap.progress - 0.8).abs() < 0.02,
        "expected final coalesced scrub position ~0.8, got {}",
        snap.progress
    );
}

#[test]
fn clip_caches_enforce_strict_memory_and_entry_bounds() {
    let player = SoundPlayer::new();
    // Exceed CLIP_RAW_CACHE_MAX_ENTRIES (16) and verify eviction keeps len <= cap.
    for i in 0..(CLIP_RAW_CACHE_MAX_ENTRIES + 8) {
        player.clip_put_raw(format!("https://test/{i}.mp3"), Arc::new(vec![0u8; 1024]));
    }
    {
        let raw = player.clip_raw_cache.lock();
        assert!(raw.entries.len() <= CLIP_RAW_CACHE_MAX_ENTRIES);
        assert!(raw.total_bytes <= CLIP_RAW_CACHE_MAX_BYTES);
        assert!(raw.entries.contains_key(&format!("https://test/{}.mp3", CLIP_RAW_CACHE_MAX_ENTRIES + 7)));
        assert!(!raw.entries.contains_key("https://test/0.mp3"));
    }

    // Exceed CLIP_RAW_CACHE_MAX_BYTES (24 MiB) with 5 MiB entries and verify total_bytes stays bounded.
    for i in 0..8 {
        player.clip_put_raw(format!("https://big/{i}.wav"), Arc::new(vec![0u8; 5 * 1024 * 1024]));
    }
    {
        let raw = player.clip_raw_cache.lock();
        assert!(raw.total_bytes <= CLIP_RAW_CACHE_MAX_BYTES);
    }

    // Exceed CLIP_META_CACHE_MAX_ENTRIES (128) and verify strict cap.
    let meta = ClipMeta {
        duration_ms: 1000,
        waveform: [128u8; CLIP_WAVEFORM_BARS],
        channels: 2,
    };
    for i in 0..(CLIP_META_CACHE_MAX_ENTRIES + 20) {
        player
            .clip_meta_cache
            .lock()
            .insert(format!("https://meta/{i}.mp3"), meta.clone());
    }
    assert!(player.clip_meta_cache.lock().entries.len() <= CLIP_META_CACHE_MAX_ENTRIES);
}

#[test]
fn soundbox_mixes_per_sender_and_stop_soundbox_from_isolates_sender() {
    let player = SoundPlayer::new();
    // Constant positive PCM for sender A and sender B so mixed amplitude is easily verifiable.
    // At volume = 1.0, gain = 0.72:
    //   clip A sample 4000 -> (4000 / 32768) * 0.72 ~= 0.08789
    //   clip B sample 2000 -> (2000 / 32768) * 0.72 ~= 0.04395
    //   both mixed         -> ~0.13184 (below 0.5 soft-limit knee, so exact linear sum)
    let pcm_a = vec![4000i16; 256];
    let pcm_b = vec![2000i16; 256];
    let expected_a = (4000.0f32 / 32768.0) * 0.72;
    let expected_b = (2000.0f32 / 32768.0) * 0.72;

    player.play_soundbox_pcm_from(Some("A"), &pcm_a, 1.0);
    player.play_soundbox_pcm_from(Some("B"), &pcm_b, 1.0);
    assert!(player.is_soundbox_playing());

    // First block: both A and B are mixed together.
    let mut block1 = vec![0.0f32; 64];
    player.pull_block(&mut block1);
    for &s in &block1 {
        assert!(
            (s - (expected_a + expected_b)).abs() < 1e-4,
            "expected mixed A+B sample ~{}, got {s}",
            expected_a + expected_b
        );
    }

    // Stop sender A only: A is silenced immediately while B continues cleanly.
    player.stop_soundbox_from("A");
    assert!(player.is_soundbox_playing());
    let mut block2 = vec![0.0f32; 64];
    player.pull_block(&mut block2);
    for &s in &block2 {
        assert!(
            (s - expected_b).abs() < 1e-4,
            "after stop_soundbox_from(\"A\"), expected only B (~{expected_b}), got {s}"
        );
    }

    // Drain the rest of B and verify playback finishes automatically.
    let mut drain = vec![0.0f32; 200];
    player.pull_block(&mut drain);
    assert!(!player.is_soundbox_playing());
    assert_eq!(drain[199], 0.0);
}

#[test]
fn soundbox_enforces_max_simultaneous_clips_and_stop_all() {
    let player = SoundPlayer::new();
    let pcm = vec![1000i16; 128];
    for i in 0..(MAX_ACTIVE_SOUNDBOX_CLIPS + 5) {
        player.play_soundbox_pcm_from(Some(&format!("u{i}")), &pcm, 0.8);
    }
    assert_eq!(player.soundbox_clips.lock().len(), MAX_ACTIVE_SOUNDBOX_CLIPS);
    player.stop_soundbox();
    assert!(!player.is_soundbox_playing());
}

#[test]
fn soundbox_playback_normalizer_matches_loud_and_quiet_clips_without_clipping() {
    let make_sine_wav = |amp: f32, frames: usize, spike_at: Option<(usize, f32)>| -> Vec<u8> {
        let data_bytes = (frames * 2) as u32;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
        wav.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        for i in 0..frames {
            let t = i as f32 / SAMPLE_RATE as f32;
            let mut v = (std::f32::consts::TAU * 440.0 * t).sin() * amp;
            if let Some((idx, spike)) = spike_at {
                if i == idx {
                    v = spike;
                }
            }
            let s = (v.clamp(-1.0, 1.0) * 32767.0).round() as i16;
            wav.extend_from_slice(&s.to_le_bytes());
        }
        wav
    };

    let measure_active_rms_and_peak = |pcm: &[i16]| -> (f32, f32) {
        let mut sum_sq = 0.0f64;
        let mut active = 0usize;
        let mut peak = 0.0f32;
        for &s in pcm {
            let a = (s as f32 / 32768.0).abs();
            if a > peak {
                peak = a;
            }
            if a >= SOUNDBOX_ACTIVE_THRESH {
                sum_sq += (a as f64) * (a as f64);
                active += 1;
            }
        }
        let rms = if active > 0 {
            (sum_sq / active as f64).sqrt() as f32
        } else {
            0.0
        };
        (rms, peak)
    };

    let player = SoundPlayer::new();
    let frames = SAMPLE_RATE as usize / 2;

    // 1. Loud legacy clip (~-8 dBFS) and quiet clip (~-26 dBFS) must normalize to matching ~-18 dBFS RMS.
    let loud_wav = make_sine_wav(0.55, frames, None);
    let quiet_wav = make_sine_wav(0.065, frames, None);
    let loud_pcm = player
        .decode_and_cache_bytes("file:loud", &loud_wav, "wav")
        .expect("loud wav must decode");
    let quiet_pcm = player
        .decode_and_cache_bytes("file:quiet", &quiet_wav, "wav")
        .expect("quiet wav must decode");

    let (loud_rms, loud_peak) = measure_active_rms_and_peak(&loud_pcm);
    let (quiet_rms, quiet_peak) = measure_active_rms_and_peak(&quiet_pcm);
    assert!(
        (loud_rms - SOUNDBOX_TARGET_RMS).abs() < 0.015,
        "loud clip must be tamed toward -18 dBFS (0.125), got rms={loud_rms:.4}"
    );
    assert!(
        (quiet_rms - SOUNDBOX_TARGET_RMS).abs() < 0.015,
        "quiet clip must be lifted toward -18 dBFS (0.125), got rms={quiet_rms:.4}"
    );
    assert!(
        (loud_rms - quiet_rms).abs() < 0.015,
        "loud ({loud_rms:.4}) and quiet ({quiet_rms:.4}) clips must converge to matching loudness"
    );
    assert!(loud_peak <= SOUNDBOX_PEAK_CEIL + 1e-3 && quiet_peak <= SOUNDBOX_PEAK_CEIL + 1e-3);

    // 2. Quiet clip with a hot transient spike must be true-peak capped at 0.95 without clipping.
    let spiky_wav = make_sine_wav(0.065, frames, Some((1000, 0.85)));
    let spiky_pcm = player
        .decode_and_cache_bytes("file:spiky", &spiky_wav, "wav")
        .expect("spiky wav must decode");
    let (_, spiky_peak) = measure_active_rms_and_peak(&spiky_pcm);
    assert!(
        spiky_peak <= SOUNDBOX_PEAK_CEIL + 1e-3,
        "spiky clip must be peak-capped <= 0.95 without clipping, got peak={spiky_peak:.4}"
    );

    // 3. Near-silent noise floor (< 0.01) must never be amplified.
    let mut noise = vec![100i16; 4096]; // ~0.003 < 0.01
    let gain = normalize_soundbox_pcm(&mut noise);
    assert!((gain - 1.0).abs() < 1e-5, "near-silence must stay at unity gain, got {gain}");
}

#[test]
fn clip_playback_rate_cycles_and_advances_faster() {
    assert_eq!(next_clip_playback_rate(1.0), 1.5);
    assert_eq!(next_clip_playback_rate(1.5), 2.0);
    assert_eq!(next_clip_playback_rate(2.0), 1.0);
    assert_eq!(format_clip_playback_rate(1.0), "1x");
    assert_eq!(format_clip_playback_rate(1.5), "1.5x");
    assert_eq!(format_clip_playback_rate(2.0), "2x");

    let player = SoundPlayer::new();
    assert_eq!(player.clip_playback_rate(), 1.0);
    assert_eq!(player.clip_cycle_playback_rate(), 1.5);
    assert_eq!(player.clip_cycle_playback_rate(), 2.0);
    assert_eq!(player.clip_snapshot().playback_rate, 2.0);
    assert_eq!(player.clip_cycle_playback_rate(), 1.0);
}

#[test]
fn rooftop_sound_pack_resolves_and_decodes_all_ui_cues() {
    let player = SoundPlayer::new();
    assert_eq!(player.pack(), SoundPack::Neutral);
    let ui_cues = [
        "join", "leave", "enter", "out", "mute", "unmute", "deafen", "undeafen",
        "pttOn", "pttOff", "moved", "cut", "back", "shareOn", "shareOff", "shareSwitch",
        "message", "tick", "wizz", "mention", "online", "chat", "ring", "calling",
        "hangup", "kick", "ban",
    ];

    for cue in ui_cues {
        let key = player.resolve_cue_asset_key(cue);
        assert!(key.starts_with("neutral/"));
        let pcm = player.get_or_decode(&key).unwrap();
        assert!(pcm.len() < SAMPLE_RATE as usize * 2 && pcm.iter().any(|v| *v != 0));
    }
    player.set_pack(SoundPack::Rooftop);
    for cue in ui_cues {
        let resolved = player.resolve_cue_asset_key(cue);
        assert!(
            resolved.starts_with("rooftop/"),
            "expected rooftop pack key for {cue}, got {resolved}"
        );
        let pcm = player
            .get_or_decode(&resolved)
            .unwrap_or_else(|| panic!("rooftop cue {resolved} must decode"));
        assert!(!pcm.is_empty(), "rooftop cue {resolved} decoded empty");
    }
    // Switching to Classic resolves base asset keys cleanly.
    player.set_pack(SoundPack::Classic);
    assert_eq!(player.pack(), SoundPack::Classic);
    assert_eq!(player.resolve_cue_asset_key("join"), "join");
    player.set_pack(SoundPack::Rooftop);
    assert_eq!(player.pack(), SoundPack::Rooftop);
    // Soundbox clips stay untouched even when Rooftop UI pack is selected.
    assert_eq!(player.resolve_cue_asset_key("box/airhorn"), "box/airhorn");
    // Distinct audio between Classic and Rooftop join cues.
    let classic_join = player.get_or_decode("join").expect("classic join");
    let rooftop_join = player.get_or_decode("rooftop/join").expect("rooftop join");
    assert_ne!(classic_join.as_slice(), rooftop_join.as_slice());
    // Regression guard: regenerating assets_gen.rs must keep all 7 embedded UI fonts (including Barlow 600 & 700).
    assert!(
        rooftop_core::assets_gen::FONT_ASSETS.len() >= 7,
        "FONT_ASSETS lost embedded UI font faces: found {}",
        rooftop_core::assets_gen::FONT_ASSETS.len()
    );
}

#[test]
fn msn_sound_pack_resolves_and_synthesizes_nostalgic_cues() {
    let player = SoundPlayer::new();
    player.set_pack(SoundPack::Msn);
    assert_eq!(player.pack(), SoundPack::Msn);

    for cue in ["wizz", "message", "chat", "mention", "online", "join", "enter", "leave", "out"] {
        let resolved = player.resolve_cue_asset_key(cue);
        assert_eq!(resolved, format!("msn/{cue}"));
        let pcm = player
            .get_or_decode(&resolved)
            .unwrap_or_else(|| panic!("msn cue {resolved} must synthesize"));
        assert!(pcm.len() > (SAMPLE_RATE as usize) / 10);
        let energy: f64 = pcm.iter().map(|&s| (s as f64) * (s as f64)).sum();
        assert!(energy > 1e6, "msn cue {resolved} must be audible");
    }
    // Non-MSN UI cues cleanly fall back to Rooftop assets.
    assert_eq!(player.resolve_cue_asset_key("mute"), "rooftop/mute");
    assert_eq!(player.resolve_cue_asset_key("box/airhorn"), "box/airhorn");
}
