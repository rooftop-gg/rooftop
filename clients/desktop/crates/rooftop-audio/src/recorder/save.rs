//! Saving a recording or a clip: Opus, WAV in an emergency, one save at a time.
use super::*;

pub(super) static SAVES_IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

/// Encodes mono `i16` PCM chunks into an Ogg/Opus byte stream using pure-Rust `opus-pure`.
/// When `cancel` flips true mid-encode (e.g. app shutdown), returns `None` immediately so the
/// caller can fall back to an instant sequential WAV dump without losing the recording.
pub fn encode_ogg_opus_mono(
    chunks: &[Vec<i16>],
    sample_rate: u32,
    bitrate_bps: i32,
    application: opus_pure::Application,
    complexity: i32,
) -> Option<Vec<u8>> {
    encode_ogg_opus_mono_cancellable(chunks, sample_rate, bitrate_bps, application, complexity, None)
}

pub(super) fn encode_ogg_opus_mono_cancellable(
    chunks: &[Vec<i16>],
    sample_rate: u32,
    bitrate_bps: i32,
    application: opus_pure::Application,
    complexity: i32,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<u8>> {
    let total_samples: usize = chunks.iter().map(|c| c.len()).sum();
    if total_samples == 0 {
        return None;
    }
    let frame_samples = (sample_rate as usize) / 50; // 20 ms: 320 @ 16 kHz, 960 @ 48 kHz
    let mut enc = opus_pure::OpusEncoder::new(sample_rate as i32, 1, application).ok()?;
    enc.bitrate_bps = bitrate_bps;
    enc.complexity = complexity.clamp(0, 10);
    enc.use_dtx = application == opus_pure::Application::Voip;

    let head = opus_pure::OpusHead::for_encoder(&enc, sample_rate);
    let mut writer = opus_pure::OggOpusWriter::new(Vec::new(), head).ok()?;
    let mut pkt = vec![0u8; opus_pure::MAX_PACKET_BYTES];
    let mut frame_buf = Vec::with_capacity(frame_samples);
    let mut encoded_frames = 0usize;

    for chunk in chunks {
        let mut pos = 0usize;
        while pos < chunk.len() {
            let need = frame_samples - frame_buf.len();
            let take = need.min(chunk.len() - pos);
            frame_buf.extend_from_slice(&chunk[pos..pos + take]);
            pos += take;
            if frame_buf.len() == frame_samples {
                if encoded_frames % 125 == 0 {
                    if let Some(flag) = cancel {
                        if flag.load(Ordering::Relaxed) {
                            return None;
                        }
                    }
                }
                let n = enc.encode_s16(&frame_buf, frame_samples, &mut pkt).ok()?;
                writer.write_packet(&pkt[..n]).ok()?;
                frame_buf.clear();
                encoded_frames += 1;
            }
        }
    }
    if !frame_buf.is_empty() {
        frame_buf.resize(frame_samples, 0);
        let n = enc.encode_s16(&frame_buf, frame_samples, &mut pkt).ok()?;
        writer.write_packet(&pkt[..n]).ok()?;
    }
    writer.finish().ok()
}

/// Write a complete recorded call session to disk as fullband 48 kHz / 48 kbps Ogg/Opus (`{id}.ogg`).
pub fn write_session_opus(
    title: &str,
    session: RecordedSession,
) -> Option<SavedClip> {
    write_session_opus_opts(title, session, &clips_dir(), false)
}

/// Ultra-fast shutdown saver: writes 48 kHz mono WAV sequentially so OS logout/quit never times
/// out waiting for Opus encoding. The saved file plays like any other.
pub fn write_session_wav_emergency(
    title: &str,
    session: RecordedSession,
) -> Option<SavedClip> {
    write_session_wav_in_dir(title, session, &clips_dir())
}

pub(super) fn write_session_wav_in_dir(
    title: &str,
    session: RecordedSession,
    dir: &Path,
) -> Option<SavedClip> {
    let total_samples: usize = session.chunks_48k.iter().map(|c| c.len()).sum();
    if total_samples == 0 {
        return None;
    }
    let data_bytes = u32::try_from(total_samples.saturating_mul(2)).ok()?;
    let riff_size = data_bytes.checked_add(36)?;
    let now_ms = now_epoch_ms();
    let now = now_ms / 1000;
    let id = format!("rec-{now_ms}");
    let _ = std::fs::create_dir_all(dir);
    let path = dir.join(format!("{id}.wav"));

    let file = File::create(&path).ok()?;
    let mut writer = BufWriter::with_capacity(256 * 1024, file);
    writer.write_all(b"RIFF").ok()?;
    writer.write_all(&riff_size.to_le_bytes()).ok()?;
    writer.write_all(b"WAVE").ok()?;
    writer.write_all(b"fmt ").ok()?;
    writer.write_all(&16u32.to_le_bytes()).ok()?;
    writer.write_all(&1u16.to_le_bytes()).ok()?; // PCM
    writer.write_all(&1u16.to_le_bytes()).ok()?; // mono
    writer.write_all(&VOICE_REC_SAMPLE_RATE.to_le_bytes()).ok()?;
    writer.write_all(&(VOICE_REC_SAMPLE_RATE * 2).to_le_bytes()).ok()?;
    writer.write_all(&2u16.to_le_bytes()).ok()?;
    writer.write_all(&16u16.to_le_bytes()).ok()?;
    writer.write_all(b"data").ok()?;
    writer.write_all(&data_bytes.to_le_bytes()).ok()?;

    const IO_SAMPLES: usize = 32_768;
    let mut byte_buf = Vec::with_capacity(IO_SAMPLES * 2);
    for chunk in &session.chunks_48k {
        for sub in chunk.chunks(IO_SAMPLES) {
            byte_buf.clear();
            for &s in sub {
                byte_buf.extend_from_slice(&s.to_le_bytes());
            }
            writer.write_all(&byte_buf).ok()?;
        }
    }
    writer.flush().ok()?;

    let duration_secs = (total_samples as u64 / VOICE_REC_SAMPLE_RATE as u64).max(1);
    Some(SavedClip {
        id,
        title: title.to_string(),
        path: path.to_string_lossy().to_string(),
        duration_secs,
        size_bytes: 44u64 + data_bytes as u64,
        created_at: now,
        is_clip: false,
        has_video: false,
        is_dm: session.is_dm,
        server_url: session.server_url,
        channel_id: session.channel_id,
        channel_name: session.channel_name,
        started_at_ms: session.started_at_ms,
        ended_at_ms: session.ended_at_ms,
        ..Default::default()
    })
}

#[cfg(test)]
pub fn write_session_opus_in_dir(
    title: &str,
    session: RecordedSession,
    dir: &Path,
) -> Option<SavedClip> {
    write_session_opus_opts(title, session, dir, false)
}

pub(super) fn write_session_opus_opts(
    title: &str,
    session: RecordedSession,
    dir: &Path,
    fast_exit: bool,
) -> Option<SavedClip> {
    let total_samples: usize = session.chunks_48k.iter().map(|c| c.len()).sum();
    if total_samples == 0 {
        return None;
    }
    let _ = std::fs::create_dir_all(dir);
    // If app shutdown starts before or during Opus encoding, immediately fall back to a
    // sequential 48 kHz WAV dump so an in-flight recording is NEVER lost on quit.
    let cancel_flag = if fast_exit { None } else { Some(&SHUTDOWN_REQUESTED) };
    let Some(ogg_bytes) = encode_ogg_opus_mono_cancellable(
        &session.chunks_48k,
        VOICE_REC_SAMPLE_RATE,
        MEETING_OPUS_BITRATE_BPS,
        opus_pure::Application::Audio,
        if fast_exit { 0 } else { 4 },
        cancel_flag,
    ) else {
        if SHUTDOWN_REQUESTED.load(Ordering::Relaxed) {
            return write_session_wav_in_dir(title, session, dir);
        }
        return None;
    };

    let now_ms = now_epoch_ms();
    let now = now_ms / 1000;
    let id = format!("rec-{now_ms}");
    let path = dir.join(format!("{id}.ogg"));
    {
        let file = File::create(&path).ok()?;
        let mut writer = BufWriter::with_capacity(256 * 1024, file);
        writer.write_all(&ogg_bytes).ok()?;
        writer.flush().ok()?;
    }

    let duration_secs = (total_samples as u64 / VOICE_REC_SAMPLE_RATE as u64).max(1);
    Some(SavedClip {
        id,
        title: title.to_string(),
        path: path.to_string_lossy().to_string(),
        duration_secs,
        size_bytes: ogg_bytes.len() as u64,
        created_at: now,
        is_clip: false,
        has_video: false,
        is_dm: session.is_dm,
        server_url: session.server_url,
        channel_id: session.channel_id,
        channel_name: session.channel_name,
        started_at_ms: session.started_at_ms,
        ended_at_ms: session.ended_at_ms,
        ..Default::default()
    })
}

/// Encodes mono 48 kHz `i16` PCM into raw 20 ms Opus packets with relative timestamps (ms),
/// used only for the zero-transcode WebM fallback when clipping a remote VP8 stream.
pub fn encode_opus_packets_mono_48k(samples_48k: &[i16]) -> Vec<(u64, Vec<u8>)> {
    if samples_48k.is_empty() {
        return Vec::new();
    }
    const FRAME: usize = (SAMPLE_RATE as usize) / 50; // 960 samples = 20 ms @ 48 kHz
    let Ok(mut enc) = opus_pure::OpusEncoder::new(SAMPLE_RATE as i32, 1, opus_pure::Application::Audio) else {
        return Vec::new();
    };
    enc.bitrate_bps = CLIP_OPUS_BITRATE_BPS;
    enc.complexity = 4;
    let mut pkt = vec![0u8; opus_pure::MAX_PACKET_BYTES];
    let mut out = Vec::with_capacity(samples_48k.len() / FRAME + 1);
    for (idx, chunk) in samples_48k.chunks(FRAME).enumerate() {
        let mut padded;
        let frame = if chunk.len() == FRAME {
            chunk
        } else {
            padded = [0i16; FRAME];
            padded[..chunk.len()].copy_from_slice(chunk);
            &padded[..]
        };
        if let Ok(n) = enc.encode_s16(frame, FRAME, &mut pkt) {
            out.push(((idx as u64) * 20, pkt[..n].to_vec()));
        }
    }
    out
}

/// Write a rolling 48 kHz instant clip as fullband 48 kbps Ogg/Opus (`{id}.ogg`).
pub fn write_instant_clip_opus(title: &str, samples_48k: Vec<i16>) -> Option<SavedClip> {
    if samples_48k.is_empty() {
        return None;
    }
    let total_samples = samples_48k.len();
    let ogg_bytes = encode_ogg_opus_mono(
        &[samples_48k],
        SAMPLE_RATE,
        CLIP_OPUS_BITRATE_BPS,
        opus_pure::Application::Audio,
        4,
    )?;
    let now_ms = now_epoch_ms();
    let now = now_ms / 1000;
    let id = format!("clip-{now_ms}");
    let path = clips_dir().join(format!("{id}.ogg"));
    std::fs::write(&path, &ogg_bytes).ok()?;
    let duration_secs = (total_samples as u64 / SAMPLE_RATE as u64).max(1);
    Some(SavedClip {
        id,
        title: title.to_string(),
        path: path.to_string_lossy().to_string(),
        duration_secs,
        size_bytes: ogg_bytes.len() as u64,
        created_at: now,
        is_clip: true,
        ..Default::default()
    })
}

/// Writes the Ogg/Opus session on a blocking thread, counted so quitting can wait for it.
pub fn spawn_save_session<F>(
    title: String,
    session: RecordedSession,
    done: F,
) where
    F: FnOnce(Option<SavedClip>) + Send + 'static,
{
    struct InFlight;
    impl Drop for InFlight {
        fn drop(&mut self) {
            SAVES_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        }
    }
    SAVES_IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
    let guard = InFlight;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        done(write_session_opus(&title, session));
    });
}

/// Signals any in-flight background Opus save to abort encoding and flush immediately to disk
/// (WAV fallback or already-written `.ogg`), then waits until every save finishes (bounded by `max`).
pub fn wait_for_saves(max: Duration) {
    SHUTDOWN_REQUESTED.store(true, Ordering::SeqCst);
    let until = Instant::now() + max;
    while SAVES_IN_FLIGHT.load(Ordering::SeqCst) > 0 && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Reset the shutdown cancellation flag if a relaunch/exit path aborts and the app stays open.
pub fn clear_shutdown_request() {
    SHUTDOWN_REQUESTED.store(false, Ordering::SeqCst);
}
