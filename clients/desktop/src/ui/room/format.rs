//! Small formatting: day dividers and times, sizes, jumbo emoji, GIF links, the sentence a screen reader hears.
use super::*;

pub(super) fn date_and_hhmm_in_tz<Tz: chrono::TimeZone>(
    at_ms: u64,
    tz: &Tz,
) -> Option<(chrono::NaiveDate, String)> {
    let dt = chrono::DateTime::from_timestamp_millis(i64::try_from(at_ms).ok()?)?.with_timezone(tz);
    Some((dt.date_naive(), format!("{:02}:{:02}", dt.hour(), dt.minute())))
}

/// Convert a UTC epoch millisecond timestamp into the user's OS-local calendar date and `HH:MM`.
/// Uses `chrono::Local` so Windows, macOS, and Linux all resolve per-timestamp DST and live
/// timezone changes accurately across every country (including half-hour / 45-minute offsets).
pub(crate) fn local_date_and_hhmm(at_ms: u64) -> Option<(chrono::NaiveDate, String)> {
    date_and_hhmm_in_tz(at_ms, &chrono::Local)
}

pub(super) fn format_day_divider_for(
    date: chrono::NaiveDate,
    today: chrono::NaiveDate,
    w: Words,
) -> String {
    if date == today {
        return w.t("Aujourd'hui", "Today").to_string();
    }
    if today.pred_opt() == Some(date) {
        return w.t("Hier", "Yesterday").to_string();
    }
    let months_fr = [
        "janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.",
        "déc.",
    ];
    let months_en = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let idx = (date.month0() as usize).min(11);
    let mname = w.t(months_fr[idx], months_en[idx]);
    format!("{} {mname} {}", date.day(), date.year())
}

pub(super) fn format_day_divider(date: chrono::NaiveDate, w: Words) -> String {
    format_day_divider_for(date, chrono::Local::now().date_naive(), w)
}

pub(in crate::ui) fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    }
}

pub(in crate::ui) fn is_jumbo_emoji(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.len() > 28 {
        return false;
    }
    let mut emoji_count = 0usize;
    for ch in trimmed.chars() {
        if ch.is_whitespace() || ch == '\u{FE0F}' || ch == '\u{200D}' {
            continue;
        }
        let cp = ch as u32;
        let is_em = (0x1F300..=0x1FAFF).contains(&cp)
            || (0x2600..=0x27BF).contains(&cp)
            || (0x2300..=0x23FF).contains(&cp);
        if !is_em {
            return false;
        }
        emoji_count += 1;
    }
    (1..=3).contains(&emoji_count)
}

pub(in crate::ui) fn is_gif_url(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.contains(char::is_whitespace) {
        return None;
    }
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return None;
    }
    let low = trimmed.to_ascii_lowercase();
    if low.ends_with(".gif")
        || low.ends_with(".webp")
        || low.contains("klipy")
        || low.contains("giphy.com/media")
        || low.contains("tenor.com/")
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// The GIF a line is drawn as. An encrypted line loads by itself only a GIF of the picker, never the picture of a link:
/// asking for it would tell its site who reads what.
pub(in crate::ui) fn line_gif(text: &str, encrypted: bool) -> Option<String> {
    is_gif_url(text).filter(|u| !encrypted || is_picker_gif(u))
}

/// A GIF as the picker sends it (the same addresses as `gifIn` in `shared/protocol/messages.ts`).
fn is_picker_gif(u: &str) -> bool {
    u.strip_prefix("https://static")
        .map(|rest| rest.trim_start_matches(|c: char| c.is_ascii_digit()))
        .is_some_and(|rest| rest.starts_with(".klipy.com/"))
}

/// What a line shows of its words: the text, its invites and the link that gets a card.
pub(in crate::ui) struct LineCards {
    pub text: String,
    pub invites: Vec<crate::os_shell::ParsedInvite>,
    pub preview: Option<String>,
}

/// An encrypted line gets no card: it would tell its link to our server (`/api/preview`), to the site or to the place
/// invited to. Its links stay in the words, to be clicked.
pub(in crate::ui) fn line_cards(text: &str, encrypted: bool, front_url: &str) -> LineCards {
    if encrypted {
        return LineCards { text: text.to_string(), invites: Vec::new(), preview: None };
    }
    let (text, invites) = crate::os_shell::extract_invites(text, front_url);
    let preview = extract_preview_url(&text);
    LineCards { text, invites, preview }
}

/// Who started a call, said to oneself as « tu ».
pub(super) fn call_started(m: &UnifiedMsg, w: Words) -> String {
    if m.is_mine {
        w.t("Tu as lancé un appel", "You started a call").to_string()
    } else {
        format!("{} {}", m.author_name, w.t("a lancé un appel", "started a call"))
    }
}

/// What a screen reader says for one line of the conversation.
pub(super) fn spoken_line(m: &UnifiedMsg, is_dm: bool, w: Words) -> String {
    let hhmm = if m.at > 0 {
        local_date_and_hhmm(m.at).map(|(_, s)| s).unwrap_or_default()
    } else {
        String::new()
    };
    if let Some(ev) = &m.system_event {
        let label = ev.format(w.lang == crate::i18n::Lang::En);
        return if hhmm.is_empty() {
            label
        } else {
            format!("{label}, {hhmm}")
        };
    }
    if m.call_event && m.text.trim().is_empty() {
        let started = call_started(m, w);
        return if hhmm.is_empty() { started } else { format!("{started}, {hhmm}") };
    }
    let event = if m.wizz {
        Some(if is_dm {
            w.t("t'a envoyé un wizz", "sent you a nudge")
        } else {
            w.t("a envoyé un wizz", "sent a nudge")
        }
        .to_string())
    } else if let Some(snd) = &m.sound {
        let (em, name) = snd.display_parts(w.lang == crate::i18n::Lang::En);
        Some(format!("{} {em} {name}", w.t("a joué", "played")))
    } else {
        None
    };
    match event {
        Some(what) if hhmm.is_empty() => format!("{} {what}", m.author_name),
        Some(what) => format!("{} {what}, {hhmm}", m.author_name),
        None => a11y::message_label(
            w,
            &m.author_name,
            &hhmm,
            &m.text,
            m.files.len(),
            m.edited,
            m.reply.as_ref().map(|r| r.name.as_str()).filter(|n| !n.is_empty()),
        ),
    }
}
