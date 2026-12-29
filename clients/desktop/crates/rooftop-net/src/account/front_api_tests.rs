#[test]
fn format_feedback_error_localizes_transport_errors() {
    assert_eq!(
        super::format_feedback_error("feedback_timeout: error sending request for url (https://new.rooftop.gg/api/feedback)", false),
        "Délai dépassé. Réessaie dans un instant."
    );
    assert_eq!(
        super::format_feedback_error("feedback_network: error sending request for url (https://new.rooftop.gg/api/feedback)", false),
        "Impossible de joindre le serveur. Réessaie dans un instant."
    );
    assert_eq!(
        super::format_feedback_error("feedback_http_413", false),
        "Captures trop lourdes. Retire une image et réessaie."
    );
    assert_eq!(
        super::format_feedback_error("feedback_network: connection reset", true),
        "Could not reach the server. Please try again in a moment."
    );
}

#[tokio::test]
async fn net_loopback_send_feedback_retries_transient_error_and_omits_duplicate_shot() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let captured_srv = captured.clone();

    let srv = tokio::spawn(async move {
        for attempt in 0..2usize {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut header_end = None;
            let mut content_len = 0usize;
            loop {
                let n = sock.read(&mut tmp).await.unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let head = String::from_utf8_lossy(&buf[..pos]);
                        for line in head.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if buf.len() >= end + content_len {
                        break;
                    }
                }
            }
            if attempt == 0 {
                // Simulate a transient 503 during a server rollout.
                let _ = sock
                    .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
            } else {
                if let Some(end) = header_end {
                    let body = String::from_utf8_lossy(&buf[end..]).to_string();
                    captured_srv.lock().unwrap().push(body);
                }
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}")
                    .await;
            }
        }
    });

    let base = format!("http://{addr}");
    let mut http = super::RooftopHttp::new(base.clone(), base.clone(), base.clone(), None);
    // Shrink short-API client to prove `send_feedback` uses `transfer_client` rather than `client`.
    http.client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1))
        .build()
        .unwrap();
    let shots = vec!["data:image/jpeg;base64,/9j/4AAQ".to_string()];
    http.send_feedback(&base, "0123456789abcdef0123456789abcdef", "Test feedback", "1262", "fr", &shots, None, None, false)
        .await
        .expect("send_feedback must succeed on retry");
    srv.await.unwrap();

    let bodies = captured.lock().unwrap();
    assert_eq!(bodies.len(), 1);
    let parsed: serde_json::Value = serde_json::from_str(&bodies[0]).unwrap();
    assert!(parsed.get("shot").is_none(), "must not duplicate `shot` when `shots` is sent");
    assert_eq!(parsed["shots"].as_array().map(|a| a.len()), Some(1));
    assert_eq!(parsed["text"].as_str(), Some("Test feedback"));
    assert_eq!(parsed["id"].as_str(), Some("0123456789abcdef0123456789abcdef"));
}

#[test]
fn the_same_cause_is_one_report_whatever_its_numbers() {
    let key = |said: &str| super::report_dedup_key("voice_keys", said);
    assert_eq!(
        key("mls_back_unanswered more: seen=yes group=1 back=3020ms said=0 open=63s"),
        key("mls_back_unanswered more: seen=yes group=2-4 back=3004ms said=1 open=412s"),
    );
    assert_ne!(key("mls_back_unanswered more: seen=yes"), key("mls_unreadable more: seen=yes"));
    // The cause counts to its last word, even past the 96 characters of the other reports.
    let black = |key_state: &str, lost: &str| {
        key(&format!("0dec/10s streams=1 codec=video/H264 res=1920x1080 data=4k+ frames=0 dropped=0 decoder=mediafoundation key={key_state} more: lost={lost}"))
    };
    assert_eq!(black("Ok", "0"), black("Ok", "1_99"));
    assert_ne!(black("Ok", "0"), black("MissingKey", "0"));
    // Without numbers set apart: the first words, as before.
    assert_eq!(key(&format!("{} a", "x".repeat(96))), key(&format!("{} b", "x".repeat(96))));
}

/// Answers each request with the next of `answers`, and counts them.
async fn upload_server(answers: Vec<(&'static str, &'static str)>) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = asked.clone();
    tokio::spawn(async move {
        for (status, body) in answers {
            let (mut sock, _) = listener.accept().await.unwrap();
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let mut got = Vec::new();
            let mut tmp = [0u8; 4096];
            while !got.ends_with(b"the bytes") {
                let n = sock.read(&mut tmp).await.unwrap();
                assert!(n > 0, "the whole file goes each time");
                got.extend_from_slice(&tmp[..n]);
            }
            let answer = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            sock.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    (base, asked)
}

#[tokio::test]
async fn net_loopback_a_file_the_server_could_not_check_is_sent_again_by_itself_and_a_refused_one_is_not() {
    const AWAY: (&str, &str) = ("503 Service Unavailable", r#"{"error":"antivirus unavailable","code":"scan_unavailable"}"#);
    const KEPT: (&str, &str) = ("200 OK", r#"{"id":"f1","type":"text/plain","width":0,"height":0}"#);
    let asked = |n: &std::sync::Arc<std::sync::atomic::AtomicUsize>| n.load(std::sync::atomic::Ordering::SeqCst);
    let send = |base: String| async move {
        let http = super::RooftopHttp::new(base.clone(), base.clone(), base.clone(), None);
        http.upload_file(&base, false, "token", b"the bytes".to_vec(), "a.txt", "text/plain", 0, 0).await
    };

    let (base, n) = upload_server(vec![AWAY, KEPT]).await;
    assert_eq!(send(base).await.unwrap().id, "f1");
    assert_eq!(asked(&n), 2);

    let (base, n) = upload_server(vec![AWAY, AWAY, AWAY, KEPT]).await;
    let error = format!("{:#}", send(base).await.unwrap_err());
    assert!(super::is_unchecked_upload(&error), "{error}");
    assert_eq!(asked(&n), 3, "twice again, then it is said");

    let (base, n) = upload_server(vec![("422 Unprocessable Entity", r#"{"error":"file blocked by security scan","code":"malware"}"#), KEPT]).await;
    assert!(!super::is_unchecked_upload(&format!("{:#}", send(base).await.unwrap_err())));
    assert_eq!(asked(&n), 1);
}
