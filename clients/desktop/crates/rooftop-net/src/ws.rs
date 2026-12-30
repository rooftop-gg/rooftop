//! Resilient WebSocket connector with RFC 8305 Happy Eyeballs (parallel IPv4/IPv6 racing),
//! HTTP CONNECT proxy support (env vars + Windows WinINET registry), and dual root-CA trust
//! (`webpki-roots` + OS native root store via `tokio-tungstenite`).
//!
//! Plain `tokio_tungstenite::connect_async` dials DNS results strictly sequentially; behind
//! Cloudflare (which returns IPv6 `AAAA` before IPv4 `A`), a Windows host with a blackholed
//! IPv6 route hits Windows's 21 s TCP SYN timeout and aborts at our 12-15 s client timeout
//! without ever trying IPv4. Racing IPv4 and IPv6 fixes that completely.

use anyhow::{Context, Result, anyhow};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use std::{
    net::SocketAddr,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, lookup_host},
    task::JoinSet,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::client::IntoClientRequest,
};

const HAPPY_EYEBALLS_STAGGER: Duration = Duration::from_millis(150);
const MAX_CONNECT_ADDRS: usize = 8;
const PROXY_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// Interleave IPv4 and IPv6 addresses (`[v4_0, v6_0, v4_1, v6_1, ...]`), deduplicating entries.
/// Putting IPv4 first connects in ~20 ms on broken-IPv6 Windows ISPs/VPNs, while IPv6-only
/// networks fail IPv4 immediately (`ENETUNREACH`) or stagger IPv6 in 150 ms.
pub fn interleave_addrs(addrs: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let mut v4 = Vec::new();
    let mut v6 = Vec::new();
    for addr in addrs {
        if addr.is_ipv4() {
            if !v4.contains(&addr) {
                v4.push(addr);
            }
        } else if !v6.contains(&addr) {
            v6.push(addr);
        }
    }
    let mut out = Vec::with_capacity((v4.len() + v6.len()).min(MAX_CONNECT_ADDRS));
    let mut i4 = v4.into_iter();
    let mut i6 = v6.into_iter();
    while out.len() < MAX_CONNECT_ADDRS {
        let a = i4.next();
        let b = i6.next();
        if a.is_none() && b.is_none() {
            break;
        }
        if let Some(addr) = a {
            out.push(addr);
            if out.len() >= MAX_CONNECT_ADDRS {
                break;
            }
        }
        if let Some(addr) = b {
            out.push(addr);
        }
    }
    out
}

/// Race TCP connections across `addrs` using RFC 8305 staggered parallelism.
/// Fast failures (`ECONNREFUSED` / `ENETUNREACH`) immediately trigger the next candidate
/// without waiting for the stagger timer; the first connected socket wins and all others abort.
pub async fn connect_tcp_addrs(
    addrs: Vec<SocketAddr>,
    stagger: Duration,
) -> Result<(TcpStream, SocketAddr)> {
    let ordered = interleave_addrs(addrs);
    if ordered.is_empty() {
        return Err(anyhow!("no resolved socket addresses"));
    }

    let mut remaining = ordered.into_iter();
    let mut set: JoinSet<(SocketAddr, std::io::Result<TcpStream>)> = JoinSet::new();
    let mut last_err: Option<std::io::Error> = None;

    if let Some(first) = remaining.next() {
        set.spawn(async move { (first, TcpStream::connect(first).await) });
    }

    while !set.is_empty() {
        let has_more = remaining.len() > 0;
        if has_more {
            let timer = tokio::time::sleep(stagger);
            tokio::pin!(timer);
            tokio::select! {
                _ = &mut timer => {
                    if let Some(next_addr) = remaining.next() {
                        set.spawn(async move { (next_addr, TcpStream::connect(next_addr).await) });
                    }
                }
                res = set.join_next() => {
                    match res {
                        Some(Ok((addr, Ok(stream)))) => {
                            let _ = stream.set_nodelay(true);
                            set.abort_all();
                            return Ok((stream, addr));
                        }
                        Some(Ok((_addr, Err(e)))) => {
                            last_err = Some(e);
                            if let Some(next_addr) = remaining.next() {
                                set.spawn(async move { (next_addr, TcpStream::connect(next_addr).await) });
                            }
                        }
                        Some(Err(_)) => {}
                        None => break,
                    }
                }
            }
        } else {
            match set.join_next().await {
                Some(Ok((addr, Ok(stream)))) => {
                    let _ = stream.set_nodelay(true);
                    set.abort_all();
                    return Ok((stream, addr));
                }
                Some(Ok((_addr, Err(e)))) => {
                    last_err = Some(e);
                }
                Some(Err(_)) => {}
                None => break,
            }
        }
    }

    Err(anyhow!(
        "TCP connect failed: {}",
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "all addresses failed".to_string())
    ))
}

async fn connect_tcp_happy_eyeballs(host: &str, port: u16) -> Result<(TcpStream, SocketAddr)> {
    let addrs: Vec<SocketAddr> = lookup_host((host, port))
        .await
        .with_context(|| format!("DNS lookup failed for {host}:{port}"))?
        .collect();
    connect_tcp_addrs(addrs, HAPPY_EYEBALLS_STAGGER)
        .await
        .with_context(|| format!("TCP connect failed for {host}:{port}"))
}

fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_matches(['[', ']']).to_ascii_lowercase();
    h == "localhost" || h == "127.0.0.1" || h == "::1" || h.ends_with(".localhost")
}

fn matches_no_proxy(host: &str, no_proxy: &str) -> bool {
    let h = host.trim().trim_matches(['[', ']']).to_ascii_lowercase();
    for raw in no_proxy.split([',', ';']) {
        let pat = raw.trim().to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if pat == "*" || pat == "<local>" && !h.contains('.') {
            return true;
        }
        let pat = pat.split(':').next().unwrap_or(&pat);
        let pat = pat.trim_start_matches('*');
        if let Some(suffix) = pat.strip_prefix('.') {
            if h == suffix || h.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if h == pat || h.ends_with(&format!(".{pat}")) {
            return true;
        }
    }
    false
}

/// Parse a Windows WinINET `ProxyServer` value (either `host:port` or `http=a:1;https=b:2`).
#[cfg(any(target_os = "windows", test))]
pub fn parse_wininet_proxy_server(raw: &str, is_tls: bool) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        let entry = if trimmed.contains("://") {
            trimmed.to_string()
        } else {
            format!("http://{trimmed}")
        };
        return Some(entry);
    }
    let want = if is_tls { "https" } else { "http" };
    let mut fallback = None;
    for part in trimmed.split(';') {
        let Some((scheme, val)) = part.trim().split_once('=') else {
            continue;
        };
        let scheme = scheme.trim().to_ascii_lowercase();
        let val = val.trim();
        if val.is_empty() {
            continue;
        }
        let formatted = if val.contains("://") {
            val.to_string()
        } else {
            format!("http://{val}")
        };
        if scheme == want {
            return Some(formatted);
        }
        if scheme == "http" && fallback.is_none() {
            fallback = Some(formatted);
        }
    }
    fallback
}

#[cfg(target_os = "windows")]
fn windows_system_proxy(host: &str, is_tls: bool) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("reg")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut enabled = false;
    let mut server: Option<String> = None;
    let mut override_list: Option<String> = None;
    for line in text.lines() {
        let t = line.trim();
        let mut parts = t.splitn(3, char::is_whitespace).filter(|s| !s.is_empty());
        let Some(key) = parts.next() else { continue };
        let _ty = parts.next();
        let val = parts.next().unwrap_or("").trim();
        if key.eq_ignore_ascii_case("ProxyEnable") {
            enabled = val.eq_ignore_ascii_case("0x1") || val == "1";
        } else if key.eq_ignore_ascii_case("ProxyServer") {
            server = Some(val.to_string());
        } else if key.eq_ignore_ascii_case("ProxyOverride") {
            override_list = Some(val.to_string());
        }
    }
    if !enabled {
        return None;
    }
    if let Some(ref ov) = override_list {
        if matches_no_proxy(host, ov) {
            return None;
        }
    }
    parse_wininet_proxy_server(server.as_deref()?, is_tls)
}

fn resolve_http_proxy(host: &str, is_tls: bool) -> Option<url::Url> {
    if is_loopback_host(host) {
        return None;
    }
    let no_proxy = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    if !no_proxy.is_empty() && matches_no_proxy(host, &no_proxy) {
        return None;
    }
    let env_proxy = if is_tls {
        std::env::var("HTTPS_PROXY")
            .or_else(|_| std::env::var("https_proxy"))
            .or_else(|_| std::env::var("ALL_PROXY"))
            .or_else(|_| std::env::var("all_proxy"))
            .ok()
    } else {
        std::env::var("HTTP_PROXY")
            .or_else(|_| std::env::var("http_proxy"))
            .or_else(|_| std::env::var("ALL_PROXY"))
            .or_else(|_| std::env::var("all_proxy"))
            .ok()
    }
    .filter(|s| !s.trim().is_empty());

    let raw = match env_proxy {
        Some(p) => Some(p),
        None => {
            #[cfg(target_os = "windows")]
            {
                windows_system_proxy(host, is_tls)
            }
            #[cfg(not(target_os = "windows"))]
            {
                None
            }
        }
    }?;
    let normalized = if raw.contains("://") {
        raw
    } else {
        format!("http://{raw}")
    };
    let parsed = url::Url::parse(&normalized).ok()?;
    if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
        Some(parsed)
    } else {
        None
    }
}

async fn connect_via_http_proxy(
    proxy: &url::Url,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream> {
    let proxy_host = proxy.host_str().ok_or_else(|| anyhow!("proxy missing host"))?;
    let proxy_port = proxy.port_or_known_default().unwrap_or(8080);
    let (mut stream, _addr) = tokio::time::timeout(
        PROXY_CONNECT_TIMEOUT,
        connect_tcp_happy_eyeballs(proxy_host, proxy_port),
    )
    .await
    .map_err(|_| anyhow!("proxy TCP timeout ({proxy_host}:{proxy_port})"))??;

    let authority = if target_host.contains(':') {
        format!("[{target_host}]:{target_port}")
    } else {
        format!("{target_host}:{target_port}")
    };
    let mut req = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n");
    if !proxy.username().is_empty() || proxy.password().is_some() {
        let user = proxy.username();
        let pass = proxy.password().unwrap_or("");
        let auth = B64.encode(format!("{user}:{pass}"));
        req.push_str(&format!("Proxy-Authorization: Basic {auth}\r\n"));
    }
    req.push_str("\r\n");

    stream.write_all(req.as_bytes()).await?;
    let mut resp = Vec::with_capacity(512);
    let mut buf = [0u8; 1024];
    loop {
        let n = tokio::time::timeout(PROXY_CONNECT_TIMEOUT, stream.read(&mut buf))
            .await
            .map_err(|_| anyhow!("proxy CONNECT response timeout"))??;
        if n == 0 {
            return Err(anyhow!("proxy closed during CONNECT"));
        }
        resp.extend_from_slice(&buf[..n]);
        if resp.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if resp.len() > 16_384 {
            return Err(anyhow!("proxy CONNECT headers too large"));
        }
    }
    let status_line = String::from_utf8_lossy(&resp)
        .lines()
        .next()
        .unwrap_or("")
        .to_string();
    let ok_200 = status_line
        .split_whitespace()
        .nth(1)
        .is_some_and(|code| code == "200");
    if !ok_200 {
        return Err(anyhow!("proxy CONNECT rejected: {status_line}"));
    }
    Ok(stream)
}

/// Establish a WebSocket (`ws://` or `wss://`) connection using RFC 8305 Happy Eyeballs
/// (parallel IPv4/IPv6 racing), optional HTTP CONNECT proxy with direct fallback, and
/// `tokio-tungstenite` Rustls (both `webpki-roots` and OS native root store).
pub async fn connect_ws(
    url_str: &str,
) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>> {
    let started = Instant::now();
    let parsed = url::Url::parse(url_str).with_context(|| format!("invalid ws url {url_str}"))?;
    let is_tls = match parsed.scheme() {
        "wss" => true,
        "ws" => false,
        other => return Err(anyhow!("unsupported ws scheme: {other}")),
    };
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow!("missing host in {url_str}"))?
        .trim_matches(['[', ']'])
        .to_string();
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if is_tls { 443 } else { 80 });

    let (tcp_stream, via) = if let Some(proxy) = resolve_http_proxy(&host, is_tls) {
        match connect_via_http_proxy(&proxy, &host, port).await {
            Ok(s) => (s, format!("proxy:{}", proxy.host_str().unwrap_or("?"))),
            Err(proxy_err) => {
                rooftop_core::diag::log(format!(
                    "ws proxy connect failed for {host}:{port} ({proxy_err}); falling back to direct"
                ));
                let (s, addr) = connect_tcp_happy_eyeballs(&host, port).await?;
                (s, if addr.is_ipv4() { "v4" } else { "v6" }.to_string())
            }
        }
    } else {
        let (s, addr) = connect_tcp_happy_eyeballs(&host, port).await?;
        (s, if addr.is_ipv4() { "v4" } else { "v6" }.to_string())
    };

    let req = url_str
        .into_client_request()
        .with_context(|| format!("build ws request for {url_str}"))?;
    let (ws_stream, _) =
        tokio_tungstenite::client_async_tls_with_config(req, tcp_stream, None, None)
            .await
            .with_context(|| format!("ws handshake failed for {url_str} (via {via})"))?;

    rooftop_core::diag::log(format!(
        "ws connected host={host} path={} via={via} ms={}",
        parsed.path(),
        started.elapsed().as_millis()
    ));
    Ok(ws_stream)
}

/// Returns true when a WebSocket connection error reflects a transient local network drop
/// (client offline, sleep/wake, DNS lookup failure, TCP/WS connect timeout, peer reset) rather
/// than a server/TLS/protocol failure. Such drops are still logged locally and retried with
/// backoff, but should not page the #errors telemetry channel.
pub fn is_transient_network_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    [
        "timeout home ws",
        "timeout connexion",
        "ping timeout",
        "timed out",
        "failed to lookup address",
        "no such host",
        "temporary failure in name resolution",
        "network is unreachable",
        "host is unreachable",
        "connection reset",
        "connection aborted",
        "broken pipe",
        // The body of an answer cut before its end.
        "end of file before message length reached",
        "os error 11001",
        "os error 10051",
        "os error 10054",
        "os error 10060",
        "os error 10065",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// How long before trying a server that went away again: the same pace in every app (`src/runtime/comeback.ts`).
/// It is nearly always an update, over in seconds: asked each second at first, so that the people of a call come back
/// together (after a crash, those already back speak with new keys that the others do not have yet), then at leisure
/// and never everyone at the same instant.
pub(crate) fn come_back_in(tries: u32) -> std::time::Duration {
    use std::hash::{BuildHasher, RandomState};
    let chance = RandomState::new().hash_one(tries) % 1000;
    std::time::Duration::from_millis(match tries {
        0..30 => 950 + chance / 10,
        30..45 => 3000 + chance * 2,
        _ => 11_250 + chance * 15 / 2,
    })
}

/// A server that has not let us in for a while. An update is over in seconds and is nobody's error: it is told once, when
/// it lasts (the same rule in every app: `ComeBack.kt`, `ComeBack.swift`). The tries count too: a computer that slept
/// through the minute has not been refused for a minute.
#[derive(Default)]
pub(crate) struct Absence {
    since: Option<std::time::Instant>,
    fails: u32,
    told: bool,
}

impl Absence {
    const LONG: std::time::Duration = std::time::Duration::from_secs(60);
    const TRIES: u32 = 10;

    pub(crate) fn over(&mut self) {
        *self = Self::default();
    }

    /// One more try that failed. True the one time it is to be told.
    pub(crate) fn failed(&mut self, now: std::time::Instant) -> bool {
        let since = *self.since.get_or_insert(now);
        self.fails = self.fails.saturating_add(1);
        let tell = !self.told && self.fails >= Self::TRIES && now.duration_since(since) >= Self::LONG;
        self.told |= tell;
        tell
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use tokio::net::TcpListener;

    #[test]
    fn a_server_back_from_an_update_is_found_within_a_second() {
        use super::come_back_in;
        for tries in 0..30 {
            assert!((950..=1050).contains(&come_back_in(tries).as_millis()), "try {tries}");
        }
        assert!((3000..=5000).contains(&come_back_in(30).as_millis()));
        assert!((11_250..=18_750).contains(&come_back_in(45).as_millis()));
    }

    #[test]
    fn an_update_is_not_told_as_an_error_and_a_long_absence_is_told_once() {
        let (start, second) = (std::time::Instant::now(), std::time::Duration::from_secs(1));
        let mut absence = Absence::default();
        assert!((0..60).all(|s| !absence.failed(start + second * s)), "an absence under a minute");
        assert!(absence.failed(start + second * 60));
        assert!((61..600).all(|s| !absence.failed(start + second * s)), "told more than once");
        absence.over();
        assert!(!absence.failed(start + second * 700), "a new absence starts from nothing");
        // Asleep for an hour after a first failure: the next one is not an hour of absence.
        assert!(!absence.failed(start + second * 4300));
    }

    #[test]
    fn interleave_addrs_alternates_ipv4_and_ipv6_without_duplicates() {
        let v6_a = SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 443);
        let v6_b = SocketAddr::new(IpAddr::V6("2606:4700:3033::1".parse().unwrap()), 443);
        let v4_a = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 443);
        let v4_b = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(104, 21, 95, 21)), 443);
        let out = interleave_addrs(vec![v6_a, v6_b, v4_a, v4_b, v6_a, v4_a]);
        assert_eq!(out, vec![v4_a, v6_a, v4_b, v6_b]);
    }

    #[test]
    fn wininet_proxy_parser_and_no_proxy_matching() {
        assert_eq!(
            parse_wininet_proxy_server("127.0.0.1:8888", true).as_deref(),
            Some("http://127.0.0.1:8888")
        );
        assert_eq!(
            parse_wininet_proxy_server("http=10.0.0.1:8080;https=10.0.0.2:8443", true).as_deref(),
            Some("http://10.0.0.2:8443")
        );
        assert_eq!(
            parse_wininet_proxy_server("http=10.0.0.1:8080;https=10.0.0.2:8443", false).as_deref(),
            Some("http://10.0.0.1:8080")
        );
        assert!(matches_no_proxy("hub.rooftop.gg", "*.rooftop.gg;localhost"));
        assert!(matches_no_proxy("hub.rooftop.gg", ".rooftop.gg"));
        assert!(!matches_no_proxy("hub.rooftop.gg", "example.com;*.local"));
    }

    #[test]
    fn net_loopback_happy_eyeballs_connects_fast_when_first_family_is_unreachable_or_blackholed() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let good_addr = listener.local_addr().unwrap();
            let _accept = tokio::spawn(async move {
                let _ = listener.accept().await;
            });
            // Prepend a non-routable / blackholed IPv6 RFC 3849 address + unreachable port before the real IPv4 listener.
            let bad_v6 = SocketAddr::new(IpAddr::V6("2001:db8::1".parse().unwrap()), 443);
            let started = Instant::now();
            let (_stream, winner) =
                connect_tcp_addrs(vec![bad_v6, good_addr], Duration::from_millis(100))
                    .await
                    .expect("Happy Eyeballs must connect to reachable IPv4 peer");
            assert_eq!(winner, good_addr);
            assert!(
                started.elapsed() < Duration::from_secs(2),
                "Happy Eyeballs took too long: {:?}",
                started.elapsed()
            );
        });
    }

    #[test]
    fn transient_network_error_classifier_silences_timeouts_and_keeps_server_errors() {
        assert!(is_transient_network_error(
            "timeout home ws wss://hub.rooftop.gg/home"
        ));
        assert!(is_transient_network_error(
            "timeout connexion wss://alpha.rooftop.gg/ws"
        ));
        assert!(is_transient_network_error("ping timeout"));
        assert!(is_transient_network_error(
            "connect_ws(wss://hub.rooftop.gg): dns lookup failed: failed to lookup address information"
        ));
        assert!(is_transient_network_error(
            "TCP connect failed: A connection attempt failed (os error 10060)"
        ));
        assert!(is_transient_network_error(
            "An existing connection was forcibly closed (os error 10054)"
        ));
        assert!(is_transient_network_error(
            "read download chunk: error decoding response body: end of file before message length reached"
        ));
        // Real server, TLS, and protocol failures must still report.
        assert!(!is_transient_network_error("HTTP error: 502 Bad Gateway"));
        assert!(!is_transient_network_error(
            "invalid peer certificate: CertExpired"
        ));
        assert!(!is_transient_network_error(
            "WebSocket protocol error: Handshake not finished"
        ));
        assert!(!is_transient_network_error("closed before welcome"));
    }
}
