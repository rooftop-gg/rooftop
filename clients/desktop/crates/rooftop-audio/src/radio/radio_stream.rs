//! The stream itself: its titles inside, reading it, decoding it into the ring.
use super::*;

/// Strips inline Icecast ICY metadata frames at exact `metaint` intervals and parses `StreamTitle='...';`.
pub struct IcyDemuxer {
    pub(super) metaint: usize,
    pub(super) audio_rem: usize,
    pub(super) meta_rem: usize,
    pub(super) reading_len: bool,
    pub(super) meta_buf: Vec<u8>,
}

impl IcyDemuxer {
    pub fn new(metaint: usize) -> Self {
        Self {
            metaint,
            audio_rem: metaint,
            meta_rem: 0,
            reading_len: false,
            meta_buf: Vec::new(),
        }
    }

    /// Demuxes `chunk` into `out_audio`, returning any newly parsed `StreamTitle` (if changed/non-empty).
    pub fn push(&mut self, chunk: &[u8], out_audio: &mut Vec<u8>) -> Option<String> {
        if self.metaint == 0 {
            out_audio.extend_from_slice(chunk);
            return None;
        }
        let mut latest_title: Option<String> = None;
        let mut i = 0;
        while i < chunk.len() {
            if self.reading_len {
                let blocks = chunk[i] as usize;
                i += 1;
                self.reading_len = false;
                if blocks == 0 {
                    self.audio_rem = self.metaint;
                } else {
                    self.meta_rem = blocks * 16;
                    self.meta_buf.clear();
                }
            } else if self.meta_rem > 0 {
                let take = self.meta_rem.min(chunk.len() - i);
                self.meta_buf.extend_from_slice(&chunk[i..i + take]);
                i += take;
                self.meta_rem -= take;
                if self.meta_rem == 0 {
                    if let Some(title) = parse_icy_stream_title(&self.meta_buf) {
                        latest_title = Some(title);
                    }
                    self.meta_buf.clear();
                    self.audio_rem = self.metaint;
                }
            } else {
                let take = self.audio_rem.min(chunk.len() - i);
                out_audio.extend_from_slice(&chunk[i..i + take]);
                i += take;
                self.audio_rem -= take;
                if self.audio_rem == 0 {
                    self.reading_len = true;
                }
            }
        }
        latest_title
    }
}

pub(super) fn parse_icy_stream_title(raw: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(raw);
    let trimmed = text.trim_matches('\0');
    let marker = "StreamTitle='";
    let start = trimmed.find(marker)? + marker.len();
    let rest = &trimmed[start..];
    let end = rest.find("';").or_else(|| rest.rfind('\''))?;
    let title: String = rest[..end]
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(RADIO_TITLE_MAX)
        .collect();
    if title.is_empty() || title == "-" || title == " - " {
        None
    } else {
        Some(title)
    }
}

/// Unseekable blocking `MediaSource` adapter fed by a bounded byte-chunk channel.
pub(super) struct PipeReader {
    pub(super) rx: Mutex<mpsc::Receiver<Vec<u8>>>,
    pub(super) buf: Vec<u8>,
    pub(super) pos: usize,
}

impl PipeReader {
    pub(super) fn new(rx: mpsc::Receiver<Vec<u8>>) -> Self {
        Self {
            rx: Mutex::new(rx),
            buf: Vec::new(),
            pos: 0,
        }
    }
}

impl Read for PipeReader {
    fn read(&mut self, dst: &mut [u8]) -> io::Result<usize> {
        if dst.is_empty() {
            return Ok(0);
        }
        while self.pos >= self.buf.len() {
            match self.rx.lock().recv() {
                Ok(chunk) if !chunk.is_empty() => {
                    self.buf = chunk;
                    self.pos = 0;
                }
                Ok(_) => continue,
                Err(_) => return Ok(0),
            }
        }
        let avail = self.buf.len() - self.pos;
        let n = avail.min(dst.len());
        dst[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

impl Seek for PipeReader {
    fn seek(&mut self, _pos: SeekFrom) -> io::Result<u64> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "live radio stream is not seekable"))
    }
}

impl MediaSource for PipeReader {
    fn is_seekable(&self) -> bool {
        false
    }

    fn byte_len(&self) -> Option<u64> {
        None
    }
}

pub(super) fn format_hint_from_response(content_type: &str, url: &str) -> &'static str {
    let ct = content_type.to_ascii_lowercase();
    if ct.contains("mpeg") || ct.contains("mp3") {
        return "mp3";
    }
    if ct.contains("aac") || ct.contains("mp4") {
        return "aac";
    }
    if ct.contains("ogg") || ct.contains("opus") {
        return "ogg";
    }
    if ct.contains("flac") {
        return "flac";
    }
    let lower = url.to_ascii_lowercase();
    if lower.contains(".aac") || lower.contains(".m4a") {
        "aac"
    } else if lower.contains(".ogg") || lower.contains(".opus") {
        "ogg"
    } else if lower.contains(".flac") {
        "flac"
    } else {
        "mp3"
    }
}

/// Opens an HTTPS radio stream while manually following up to 5 validated redirects,
/// resolving and pinning a verified public `SocketAddr` per hop (eliminating DNS rebinding).
pub(super) async fn open_pinned_radio_response(
    initial_url: &str,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Option<(reqwest::Response, String)> {
    let mut current_url = parse_radio_stream_url(initial_url)?;
    for _hop in 0..=5 {
        if *cancel_rx.borrow() {
            return None;
        }
        let (host, pinned_addr) = tokio::select! {
            _ = cancel_rx.changed() => return None,
            r = resolve_pinned_public_host(&current_url) => r?,
        };
        let client = reqwest::Client::builder()
            .user_agent("Rooftop/1.0")
            .connect_timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .resolve(&host, pinned_addr)
            .build()
            .ok()?;
        let resp = tokio::select! {
            _ = cancel_rx.changed() => return None,
            res = tokio::time::timeout(
                STREAM_READ_TIMEOUT,
                client
                    .get(&current_url)
                    .header("Icy-MetaData", "1")
                    .header("Accept", "*/*")
                    .send(),
            ) => res.ok()?.ok()?,
        };
        if resp.status().is_redirection() {
            let loc = resp.headers().get(reqwest::header::LOCATION)?.to_str().ok()?;
            let base = url::Url::parse(&current_url).ok()?;
            let next = base.join(loc).ok()?;
            current_url = parse_radio_stream_url(next.as_str())?;
            continue;
        }
        if resp.status().is_success() {
            return Some((resp, current_url));
        }
        return None;
    }
    None
}

pub(super) async fn run_radio_session(
    player: Arc<RadioPlayer>,
    session_gen: u64,
    url: String,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let Some(validated_url) = parse_radio_stream_url(&url) else {
        let mut st = player.state.lock();
        if st.generation == session_gen {
            st.status = RadioStatus::Error;
        }
        return;
    };

    let mut attempt_idx: u32 = 0;
    loop {
        if *cancel_rx.borrow() || !player.is_current(session_gen) {
            return;
        }
        {
            let mut st = player.state.lock();
            if st.generation != session_gen {
                return;
            }
            if st.status != RadioStatus::Playing {
                st.status = RadioStatus::Connecting;
            }
        }

        let Some((mut resp, final_url)) =
            open_pinned_radio_response(&validated_url, &mut cancel_rx).await
        else {
            if *cancel_rx.borrow() || !player.is_current(session_gen) {
                return;
            }
            attempt_idx += 1;
            if attempt_idx > 4 {
                let mut st = player.state.lock();
                if st.generation == session_gen {
                    st.status = RadioStatus::Error;
                }
                return;
            }
            let backoff = Duration::from_millis(1500 * attempt_idx as u64);
            tokio::select! {
                _ = cancel_rx.changed() => return,
                _ = tokio::time::sleep(backoff) => continue,
            }
        };

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let metaint = resp
            .headers()
            .get("icy-metaint")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(0);
        let hint_ext = format_hint_from_response(&content_type, &final_url);

        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(24);
        let dec_player = player.clone();
        let dec_handle = tokio::task::spawn_blocking(move || {
            decode_stream_into_ring(dec_player, session_gen, rx, hint_ext)
        });

        let mut demux = IcyDemuxer::new(metaint);
        let mut scratch = Vec::with_capacity(16384);
        let mut got_bytes = false;

        loop {
            let chunk_res = tokio::select! {
                _ = cancel_rx.changed() => {
                    drop(tx);
                    let _ = dec_handle.await;
                    return;
                }
                chunk = tokio::time::timeout(STREAM_READ_TIMEOUT, resp.chunk()) => chunk,
            };
            match chunk_res {
                Ok(Ok(Some(bytes))) => {
                    if bytes.is_empty() {
                        continue;
                    }
                    got_bytes = true;
                    scratch.clear();
                    if let Some(title) = demux.push(&bytes, &mut scratch) {
                        let mut st = player.state.lock();
                        if st.generation == session_gen {
                            st.now_playing = Some(title);
                        }
                    }
                    if !scratch.is_empty() {
                        let out = std::mem::take(&mut scratch);
                        let send_tx = tx.clone();
                        let send_res = tokio::select! {
                            _ = cancel_rx.changed() => {
                                drop(tx);
                                let _ = dec_handle.await;
                                return;
                            }
                            r = tokio::task::spawn_blocking(move || send_tx.send(out)) => r,
                        };
                        if !matches!(send_res, Ok(Ok(()))) {
                            break;
                        }
                    }
                }
                Ok(Ok(None)) | Ok(Err(_)) | Err(_) => break,
            }
        }
        drop(tx);
        let decoded_ok = dec_handle.await.unwrap_or(false);

        if *cancel_rx.borrow() || !player.is_current(session_gen) {
            return;
        }
        if got_bytes && decoded_ok {
            attempt_idx = 1;
        } else {
            attempt_idx += 1;
        }
        if attempt_idx > 4 {
            let mut st = player.state.lock();
            if st.generation == session_gen {
                st.status = RadioStatus::Error;
            }
            return;
        }
        let backoff = Duration::from_millis(1500 * attempt_idx as u64);
        tokio::select! {
            _ = cancel_rx.changed() => return,
            _ = tokio::time::sleep(backoff) => {}
        }
    }
}

pub(super) fn decode_stream_into_ring(
    player: Arc<RadioPlayer>,
    session_gen: u64,
    rx: mpsc::Receiver<Vec<u8>>,
    ext_hint: &str,
) -> bool {
    let reader = PipeReader::new(rx);
    let mss = MediaSourceStream::new(Box::new(reader), Default::default());
    let mut hint = Hint::new();
    if !ext_hint.is_empty() {
        hint.with_extension(ext_hint);
    }
    let Ok(probed) = symphonia::default::get_probe().format(
        &hint,
        mss,
        &FormatOptions::default(),
        &MetadataOptions::default(),
    ) else {
        return false;
    };
    let mut format = probed.format;
    let Some(track) = format
        .default_track()
        .filter(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .or_else(|| {
            format
                .tracks()
                .iter()
                .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        })
    else {
        return false;
    };
    let track_id = track.id;
    let fallback_rate = track.codec_params.sample_rate.unwrap_or(RADIO_SAMPLE_RATE);
    let Ok(mut decoder) =
        symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())
    else {
        return false;
    };

    let mut decoded_any = false;
    let mut resamp_phase: f64 = 0.0;
    let mut prev_l: f32 = 0.0;
    let mut prev_r: f32 = 0.0;
    let mut has_prev = false;
    let mut batch: Vec<(f32, f32)> = Vec::with_capacity(2048);

    loop {
        if !player.is_current(session_gen) {
            return decoded_any;
        }
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(symphonia::core::errors::Error::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let Ok(decoded) = decoder.decode(&packet) else {
            continue;
        };
        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        let src_rate = if spec.rate > 0 { spec.rate } else { fallback_rate.max(1) };

        let mut sample_buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sample_buf.copy_interleaved_ref(decoded);
        let samples = sample_buf.samples();
        if samples.len() < ch {
            continue;
        }
        decoded_any = true;
        {
            let mut st = player.state.lock();
            if st.generation == session_gen && st.status == RadioStatus::Connecting {
                st.status = RadioStatus::Playing;
            }
        }

        batch.clear();
        if src_rate == RADIO_SAMPLE_RATE {
            for frame in samples.chunks_exact(ch) {
                let l = frame[0].clamp(-1.0, 1.0);
                let r = if ch >= 2 { frame[1].clamp(-1.0, 1.0) } else { l };
                batch.push((l, r));
            }
        } else {
            // Continuous linear resampler across packet boundaries (e.g. 44.1 kHz -> 48 kHz)
            let step = src_rate as f64 / RADIO_SAMPLE_RATE as f64;
            for frame in samples.chunks_exact(ch) {
                let cur_l = frame[0].clamp(-1.0, 1.0);
                let cur_r = if ch >= 2 { frame[1].clamp(-1.0, 1.0) } else { cur_l };
                if !has_prev {
                    prev_l = cur_l;
                    prev_r = cur_r;
                    has_prev = true;
                    continue;
                }
                while resamp_phase < 1.0 {
                    let frac = resamp_phase as f32;
                    let out_l = prev_l + (cur_l - prev_l) * frac;
                    let out_r = prev_r + (cur_r - prev_r) * frac;
                    batch.push((out_l, out_r));
                    resamp_phase += step;
                }
                resamp_phase -= 1.0;
                prev_l = cur_l;
                prev_r = cur_r;
            }
        }
        if !player.push_resampled_batch(session_gen, &batch) {
            return true;
        }
    }
    decoded_any
}
