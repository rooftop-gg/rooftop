//! My account's photo on a server somebody runs themselves: given once, kept up to date, taken off with mine.
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::Mutex;

/// The account's photos (`GET`) and a self-hosted server's uploads (`POST`): what was asked, in order. A photo named
/// `gone` is not there.
fn desk() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(Vec::new()));
    let said = asked.clone();
    std::thread::spawn(move || {
        for sock in listener.incoming() {
            let mut sock = BufReader::new(sock.unwrap());
            let (mut first, mut long) = (String::new(), 0usize);
            loop {
                let mut head = String::new();
                if sock.read_line(&mut head).unwrap_or(0) == 0 || head == "\r\n" {
                    break;
                }
                if first.is_empty() {
                    first = head.clone();
                }
                if let Some(n) = head.to_ascii_lowercase().strip_prefix("content-length:") {
                    long = n.trim().parse().unwrap();
                }
            }
            let mut sent = vec![0; long];
            if first.is_empty() || sock.read_exact(&mut sent).is_err() {
                continue;
            }
            let mut log = said.lock().unwrap();
            let (code, body) = if first.starts_with("POST") {
                log.push(format!("sent {}", if sent.windows(4).any(|w| w == b"WEBP") { "a picture" } else { "something else" }));
                (200, format!(r#"{{"id":"there-{}","type":"image/webp"}}"#, log.len()).into_bytes())
            } else if first.contains("gone") {
                log.push("missing".into());
                (404, Vec::new())
            } else {
                log.push("read".into());
                (200, b"RIFF\x04\0\0\0WEBPVP8 ".to_vec())
            };
            let _ = write!(sock.get_mut(), "HTTP/1.1 {code} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
            let _ = sock.get_mut().write_all(&body);
        }
    });
    (url, asked)
}

fn saved(url: &str) -> crate::store::SavedCustomServer {
    serde_json::from_value(serde_json::json!({ "url": url, "name": "Chez nous" })).unwrap()
}

/// On the self-hosted server at `own`, signed in to Rooftop (`front`) with this photo.
fn at_home(front: &str, own: &str, photo: Option<&str>) -> Bench {
    let mut b = open_room(1);
    b.window.update(|this, _, _| {
        this.http.front_url = front.into();
        *this.place_url.lock() = front.into();
        this.store.upsert_custom_server(saved(own)).unwrap();
        this.active_server_url = own.into();
        this.server_upload_token = Some("theirs".into());
        this.home_me = Some("account".into());
        this.home_live = true;
        this.profiles.clear();
        this.my_avatar = photo.map(String::from);
        let me: Member = serde_json::from_value(serde_json::json!({ "id": "me", "name": "Moi", "color": "#3B82F6" })).unwrap();
        this.members.insert("me".into(), me);
        this.conn_status = ConnStatus::Connecting;
    });
    while b.net_rx.try_recv().is_ok() {}
    b
}

fn status(b: &mut Bench, state: ConnStatus) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, _, _| this.on_status(None, state, String::new()));
}

fn choose(b: &mut Bench, photo: Option<&str>) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, _, _| {
        this.my_avatar = photo.map(String::from);
        this.sync_active_profile_to_server();
    });
}

/// Lets what is on its way arrive, and returns the photos said to the server.
fn told(b: &mut Bench) -> Vec<Option<String>> {
    let mut out = Vec::new();
    for _ in 0..40 {
        b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(10)).await });
        {
            let _rt_guard = b._rt.enter();
            b.window.update(|this, window, cx| this.drain_async_results(window, cx));
        }
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::SendRaw(ClientMessage::Avatar { file }) = cmd {
                out.push(file);
            }
        }
    }
    // What the server answers with: the photo it now shows.
    if let Some(last) = out.last().cloned() {
        b.window.update(|this, _, _| this.members.get_mut("me").unwrap().avatar = last);
    }
    out
}

fn asked(log: &Mutex<Vec<String>>) -> Vec<String> {
    std::mem::take(&mut *log.lock().unwrap())
}

#[test]
fn net_loopback_my_photo_follows_me_to_a_self_hosted_server() {
    on_big_stack(|| {
        let ((front, home), (own, server)) = (desk(), desk());
        let mut b = at_home(&front, &own, Some("first"));
        status(&mut b, ConnStatus::Online);
        assert_eq!(told(&mut b), [Some("there-1".to_string())]);
        assert_eq!((asked(&home), asked(&server)), (vec!["read".to_string()], vec!["sent a picture".to_string()]));

        // Cut and back, or the app opened again: it is there already.
        for restarted in [false, true] {
            if restarted {
                b.window.update(|this, _, _| this.photos_going.clear());
            }
            status(&mut b, ConnStatus::Offline);
            status(&mut b, ConnStatus::Online);
            assert!(told(&mut b).is_empty() && asked(&home).is_empty() && asked(&server).is_empty(), "{restarted}");
        }

        choose(&mut b, Some("second"));
        assert_eq!(told(&mut b), [Some("there-1".to_string())]);
        assert_eq!(asked(&server).len(), 1);
        // One of the ready-made pictures is at hand: nothing to read.
        asked(&home);
        choose(&mut b, Some("preset:4"));
        assert_eq!(told(&mut b).len(), 1);
        assert!(asked(&home).is_empty());

        choose(&mut b, None);
        assert_eq!(told(&mut b), [None]);
        choose(&mut b, None);
        assert!(told(&mut b).is_empty());
    });
}

/// Everything that can change while the photo is on its way.
#[test]
fn net_loopback_a_photo_overtaken_on_its_way_is_not_put_on() {
    on_big_stack(|| {
        let ((front, _), (own, server)) = (desk(), desk());
        // Another one chosen: only the last is put on.
        let mut b = at_home(&front, &own, Some("first"));
        status(&mut b, ConnStatus::Online);
        choose(&mut b, Some("second"));
        assert_eq!(told(&mut b).len(), 1);
        b.window.read(|this, _| assert_eq!(this.store.custom_servers[0].carried_photo.as_deref(), Some("second")));

        // Taken off: it does not come back.
        let mut b = at_home(&front, &own, Some("first"));
        status(&mut b, ConnStatus::Online);
        choose(&mut b, None);
        assert!(told(&mut b).is_empty());

        // The connection drops: nothing is said into the void, and it goes with the next one.
        let mut b = at_home(&front, &own, Some("first"));
        status(&mut b, ConnStatus::Online);
        status(&mut b, ConnStatus::Offline);
        assert!(told(&mut b).is_empty());
        status(&mut b, ConnStatus::Online);
        assert_eq!(told(&mut b).len(), 1);

        // Another server opened: that one hears nothing of it.
        let mut b = at_home(&front, &own, Some("first"));
        status(&mut b, ConnStatus::Online);
        b.window.update(|this, _, _| this.active_server_url = front.clone());
        assert!(told(&mut b).is_empty());

        // Another account: the photo of the last one is not put on under it.
        let mut b = at_home(&front, &own, Some("first"));
        status(&mut b, ConnStatus::Online);
        b.window.update(|this, _, cx| this.forget_unsent(cx));
        assert!(told(&mut b).is_empty());
        asked(&server);
    });
}

#[test]
fn net_loopback_a_photo_goes_nowhere_it_has_no_business() {
    on_big_stack(|| {
        let ((front, home), (own, server)) = (desk(), desk());
        // No photo on the account: the one put on that server by other means stays.
        let mut b = at_home(&front, &own, None);
        b.window.update(|this, _, _| this.members.get_mut("me").unwrap().avatar = Some("theirs".into()));
        status(&mut b, ConnStatus::Online);
        assert!(told(&mut b).is_empty());

        // A server of Rooftop reads the account itself; the account not heard from yet says nothing of its photo.
        for hosted in [true, false] {
            let mut b = at_home(&front, &own, Some("first"));
            b.window.update(|this, _, _| {
                this.home_live = hosted;
                if hosted {
                    this.store.upsert_custom_server(saved(&front)).unwrap();
                    this.active_server_url = front.clone();
                }
            });
            status(&mut b, ConnStatus::Online);
            assert!(told(&mut b).is_empty(), "{hosted}");
        }
        assert!(asked(&home).is_empty() && asked(&server).is_empty());

        // Not there any more: nothing sent, and asked again at the next arrival only.
        let mut b = at_home(&front, &own, Some("gone"));
        status(&mut b, ConnStatus::Online);
        assert!(told(&mut b).is_empty() && asked(&server).is_empty());
        status(&mut b, ConnStatus::Offline);
        status(&mut b, ConnStatus::Online);
        assert!(told(&mut b).is_empty());
        assert_eq!(asked(&home), ["missing", "missing"]);
    });
}
