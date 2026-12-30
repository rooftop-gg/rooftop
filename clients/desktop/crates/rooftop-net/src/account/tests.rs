use super::*;

#[test]
fn absorb_cookies_coalesces_duplicates_and_blocks_post_logout_resurrection() {
    let http = RooftopHttp::new(
        "https://rooftop.example".into(),
        "https://front.example".into(),
        "https://updates.example".into(),
        Some("sid=v0".into()),
    );
    let (_, ep1, rev1) = http.account_headers_with_epoch("fr");
    let (_, ep_stale, rev_stale) = http.account_headers_with_epoch("fr");
    let mut h = HeaderMap::new();
    h.append(SET_COOKIE, HeaderValue::from_static("sid=; Max-Age=0; Path=/"));
    h.append(SET_COOKIE, HeaderValue::from_static("sid=v1; Path=/; HttpOnly"));
    let (ep_after_dup, _) = http.absorb_cookies(&h, ep1, rev1).unwrap();
    assert_eq!(ep_after_dup, ep1);
    assert_eq!(http.current_cookie().as_deref(), Some("sid=v1"));
    assert_eq!(http.take_updated_cookie(), Some(Some("sid=v1".into())));

    // Late concurrent response from old cookie_rev drops stale ops for already-mutated cookie
    // names (`sid`), while still applying updates to untouched cookie names (`locale`)!
    let mut late = HeaderMap::new();
    late.append(SET_COOKIE, HeaderValue::from_static("sid=old_overwrite; Path=/"));
    late.append(SET_COOKIE, HeaderValue::from_static("locale=en; Path=/"));
    assert!(http.absorb_cookies(&late, ep_stale, rev_stale).is_some());
    assert_eq!(http.current_cookie().as_deref(), Some("locale=en; sid=v1"));
    // And a concurrent rotation of `sid` racing a sibling `locale` update is preserved too!
    let (_, ep_race_a, rev_race_a) = http.account_headers_with_epoch("fr");
    let (_, ep_race_b, rev_race_b) = http.account_headers_with_epoch("fr");
    let mut aux_upd = HeaderMap::new();
    aux_upd.append(SET_COOKIE, HeaderValue::from_static("locale=fr; Path=/"));
    assert!(http.absorb_cookies(&aux_upd, ep_race_a, rev_race_a).is_some());
    let mut sid_rot = HeaderMap::new();
    sid_rot.append(SET_COOKIE, HeaderValue::from_static("sid=v1_rot; Path=/"));
    assert!(http.absorb_cookies(&sid_rot, ep_race_b, rev_race_b).is_some());
    assert_eq!(http.current_cookie().as_deref(), Some("locale=fr; sid=v1_rot"));
    // Clear locale before continuing
    let (_, ep_rm, rev_rm) = http.account_headers_with_epoch("fr");
    let mut rm_loc = HeaderMap::new();
    rm_loc.append(SET_COOKIE, HeaderValue::from_static("locale=; Max-Age=0; Path=/"));
    assert!(http.absorb_cookies(&rm_loc, ep_rm, rev_rm).is_some());
    assert_eq!(http.current_cookie().as_deref(), Some("sid=v1_rot"));

    // Rotating cookie name (sid -> sid_v2) keeps session alive cleanly
    let (_, ep_rot, rev_rot) = http.account_headers_with_epoch("fr");
    let mut rot_h = HeaderMap::new();
    rot_h.append(SET_COOKIE, HeaderValue::from_static("sid=; Max-Age=0; Path=/"));
    rot_h.append(SET_COOKIE, HeaderValue::from_static("sid_v2=fresh; Path=/"));
    let (ep_after_rot, rev_after_rot) = http.absorb_cookies(&rot_h, ep_rot, rev_rot).unwrap();
    assert_eq!(ep_after_rot, ep_rot);
    assert_eq!(http.current_cookie().as_deref(), Some("sid_v2=fresh"));

    // Stale 401 from an older cookie_rev MUST NOT wipe a freshly rotated session cookie;
    // genuine 401/signedIn:false matching (auth_epoch, cookie_rev) wipes auxiliary-only jars too.
    http.clear_invalidated_session(ep_rot, rev_after_rot.wrapping_sub(1));
    assert_eq!(http.current_cookie().as_deref(), Some("sid_v2=fresh"));
    let (_, ep_clear, sep_otp, rev_clear) = http.account_headers_with_epochs("fr");
    let mut aux_only = HeaderMap::new();
    aux_only.append(SET_COOKIE, HeaderValue::from_static("locale=fr; Path=/"));
    aux_only.append(SET_COOKIE, HeaderValue::from_static("sid_v2=x; Max-Age=-1; Path=/"));
    let (ep_aux, rev_aux) = http.absorb_cookies(&aux_only, ep_clear, rev_clear).unwrap();
    http.clear_invalidated_session(ep_aux, rev_aux);
    assert_eq!(http.current_cookie(), None);
    let mut stale = HeaderMap::new();
    stale.append(SET_COOKIE, HeaderValue::from_static("sid=zombie; Path=/"));
    assert_eq!(http.absorb_cookies(&stale, ep_clear, rev_clear), None);

    // verify_otp started before the background clear MUST still succeed (guarded by signout_epoch)
    let mut fresh_login = HeaderMap::new();
    fresh_login.append(SET_COOKIE, HeaderValue::from_static("sid=new_login; Path=/"));
    assert!(http.absorb_signin_cookies(&fresh_login, sep_otp).is_ok());
    assert_eq!(http.current_cookie().as_deref(), Some("sid=new_login"));

    // All 3 RFC 6265 §5.1.1 date formats + Max-Age precedence + server Date header clock-skew immunity
    let ref_2026 = RooftopHttp::parse_http_date_unix("Sun, 06 Dec 2026 00:00:00 GMT").unwrap();
    assert!(!RooftopHttp::set_cookie_is_expired(
        "sid=v1; Expires=Sunday, 06-Nov-37 08:49:37 GMT; Path=/",
        ref_2026,
    ));
    assert!(!RooftopHttp::set_cookie_is_expired(
        "sid=v1; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/",
        ref_2026,
    ));
    assert!(RooftopHttp::set_cookie_is_expired(
        "sid=v1; Expires=Sunday, 06-Nov-94 08:49:37 GMT; Path=/",
        ref_2026,
    ));
    assert!(RooftopHttp::set_cookie_is_expired(
        "sid=v1; Expires=Sun Nov  6 08:49:37 1994; Path=/",
        ref_2026,
    ));
    // Weekday-less IMF-fixdate (RFC 6265 §5.1.1) and strict calendar/time range validation
    assert!(RooftopHttp::set_cookie_is_expired(
        "sid=deleted; Expires=01 Jan 1970 00:00:00 GMT; Path=/",
        ref_2026,
    ));
    assert!(RooftopHttp::parse_http_date_unix("29 Feb 2024 12:00:00 GMT").is_some());
    assert_eq!(RooftopHttp::parse_http_date_unix("29 Feb 2026 00:00:00 GMT"), None);
    assert_eq!(RooftopHttp::parse_http_date_unix("32 Jan 2026 00:00:00 GMT"), None);
    assert_eq!(RooftopHttp::parse_http_date_unix("01 Jan 2026 25:00:00 GMT"), None);
    // Clearing-only sign-in response still applies deletions before returning MissingCookie
    let (_, _, sep_clr, _) = http.account_headers_with_epochs("fr");
    let mut clr_only = HeaderMap::new();
    clr_only.append(SET_COOKIE, HeaderValue::from_static("sid=; Max-Age=0; Path=/"));
    assert_eq!(
        http.absorb_signin_cookies(&clr_only, sep_clr),
        Err(SignInAbsorbErr::MissingCookie)
    );
    assert_eq!(http.current_cookie(), None);
    assert!(http.absorb_signin_cookies(&fresh_login, sep_clr).is_ok());
    assert_eq!(http.current_cookie().as_deref(), Some("sid=new_login"));
    // Response Date header overrides skewed local wall clock when evaluating Expires
    let mut skewed_h = HeaderMap::new();
    skewed_h.insert(DATE, HeaderValue::from_static("Sun, 06 Dec 2020 00:00:00 GMT"));
    skewed_h.append(
        SET_COOKIE,
        HeaderValue::from_static("sid=skew_ok; Expires=Sun, 06 Dec 2021 00:00:00 GMT; Path=/"),
    );
    assert_eq!(
        RooftopHttp::coalesce_set_cookies(&skewed_h).get("sid"),
        Some(&Some("skew_ok".to_string()))
    );

    // Explicit sign-out blocks any in-flight request or verify_otp and preserves Cancelled distinction
    let (_, ep2, sep2, rev2) = http.account_headers_with_epochs("fr");
    http.set_cookie(None);
    assert_eq!(http.absorb_cookies(&stale, ep2, rev2), None);
    assert_eq!(
        http.absorb_signin_cookies(&stale, sep2),
        Err(SignInAbsorbErr::Cancelled(Some("sid=zombie".into())))
    );
    assert_eq!(
        http.absorb_signin_cookies(&HeaderMap::new(), sep2),
        Err(SignInAbsorbErr::Cancelled(None))
    );
    assert_eq!(http.current_cookie(), None);
}

#[test]
fn parse_otp_send_error_maps_known_codes_cleanly() {
    assert_eq!(parse_otp_send_error(429, r#"{"error":"busy"}"#), "busy");
    assert_eq!(parse_otp_send_error(429, r#"{"error":"busy","retryAfter":24}"#), "busy:24");
    assert_eq!(parse_otp_send_error(400, r#"{"error":"disposable","message":"..."}"#), "disposable");
    assert_eq!(parse_otp_send_error(400, r#"{"error":"no_mx"}"#), "no_mx");
    assert_eq!(parse_otp_send_error(400, r#"{"error":"invalid"}"#), "invalid");
    assert_eq!(parse_otp_send_error(502, r#"{"error":"down"}"#), "down");
    assert_eq!(parse_otp_send_error(500, "<html>500</html>"), "otp_failed");

    assert_eq!(parse_otp_verify_error(400, r#"{"code":"OTP_EXPIRED","error":"expired"}"#), "expired");
    assert_eq!(parse_otp_verify_error(429, r#"{"code":"INVALID_OTP","error":"max_attempts"}"#), "max_attempts");
    assert_eq!(parse_otp_verify_error(400, r#"{"code":"INVALID_OTP","error":"wrong","attemptsLeft":2}"#), "wrong_code:2");
    assert_eq!(parse_otp_verify_error(429, r#"{"error":"busy","retryAfter":90}"#), "busy:90");
    assert_eq!(parse_otp_verify_error(502, "bad gateway"), "otp_http_502");
}

#[test]
fn error_report_filters_loopback_and_scrubs_secrets() {
    assert!(!should_report_to_front(""));
    assert!(!should_report_to_front("http://127.0.0.1:4301"));
    assert!(!should_report_to_front("http://localhost:4301"));
    assert!(!should_report_to_front("http://10.0.2.2:4399"));
    assert!(should_report_to_front("https://new.rooftop.gg"));

    let cleaned = scrub_error_report_message(
        "connect failed url=https://hub.rooftop.gg/ws?token=SECRET123#key=XYZ\nline2",
    );
    assert!(!cleaned.contains("SECRET123"));
    assert!(!cleaned.contains("key=XYZ"));
    assert!(cleaned.contains("url=https://hub.rooftop.gg/ws"));
    assert!(!cleaned.contains('\n'));

    // Private self-hosted server domains, IPs, and URL userinfo must be redacted before reaching /api/report.
    let selfhost = scrub_error_report_message(
        "net_ws closed url=wss://chat.private-guild.org:8443/ws?token=abc peer=https://user:pass@198.51.100.9/api/info",
    );
    assert!(!selfhost.contains("private-guild.org"));
    assert!(!selfhost.contains("198.51.100.9"));
    assert!(!selfhost.contains("user:pass"));
    assert!(!selfhost.contains("token=abc"));
    assert!(selfhost.contains("url=wss://<redacted-host>/ws"));
    assert!(selfhost.contains("peer=https://<redacted-host>/api/info"));
}

#[test]
fn error_report_json_attaches_stable_pseudonymous_device_id_for_live_and_flushed_crashes() {
    let id1 = anonymous_telemetry_device_id();
    let id2 = anonymous_telemetry_device_id();
    assert_eq!(id1, id2);
    assert_eq!(id1.len(), 16);
    assert!(id1.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));

    let raw = build_error_report_json("audio_output", "output_flapping in_call=true");
    let parsed: serde_json::Value = serde_json::from_str(&raw).expect("valid report json");
    assert_eq!(parsed["where"], "audio_output");
    assert_eq!(parsed["message"], "output_flapping in_call=true");
    assert_eq!(parsed["device"], id1);
    assert!(parsed["system"].as_str().unwrap_or("").starts_with("rust-"));

    // Flushed pending crashes (native_crash, dirty_exit, retried panics) share the exact same builder and carry `device`.
    let flushed = build_error_report_json_with_meta(
        "native_crash",
        "sig=11 fault=0x0",
        "3420",
        "rust-linux-x86_64",
    );
    let parsed_flushed: serde_json::Value = serde_json::from_str(&flushed).expect("valid flushed json");
    assert_eq!(parsed_flushed["where"], "native_crash");
    assert_eq!(parsed_flushed["version"], "3420");
    assert_eq!(parsed_flushed["system"], "rust-linux-x86_64");
    assert_eq!(parsed_flushed["device"], id1);
}

#[test]
fn load_or_create_telemetry_id_persists_recovers_corrupt_and_handles_concurrent_init() {
    let base = std::env::temp_dir().join(format!(
        "rooftop-telemetry-id-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::remove_dir_all(&base);

    // Cold start creates and persists a valid 16-hex ID, reload returns the same ID.
    let created = load_or_create_telemetry_id(&base);
    assert_eq!(created.len(), 16);
    assert!(created.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    assert_eq!(load_or_create_telemetry_id(&base), created);

    // Corrupt file is replaced atomically with a valid 16-hex ID.
    std::fs::write(base.join("telemetry_id"), "not-hex-corrupt!\n").unwrap();
    let recovered = load_or_create_telemetry_id(&base);
    assert_eq!(recovered.len(), 16);
    assert!(recovered.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    assert_eq!(load_or_create_telemetry_id(&base), recovered);

    // Concurrent first-launch threads converge on one single ID.
    let race_dir = base.join("race");
    let handles: Vec<_> = (0..6)
        .map(|_| {
            let d = race_dir.clone();
            std::thread::spawn(move || load_or_create_telemetry_id(&d))
        })
        .collect();
    let ids: Vec<String> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let persisted = load_or_create_telemetry_id(&race_dir);
    assert!(ids.iter().all(|id| id == &persisted));

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn parse_account_info_reads_synced_prefs() {
    let info = parse_account_info(serde_json::json!({
        "signedIn": true,
        "name": "Capponuts",
        "lang": "fr",
        "prefs": {
            "theme": "ruri",
            "fontSize": 16,
            "chatStyleView": "subtle",
            "ambiance": "pluie"
        }
    }));
    assert!(info.signed_in);
    let prefs = info.prefs.expect("prefs parsed");
    assert_eq!(prefs.theme.as_deref(), Some("ruri"));
    assert_eq!(prefs.font_size, Some(16));
    assert_eq!(prefs.chat_style_view.as_deref(), Some("subtle"));
    assert_eq!(prefs.ambiance.as_deref(), Some("pluie"));

    let empty = parse_account_info(serde_json::json!({
        "signedIn": true,
        "name": "Capponuts",
        "prefs": {}
    }));
    assert!(empty.prefs.is_none());
}

#[test]
fn only_a_file_refused_for_what_it_is_never_goes_again() {
    let of = |status: &str| upload_fate(&format!("upload failed ({status}): {{}}"));
    for status in ["400 Bad Request", "413 Payload Too Large", "415 Unsupported Media Type", "422 Unprocessable Entity"] {
        assert_eq!(of(status), UploadFate::Refused, "{status}");
    }
    for status in ["401 Unauthorized", "408 Request Timeout", "429 Too Many Requests", "500 Internal Server Error", "503 Service Unavailable"] {
        assert_eq!(of(status), UploadFate::Later, "{status}");
    }
    assert_eq!(of("403 Forbidden"), UploadFate::Forbidden);
    assert_eq!(upload_fate("error sending request: connection refused"), UploadFate::Later);
}

#[tokio::test]
async fn net_loopback_probe_self_host_reads_info_sends_zero_cookies_and_rejects_front_or_oversized() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_one_shot(body: String) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
            req
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    let http = RooftopHttp::new(
        "https://rooftop.gg".into(),
        "https://new.rooftop.gg".into(),
        "https://updates.rooftop.gg".into(),
        Some("rooftop.session_token=SUPER_SECRET_COOKIE".into()),
    );

    // 1) Valid standalone self-hosted server: parses metadata and NEVER sends Rooftop cookie.
    let (base_ok, req_ok) = spawn_one_shot(
        r#"{"app":"rooftop","protocol":2,"name":"Clan Paul","icon":"ico_abc-1","password":true,"access":"private"}"#.into(),
    )
    .await;
    let probed = http.probe_self_host(&base_ok).await.expect("valid self-host probe");
    let raw_req = req_ok.await.unwrap();
    assert!(
        !raw_req.to_ascii_lowercase().contains("cookie:") && !raw_req.contains("SUPER_SECRET_COOKIE"),
        "self-host probe must never leak Rooftop session cookies: {raw_req}"
    );
    assert_eq!(probed.name, "Clan Paul");
    assert_eq!(probed.icon.as_deref(), Some("ico_abc-1"));
    assert!(probed.password);
    assert_eq!(probed.access.as_deref(), Some("private"));

    // 2) Rejects front/multi-place servers (`places` non-null) so users don't add front desks as places.
    let (base_front, _req_front) = spawn_one_shot(
        r#"{"app":"rooftop","protocol":2,"places":"rooftop.gg"}"#.into(),
    )
    .await;
    assert!(http.probe_self_host(&base_front).await.is_err());

    // 3) Rejects oversized /api/info responses (> 64 KB).
    let huge = format!(r#"{{"app":"rooftop","name":"{}"}}"#, "A".repeat(70 * 1024));
    let (base_huge, _req_huge) = spawn_one_shot(huge).await;
    assert!(http.probe_self_host(&base_huge).await.is_err());
}

#[tokio::test]
async fn net_loopback_link_preview_and_gifs_route_to_self_hosted_origin_without_cookies() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_one_shot(body: String) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
            req
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    // Use an unreachable front_url to prove neither call touches front_url when routed to a self-hosted base.
    let http = RooftopHttp::new(
        "https://rooftop.gg".into(),
        "http://127.0.0.1:1".into(),
        "https://updates.rooftop.gg".into(),
        Some("rooftop.session_token=SUPER_SECRET_COOKIE".into()),
    );

    let (preview_base, preview_req) = spawn_one_shot(
        r#"{"preview":{"url":"https://example.org","title":"Self-Host Preview"}}"#.into(),
    )
    .await;
    let lp = http
        .link_preview_on(&preview_base, "https://example.org")
        .await
        .expect("preview ok")
        .expect("preview present");
    assert_eq!(lp.title.as_deref(), Some("Self-Host Preview"));
    let raw_preview = preview_req.await.unwrap();
    assert!(raw_preview.starts_with("GET /api/preview?url="));
    assert!(!raw_preview.contains("SUPER_SECRET_COOKIE"));

    let (gifs_base, gifs_req) = spawn_one_shot(
        r#"{"gifs":[{"url":"https://cdn.example/cat.webp","preview":"https://cdn.example/cat-sm.webp","width":320,"height":240,"title":"Cat"}]}"#.into(),
    )
    .await;
    let gifs = http
        .search_gifs_on(&gifs_base, "cat", "en")
        .await
        .expect("gifs ok");
    assert_eq!(gifs.len(), 1);
    assert_eq!(gifs[0].title, "Cat");
    let raw_gifs = gifs_req.await.unwrap();
    assert!(raw_gifs.starts_with("GET /api/gifs?q=cat&lang=en"));
    assert!(!raw_gifs.contains("SUPER_SECRET_COOKIE"));
}

#[test]
fn goodbye_is_read_only_as_the_server_says_it() {
    let goodbye = |mut account: serde_json::Value| {
        account["signedIn"] = true.into();
        account["name"] = "Nora".into();
        let info = parse_account_info(account);
        assert_eq!(info.name.as_deref(), Some("Nora"), "the rest of the account is read whatever it holds");
        info.goodbye.map(|g| g.mail)
    };
    assert_eq!(goodbye(serde_json::json!({ "goodbye": { "mail": true } })), Some(true));
    assert_eq!(goodbye(serde_json::json!({ "goodbye": { "mail": false, "later": 1 } })), Some(false));
    // An older or private server, then what is not understood: no question.
    for none in [serde_json::json!({}), serde_json::json!({ "goodbye": null }), serde_json::json!({ "goodbye": true }), serde_json::json!({ "goodbye": {} }), serde_json::json!({ "goodbye": { "mail": "yes" } })] {
        assert_eq!(goodbye(none.clone()), None, "{none}");
    }
}

#[tokio::test]
async fn net_loopback_deleting_the_account_sends_the_answers_given_and_nothing_else() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    async fn sent(reasons: &[&str], why: &str) -> serde_json::Value {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let served = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (mut got, mut tmp) = (Vec::new(), [0u8; 4096]);
            loop {
                let n = sock.read(&mut tmp).await.unwrap();
                got.extend_from_slice(&tmp[..n]);
                let text = String::from_utf8_lossy(&got).to_string();
                if let Some((head, body)) = text.split_once("\r\n\r\n")
                    && let Ok(body) = serde_json::from_str(body)
                {
                    assert!(head.starts_with("POST /account/delete "), "{head}");
                    sock.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}").await.unwrap();
                    return body;
                }
                assert!(n > 0, "a whole request");
            }
        });
        let http = RooftopHttp::new(base.clone(), base.clone(), base, None);
        http.delete_account(reasons, why, "en").await.unwrap();
        served.await.unwrap()
    }
    assert_eq!(sent(&[], "").await, serde_json::json!({}));
    assert_eq!(sent(&["friends", "bugs"], "").await, serde_json::json!({ "reasons": ["friends", "bugs"] }));
    assert_eq!(sent(&["trying"], "Trop de « bruit »").await, serde_json::json!({ "reasons": ["trying"], "why": "Trop de « bruit »" }));
}
