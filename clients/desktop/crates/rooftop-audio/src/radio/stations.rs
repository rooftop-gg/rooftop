//! Stations: the presets, which addresses may be played, their titles.
use super::*;

#[derive(Debug, Clone, Copy)]
pub struct RadioPreset {
    pub id: &'static str,
    pub url: &'static str,
    pub label_fr: &'static str,
    pub label_en: &'static str,
    pub genre_fr: &'static str,
    pub genre_en: &'static str,
    pub title: &'static str,
}

/// Curated 24/7 ad-free / public / listener-supported HTTPS MP3 streams (1:1 with `shared/radio.ts`).
pub const RADIO_PRESETS: &[RadioPreset] = &[
    RadioPreset {
        id: "rooftop",
        url: "https://srv1308206.hstgr.cloud/rooftop.mp3",
        label_fr: "Rooftop Live",
        label_en: "Rooftop Live",
        genre_fr: "Lo-Fi · Chill",
        genre_en: "Lo-Fi · Chill",
        title: "Rooftop Live · 24/7",
    },
    RadioPreset {
        id: "lofi",
        url: "https://play.streamafrica.net/lofiradio",
        label_fr: "Lofi Beats",
        label_en: "Lofi Beats",
        genre_fr: "Lo-Fi · Study",
        genre_en: "Lo-Fi · Study",
        title: "Lofi Beats · 24/7",
    },
    RadioPreset {
        id: "chillsynth",
        url: "https://stream.nightride.fm/chillsynth.mp3",
        label_fr: "Chillsynth",
        label_en: "Chillsynth",
        genre_fr: "Chill · Focus",
        genre_en: "Chill · Focus",
        title: "Nightride · Chillsynth",
    },
    RadioPreset {
        id: "nightride",
        url: "https://stream.nightride.fm/nightride.mp3",
        label_fr: "Nightride FM",
        label_en: "Nightride FM",
        genre_fr: "Synthwave",
        genre_en: "Synthwave",
        title: "Nightride FM · Synthwave",
    },
    RadioPreset {
        id: "plaza",
        url: "https://radio.plaza.one/mp3",
        label_fr: "Nightwave Plaza",
        label_en: "Nightwave Plaza",
        genre_fr: "Vaporwave",
        genre_en: "Vaporwave",
        title: "Nightwave Plaza · Vaporwave",
    },
    RadioPreset {
        id: "fip",
        url: "https://icecast.radiofrance.fr/fip-midfi.mp3",
        label_fr: "FIP",
        label_en: "FIP Radio",
        genre_fr: "Éclectique · 0 pub",
        genre_en: "Eclectic · Ad-free",
        title: "FIP · Radio France",
    },
    RadioPreset {
        id: "fip-jazz",
        url: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3",
        label_fr: "FIP Jazz",
        label_en: "FIP Jazz",
        genre_fr: "Jazz Café",
        genre_en: "Jazz Cafe",
        title: "FIP Jazz · Café",
    },
    RadioPreset {
        id: "fip-electro",
        url: "https://icecast.radiofrance.fr/fipelectro-midfi.mp3",
        label_fr: "FIP Electro",
        label_en: "FIP Electro",
        genre_fr: "Electro · Deep",
        genre_en: "Electro · Deep",
        title: "FIP Electro · Deep",
    },
    RadioPreset {
        id: "france-musique",
        url: "https://icecast.radiofrance.fr/francemusique-midfi.mp3",
        label_fr: "France Musique",
        label_en: "France Musique",
        genre_fr: "Classique",
        genre_en: "Classical",
        title: "France Musique · Classique",
    },
    RadioPreset {
        id: "radioparadise",
        url: "https://stream.radioparadise.com/mellow-192",
        label_fr: "Radio Paradise",
        label_en: "Radio Paradise",
        genre_fr: "Mellow Mix",
        genre_en: "Mellow Mix",
        title: "Radio Paradise · Mellow",
    },
];

pub(super) const YOUTUBE_HOSTS: &[&str] = &[
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
];

pub(super) const PRIVATE_SUFFIXES: &[&str] = &[
    ".localhost",
    ".local",
    ".internal",
    ".lan",
    ".home.arpa",
    ".localdomain",
];

pub(super) fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            !(a == 0
                || a == 10
                || a == 127
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && b == 168)
                || a >= 224)
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return false;
            }
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let segs = v6.segments();
            let seg0 = segs[0];
            // Well-known NAT64 prefix (RFC 6052, 64:ff9b::/96): DNS64 ISPs synthesize AAAA records
            // for every IPv4-only radio host. Unwrap the embedded IPv4 and validate it with the exact
            // same public-IP check so private/loopback SSRF (e.g. 64:ff9b::192.168.1.1) stays blocked
            // while public radio hosts (e.g. 64:ff9b::9835:6f1f) work on DNS64/NAT64 networks.
            if seg0 == 0x0064
                && segs[1] == 0xff9b
                && segs[2] == 0
                && segs[3] == 0
                && segs[4] == 0
                && segs[5] == 0
            {
                let embedded = Ipv4Addr::new(
                    (segs[6] >> 8) as u8,
                    (segs[6] & 0xff) as u8,
                    (segs[7] >> 8) as u8,
                    (segs[7] & 0xff) as u8,
                );
                return is_public_ip(IpAddr::V4(embedded));
            }
            // Reject ULA (fc00::/7), link-local (fe80::/10), discard (100::/64),
            // 6to4 (2002::/16), and local-use NAT64 prefix (64:ff9b:1::/48).
            let is_ula = (seg0 & 0xfe00) == 0xfc00;
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            let is_discard = seg0 == 0x0100 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0;
            let is_6to4 = seg0 == 0x2002;
            let is_local_nat64 = seg0 == 0x0064 && segs[1] == 0xff9b && segs[2] == 0x0001;
            !(is_ula || is_link_local || is_discard || is_6to4 || is_local_nat64)
        }
    }
}

/// Resolves `url_str`'s host and verifies EVERY returned IP is globally routable, returning the
/// hostname and pinned `SocketAddr` so `reqwest` connects to the exact validated IP (zero DNS rebinding).
pub(super) async fn resolve_pinned_public_host(url_str: &str) -> Option<(String, SocketAddr)> {
    let parsed = url::Url::parse(url_str).ok()?;
    let host = parsed.host_str()?.to_string();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let addrs = tokio::time::timeout(
        Duration::from_secs(6),
        tokio::net::lookup_host((host.as_str(), port)),
    )
    .await
    .ok()?
    .ok()?;
    let mut chosen: Option<SocketAddr> = None;
    for addr in addrs {
        if !is_public_ip(addr.ip()) {
            return None;
        }
        if chosen.is_none() || (chosen.is_some_and(|c| c.is_ipv6()) && addr.is_ipv4()) {
            chosen = Some(addr);
        }
    }
    chosen.map(|addr| (host, addr))
}

pub(super) fn is_disallowed_host(host_raw: &str) -> bool {
    let host = host_raw.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || !host.contains('.') {
        return true;
    }
    if host.starts_with('[') || host.contains(':') {
        return true;
    }
    if YOUTUBE_HOSTS.contains(&host.as_str()) {
        return true;
    }
    if host == "localhost" || PRIVATE_SUFFIXES.iter().any(|s| host.ends_with(s)) {
        return true;
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        if !is_public_ip(IpAddr::V4(ip)) {
            return true;
        }
    }
    if let Ok(ip) = host.parse::<Ipv6Addr>() {
        if !is_public_ip(IpAddr::V6(ip)) {
            return true;
        }
    }
    false
}

/// Strictly validates a public HTTPS audio/radio stream URL (1:1 parity with `shared/radio.ts`).
pub fn parse_radio_stream_url(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty()
        || s.len() > RADIO_URL_MAX
        || s.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        return None;
    }
    let parsed = url::Url::parse(s).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?;
    if is_disallowed_host(host) {
        return None;
    }
    Some(parsed.to_string())
}

pub fn find_radio_preset(url_or_id: &str) -> Option<&'static RadioPreset> {
    let t = url_or_id.trim();
    RADIO_PRESETS.iter().find(|p| p.id == t || p.url == t)
}

pub fn clean_radio_title(raw: Option<&str>, url: &str, preset_id: Option<&str>) -> String {
    if let Some(s) = raw {
        let collapsed: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
        let trimmed: String = collapsed.chars().take(RADIO_TITLE_MAX).collect();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Some(p) = preset_id.and_then(find_radio_preset).or_else(|| find_radio_preset(url)) {
        return p.title.to_string();
    }
    if let Ok(parsed) = url::Url::parse(url) {
        let host = parsed.host_str().unwrap_or("Radio").trim_start_matches("www.");
        let seg = parsed
            .path_segments()
            .and_then(|segs| segs.filter(|s| !s.is_empty()).last())
            .unwrap_or("")
            .trim_end_matches(".mp3")
            .trim_end_matches(".aac")
            .trim_end_matches(".ogg")
            .trim_end_matches(".opus")
            .trim_end_matches(".flac")
            .replace(['-', '_'], " ");
        let seg = seg.trim();
        if seg.len() >= 2 {
            return format!("{host} · {seg}").chars().take(RADIO_TITLE_MAX).collect();
        }
        return host.chars().take(RADIO_TITLE_MAX).collect();
    }
    "Radio".to_string()
}
