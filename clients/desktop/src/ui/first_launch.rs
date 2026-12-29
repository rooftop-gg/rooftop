//! The very first start: a server of one's own or the hub, and its address.

#[cfg(test)]
pub(super) fn parse_self_host_url(raw: &str) -> Option<(String, Option<String>)> {
    let (base, invite, _) = parse_self_host_target(raw)?;
    Some((base, invite))
}

/// Parses a self-hosted Rooftop server address or `/join` link into `(base_url, invite_key, admin_key)`.
/// Enforces HTTPS for remote hosts and allows plain HTTP for loopback only.
pub(super) fn parse_self_host_target(raw: &str) -> Option<(String, Option<String>, Option<String>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let has_scheme = trimmed.find("://").is_some_and(|i| {
        let s = &trimmed[..i];
        !s.is_empty()
            && s.bytes().enumerate().all(|(idx, b)| {
                b.is_ascii_alphabetic()
                    || (idx > 0 && (b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.')))
            })
    });
    let with_scheme = if has_scheme {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = url::Url::parse(&with_scheme).ok()?;
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?;
    let host_low = host.to_ascii_lowercase();
    let is_local = host_low == "localhost"
        || host_low == "127.0.0.1"
        || host_low == "[::1]"
        || host_low == "::1"
        || host_low.ends_with(".localhost");
    if scheme == "http" && !is_local {
        return None;
    }
    let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    let base = format!("{scheme}://{host_low}{port}");
    let mut invite: Option<String> = None;
    let mut admin: Option<String> = None;
    if let Some(frag) = parsed.fragment() {
        if frag.contains('=') {
            for (k, v) in url::form_urlencoded::parse(frag.as_bytes()) {
                let clean = v.trim();
                if clean.is_empty() {
                    continue;
                }
                if k == "i" && invite.is_none() {
                    invite = Some(clean.to_string());
                } else if (k == "owner" || k == "admin" || k == "a") && admin.is_none() {
                    admin = Some(clean.to_string());
                }
            }
        } else if (4..=128).contains(&frag.len())
            && frag
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            invite = Some(frag.to_string());
        }
    }
    Some((base, invite, admin))
}

#[allow(dead_code)] // allow-dead-code: retired first-launch modal contract inputs
#[derive(Debug, Clone, Copy)]
pub(super) struct FirstLaunchChoiceInput {
    pub(super) is_guest: bool,
    pub(super) is_audit: bool,
    pub(super) from_deep_link: bool,
    pub(super) onboarded_at_server: bool,
    pub(super) already_seen_locally: bool,
    pub(super) just_signed_up: bool,
    pub(super) has_non_hub_space: bool,
    pub(super) has_friends: bool,
}

/// Non-blocking onboarding: the full-screen first-launch popup modal was retired after telemetry
/// showed ~65% immediate dismissal; brand-new accounts now land directly on Home with inline
/// 1-click voice invite and Join-or-create-server actions.
pub(super) fn should_show_first_launch_choice(_input: FirstLaunchChoiceInput) -> bool {
    false
}

/// Default private server name for the 1-click first-session voice launcher (<= 32 chars).
pub(super) fn quick_voice_room_name(display_name: &str, is_fr: bool) -> String {
    let cleaned: String = display_name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let fallback = if is_fr { "Mon salon" } else { "My room" };
    if cleaned.is_empty() {
        return fallback.to_string();
    }
    let candidate = if is_fr {
        format!("Salon de {cleaned}")
    } else {
        format!("{cleaned}'s room")
    };
    let bounded: String = candidate.chars().take(32).collect();
    let trimmed = bounded.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}
