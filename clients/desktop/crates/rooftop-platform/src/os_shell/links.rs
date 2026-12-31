//! Rooftop links: rooftop:// addresses, invitations, and links to a message.

/// Parse a `rooftop://` deep link into a normalized HTTP(S) target URL (matching `electron/main.ts:linkAddress()`).
pub fn parse_rooftop_deep_link(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("rooftop://")?;
    if rest.is_empty() {
        return None;
    }
    if rest.starts_with("games/") {
        return Some(trimmed.to_string());
    }
    if rest.starts_with("i/") || rest.starts_with("u/") {
        return Some(format!("https://rooftop.gg/{rest}"));
    }
    let host_part = rest.split(['/', '#', '?']).next().unwrap_or("");
    let host_no_port = host_part.split(':').next().unwrap_or("");
    let is_local = host_no_port == "127.0.0.1"
        || host_no_port == "localhost"
        || host_no_port.ends_with(".localhost");
    let scheme = if is_local { "http" } else { "https" };
    // Match `electron/main.ts:linkAddress()`: `rooftop://<host>#i=...` (no path) normalizes to `/join#i=...`,
    // while `#admin=` owner links keep their root path cleanly (`/#admin=...`).
    let normalized = if !rest.contains('/') && rest.contains('#') {
        if rest.contains("#admin=") || rest.contains("#a=") {
            rest.replacen('#', "/#", 1)
        } else {
            rest.replacen('#', "/join#", 1)
        }
    } else {
        rest.to_string()
    };
    Some(format!("{scheme}://{normalized}"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedDeepLink {
    Server {
        base: String,
        invite: Option<String>,
        admin: Option<String>,
        room: Option<String>,
        room_key: Option<String>,
    },
    Friend(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InviteKind {
    Room,
    Server,
    Friend,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedInvite {
    pub kind: InviteKind,
    pub href: String,
    pub base: Option<String>,
    pub slug: Option<String>,
    pub key: Option<String>,
    pub room_id: Option<String>,
    pub room_key: Option<String>,
    pub room_name: Option<String>,
    pub server_name: Option<String>,
    pub pseudo: Option<String>,
}

/// The server key, optional owner claim token, room id, and private room key a link carries
/// (`#i=<key>&admin=<token>&r=<room>&rk=<roomKey>`).
fn parse_invite_hash(frag: &str) -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let rest = frag.trim_start_matches('#');
    if rest.is_empty() {
        return (None, None, None, None);
    }
    if !rest.contains('=') {
        return (Some(rest.to_string()), None, None, None);
    }
    let mut key = None;
    let mut admin = None;
    let mut room = None;
    let mut room_key = None;
    for pair in rest.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let v = v.trim();
            if v.is_empty() {
                continue;
            }
            match k {
                "i" => key = Some(v.to_string()),
                "owner" | "admin" | "a" => admin = Some(v.to_string()),
                "r" => room = Some(v.to_string()),
                "rk" => room_key = Some(v.to_string()),
                _ => {}
            }
        }
    }
    (key, admin, room, room_key)
}

fn is_invite_host(host: &str, front_url: &str) -> bool {
    let h = host.to_ascii_lowercase();
    if h == "rooftop.gg"
        || h == "www.rooftop.gg"
        || h.ends_with(".rooftop.gg")
        || h == "localhost"
        || h.ends_with(".localhost")
        || h == "127.0.0.1"
    {
        return true;
    }
    if let Ok(front) = url::Url::parse(front_url) {
        if let Some(fh) = front.host_str() {
            let domain = fh.to_ascii_lowercase();
            let root = domain.strip_prefix("new.").unwrap_or(&domain);
            if h == domain || h == root || h.ends_with(&format!(".{root}")) {
                return true;
            }
        }
    }
    false
}

/// A link to one message of a room's text (`…#…&r=<room>&m=<id>`, « Copier le lien du message »): the room and the message.
pub fn message_link(raw: &str, front_url: &str) -> Option<(String, u64)> {
    let parsed = url::Url::parse(raw.trim()).ok()?;
    if !is_invite_host(parsed.host_str()?, front_url) {
        return None;
    }
    let mut room = None;
    let mut id = None;
    for pair in parsed.fragment()?.split('&') {
        match pair.split_once('=') {
            Some(("r", v)) if !v.is_empty() => room = Some(v.to_string()),
            Some(("m", v)) => id = v.parse::<u64>().ok().filter(|n| *n > 0),
            _ => {}
        }
    }
    Some((room?, id?))
}

/// Decode a single URL path segment's `%XX` bytes strictly as UTF-8, rejecting malformed escapes,
/// embedded slashes, or control characters.
fn percent_decode_segment(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).ok()?;
    let trimmed = decoded.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_control())
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// Extract a Rooftop friend handle from `/i/@<pseudo>`, `/i/%40<pseudo>`, `/u/<pseudo>`,
/// `/u/@<pseudo>`, or `/u/%40<pseudo>`.
fn extract_friend_pseudo(path: &str) -> Option<String> {
    let raw = if let Some(after) = path.strip_prefix("/i/") {
        after
            .strip_prefix('@')
            .or_else(|| after.strip_prefix("%40"))?
    } else if let Some(after) = path.strip_prefix("/u/") {
        after
            .strip_prefix('@')
            .or_else(|| after.strip_prefix("%40"))
            .unwrap_or(after)
    } else {
        return None;
    };
    if raw.contains('/') {
        return None;
    }
    let decoded = percent_decode_segment(raw)?;
    let pseudo = decoded.strip_prefix('@').unwrap_or(&decoded).trim();
    if pseudo.is_empty() || pseudo.contains('/') {
        return None;
    }
    Some(pseudo.to_string())
}

/// Parse a single URL as a Rooftop friend / server / room invite (1:1 with `shared/protocol/invites.ts:inviteInLink`).
pub fn parse_invite_url(raw: &str, front_url: &str) -> Option<ParsedInvite> {
    let trimmed = raw.trim().trim_end_matches([',', '.', ';', ':', '!', '?', ')', ']']);
    let parsed = url::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?;
    if !is_invite_host(host, front_url) {
        return None;
    }
    let path = parsed.path().trim_end_matches('/');
    if let Some(pseudo) = extract_friend_pseudo(path) {
        return Some(ParsedInvite {
            kind: InviteKind::Friend,
            href: trimmed.to_string(),
            base: None,
            slug: None,
            key: None,
            room_id: None,
            room_key: None,
            room_name: None,
            server_name: None,
            pseudo: Some(pseudo),
        });
    }
    if let Some(after) = path.strip_prefix("/i/") {
        if !after.contains('/') && rooftop_core::store::is_valid_space_slug(after) {
            let (key, _admin, room_id, room_key) = parsed
                .fragment()
                .map(parse_invite_hash)
                .unwrap_or((None, None, None, None));
            let slug = after.to_ascii_lowercase();
            let base = if let Ok(front) = url::Url::parse(front_url) {
                front.host_str().map(|fh| {
                    let domain = fh.strip_prefix("new.").unwrap_or(fh);
                    let port = front.port().map(|p| format!(":{p}")).unwrap_or_default();
                    format!("{}://{slug}.{domain}{port}", front.scheme())
                })
            } else {
                None
            };
            let kind = if room_id.is_some() {
                InviteKind::Room
            } else {
                InviteKind::Server
            };
            return Some(ParsedInvite {
                kind,
                href: trimmed.to_string(),
                base,
                slug: Some(slug),
                key,
                room_id,
                room_key,
                    room_name: None,
                server_name: None,
                pseudo: None,
            });
        }
    }
    if path == "/join" {
        let (key, _admin, room_id, room_key) = parsed
            .fragment()
            .map(parse_invite_hash)
            .unwrap_or((None, None, None, None));
        let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
        let base = format!("{}://{host}{port}", parsed.scheme());
        let kind = if room_id.is_some() {
            InviteKind::Room
        } else {
            InviteKind::Server
        };
        return Some(ParsedInvite {
            kind,
            href: trimmed.to_string(),
            base: Some(base),
            slug: host.split('.').next().map(|s| s.to_ascii_lowercase()),
            key,
            room_id,
            room_key,
            room_name: None,
            server_name: None,
            pseudo: None,
        });
    }
    None
}

/// Extract up to 3 Rooftop invites from a chat message and strip matched URLs + Electron's
/// `Viens dans X, sur Y :` / `Come to X, on Y:` boilerplate (1:1 with `shared/protocol/invites.ts:extractInvites`).
pub fn extract_invites(text: &str, front_url: &str) -> (String, Vec<ParsedInvite>) {
    let mut invites: Vec<ParsedInvite> = Vec::new();
    let mut kept_tokens: Vec<&str> = Vec::new();
    let mut seen_hrefs: std::collections::HashSet<String> = std::collections::HashSet::new();

    for tok in text.split_whitespace() {
        let bare = tok.trim_end_matches([',', '.', ';', ':', '!', '?', ')', ']']);
        if (bare.starts_with("https://") || bare.starts_with("http://")) && invites.len() < 3 {
            // A link to a message stays a link in the text: it opens the room there, it is no invitation card.
            if let Some(inv) = parse_invite_url(bare, front_url).filter(|_| message_link(bare, front_url).is_none()) {
                if seen_hrefs.insert(inv.href.clone()) {
                    invites.push(inv);
                }
                continue;
            }
        }
        kept_tokens.push(tok);
    }

    if invites.is_empty() {
        return (text.to_string(), invites);
    }

    let mut clean = kept_tokens.join(" ").trim().to_string();
    if invites.len() == 1 && !clean.is_empty() && !clean.contains('\n') {
        let stripped = clean.trim_end_matches([':', ' ', '\u{00A0}']);
        let room_pair = stripped
            .strip_prefix("Viens dans ")
            .and_then(|rest| rest.rsplit_once(", sur "))
            .or_else(|| {
                stripped
                    .strip_prefix("Come to ")
                    .and_then(|rest| rest.rsplit_once(", on "))
            });
        if let Some((rname, sname)) = room_pair {
            let rn = rname.trim();
            let sn = sname.trim();
            if !rn.is_empty() && !sn.is_empty() {
                invites[0].room_name = Some(rn.to_string());
                invites[0].server_name = Some(sn.to_string());
                clean.clear();
            }
        } else if let Some(sname) = stripped
            .strip_prefix("Viens sur ")
            .or_else(|| stripped.strip_prefix("Come to "))
        {
            let sn = sname.trim();
            if !sn.is_empty() {
                invites[0].server_name = Some(sn.to_string());
                clean.clear();
            }
        }
    }
    (clean, invites)
}

/// Resolve a `rooftop://` or `http(s)://` invite / friend URL into its exact server base + invite key + room
/// (matching `src/main.ts:readLink()` and `friendOfLink()`).
pub fn resolve_deep_link(raw: &str, front_url: &str) -> Option<ResolvedDeepLink> {
    let normalized = if raw.trim().starts_with("rooftop://") {
        parse_rooftop_deep_link(raw)?
    } else {
        raw.trim().to_string()
    };
    let parsed = url::Url::parse(&normalized).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let path = parsed.path().trim_end_matches('/');
    if let Some(host) = parsed.host_str() {
        if is_invite_host(host, front_url) {
            if let Some(pseudo) = extract_friend_pseudo(path) {
                return Some(ResolvedDeepLink::Friend(pseudo));
            }
        }
    }
    let (invite, admin, room, room_key) = parsed
        .fragment()
        .map(parse_invite_hash)
        .unwrap_or((None, None, None, None));

    // `rooftop.gg/i/<server>#<key>` resolves to `https://<server>.<domain>`
    if let Some(server_slug) = path.strip_prefix("/i/") {
        if !server_slug.contains('/') && rooftop_core::store::is_valid_space_slug(server_slug) {
            if let Ok(front) = url::Url::parse(front_url) {
                if let Some(fhost) = front.host_str() {
                    let domain = fhost.strip_prefix("new.").unwrap_or(fhost);
                    let port = front
                        .port()
                        .map(|p| format!(":{p}"))
                        .unwrap_or_default();
                    let base = format!(
                        "{}://{}.{domain}{port}",
                        front.scheme(),
                        server_slug.to_ascii_lowercase()
                    );
                    return Some(ResolvedDeepLink::Server {
                        base,
                        invite,
                        admin: None,
                        room,
                        room_key,
                    });
                }
            }
        }
    }

    let host = parsed.host_str()?;
    let port = parsed
        .port()
        .map(|p| format!(":{p}"))
        .unwrap_or_default();
    let base = format!("{}://{host}{port}", parsed.scheme());
    Some(ResolvedDeepLink::Server {
        base,
        invite,
        admin,
        room,
        room_key,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn a_message_link_opens_its_room_and_stays_a_link() {
        let front = "https://rooftop.gg";
        let link = "https://rooftop.gg/i/hub#i=KEY&r=room1&m=42";
        assert_eq!(super::message_link(link, front), Some(("room1".to_string(), 42)));
        assert_eq!(super::message_link("https://rooftop.gg/i/hub#i=KEY&r=room1", front), None);
        assert_eq!(super::message_link("https://example.com/i/hub#r=room1&m=42", front), None);
        let (text, invites) = super::extract_invites(&format!("regarde {link}"), front);
        assert!(invites.is_empty());
        assert_eq!(text, format!("regarde {link}"));
    }

#[test]
    fn parses_rooftop_deep_links() {
        assert_eq!(
            parse_rooftop_deep_link("rooftop://rooftop.gg/i/hub#r=abc").as_deref(),
            Some("https://rooftop.gg/i/hub#r=abc")
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://127.0.0.1:4301/join#key").as_deref(),
            Some("http://127.0.0.1:4301/join#key")
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://hub.rooftop.gg#i=abc123").as_deref(),
            Some("https://hub.rooftop.gg/join#i=abc123")
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://chat.team.org/#admin=tok123").as_deref(),
            Some("https://chat.team.org/#admin=tok123")
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://chat.team.org#admin=tok123").as_deref(),
            Some("https://chat.team.org/#admin=tok123")
        );
        assert_eq!(
            resolve_deep_link("rooftop://chat.team.org/#admin=tok123", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Server {
                base: "https://chat.team.org".to_string(),
                invite: None,
                admin: Some("tok123".to_string()),
                room: None,
                room_key: None,
            })
        );
        assert_eq!(
            resolve_deep_link("rooftop://localhost:4300/#admin=localtok", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Server {
                base: "http://localhost:4300".to_string(),
                invite: None,
                admin: Some("localtok".to_string()),
                room: None,
                room_key: None,
            })
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://dev.localhost:4301#i=xyz").as_deref(),
            Some("http://dev.localhost:4301/join#i=xyz")
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://rooftop.gg/app/#games/out-4-blood").as_deref(),
            Some("https://rooftop.gg/app/#games/out-4-blood")
        );
        assert_eq!(
            parse_rooftop_deep_link("rooftop://games/out-4-blood").as_deref(),
            Some("rooftop://games/out-4-blood")
        );
        assert_eq!(parse_rooftop_deep_link("https://rooftop.gg"), None);
        assert_eq!(
            resolve_deep_link("rooftop://hub.rooftop.gg#i=abc123", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Server {
                base: "https://hub.rooftop.gg".into(),
                invite: Some("abc123".into()),
                admin: None,
                room: None,
                room_key: None,
            })
        );
        assert_eq!(
            resolve_deep_link(
                "rooftop://rooftop.gg/i/squad#i=secret&r=room42&rk=key9",
                "https://new.rooftop.gg"
            ),
            Some(ResolvedDeepLink::Server {
                base: "https://squad.rooftop.gg".into(),
                invite: Some("secret".into()),
                admin: None,
                room: Some("room42".into()),
                room_key: Some("key9".into()),
            })
        );
        assert_eq!(
            resolve_deep_link("rooftop://rooftop.gg/i/@alex", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Friend("alex".into()))
        );
        assert_eq!(
            resolve_deep_link("rooftop://i/@alex", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Friend("alex".into()))
        );
        assert_eq!(
            resolve_deep_link("rooftop://u/alex", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Friend("alex".into()))
        );
        assert_eq!(
            resolve_deep_link("https://rooftop.gg/u/Jean%20Marc", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Friend("Jean Marc".into()))
        );
        assert_eq!(
            resolve_deep_link("https://rooftop.gg/i/%40H%C3%A9ri/", "https://new.rooftop.gg"),
            Some(ResolvedDeepLink::Friend("Héri".into()))
        );
        assert_eq!(
            parse_invite_url("https://rooftop.gg/u/@Capponuts", "https://new.rooftop.gg")
                .and_then(|i| i.pseudo),
            Some("Capponuts".into())
        );
        assert_eq!(
            parse_invite_url("https://example.com/u/Capponuts", "https://new.rooftop.gg"),
            None
        );
        assert_eq!(
            parse_invite_url("https://rooftop.gg/i/@bad%2Fpath", "https://new.rooftop.gg"),
            None
        );

        let (clean_fr, inv_fr) = extract_invites(
            "Viens dans Salon de Ludus, sur Rooftop : https://rooftop.gg/i/hub#i=inviteKeyDemo01&r=b705a80",
            "https://new.rooftop.gg",
        );
        assert_eq!(clean_fr, "");
        assert_eq!(inv_fr.len(), 1);
        assert_eq!(inv_fr[0].kind, InviteKind::Room);
        assert_eq!(inv_fr[0].room_name.as_deref(), Some("Salon de Ludus"));
        assert_eq!(inv_fr[0].server_name.as_deref(), Some("Rooftop"));
        assert_eq!(inv_fr[0].room_id.as_deref(), Some("b705a80"));
        assert_eq!(inv_fr[0].base.as_deref(), Some("https://hub.rooftop.gg"));

        let (clean_legacy, inv_legacy) = extract_invites(
            "https://hub.rooftop.gg/join#r=3c7101a8",
            "https://new.rooftop.gg",
        );
        assert_eq!(clean_legacy, "");
        assert_eq!(inv_legacy.len(), 1);
        assert_eq!(inv_legacy[0].kind, InviteKind::Room);
        assert_eq!(inv_legacy[0].room_id.as_deref(), Some("3c7101a8"));
        assert_eq!(inv_legacy[0].base.as_deref(), Some("https://hub.rooftop.gg"));

        // Regional composite slugs (`guild.ap`) resolve cleanly via `/i/<slug>` and render as chat invites.
        assert_eq!(
            resolve_deep_link(
                "https://rooftop.gg/i/central-legend.ap#i=secret&r=room1",
                "https://new.rooftop.gg"
            ),
            Some(ResolvedDeepLink::Server {
                base: "https://central-legend.ap.rooftop.gg".into(),
                invite: Some("secret".into()),
                admin: None,
                room: Some("room1".into()),
                room_key: None,
            })
        );
        let (clean_ap, inv_ap) = extract_invites(
            "https://rooftop.gg/i/central-legend.ap#secret",
            "https://new.rooftop.gg",
        );
        assert_eq!(clean_ap, "");
        assert_eq!(inv_ap.len(), 1);
        assert_eq!(inv_ap[0].slug.as_deref(), Some("central-legend.ap"));
        assert_eq!(inv_ap[0].base.as_deref(), Some("https://central-legend.ap.rooftop.gg"));
        assert!(parse_invite_url("https://rooftop.gg/i/a.b.c#secret", "https://new.rooftop.gg").is_none());
    }
}
