//! What a pasted YouTube or Twitch link points at, and the videos offered before any is pasted.

use url::Url;

#[derive(Debug, Clone, Copy)]
pub struct WatchPreset {
    pub video_id: &'static str,
    pub label_fr: &'static str,
    pub label_en: &'static str,
    pub title: &'static str,
    pub live: bool,
}

/// 1:1 parity with `shared/watch.ts` `WATCH_PRESETS`.
pub const WATCH_PRESETS: &[WatchPreset] = &[
    WatchPreset {
        video_id: "rFZHOHl-L8A",
        label_fr: "Lofi Girl · Study",
        label_en: "Lofi Girl · Study",
        title: "lofi hip hop radio - beats to relax/study to",
        live: true,
    },
    WatchPreset {
        video_id: "4xDzrJKXOOY",
        label_fr: "Synthwave Radio",
        label_en: "Synthwave Radio",
        title: "synthwave radio - beats to chill/game to",
        live: true,
    },
    WatchPreset {
        video_id: "5yx6BWlEVcY",
        label_fr: "Chillhop Radio",
        label_en: "Chillhop Radio",
        title: "Chillhop Radio - jazzy & lofi hip hop beats",
        live: true,
    },
    WatchPreset {
        video_id: "Dx5qFachd3A",
        label_fr: "Jazz Café",
        label_en: "Jazz Cafe",
        title: "Relaxing Jazz Piano Radio - Coffee Shop Music",
        live: true,
    },
    WatchPreset {
        video_id: "S_MOd40zlYU",
        label_fr: "Dark Ambient · Focus",
        label_en: "Dark Ambient · Focus",
        title: "dark ambient radio - music to escape/dream to",
        live: true,
    },
    WatchPreset {
        video_id: "mIYzp5rcTvU",
        label_fr: "Piano Classique",
        label_en: "Classical Piano",
        title: "Classical Music for Studying & Brain Power",
        live: false,
    },
];

pub(super) fn is_valid_video_id(s: &str) -> bool {
    s.len() == 11
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

const TWITCH_RESERVED: &[&str] = &[
    "directory",
    "downloads",
    "settings",
    "p",
    "search",
    "videos",
    "clip",
    "clips",
    "jobs",
    "turbo",
    "prime",
    "bits",
    "wallet",
    "subscriptions",
    "inventory",
    "drops",
    "friends",
    "messages",
    "login",
    "signup",
    "moderator",
    "popout",
    "embed",
    "u",
    "team",
    "communities",
    "collections",
    "store",
];

fn is_valid_twitch_channel(s: &str) -> bool {
    (2..=32).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        && !TWITCH_RESERVED.contains(&s)
}

fn is_valid_twitch_vod(s: &str) -> bool {
    (5..=15).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

fn is_valid_twitch_clip(s: &str) -> bool {
    (4..=120).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedWatchTarget {
    pub provider: &'static str,
    pub kind: Option<&'static str>,
    pub video_id: String,
    pub title: Option<String>,
    pub live: Option<bool>,
}

pub(super) fn sanitize_next_video_id(raw: &str) -> Option<String> {
    let s = raw.trim();
    if let Some(yt) = parse_youtube_video_id(s) {
        return Some(yt);
    }
    if is_valid_twitch_vod(s) || is_valid_twitch_channel(s) || is_valid_twitch_clip(s) {
        return Some(s.to_string());
    }
    None
}

/// Strictly parses a Twitch live channel, VOD, or clip URL (or `twitch:<channel>` shorthand).
pub fn parse_twitch_target(raw: &str) -> Option<ParsedWatchTarget> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 512 {
        return None;
    }
    if let Some(rest) = s
        .strip_prefix("twitch:")
        .or_else(|| s.strip_prefix("TWITCH:"))
    {
        let clean = rest.trim_start_matches('/').trim_start_matches('@');
        let login = clean.to_ascii_lowercase();
        if is_valid_twitch_channel(&login) {
            return Some(ParsedWatchTarget {
                provider: "twitch",
                kind: Some("live"),
                video_id: login,
                title: Some(format!("{clean} · Twitch")),
                live: Some(true),
            });
        }
        return None;
    }
    let (parsed, host) = parse_link(s)?;
    let host = host.as_str();
    let segs: Vec<&str> = parsed.path_segments()?.filter(|p| !p.is_empty()).collect();

    if host == "clips.twitch.tv"
        || ((host == "twitch.tv" || host == "m.twitch.tv") && segs.len() >= 3 && segs[1] == "clip")
    {
        let slug = if host == "clips.twitch.tv" {
            segs.first().copied().unwrap_or("")
        } else {
            segs[2]
        };
        if !is_valid_twitch_clip(slug) {
            return None;
        }
        let ch = if host == "clips.twitch.tv" {
            None
        } else {
            let c = segs[0].to_ascii_lowercase();
            is_valid_twitch_channel(&c).then_some(c)
        };
        return Some(ParsedWatchTarget {
            provider: "twitch",
            kind: Some("clip"),
            video_id: slug.to_string(),
            title: Some(match ch {
                Some(c) => format!("{c} · Clip Twitch"),
                None => "Clip Twitch".to_string(),
            }),
            live: Some(false),
        });
    }

    if host == "twitch.tv" || host == "m.twitch.tv" {
        if segs.len() >= 2 && segs[0] == "videos" && is_valid_twitch_vod(segs[1]) {
            return Some(ParsedWatchTarget {
                provider: "twitch",
                kind: Some("vod"),
                video_id: segs[1].to_string(),
                title: Some(format!("Twitch VOD #{}", segs[1])),
                live: Some(false),
            });
        }
        if let Some(first) = segs.first() {
            let login = first.to_ascii_lowercase();
            if is_valid_twitch_channel(&login) {
                return Some(ParsedWatchTarget {
                    provider: "twitch",
                    kind: Some("live"),
                    video_id: login,
                    title: Some(format!("{first} · Twitch")),
                    live: Some(true),
                });
            }
        }
    }
    None
}

/// Parses either a Twitch live/VOD/clip URL or a YouTube URL/video ID.
pub fn parse_watch_target(raw: &str) -> Option<ParsedWatchTarget> {
    if let Some(tw) = parse_twitch_target(raw) {
        return Some(tw);
    }
    let vid = parse_youtube_video_id(raw)?;
    Some(ParsedWatchTarget {
        provider: "youtube",
        kind: None,
        video_id: vid,
        title: None,
        live: None,
    })
}

/// A pasted link, its `https://` added when missing, and its host in lower case without `www.`.
pub(super) fn parse_link(s: &str) -> Option<(Url, String)> {
    let parsed = if s.starts_with("http://") || s.starts_with("https://") {
        Url::parse(s)
    } else {
        Url::parse(&format!("https://{s}"))
    }
    .ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    Some((parsed, host))
}

/// Strictly extracts an 11-character YouTube video ID from a URL or bare ID; `None` for anything else.
pub fn parse_youtube_video_id(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 512 {
        return None;
    }
    if is_valid_video_id(s) {
        return Some(s.to_string());
    }
    let (parsed, host) = parse_link(s)?;
    let host = host.strip_prefix("m.").unwrap_or(&host);
    if host == "youtu.be" {
        let seg = parsed.path_segments()?.find(|p| !p.is_empty())?;
        return is_valid_video_id(seg).then(|| seg.to_string());
    }
    if host == "youtube.com" || host == "music.youtube.com" || host == "youtube-nocookie.com" {
        if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
            if is_valid_video_id(&v) {
                return Some(v.into_owned());
            }
        }
        let segs: Vec<&str> = parsed.path_segments()?.filter(|p| !p.is_empty()).collect();
        if segs.len() >= 2 && matches!(segs[0], "embed" | "live" | "shorts" | "v") {
            if is_valid_video_id(segs[1]) {
                return Some(segs[1].to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::watch::{fmt_watch_time, watch_position_ms};
    use rooftop_core::protocol::WatchState;

    #[test]
    fn parse_youtube_video_id_matches_shared_ts_rules() {
        assert_eq!(
            parse_youtube_video_id("jfKfPfyJRdk").as_deref(),
            Some("jfKfPfyJRdk")
        );
        assert_eq!(
            parse_youtube_video_id("https://www.youtube.com/watch?v=jfKfPfyJRdk&t=90s").as_deref(),
            Some("jfKfPfyJRdk")
        );
        assert_eq!(
            parse_youtube_video_id("https://youtu.be/4xDzrJKXOOY?si=abc").as_deref(),
            Some("4xDzrJKXOOY")
        );
        assert_eq!(
            parse_youtube_video_id("https://www.youtube.com/live/5yx6BWlEVcY").as_deref(),
            Some("5yx6BWlEVcY")
        );
        assert_eq!(
            parse_youtube_video_id("https://music.youtube.com/watch?v=S_MOd40zlYU").as_deref(),
            Some("S_MOd40zlYU")
        );
        assert_eq!(parse_youtube_video_id("javascript:alert(1)"), None);
        assert_eq!(
            parse_youtube_video_id("https://evil.example/watch?v=jfKfPfyJRdk"),
            None
        );
        assert_eq!(parse_youtube_video_id("too_short"), None);
    }

    #[test]
    fn all_watch_presets_have_valid_youtube_ids_and_position_math_works() {
        for p in WATCH_PRESETS {
            assert_eq!(
                parse_youtube_video_id(p.video_id).as_deref(),
                Some(p.video_id)
            );
        }
        let w = WatchState {
            video_id: "mIYzp5rcTvU".into(),
            provider: None,
            kind: None,
            title: "Piano".into(),
            playing: true,
            at_ms: 10_000,
            updated_at: 1_000,
            live: Some(false),
            by: "Alex".into(),
            host_only: Some(false),
            queue: vec![],
        };
        assert_eq!(watch_position_ms(&w, 6_000), 15_000);
        assert_eq!(fmt_watch_time(125_000), "2:05");
    }

    #[test]
    fn parse_watch_target_handles_twitch_live_vod_clip_and_youtube() {
        let tw = parse_watch_target("https://www.twitch.tv/Kamet0").unwrap();
        assert_eq!(tw.provider, "twitch");
        assert_eq!(tw.kind, Some("live"));
        assert_eq!(tw.video_id, "kamet0");
        assert_eq!(tw.live, Some(true));

        let sh = parse_watch_target("twitch:otplol_").unwrap();
        assert_eq!(sh.provider, "twitch");
        assert_eq!(sh.video_id, "otplol_");

        let vod = parse_watch_target("https://www.twitch.tv/videos/2184930211").unwrap();
        assert_eq!(vod.kind, Some("vod"));
        assert_eq!(vod.video_id, "2184930211");

        let clip = parse_watch_target("https://clips.twitch.tv/FancySlug-abc123").unwrap();
        assert_eq!(clip.kind, Some("clip"));
        assert_eq!(clip.video_id, "FancySlug-abc123");

        assert!(parse_watch_target("https://www.twitch.tv/directory").is_none());
        let yt = parse_watch_target("https://youtu.be/4xDzrJKXOOY").unwrap();
        assert_eq!(yt.provider, "youtube");
        assert_eq!(yt.video_id, "4xDzrJKXOOY");
    }
}
