//! Times: of a call, of a message, written relative or in full.
use super::*;

/// Current wall-clock time in epoch milliseconds.
pub fn now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Format an elapsed voice duration in milliseconds as `MM:SS` under one hour or `H:MM:SS` at one hour and above.
pub fn format_voice_duration_ms(elapsed_ms: u64) -> String {
    let total_sec = elapsed_ms / 1000;
    let hours = total_sec / 3600;
    let mins = (total_sec % 3600) / 60;
    let secs = total_sec % 60;
    if hours > 0 {
        format!("{hours}:{mins:02}:{secs:02}")
    } else {
        format!("{mins:02}:{secs:02}")
    }
}

/// Return whether an epoch-ms start timestamp is a valid positive number.
pub fn is_valid_voice_start(started_at_ms: Option<u64>) -> Option<u64> {
    started_at_ms.filter(|&ts| ts > 0)
}

/// Prefer the server-authoritative start timestamp when present, falling back to a local join timestamp.
pub fn resolve_voice_timer_start(
    server_started_at: Option<u64>,
    local_started_at: Option<u64>,
) -> Option<u64> {
    is_valid_voice_start(server_started_at).or_else(|| is_valid_voice_start(local_started_at))
}

/// Format a live timer label from a start epoch timestamp, clamping negative clock skew to `00:00`.
pub fn format_voice_timer(started_at_ms: Option<u64>, now_ms: u64) -> Option<String> {
    let ts = is_valid_voice_start(started_at_ms)?;
    Some(format_voice_duration_ms(now_ms.saturating_sub(ts)))
}

/// Discord-compatible dynamic timestamp token (`<t:UNIX>` or `<t:UNIX:t|T|d|D|f|F|R>`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedTimestamp {
    pub range: Range<usize>,
    pub unix: i64,
    pub style: char,
}

/// Fast check for `<t:...>` timestamp tokens.
pub fn has_timestamp(text: &str) -> bool {
    text.contains("<t:")
}

/// Find all valid `<t:UNIX[:STYLE]>` tokens in `text`.
pub fn parse_timestamps(text: &str) -> Vec<ParsedTimestamp> {
    if !text.contains("<t:") {
        return Vec::new();
    }
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while let Some(rel) = text[i..].find("<t:") {
        let start = i + rel;
        let mut p = start + 3;
        let num_start = p;
        if p < bytes.len() && bytes[p] == b'-' {
            p += 1;
        }
        let digits_start = p;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        let digit_count = p - digits_start;
        if (1..=13).contains(&digit_count) {
            let mut style = 'f';
            let mut valid = false;
            if p < bytes.len() && bytes[p] == b'>' {
                valid = true;
                p += 1;
            } else if p + 2 < bytes.len()
                && bytes[p] == b':'
                && matches!(bytes[p + 1], b't' | b'T' | b'd' | b'D' | b'f' | b'F' | b'R')
                && bytes[p + 2] == b'>'
            {
                style = bytes[p + 1] as char;
                valid = true;
                p += 3;
            }
            if valid
                && let Ok(unix) = text[num_start..digits_start + digit_count].parse::<i64>()
                && unix.abs() <= 8_640_000_000_000
            {
                out.push(ParsedTimestamp { range: start..p, unix, style });
                i = p;
                continue;
            }
        }
        i = start + 3;
    }
    out
}

pub(super) fn month_name(month: u32, fr: bool) -> &'static str {
    const FR: [&str; 12] = [
        "janvier", "février", "mars", "avril", "mai", "juin",
        "juillet", "août", "septembre", "octobre", "novembre", "décembre",
    ];
    const EN: [&str; 12] = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ];
    let idx = month.saturating_sub(1).min(11) as usize;
    if fr { FR[idx] } else { EN[idx] }
}

pub(super) fn weekday_name(weekday: chrono::Weekday, fr: bool) -> &'static str {
    use chrono::Weekday::*;
    if fr {
        match weekday {
            Mon => "lundi",
            Tue => "mardi",
            Wed => "mercredi",
            Thu => "jeudi",
            Fri => "vendredi",
            Sat => "samedi",
            Sun => "dimanche",
        }
    } else {
        match weekday {
            Mon => "Monday",
            Tue => "Tuesday",
            Wed => "Wednesday",
            Thu => "Thursday",
            Fri => "Friday",
            Sat => "Saturday",
            Sun => "Sunday",
        }
    }
}

pub(super) fn format_relative(unix: i64, now_secs: i64, fr: bool) -> String {
    let diff = unix - now_secs;
    let abs = diff.abs();
    if abs < 5 {
        return if fr { "à l'instant".into() } else { "just now".into() };
    }
    let future = diff > 0;
    let (val, unit_fr_s, unit_fr_p, unit_en_s, unit_en_p) = if abs < 60 {
        (abs, "seconde", "secondes", "second", "seconds")
    } else if abs < 3600 {
        ((abs + 30) / 60, "minute", "minutes", "minute", "minutes")
    } else if abs < 86400 {
        ((abs + 1800) / 3600, "heure", "heures", "hour", "hours")
    } else if abs < 2_592_000 {
        ((abs + 43200) / 86400, "jour", "jours", "day", "days")
    } else if abs < 31_536_000 {
        ((abs + 1_296_000) / 2_592_000, "mois", "mois", "month", "months")
    } else {
        ((abs + 15_768_000) / 31_536_000, "an", "ans", "year", "years")
    };
    if fr {
        let u = if val == 1 { unit_fr_s } else { unit_fr_p };
        if future { format!("dans {val} {u}") } else { format!("il y a {val} {u}") }
    } else {
        let u = if val == 1 { unit_en_s } else { unit_en_p };
        if future { format!("in {val} {u}") } else { format!("{val} {u} ago") }
    }
}

/// Format a Unix timestamp (seconds) in the reader's local timezone and UI language.
pub fn format_timestamp(unix: i64, style: char, fr: bool, now_secs: i64) -> String {
    use chrono::{Datelike, Local, TimeZone, Timelike};
    if style == 'R' {
        return format_relative(unix, now_secs, fr);
    }
    let Some(utc) = chrono::DateTime::from_timestamp(unix, 0) else {
        return unix.to_string();
    };
    let dt = Local.from_utc_datetime(&utc.naive_utc());
    let (y, m, d) = (dt.year(), dt.month(), dt.day());
    let (h, min, sec) = (dt.hour(), dt.minute(), dt.second());
    let time_short = if fr {
        format!("{h:02}:{min:02}")
    } else {
        let (h12, ampm) = match h {
            0 => (12, "AM"),
            1..=11 => (h, "AM"),
            12 => (12, "PM"),
            _ => (h - 12, "PM"),
        };
        format!("{h12}:{min:02} {ampm}")
    };
    let time_long = if fr {
        format!("{h:02}:{min:02}:{sec:02}")
    } else {
        let (h12, ampm) = match h {
            0 => (12, "AM"),
            1..=11 => (h, "AM"),
            12 => (12, "PM"),
            _ => (h - 12, "PM"),
        };
        format!("{h12}:{min:02}:{sec:02} {ampm}")
    };
    match style {
        't' => time_short,
        'T' => time_long,
        'd' => if fr { format!("{d:02}/{m:02}/{y}") } else { format!("{m:02}/{d:02}/{y}") },
        'D' => if fr { format!("{d} {} {y}", month_name(m, true)) } else { format!("{} {d}, {y}", month_name(m, false)) },
        'F' => if fr {
            format!("{} {d} {} {y} à {time_short}", weekday_name(dt.weekday(), true), month_name(m, true))
        } else {
            format!("{}, {} {d}, {y} at {time_short}", weekday_name(dt.weekday(), false), month_name(m, false))
        },
        _ => if fr {
            format!("{d} {} {y} à {time_short}", month_name(m, true))
        } else {
            format!("{} {d}, {y} at {time_short}", month_name(m, false))
        },
    }
}

/// Full weekday + date + time string used for hover tooltips on dynamic timestamp pills.
pub fn format_timestamp_full(unix: i64, fr: bool) -> String {
    format_timestamp(unix, 'F', fr, 0)
}
