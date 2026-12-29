fn is_private_host(host: &str) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h.is_empty()
        || h == "localhost"
        || h.ends_with(".localhost")
        || h.ends_with(".local")
        || h.ends_with(".internal")
        || h.ends_with(".home.arpa")
    {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                let [a, b, _, _] = v4.octets();
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_multicast()
                    || (a == 100 && (64..=127).contains(&b))
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00
                    || (v6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
    }
    false
}

pub fn is_safe_remote_media_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw.trim()) else {
        return false;
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    match parsed.scheme() {
        "https" => !is_private_host(host),
        // Plain http only on this machine: a local server's pictures (`hub.localhost`, as the tests run it).
        "http" => host == "127.0.0.1" || host == "localhost" || host.ends_with(".localhost") || host == "::1",
        _ => false,
    }
}

/// Strict 32-hex validation for server-generated video poster file IDs.
/// Prevents untrusted messages from injecting arbitrary third-party URLs or path segments into `FileRef::poster`.
pub fn is_valid_poster_id(id: &str) -> bool {
    let trimmed = id.trim();
    trimmed.len() == 32 && trimmed.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(test)]
mod tests {
    use super::{is_safe_remote_media_url, is_valid_poster_id};

    #[test]
    fn plain_http_only_on_this_machine() {
        assert!(is_safe_remote_media_url("http://localhost:4301/files/a"));
        assert!(is_safe_remote_media_url("http://hub.localhost:4301/files/a"));
        assert!(!is_safe_remote_media_url("http://example.com/files/a"));
        assert!(!is_safe_remote_media_url("http://localhost.example.com/files/a"));
        assert!(!is_safe_remote_media_url("https://hub.localhost/files/a"));
        assert!(is_safe_remote_media_url("https://cdn.example.com/a.png"));
    }

    #[test]
    fn poster_id_requires_strict_32_hex() {
        assert!(is_valid_poster_id("0123456789abcdef0123456789abcdef"));
        assert!(!is_valid_poster_id("https://evil.example/track.jpg"));
        assert!(!is_valid_poster_id("../0123456789abcdef0123456789abc"));
        assert!(!is_valid_poster_id("0123456789ABCDEF0123456789ABCDEF"));
        assert!(!is_valid_poster_id("short"));
        assert!(!is_valid_poster_id(""));
    }
}
