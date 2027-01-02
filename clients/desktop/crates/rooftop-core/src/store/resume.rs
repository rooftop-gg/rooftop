//! Coming back where one was: the last server and room, the usual rooms, the order of servers.
use super::*;

/// Single-use snapshot of where the user was right before restarting Rooftop for an update
///.
pub const RESUME_TTL_MS: u64 = 5 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ResumeState {
    pub at_ms: u64,
    #[serde(default)]
    pub account: Option<String>,
    /// `"room_voice"`, `"room_peek"`, `"dm"`, `"settings"`, `"home"`, or legacy `"hall"`.
    pub kind: String,
    #[serde(default)]
    pub server_url: Option<String>,
    #[serde(default)]
    pub room_id: Option<String>,
    #[serde(default)]
    pub dm_with: Option<String>,
    #[serde(default)]
    pub voice_room_id: Option<String>,
    #[serde(default)]
    pub voice_dm_with: Option<String>,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub deafened: bool,
    #[serde(default)]
    pub muted_before_deafen: bool,
    #[serde(default)]
    pub cam_on: bool,
    #[serde(default)]
    pub watching_streams: Vec<String>,
    #[serde(default)]
    pub stream_focus_peer: Option<String>,
    #[serde(default)]
    pub stream_focus_mode: Option<String>,
    #[serde(default)]
    pub settings_tab: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_key: Option<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub drafts: HashMap<String, String>,
}

/// The room where we last talked, offered back on the home when nobody talks (« Rejoindre Guild · Général »).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UsualRoom {
    pub url: String,
    pub channel: String,
    pub label: String,
}

/// True when two server URLs name the same server (case and trailing slash ignored).
pub fn same_server_url(a: &str, b: &str) -> bool {
    a.trim().trim_end_matches('/').eq_ignore_ascii_case(b.trim().trim_end_matches('/'))
}

/// True when `url` is a space of the hub at `place_url`: the hub itself, or `<name>.<its domain>`
/// (guild.rooftop.gg beside hub.rooftop.gg), same scheme and port. The friends' front (`new.`) is not
/// a space, and a server anywhere else stays refused.
pub fn is_hub_space(url: &str, place_url: &str) -> bool {
    if same_server_url(url, place_url) {
        return true;
    }
    let (Ok(target), Ok(place)) = (url::Url::parse(url.trim()), url::Url::parse(place_url.trim())) else {
        return false;
    };
    if target.scheme() != place.scheme() || target.port_or_known_default() != place.port_or_known_default() {
        return false;
    }
    let (Some(host), Some(place_host)) = (target.host_str(), place.host_str()) else {
        return false;
    };
    let Some((_, domain)) = place_host.split_once('.') else {
        return false;
    };
    // `rooftop.gg` alone is not a domain of spaces: the hub must sit one label under it.
    if !domain.contains('.') && domain != "localhost" {
        return false;
    }
    let host = host.to_ascii_lowercase();
    let Some(label) = host.strip_suffix(&format!(".{}", domain.to_ascii_lowercase())) else {
        return false;
    };
    let first_label = label.split('.').next().unwrap_or("");
    !matches!(first_label, "new" | "www") && is_valid_space_slug(label)
}

/// Strict DNS label validation for first-party space slugs, supporting optional regional suffix
/// (e.g. `guild` or `guild.ap`), matching `server/host/place-hosts.ts` `SPACE_SLUG_RE`.
pub fn is_valid_space_slug(raw: &str) -> bool {
    let slug = raw.trim().to_ascii_lowercase();
    if slug.is_empty() {
        return false;
    }
    let valid_label = |label: &str, max_len: usize| -> bool {
        let bytes = label.as_bytes();
        !bytes.is_empty()
            && bytes.len() <= max_len
            && bytes[0].is_ascii_alphanumeric()
            && bytes[bytes.len() - 1].is_ascii_alphanumeric()
            && bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-')
    };
    let mut parts = slug.split('.');
    let Some(first) = parts.next() else {
        return false;
    };
    if !valid_label(first, 63) {
        return false;
    }
    match (parts.next(), parts.next()) {
        (None, _) => true,
        (Some(region), None) => valid_label(region, 31),
        (Some(_), Some(_)) => false,
    }
}

/// A space's address from the front desk's (`https://new.rooftop.gg` and `guild` → `https://guild.rooftop.gg`,
/// or `guild.ap` → `https://guild.ap.rooftop.gg`), as `shared/spaces.ts` `spaceBase`.
pub fn space_base(front: &str, slug: &str) -> Option<String> {
    let url = url::Url::parse(front.trim()).ok()?;
    let host = url.host_str()?;
    let domain = host.strip_prefix("new.").unwrap_or(host);
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    let slug = slug.trim().to_ascii_lowercase();
    if !is_valid_space_slug(&slug) {
        return None;
    }
    Some(format!("{}://{slug}.{domain}{port}", url.scheme()))
}

/// The name in a space's address, from the front desk's (`shared/spaces.ts` `spaceSlug`): `None` when it is not
/// a space of this hub.
pub fn space_slug(front: &str, base: &str) -> Option<String> {
    let front = url::Url::parse(front.trim()).ok()?;
    let fhost = front.host_str()?;
    let domain = fhost.strip_prefix("new.").unwrap_or(fhost).to_ascii_lowercase();
    let base = url::Url::parse(base.trim()).ok()?;
    let host = base.host_str()?.to_ascii_lowercase();
    if host == format!("new.{domain}") {
        return None;
    }
    host.strip_suffix(&format!(".{domain}")).filter(|s| !s.is_empty()).map(str::to_string)
}

/// What a space's address says of it, for when its card is not known yet: "guild" for https://guild.rooftop.gg.
pub fn space_label(url: &str) -> String {
    let host = url
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split(['/', ':'])
        .next()
        .unwrap_or("");
    host.split('.').next().unwrap_or(host).to_string()
}

use sha2::{Digest, Sha256};

/// Maximum number of self-hosted custom servers bookmarked locally in the client rail.
pub const CUSTOM_SERVERS_MAX: usize = 32;

/// Deterministic slug prefix for bookmarked self-hosted servers (`ext:<16-hex>`).
/// Contains `:` so it can never collide with hosted Rooftop subdomain slugs (`[a-z0-9-]+`).
pub const CUSTOM_SPACE_SLUG_PREFIX: &str = "ext:";

/// A standalone self-hosted Rooftop server bookmarked locally in the client rail.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedCustomServer {
    /// Canonical base URL (e.g. `https://voice.example.com` or `http://127.0.0.1:4301`), no trailing slash.
    pub url: String,
    /// Server display name (from `/api/info` and refreshed on `Welcome` / `Info`).
    pub name: String,
    /// Optional icon file ID on that server (`<url>/files/<icon>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Optional banner file ID on that server (`<url>/files/<banner>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub banner: Option<String>,
    /// Optional invite key used to enter invite-only servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invite: Option<String>,
    /// Optional password for password-protected self-hosted servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// Isolated local session cookie for this server's own `/account` service (never sent elsewhere).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_cookie: Option<String>,
    /// Local account handle on this self-hosted server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_name: Option<String>,
    /// The account's photo this server was last given (its id on the account, not there).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_photo: Option<String>,
    /// Unix timestamp (ms) when added/updated.
    #[serde(default)]
    pub added_at_ms: u64,
}

impl SavedCustomServer {
    pub fn slug(&self) -> String {
        custom_space_slug(&self.url).unwrap_or_else(|| format!("{CUSTOM_SPACE_SLUG_PREFIX}invalid"))
    }

    pub fn host(&self) -> String {
        custom_server_host(&self.url)
    }
}

/// Validates and canonicalizes a self-hosted server base URL (`https://` remote or `http://` loopback only).
pub fn canonical_custom_server_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    let is_local = host == "localhost"
        || host == "127.0.0.1"
        || host == "[::1]"
        || host == "::1"
        || host.ends_with(".localhost");
    if scheme == "http" && !is_local {
        return None;
    }
    let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!("{scheme}://{host}{port}"))
}

/// Deterministic rail slug (`ext:<16-hex>`) for any self-hosted server URL.
pub fn custom_space_slug(url: &str) -> Option<String> {
    let canon = canonical_custom_server_url(url)?;
    let digest = Sha256::digest(canon.as_bytes());
    let mut hex = String::with_capacity(CUSTOM_SPACE_SLUG_PREFIX.len() + 16);
    hex.push_str(CUSTOM_SPACE_SLUG_PREFIX);
    for b in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Some(hex)
}

pub fn is_custom_space_slug(slug: &str) -> bool {
    slug.starts_with(CUSTOM_SPACE_SLUG_PREFIX)
}

/// Short host label for UI display (e.g. `paul.fr` or `127.0.0.1:4301`).
pub fn custom_server_host(url: &str) -> String {
    if let Ok(parsed) = url::Url::parse(url.trim()) {
        if let Some(host) = parsed.host_str() {
            return match parsed.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_string(),
            };
        }
    }
    space_label(url)
}

impl ResumeState {
    /// Rooftop only lives on the hub and its spaces: a snapshot taken on another server keeps its
    /// conversation, settings and draft but forgets that server and its rooms.
    pub fn forget_foreign_server(&mut self, place_url: &str) {
        self.forget_foreign_server_with_custom(place_url, &[]);
    }

    /// Like `forget_foreign_server`, while keeping any explicitly bookmarked self-hosted server.
    pub fn forget_foreign_server_with_custom(&mut self, place_url: &str, custom_servers: &[SavedCustomServer]) {
        let foreign = self.server_url.as_deref().is_some_and(|s| {
            !s.trim().is_empty()
                && !is_hub_space(s, place_url)
                && !custom_servers.iter().any(|cs| same_server_url(&cs.url, s))
        });
        if !foreign {
            return;
        }
        self.server_url = None;
        self.room_id = None;
        self.voice_room_id = None;
        self.watching_streams.clear();
        self.stream_focus_peer = None;
        self.stream_focus_mode = None;
        if matches!(self.kind.as_str(), "room_voice" | "room_peek") {
            self.kind = "hall".into();
        }
        if self.draft_key.as_deref().is_some_and(|k| k.starts_with("room:")) {
            self.draft_key = None;
            self.draft = None;
        }
        self.drafts.retain(|k, _| !k.starts_with("room:"));
    }

    /// Merge persisted per-channel drafts with any legacy single `(draft_key, draft)` entry.
    pub fn merged_drafts(&self) -> HashMap<String, String> {
        let mut out = cap_drafts(&self.drafts);
        if let (Some(k), Some(d)) = (&self.draft_key, &self.draft) {
            if !k.trim().is_empty() && !d.trim().is_empty() && !out.contains_key(k) {
                if out.len() < MAX_PERSISTED_DRAFTS {
                    out.insert(k.clone(), d.chars().take(MAX_DRAFT_CHARS).collect());
                }
            }
        }
        out
    }

    pub fn is_valid_for(&self, now_ms: u64, account_name: Option<&str>) -> bool {
        let max_future_skew_ms = 60_000u64;
        if self.at_ms > now_ms.saturating_add(max_future_skew_ms) {
            return false;
        }
        if now_ms.saturating_sub(self.at_ms) > RESUME_TTL_MS {
            return false;
        }
        if let (Some(saved), Some(cur)) = (
            self.account.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            account_name.map(str::trim).filter(|s| !s.is_empty()),
        ) {
            if !saved.eq_ignore_ascii_case(cur) {
                return false;
            }
        }
        matches!(
            self.kind.as_str(),
            "room_voice" | "room_peek" | "dm" | "settings" | "hall"
        )
    }
}

/// Pick previous (`-1`) or next (`+1`) channel id with wrap-around.
pub fn adjacent_channel_id(ids: &[String], current: Option<&str>, delta: isize) -> Option<String> {
    if ids.is_empty() {
        return None;
    }
    let Some(cur) = current else {
        return if delta >= 0 {
            ids.first().cloned()
        } else {
            ids.last().cloned()
        };
    };
    let Some(idx) = ids.iter().position(|id| id == cur) else {
        return if delta >= 0 {
            ids.first().cloned()
        } else {
            ids.last().cloned()
        };
    };
    if ids.len() == 1 {
        return None;
    }
    let len = ids.len() as isize;
    let next = (idx as isize + delta).rem_euclid(len) as usize;
    ids.get(next).cloned()
}

/// Apply a locally saved custom space rail order to the currently available space slugs.
/// Preserves the saved order for existing spaces, appends newly joined spaces at the end,
/// and prunes removed or duplicate slugs automatically.
pub fn apply_custom_space_order(slugs: &[String], saved_order: &[String]) -> Vec<String> {
    let mut present = std::collections::HashSet::with_capacity(slugs.len());
    let mut unique_slugs = Vec::with_capacity(slugs.len());
    for s in slugs {
        if s.is_empty() || !present.insert(s.as_str()) {
            continue;
        }
        unique_slugs.push(s.clone());
    }
    let mut out = Vec::with_capacity(unique_slugs.len());
    let mut placed = std::collections::HashSet::with_capacity(unique_slugs.len());
    for s in saved_order {
        if present.contains(s.as_str()) && placed.insert(s.as_str()) {
            out.push(s.clone());
        }
    }
    for s in &unique_slugs {
        if placed.insert(s.as_str()) {
            out.push(s.clone());
        }
    }
    out
}

#[cfg(test)]
mod regional_slug_tests {
    use super::*;

    #[test]
    fn regional_composite_slugs_round_trip_and_reject_injection() {
        assert!(is_valid_space_slug("hub"));
        assert!(is_valid_space_slug("central-legend.ap"));
        assert!(is_valid_space_slug("raid-2026.us-east"));
        assert_eq!(
            space_base("https://new.rooftop.gg", "central-legend.ap").as_deref(),
            Some("https://central-legend.ap.rooftop.gg")
        );
        assert_eq!(
            space_slug("https://new.rooftop.gg", "https://central-legend.ap.rooftop.gg").as_deref(),
            Some("central-legend.ap")
        );
        assert!(is_hub_space("https://central-legend.ap.rooftop.gg", "https://hub.rooftop.gg"));
        assert!(!is_hub_space("https://a.b.c.rooftop.gg", "https://hub.rooftop.gg"));
        assert!(!is_hub_space("https://new.rooftop.gg", "https://hub.rooftop.gg"));
        assert!(!is_hub_space("https://evil.example", "https://hub.rooftop.gg"));
        for bad in ["", ".ap", "guild.", "a..b", "a.b.c", "../evil", "evil.com/", "-bad", "bad-"] {
            assert!(!is_valid_space_slug(bad), "must reject {bad:?}");
            assert!(space_base("https://new.rooftop.gg", bad).is_none(), "space_base must reject {bad:?}");
        }
    }
}
