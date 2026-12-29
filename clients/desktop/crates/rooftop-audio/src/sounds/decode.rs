//! Decoding audio: any format, Opus in Ogg or CAF, a waveform for the eye.
use super::*;

pub fn decode_audio_bytes(bytes: &[u8], ext: &str) -> Option<Vec<i16>> {
    let decoded = decode_clip_audio_with_hint(bytes, ext, CLIP_MAX_DECODED_SAMPLES)?;
    Some(clip_to_mono_pcm(&decoded))
}

/// Probe and decode any supported sound format (MP3, MP2, MP1, WAV, OGG Vorbis, OGG/CAF/WebM Opus,
/// FLAC, M4A/AAC/ALAC, WebA/WebM, AIFF, CAF) into mono 48 kHz `i16` PCM.
pub fn decode_audio_bytes_any(bytes: &[u8], ext: &str) -> Option<Vec<i16>> {
    let decoded = decode_clip_audio(bytes, ext)?;
    Some(clip_to_mono_pcm(&decoded))
}

pub(super) fn clip_to_mono_pcm(clip: &DecodedClip) -> Vec<i16> {
    if clip.channels <= 1 {
        return (*clip.samples).clone();
    }
    clip.samples
        .chunks_exact(2)
        .map(|lr| (((lr[0] as i32) + (lr[1] as i32)) / 2) as i16)
        .collect()
}

/// Decode any supported sound file into stereo/mono 48 kHz `i16` PCM + normalized waveform bars.
pub fn decode_clip_audio(bytes: &[u8], ext: &str) -> Option<DecodedClip> {
    decode_clip_audio_bounded(bytes, ext, CLIP_MAX_DECODED_SAMPLES)
}

/// Decode any supported sound file with an explicit decoded-sample ceiling (used so local meeting
/// recordings can seek up to 2 hours while untrusted remote chat attachments stay strictly bounded).
pub fn decode_clip_audio_bounded(bytes: &[u8], ext: &str, max_samples: usize) -> Option<DecodedClip> {
    if bytes.is_empty() || max_samples == 0 {
        return None;
    }
    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();

    // Fast-path 1: RFC 7845 Ogg Opus (.opus, .ogg, .oga) with exact pre-skip, end-trim & gain.
    if bytes.starts_with(b"OggS") && bytes[..bytes.len().min(128)].windows(8).any(|w| w == b"OpusHead") {
        if let Some(clip) = decode_ogg_opus(bytes, max_samples) {
            return Some(clip);
        }
    }

    // Fast-path 2: Apple CAF Opus (.caf).
    if bytes.starts_with(b"caff") {
        if let Some(clip) = decode_caf_opus(bytes, max_samples) {
            return Some(clip);
        }
    }

    // Build ordered probe hint list without duplicates.
    let mut hints: Vec<&str> = Vec::with_capacity(12);
    let mut push_hint = |h: &'static str| {
        if !hints.contains(&h) {
            hints.push(h);
        }
    };
    match clean_ext.as_str() {
        "weba" | "webm" | "mkv" | "mka" => {
            push_hint("webm");
            push_hint("mkv");
        }
        "opus" | "oga" | "ogg" => push_hint("ogg"),
        "aif" | "aiff" => push_hint("aiff"),
        "m4a" | "mp4" => {
            push_hint("m4a");
            push_hint("mp4");
        }
        "mp3" => push_hint("mp3"),
        "mp2" => push_hint("mp2"),
        "mp1" => push_hint("mp1"),
        "wav" => push_hint("wav"),
        "flac" => push_hint("flac"),
        "aac" => push_hint("aac"),
        "caf" => push_hint("caf"),
        _ => {}
    }
    // Always try extensionless magic probe, then common container fallbacks.
    for fallback in ["", "mp3", "wav", "ogg", "webm", "m4a", "flac", "aac", "aiff", "caf"] {
        push_hint(fallback);
    }

    for hint in hints {
        if let Some(clip) = decode_clip_audio_with_hint(bytes, hint, max_samples) {
            return Some(clip);
        }
    }
    None
}

pub(super) fn finalize_decoded_clip(samples: Vec<i16>, channels: u8) -> Option<DecodedClip> {
    let ch = channels.clamp(1, 2) as usize;
    let total_frames = samples.len() / ch;
    if total_frames == 0 {
        return None;
    }
    let usable_len = total_frames * ch;
    let mut trimmed = samples;
    trimmed.truncate(usable_len);
    let duration_ms = ((total_frames as u64) * 1000) / (SAMPLE_RATE as u64);
    let waveform = compute_waveform_peaks(&trimmed, ch);
    Some(DecodedClip {
        samples: Arc::new(trimmed),
        channels: ch as u8,
        meta: ClipMeta {
            duration_ms,
            waveform,
            channels: ch as u8,
        },
    })
}

pub(super) fn compute_waveform_peaks(samples: &[i16], channels: usize) -> [u8; CLIP_WAVEFORM_BARS] {
    let mut bars = [0u8; CLIP_WAVEFORM_BARS];
    let ch = channels.max(1);
    let total_frames = samples.len() / ch;
    if total_frames == 0 {
        return bars;
    }
    let mut raw = [0.0f32; CLIP_WAVEFORM_BARS];
    let mut max_val = 0.0f32;
    for b in 0..CLIP_WAVEFORM_BARS {
        let f0 = (b * total_frames) / CLIP_WAVEFORM_BARS;
        let f1 = (((b + 1) * total_frames) / CLIP_WAVEFORM_BARS).max(f0 + 1).min(total_frames);
        let step = ((f1 - f0) / 512).max(1);
        let mut sq_sum = 0.0f64;
        let mut peak = 0.0f32;
        let mut count = 0usize;
        let mut f = f0;
        while f < f1 {
            let base = f * ch;
            let amp = if ch == 1 {
                (samples[base] as f32 / 32768.0).abs()
            } else {
                (samples[base] as f32 / 32768.0)
                    .abs()
                    .max((samples[base + 1] as f32 / 32768.0).abs())
            };
            if amp > peak {
                peak = amp;
            }
            sq_sum += (amp as f64) * (amp as f64);
            count += 1;
            f += step;
        }
        let rms = if count > 0 {
            (sq_sum / count as f64).sqrt() as f32
        } else {
            0.0
        };
        let energy = (rms * 0.65 + peak * 0.35).sqrt();
        raw[b] = energy;
        if energy > max_val {
            max_val = energy;
        }
    }
    if max_val < 0.005 {
        bars.fill(32);
        return bars;
    }
    for b in 0..CLIP_WAVEFORM_BARS {
        let norm = (raw[b] / max_val).clamp(0.0, 1.0);
        bars[b] = (28.0 + norm * 227.0).round().clamp(28.0, 255.0) as u8;
    }
    bars
}

pub(super) fn push_interleaved_f32_bounded(
    dst: &mut Vec<i16>,
    src_interleaved: &[f32],
    src_channels: usize,
    dst_channels: usize,
    max_samples: usize,
) -> bool {
    let ch_in = src_channels.max(1);
    let ch_out = dst_channels.clamp(1, 2);
    for frame in src_interleaved.chunks_exact(ch_in) {
        if dst.len() + ch_out > max_samples {
            return false;
        }
        if ch_out == 1 {
            let avg = frame.iter().copied().sum::<f32>() / ch_in as f32;
            dst.push((avg.clamp(-1.0, 1.0) * 32767.0) as i16);
        } else if ch_in == 1 {
            let v = (frame[0].clamp(-1.0, 1.0) * 32767.0) as i16;
            dst.push(v);
            dst.push(v);
        } else {
            dst.push((frame[0].clamp(-1.0, 1.0) * 32767.0) as i16);
            dst.push((frame[1].clamp(-1.0, 1.0) * 32767.0) as i16);
        }
    }
    true
}

pub(super) fn decode_ogg_opus(bytes: &[u8], max_samples: usize) -> Option<DecodedClip> {
    let mut reader = opus_pure::OggOpusReader::new(Cursor::new(bytes)).ok()?;
    let head = reader.head().clone();
    decode_opus_packets(head, reader.packets(), max_samples)
}

pub(super) fn decode_caf_opus(bytes: &[u8], max_samples: usize) -> Option<DecodedClip> {
    let mut reader = opus_pure::caf::CafOpusReader::new(Cursor::new(bytes)).ok()?;
    let head = reader.head().clone();
    decode_opus_packets(head, reader.packets(), max_samples)
}

/// Decodes the Opus packets of a file, whatever wraps them, up to the first one that cannot be read.
fn decode_opus_packets<E>(
    head: opus_pure::OpusHead,
    packets: impl Iterator<Item = Result<opus_pure::OggPacket, E>>,
    max_samples: usize,
) -> Option<DecodedClip> {
    let src_ch = (head.channel_count as usize).max(1);
    let dst_ch = src_ch.min(2);
    let mut decoder = head.decoder(SAMPLE_RATE as i32).ok()?;
    let mut trim = opus_pure::Trim::new(&head, SAMPLE_RATE as i32, src_ch).ok()?;
    let mut block = vec![0.0f32; opus_pure::MAX_PACKET_SAMPLES * src_ch];
    let mut out = Vec::new();
    for pkt in packets {
        let Ok(pkt) = pkt else {
            break;
        };
        let Ok(n) = decoder.decode(&pkt.data, opus_pure::MAX_PACKET_SAMPLES, &mut block) else {
            continue;
        };
        let kept = trim.keep(&pkt, &block[..n * src_ch]);
        if !push_interleaved_f32_bounded(&mut out, kept, src_ch, dst_ch, max_samples) {
            break;
        }
    }
    finalize_decoded_clip(out, dst_ch as u8)
}

pub(super) fn decode_symphonia_opus_track(
    format: &mut dyn symphonia::core::formats::FormatReader,
    track_id: u32,
    extra_data: Option<&[u8]>,
    fallback_channels: usize,
    max_samples: usize,
) -> Option<DecodedClip> {
    let (channels, mut pre_skip, gain) = if let Some(ed) = extra_data.filter(|d| d.len() >= 19 && d.starts_with(b"OpusHead")) {
        let ch = (ed[9] as usize).clamp(1, 2);
        let skip = u16::from_le_bytes([ed[10], ed[11]]) as usize;
        let q78 = i16::from_le_bytes([ed[16], ed[17]]);
        let g = if q78 == 0 {
            1.0f32
        } else {
            10.0f32.powf((q78 as f32) / (256.0 * 20.0))
        };
        (ch, skip, g)
    } else {
        (fallback_channels.clamp(1, 2), 0usize, 1.0f32)
    };
    let mut decoder = opus_pure::OpusDecoder::new(SAMPLE_RATE as i32, channels).ok()?;
    let mut block = vec![0.0f32; opus_pure::MAX_PACKET_SAMPLES * channels];
    let mut out = Vec::new();
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }
        let Ok(n) = decoder.decode(packet.buf(), opus_pure::MAX_PACKET_SAMPLES, &mut block) else {
            continue;
        };
        let skip_now = pre_skip.min(n);
        pre_skip -= skip_now;
        let usable = &mut block[skip_now * channels..n * channels];
        if (gain - 1.0).abs() > 1e-4 {
            for s in usable.iter_mut() {
                *s *= gain;
            }
        }
        if !push_interleaved_f32_bounded(&mut out, usable, channels, channels, max_samples) {
            break;
        }
    }
    finalize_decoded_clip(out, channels as u8)
}

pub(super) fn decode_clip_audio_with_hint(bytes: &[u8], ext: &str, max_samples: usize) -> Option<DecodedClip> {
    let cursor = Cursor::new(bytes.to_vec());
    let mss = MediaSourceStream::new(Box::new(cursor), Default::default());
    let mut hint = Hint::new();
    if !ext.is_empty() {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .ok()?;
    let mut format = probed.format;
    // Prefer a decodable audio track (containers like MP4/WebM/MKV often list the video track first).
    let chosen = format.tracks().iter().find_map(|t| {
        if t.codec_params.codec == CODEC_TYPE_NULL {
            return None;
        }
        if t.codec_params.codec == CODEC_TYPE_OPUS {
            return Some((t.id, t.codec_params.clone(), None));
        }
        symphonia::default::get_codecs()
            .make(&t.codec_params, &DecoderOptions::default())
            .ok()
            .map(|dec| (t.id, t.codec_params.clone(), Some(dec)))
    })?;
    let (track_id, track_params, maybe_decoder) = chosen;
    let codec = track_params.codec;
    let src_rate = track_params.sample_rate.unwrap_or(SAMPLE_RATE);
    let src_channels = track_params.channels.map(|c| c.count()).unwrap_or(1).max(1);
    let extra_data = track_params.extra_data.clone();

    if codec == CODEC_TYPE_OPUS {
        return decode_symphonia_opus_track(&mut *format, track_id, extra_data.as_deref(), src_channels, max_samples);
    }

    let mut decoder = maybe_decoder?;
    let mut actual_rate: Option<u32> = None;
    let mut dst_channels: Option<usize> = None;
    let mut max_src_samples: usize = max_samples;
    // Fast path for native 48 kHz sources writes `i16` directly to halve peak RAM;
    // non-48 kHz sources buffer `i16` and resample linearly into bounded 48 kHz `i16`.
    let mut src_i16: Vec<i16> = Vec::new();
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }
        let Ok(decoded) = decoder.decode(&packet) else {
            continue;
        };
        let spec = *decoded.spec();
        let spec_ch = spec.channels.count().max(1);
        let rate = *actual_rate.get_or_insert_with(|| {
            if spec.rate > 0 {
                spec.rate
            } else {
                src_rate.max(1)
            }
        });
        let dst_ch = *dst_channels.get_or_insert_with(|| {
            let ch = spec_ch.min(2);
            max_src_samples = if rate == SAMPLE_RATE {
                max_samples
            } else {
                (((max_samples as u64) * (rate as u64)) / (SAMPLE_RATE as u64))
                    .clamp(ch as u64 * 4096, max_samples as u64) as usize
            };
            ch
        });
        let mut sample_buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sample_buf.copy_interleaved_ref(decoded);
        let samples = sample_buf.samples();
        for frame in samples.chunks_exact(spec_ch) {
            if src_i16.len() + dst_ch > max_src_samples {
                break;
            }
            if dst_ch == 1 {
                let avg = frame.iter().copied().sum::<f32>() / spec_ch as f32;
                src_i16.push((avg.clamp(-1.0, 1.0) * 32767.0) as i16);
            } else if spec_ch == 1 {
                let v = (frame[0].clamp(-1.0, 1.0) * 32767.0) as i16;
                src_i16.push(v);
                src_i16.push(v);
            } else {
                src_i16.push((frame[0].clamp(-1.0, 1.0) * 32767.0) as i16);
                src_i16.push((frame[1].clamp(-1.0, 1.0) * 32767.0) as i16);
            }
        }
        if src_i16.len() + dst_ch > max_src_samples {
            break;
        }
    }

    let dst_channels = dst_channels?;
    let src_rate = actual_rate.unwrap_or(src_rate).max(1);
    let src_frames = src_i16.len() / dst_channels;
    if src_frames == 0 {
        return None;
    }

    let out_i16: Vec<i16> = if src_rate == SAMPLE_RATE {
        src_i16.truncate(max_samples);
        src_i16
    } else {
        let max_out_frames = max_samples / dst_channels;
        let out_frames = (((src_frames as u64 * SAMPLE_RATE as u64) / src_rate.max(1) as u64).max(1) as usize)
            .min(max_out_frames);
        let ratio = src_rate as f64 / SAMPLE_RATE as f64;
        let mut resampled = Vec::with_capacity(out_frames * dst_channels);
        for i in 0..out_frames {
            let pos = i as f64 * ratio;
            let idx = (pos as usize).min(src_frames - 1);
            let next = (idx + 1).min(src_frames - 1);
            let frac = (pos - idx as f64) as f32;
            for c in 0..dst_channels {
                let a = src_i16[idx * dst_channels + c] as f32;
                let b = src_i16[next * dst_channels + c] as f32;
                let v = a * (1.0 - frac) + b * frac;
                resampled.push(v.clamp(-32768.0, 32767.0) as i16);
            }
        }
        resampled
    };

    finalize_decoded_clip(out_i16, dst_channels as u8)
}
