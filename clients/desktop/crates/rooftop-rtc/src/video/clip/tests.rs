use super::*;
use std::process::Command;
use std::time::Instant;

/// Splits a raw Annex-B H.264 byte stream (from `ffmpeg -f h264`) into individual access units
/// (each starting at SPS/IDR or a non-IDR slice NAL).
fn split_h264_access_units(stream: &[u8]) -> Vec<(bool, Vec<u8>)> {
    let nals = super::super::mp4::split_annex_b_nals(stream);
    let mut aus: Vec<(bool, Vec<u8>)> = Vec::new();
    let mut cur: Vec<u8> = Vec::new();
    let mut cur_key = false;
    let mut cur_has_slice = false;

    for nal in nals {
        if nal.is_empty() {
            continue;
        }
        let nal_type = nal[0] & 0x1F;
        let starts_new_au = matches!(nal_type, 7 | 8 | 9) && cur_has_slice
            || (matches!(nal_type, 1 | 5) && cur_has_slice);
        if starts_new_au && !cur.is_empty() {
            aus.push((cur_key, std::mem::take(&mut cur)));
            cur_key = false;
            cur_has_slice = false;
        }
        if nal_type == 5 {
            cur_key = true;
            cur_has_slice = true;
        } else if nal_type == 1 {
            cur_has_slice = true;
        }
        cur.extend_from_slice(&[0, 0, 0, 1]);
        cur.extend_from_slice(nal);
    }
    if cur_has_slice && !cur.is_empty() {
        aus.push((cur_key, cur));
    }
    aus
}

fn generate_real_h264_annex_b(width: u16, height: u16, fps: u32, secs: u32, gop: u32) -> Option<Vec<u8>> {
    let out = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("testsrc2=size={width}x{height}:rate={fps}:duration={secs}"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-profile:v",
            "baseline",
            "-pix_fmt",
            "yuv420p",
            "-g",
            &gop.to_string(),
            "-keyint_min",
            &gop.to_string(),
            "-threads",
            "1",
            "-x264-params",
            "repeat-headers=1:bframes=0:sliced-threads=0",
            "-f",
            "h264",
            "-",
        ])
        .output()
        .ok()?;
    if !out.status.success() || out.stdout.is_empty() {
        return None;
    }
    Some(out.stdout)
}

#[test]
fn disabled_by_default_buffers_nothing_and_ram_tier_scales_for_low_ram() {
    let clips = VideoClips::default();
    assert!(!clips.is_on(), "video clips must be opt-in / disabled by default");

    let low = memory_tier_for_bytes(8 * 1024 * 1024 * 1024);
    assert!(low.low_ram);
    assert_eq!(low.budget_bytes, LOW_RAM_BUDGET_BYTES);
    assert_eq!(low.kept_ms, LOW_RAM_KEPT_MS);
    assert_eq!(low.longest_ms, LOW_RAM_LONGEST_MS);

    let high = memory_tier_for_bytes(32 * 1024 * 1024 * 1024);
    assert!(!high.low_ram);
    assert_eq!(high.budget_bytes, HIGH_RAM_BUDGET_BYTES);
    assert_eq!(high.kept_ms, KEPT_MS);
    assert_eq!(high.longest_ms, LONGEST_MS);
}

#[test]
fn hard_ram_cap_evicts_oldest_gops_and_keeps_keyframe_start() {
    let sps: &[u8] = &[0x67, 0x42, 0xC0, 0x1E, 0xD9, 0x00, 0xA0, 0x47, 0xFE, 0xC8];
    let pps: &[u8] = &[0x68, 0xCE, 0x3C, 0x80];
    let mut idr = vec![0, 0, 0, 1];
    idr.extend_from_slice(sps);
    idr.extend_from_slice(&[0, 0, 0, 1]);
    idr.extend_from_slice(pps);
    idr.extend_from_slice(&[0, 0, 0, 1, 0x65]);
    idr.resize(128 * 1024, 0xAB); // 128 KB IDR

    let mut delta = vec![0, 0, 0, 1, 0x41];
    delta.resize(64 * 1024, 0xCD); // 64 KB delta

    // 1 MB test budget to prove strict GOP eviction.
    let tier = MemoryTier {
        total_ram_bytes: 8 * 1024 * 1024 * 1024,
        low_ram: true,
        budget_bytes: 1024 * 1024,
        kept_ms: 90_000,
        longest_ms: 30_000,
    };
    let clips = VideoClips::with_tier(tier);
    clips.set_on(true);

    // Push ~5 MB of GOPs (10 GOPs x 512 KB).
    for i in 0..80u64 {
        let is_key = i % 8 == 0;
        let payload = if is_key { &idr } else { &delta };
        clips.push_encoded_frame(
            "peer1",
            EncodedCodec::H264,
            false,
            is_key,
            100,
            0,
            1280,
            720,
            i * 100_000,
            payload,
        );
        assert!(
            clips.buffered_bytes() <= tier.budget_bytes,
            "ring exceeded RAM cap at frame {i}: {} > {}",
            clips.buffered_bytes(),
            tier.budget_bytes
        );
    }

    let held = clips.hold("peer1", Vec::new()).expect("ring has packets");
    assert!(held.packets.first().unwrap().key, "ring must always open on a keyframe");
}

#[test]
fn no_clips_exclusion_erases_existing_ring_and_blocks_future_frames() {
    let clips = VideoClips::default();
    clips.set_on(true);
    let mut idr = vec![0, 0, 0, 1, 0x67, 0x42, 0xC0, 0x1E, 0xD9, 0x00, 0xA0, 0x47, 0xFE, 0xC8];
    idr.extend_from_slice(&[0, 0, 0, 1, 0x68, 0xCE, 0x3C, 0x80, 0, 0, 0, 1, 0x65, 0x88, 0x84]);

    clips.push_encoded_frame("alice", EncodedCodec::H264, false, true, 1, 0, 640, 360, 0, &idr);
    assert!(clips.has_clip_for("alice"));

    clips.set_excluded(HashSet::from(["alice".to_string()]));
    assert!(!clips.has_clip_for("alice"));
    assert!(clips.hold("alice", Vec::new()).is_none());

    clips.push_encoded_frame("alice", EncodedCodec::H264, false, true, 1, 0, 640, 360, 100_000, &idr);
    assert!(!clips.has_clip_for("alice"), "excluded peer frames must never enter ring");
}

#[test]
fn sender_simulcast_selects_highest_layer_and_fails_over_when_stale() {
    let clips = VideoClips::default();
    clips.set_on(true);
    let make_idr = |b: u8| {
        let mut v = vec![0, 0, 0, 1, 0x67, 0x42, 0xC0, 0x1E, 0xD9, 0x00, 0xA0, 0x47, 0xFE, 0xC8];
        v.extend_from_slice(&[0, 0, 0, 1, 0x68, 0xCE, 0x3C, 0x80, 0, 0, 0, 1, 0x65, b]);
        v
    };
    let low_idr = make_idr(0x11);
    let high_idr = make_idr(0x99);
    let low_delta = vec![0, 0, 0, 1, 0x41, 0x11];
    let high_delta = vec![0, 0, 0, 1, 0x41, 0x99];

    // Low layer starts first, then high layer promotes on keyframe.
    clips.push_encoded_frame(OWN, EncodedCodec::H264, true, true, 100, 0, 640, 360, 0, &low_idr);
    clips.push_encoded_frame(OWN, EncodedCodec::H264, true, true, 300, 2, 1920, 1080, 16_000, &high_idr);
    clips.push_encoded_frame(OWN, EncodedCodec::H264, true, false, 100, 0, 640, 360, 33_000, &low_delta);
    clips.push_encoded_frame(OWN, EncodedCodec::H264, true, false, 300, 2, 1920, 1080, 50_000, &high_delta);

    let held = clips.hold(OWN, Vec::new()).unwrap();
    // Low delta at t=33ms must have been ignored; only 3 packets accepted (low_idr, high_idr, high_delta).
    assert_eq!(held.packets.len(), 3);
    assert_eq!(*held.packets.last().unwrap().data.last().unwrap(), 0x99);

    // High layer stalls > 2s -> low layer takes over cleanly on its next keyframe.
    clips.push_encoded_frame(OWN, EncodedCodec::H264, true, true, 100, 0, 640, 360, 2_500_000, &low_idr);
    let held2 = clips.hold(OWN, Vec::new()).unwrap();
    assert_eq!(held2.packets.len(), 4);
    assert_eq!(*held2.packets.last().unwrap().data.last().unwrap(), 0x11);
}

#[test]
fn real_1080p60_h264_zero_transcode_cpu_benchmark_and_ffmpeg_aac_verification() {
    let Some(raw_h264) = generate_real_h264_annex_b(1920, 1080, 60, 3, 60) else {
        eprintln!("[skip] ffmpeg with libx264 not installed");
        return;
    };
    let aus = split_h264_access_units(&raw_h264);
    assert!(aus.len() >= 150, "expected ~180 access units for 3s @ 60fps, got {}", aus.len());

    // Benchmark ingesting 30 seconds of 1080p60 (1800 frames = 10x 3s loop) into VideoClips.
    let clips = VideoClips::with_tier(memory_tier_for_bytes(32 * 1024 * 1024 * 1024));
    clips.set_on(true);

    let t0 = Instant::now();
    let total_frames = 1800usize;
    for i in 0..total_frames {
        let (is_key, ref payload) = aus[i % aus.len()];
        let arrival_us = (i as u64) * 16_667;
        clips.push_encoded_frame(
            "bench",
            EncodedCodec::H264,
            true,
            is_key,
            9001,
            2,
            1920,
            1080,
            arrival_us,
            payload,
        );
    }
    let ingest_elapsed = t0.elapsed();
    let cpu_pct_of_one_core = (ingest_elapsed.as_secs_f64() / 30.0) * 100.0;
    eprintln!(
        "[GATE 1 BENCHMARK] 30s 1080p60 ({total_frames} H.264 frames) ingested in {:.2} ms = {:.3}% of 1 CPU core (buffered {:.2} MB, 0 drops)",
        ingest_elapsed.as_secs_f64() * 1000.0,
        cpu_pct_of_one_core,
        clips.buffered_bytes() as f64 / (1024.0 * 1024.0),
    );
    assert_eq!(clips.frames_buffered.load(Ordering::Relaxed), total_frames as u64);
    assert!(
        cpu_pct_of_one_core < 2.0,
        "Gate 1 failed: zero-transcode ring used {cpu_pct_of_one_core:.2}% of 1 core (must be < 2%)"
    );

    // Build a real 3s MP4 clip with 440 Hz tone audio and verify with ffprobe + ffmpeg decode + tone check!
    let clips3 = VideoClips::with_tier(memory_tier_for_bytes(32 * 1024 * 1024 * 1024));
    clips3.set_on(true);
    for (i, (is_key, payload)) in aus.iter().enumerate() {
        clips3.push_encoded_frame(
            "peer",
            EncodedCodec::H264,
            false,
            *is_key,
            555,
            0,
            1920,
            1080,
            (i as u64) * 16_667,
            payload,
        );
    }
    let audio_440hz: Vec<i16> = (0..(3 * 48_000))
        .map(|i| ((i as f64 * 440.0 * std::f64::consts::TAU / 48_000.0).sin() * 14_000.0) as i16)
        .collect();
    let held = clips3.hold_at("peer", audio_440hz, 3_000).expect("held clip");
    let cut_t0 = Instant::now();
    let cut = held.cut_clip(0, 3_000, MAX_CLIP_BYTES).expect("cut mp4");
    eprintln!(
        "[GATE 1 CUT] 3s 1080p60 H.264+AAC MP4 muxed in {:.2} ms ({} bytes, {}x{})",
        cut_t0.elapsed().as_secs_f64() * 1000.0,
        cut.bytes.len(),
        cut.width,
        cut.height
    );
    assert_eq!(cut.mime, "video/mp4");
    assert_eq!(cut.ext, "mp4");
    assert_eq!((cut.width, cut.height), (1920, 1080));

    // Verify faststart layout (moov before mdat).
    let moov_pos = cut.bytes.windows(4).position(|w| w == b"moov").unwrap();
    let mdat_pos = cut.bytes.windows(4).position(|w| w == b"mdat").unwrap();
    assert!(moov_pos < mdat_pos, "MP4 must be faststart (moov before mdat) for Safari/iOS");

    // Write to temp file and validate with real ffprobe + real ffmpeg decode!
    let tmp = std::env::temp_dir().join(format!("rooftop-clip-gate1-{}.mp4", std::process::id()));
    std::fs::write(&tmp, &cut.bytes).unwrap();
    if let Ok(dump) = std::env::var("ROOFTOP_TEST_MP4_OUT") {
        std::fs::write(&dump, &cut.bytes).unwrap();
    }

    let probe = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,sample_rate,channels",
            "-of",
            "compact=p=0:nk=1",
            tmp.to_str().unwrap(),
        ])
        .output()
        .expect("ffprobe");
    let probe_str = String::from_utf8_lossy(&probe.stdout);
    let probe_err = String::from_utf8_lossy(&probe.stderr);
    assert!(probe.status.success(), "ffprobe failed: {probe_err}");
    assert!(probe_str.contains("h264|video|1920|1080"), "unexpected video stream: {probe_str}");
    assert!(probe_str.contains("aac|audio|48000|1"), "unexpected audio stream: {probe_str}");

    // Strict zero-error full decode of BOTH video and AAC audio streams!
    let decode = Command::new("ffmpeg")
        .args(["-v", "error", "-i", tmp.to_str().unwrap(), "-f", "null", "-"])
        .output()
        .expect("ffmpeg decode");
    let dec_err = String::from_utf8_lossy(&decode.stderr);
    assert!(
        decode.status.success() && dec_err.trim().is_empty(),
        "ffmpeg reported decode errors on MP4: {dec_err}"
    );

    // Decode AAC track back to raw s16le PCM and verify 440 Hz tone fidelity (Goertzel DFT)!
    let pcm_out = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-i",
            tmp.to_str().unwrap(),
            "-vn",
            "-f",
            "s16le",
            "-acodec",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "1",
            "-",
        ])
        .output()
        .expect("ffmpeg audio decode");
    let _ = std::fs::remove_file(&tmp);
    assert!(pcm_out.status.success());
    let decoded: Vec<f64> = pcm_out
        .stdout
        .chunks_exact(2)
        .map(|c| f64::from(i16::from_le_bytes([c[0], c[1]])))
        .collect();
    assert!(decoded.len() > 100_000, "decoded audio too short: {} samples", decoded.len());
    // Skip first 4096 samples (transient/priming) and measure 440 Hz tone energy vs off-band 1000 Hz noise.
    let seg = &decoded[4096..4096 + 48_000];
    let tone_power = |freq: f64| -> f64 {
        let mut re = 0.0;
        let mut im = 0.0;
        for (i, &s) in seg.iter().enumerate() {
            let ph = i as f64 * freq * std::f64::consts::TAU / 48_000.0;
            re += s * ph.cos();
            im += s * ph.sin();
        }
        (re * re + im * im).sqrt() / (seg.len() as f64)
    };
    let sig_440 = tone_power(440.0);
    let noise_1000 = tone_power(1000.0).max(1e-6);
    let snr_db = 20.0 * (sig_440 / noise_1000).log10();
    eprintln!("[GATE 1 AAC] 440Hz amp={sig_440:.1} noise_1000Hz={noise_1000:.2} SNR={snr_db:.1} dB");
    assert!(
        (sig_440 - 7_000.0).abs() < 400.0,
        "440 Hz tone gain mismatch (expected ~7000.0 unity gain for 14000 peak sine): {sig_440}"
    );
    assert!(snr_db > 50.0, "AAC SNR too low: {snr_db:.1} dB");
}

#[test]
fn mid_buffer_resolution_switch_produces_clean_valid_mp4() {
    let (Some(h720), Some(h1080)) = (
        generate_real_h264_annex_b(1280, 720, 30, 2, 30),
        generate_real_h264_annex_b(1920, 1080, 30, 2, 30),
    ) else {
        return;
    };
    let aus720 = split_h264_access_units(&h720);
    let aus1080 = split_h264_access_units(&h1080);

    let clips = VideoClips::with_tier(memory_tier_for_bytes(32 * 1024 * 1024 * 1024));
    clips.set_on(true);
    let mut t_us = 0u64;
    for (is_key, payload) in &aus720 {
        clips.push_encoded_frame("peer", EncodedCodec::H264, false, *is_key, 1, 0, 1280, 720, t_us, payload);
        t_us += 33_333;
    }
    for (is_key, payload) in &aus1080 {
        clips.push_encoded_frame("peer", EncodedCodec::H264, false, *is_key, 1, 0, 1920, 1080, t_us, payload);
        t_us += 33_333;
    }

    let total_ms = t_us / 1_000;
    let held = clips.hold_at("peer", Vec::new(), total_ms).unwrap();
    let cut = held.cut_clip(0, total_ms, MAX_CLIP_BYTES).expect("cut across res switch");
    assert_eq!((cut.width, cut.height), (1920, 1080));

    let tmp = std::env::temp_dir().join(format!("rooftop-clip-resswitch-{}.mp4", std::process::id()));
    std::fs::write(&tmp, &cut.bytes).unwrap();
    let decode = Command::new("ffmpeg")
        .args(["-v", "error", "-i", tmp.to_str().unwrap(), "-f", "null", "-"])
        .output()
        .expect("ffmpeg decode");
    let _ = std::fs::remove_file(&tmp);
    let dec_err = String::from_utf8_lossy(&decode.stderr);
    assert!(
        decode.status.success() && dec_err.trim().is_empty(),
        "resolution-switch MP4 failed ffmpeg decode: {dec_err}"
    );
}

#[test]
fn enforces_max_clip_bytes_cap() {
    let held = made_up(10).unwrap();
    let err = held.cut_clip(0, 10_000, 128).unwrap_err();
    assert!(matches!(err, CutError::TooLarge { max_bytes: 128, .. }));
}
