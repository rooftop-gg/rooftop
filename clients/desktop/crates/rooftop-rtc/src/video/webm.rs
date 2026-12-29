//! Minimal VP8 + Opus WebM muxer kept purely as a zero-transcode fallback when clipping a
//! remote browser stream encoded in VP8 (99% of desktop screen shares use H.264 -> `.mp4`).

use rooftop_audio::audio::SAMPLE_RATE;

/// One pre-encoded VP8 picture, with its time from the start of the clip in milliseconds.
pub struct Picture<'a> {
    pub at_ms: u64,
    pub key: bool,
    pub data: &'a [u8],
}

fn id(out: &mut Vec<u8>, tag: u32) {
    let b = tag.to_be_bytes();
    out.extend_from_slice(&b[b.iter().position(|&x| x != 0).unwrap_or(3)..]);
}

fn size(out: &mut Vec<u8>, n: usize) {
    let mut len = 1;
    while len < 8 && n >= ((1usize << (7 * len)) - 1) {
        len += 1;
    }
    let v = (n as u64) | (1u64 << (7 * len));
    out.extend_from_slice(&v.to_be_bytes()[8 - len..]);
}

fn elem(out: &mut Vec<u8>, tag: u32, body: &[u8]) {
    id(out, tag);
    size(out, body.len());
    out.extend_from_slice(body);
}

fn uint(out: &mut Vec<u8>, tag: u32, v: u64) {
    let b = v.to_be_bytes();
    let from = b.iter().position(|&x| x != 0).unwrap_or(7);
    elem(out, tag, &b[from..]);
}

fn bytes(tag: u32, f: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
    let mut body = Vec::new();
    f(&mut body);
    let mut out = Vec::with_capacity(body.len() + 12);
    elem(&mut out, tag, &body);
    out
}

fn block(track: u8, rel: i16, key: bool, data: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(4 + data.len());
    body.push(0x80 | track);
    body.extend_from_slice(&rel.to_be_bytes());
    body.push(if key { 0x80 } else { 0 });
    body.extend_from_slice(data);
    let mut out = Vec::with_capacity(body.len() + 6);
    elem(&mut out, 0xA3, &body);
    out
}

fn opus_head() -> [u8; 19] {
    let mut head = [0u8; 19];
    head[..8].copy_from_slice(b"OpusHead");
    head[8] = 1;
    head[9] = 1;
    head[10..12].copy_from_slice(&312u16.to_le_bytes());
    head[12..16].copy_from_slice(&SAMPLE_RATE.to_le_bytes());
    head
}

/// Zero-transcode WebM muxer for VP8 packets + mono 48 kHz Opus packets.
pub fn write(width: u32, height: u32, duration_ms: u64, pictures: &[Picture<'_>], sound: &[(u64, Vec<u8>)]) -> Vec<u8> {
    let mut out = bytes(0x1A45DFA3, |b| {
        uint(b, 0x4286, 1);
        uint(b, 0x42F7, 1);
        uint(b, 0x42F2, 4);
        uint(b, 0x42F3, 8);
        elem(b, 0x4282, b"webm");
        uint(b, 0x4287, 4);
        uint(b, 0x4285, 2);
    });
    let info = bytes(0x1549A966, |b| {
        uint(b, 0x2AD7B1, 1_000_000);
        elem(b, 0x4489, &(duration_ms as f64).to_be_bytes());
        elem(b, 0x4D80, b"rooftop");
        elem(b, 0x5741, b"rooftop");
    });
    let video = bytes(0xAE, |b| {
        uint(b, 0xD7, 1);
        uint(b, 0x73C5, 1);
        uint(b, 0x83, 1);
        elem(b, 0x86, b"V_VP8");
        b.extend(bytes(0xE0, |v| {
            uint(v, 0xB0, u64::from(width.max(2)));
            uint(v, 0xBA, u64::from(height.max(2)));
        }));
    });
    let audio = (!sound.is_empty()).then(|| bytes(0xAE, |b| {
        uint(b, 0xD7, 2);
        uint(b, 0x73C5, 2);
        uint(b, 0x83, 2);
        elem(b, 0x86, b"A_OPUS");
        elem(b, 0x63A2, &opus_head());
        uint(b, 0x56AA, 6_500_000);
        uint(b, 0x56BB, 80_000_000);
        b.extend(bytes(0xE1, |a| {
            elem(a, 0xB5, &(SAMPLE_RATE as f64).to_be_bytes());
            uint(a, 0x9F, 1);
        }));
    }));
    let tracks = bytes(0x1654AE6B, |b| {
        b.extend(&video);
        if let Some(a) = &audio {
            b.extend(a);
        }
    });

    let mut body = Vec::with_capacity(info.len() + tracks.len() + pictures.len() * 8_000 + sound.len() * 140);
    body.extend(info);
    body.extend(tracks);

    let (mut vi, mut ai) = (0, 0);
    let mut cluster: Option<(u64, Vec<u8>)> = None;
    let flush = |cluster: &mut Option<(u64, Vec<u8>)>, body: &mut Vec<u8>| {
        if let Some((start, blocks)) = cluster.take() {
            body.extend(bytes(0x1F43B675, |c| {
                uint(c, 0xE7, start);
                c.extend(blocks);
            }));
        }
    };
    while vi < pictures.len() || ai < sound.len() {
        let take_video = match (pictures.get(vi), sound.get(ai)) {
            (Some(v), Some((at, _))) => v.at_ms <= *at,
            (Some(_), None) => true,
            _ => false,
        };
        let (track, at, key, data): (u8, u64, bool, &[u8]) = if take_video {
            let v = &pictures[vi];
            vi += 1;
            (1, v.at_ms, v.key, v.data)
        } else {
            let (at, data) = &sound[ai];
            ai += 1;
            (2, *at, true, data.as_slice())
        };
        let open = match &cluster {
            None => true,
            Some((start, _)) => (track == 1 && key && at > *start) || at.saturating_sub(*start) > 30_000,
        };
        if open {
            flush(&mut cluster, &mut body);
            cluster = Some((at, Vec::new()));
        }
        let (start, blocks) = cluster.as_mut().unwrap();
        let rel = i16::try_from(at.saturating_sub(*start)).unwrap_or(i16::MAX);
        blocks.extend(block(track, rel, key, data));
    }
    flush(&mut cluster, &mut body);

    elem(&mut out, 0x18538067, &body);
    out
}
