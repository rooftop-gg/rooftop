//! One account after another on the same computer: nothing of the first leaves under the second.
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::mpsc as steps;

/// Takes one upload, says it has it, and answers when told to.
fn slow_storage() -> (String, steps::Receiver<()>, steps::Sender<()>, std::thread::JoinHandle<()>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (got, wait_got) = steps::channel();
    let (answer, wait_answer) = steps::channel::<()>();
    let served = std::thread::spawn(move || {
        let mut sock = BufReader::new(listener.accept().unwrap().0);
        let mut long = 0usize;
        loop {
            let mut head = String::new();
            if sock.read_line(&mut head).unwrap() == 0 || head == "\r\n" {
                break;
            }
            if let Some(n) = head.to_ascii_lowercase().strip_prefix("content-length:") {
                long = n.trim().parse().unwrap();
            }
        }
        sock.read_exact(&mut vec![0; long]).unwrap();
        got.send(()).unwrap();
        wait_answer.recv().unwrap();
        let body = r#"{"id":"f1","type":"application/pdf"}"#;
        write!(sock.get_mut(), "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).unwrap();
    });
    (url, wait_got, answer, served)
}

/// The front desk answers for `me`, whose keys are in `store`: never this computer's own.
pub(super) fn welcome(b: &mut Bench, me: &str, store: &tempfile::TempDir) {
    b.window.update(|this, _, _| {
        let keys = rooftop_core::e2ee_store::NativeE2eeManager::open_in_dir(&this.http.front_url, me, true, store.path().to_path_buf());
        this.home_e2ee = Some(keys.expect("open temporary store"));
    });
    let friends = b.window.read(|this, _| this.friends.clone());
    let _ = b.home_evt_tx.send(HomeEvent::Welcome {
        me: me.into(),
        friends,
        asks: vec![],
        asked: vec![],
        blocked: vec![],
        groups: vec![],
        upload_token: Some("tok".into()),
        sounds: vec![],
        status: None,
        mood: None,
        mood_emoji: None,
        mood_until: None,
        avatar: None,
        room_prefs: vec![],
        dm_prefs: vec![],
        dm_e2ee: vec![],
        onboarded_at: None,
        push_phones: (0, 0),
        staff: false,
        spaces: vec![],
        space_order: vec![],
        space_layout: None,
        hub_left: false,
        profiles: vec![],
        dm_privacy: "friends".into(),
        friend_privacy: "everyone".into(),
        dm_requests: vec![],
        inventory: Default::default(),
    });
    let _rt_guard = b._rt.enter();
    b.window.update(|this, window, cx| this.drain_home_events(window, cx));
}

/// What left in someone's name, by either connection.
fn spoken(b: &mut Bench) -> Vec<&'static str> {
    let mut out = Vec::new();
    while let Ok(cmd) = b.home_rx.try_recv() {
        match cmd {
            HomeCommand::Say { .. } | HomeCommand::SayEncrypted { .. } => out.push("private message"),
            HomeCommand::Avatar(_) | HomeCommand::ProfileSave(_) => out.push("avatar"),
            HomeCommand::AddSound { .. } => out.push("sound"),
            _ => {}
        }
    }
    while let Ok(cmd) = b.net_rx.try_recv() {
        if matches!(cmd, NetCommand::Say { .. } | NetCommand::SayEncrypted { .. } | NetCommand::SendRaw(_)) {
            out.push("room or server");
        }
    }
    out
}

/// Ada sends a file in private and signs out before it is up. Ben signs in: her message does not leave in his name,
/// and nothing of it is in his composer.
#[test]
fn net_loopback_a_file_of_the_last_account_never_leaves_under_the_next() {
    on_big_stack(|| {
        for signs_out in [false, true] {
            let store = tempfile::tempdir().expect("temporary store");
            let mut b = dm_dock_bench();
            let (url, got, answer, served) = slow_storage();
            b.window.update(|this, _, _| this.home_me = Some("ada".into()));
            welcome(&mut b, "ada", &store);
            b.window.update(|this, _, cx| {
                this.http.front_url = url;
                this.active_view = ActiveView::Dm { with: "f0".into() };
                let key = this.thread_key_at(&At::Main);
                this.writing.staged_files = vec![StagedAttachment {
                    id: 1,
                    name: "plan.pdf".into(),
                    mime: "application/pdf",
                    bytes: Arc::new(vec![1, 2, 3]),
                    disk_path: None,
                    size: 3,
                    is_image: false,
                    is_video: false,
                    thumb: None,
                    width: 0,
                    height: 0,
                    duration_sec: None,
                    spoiler: false,
                    alt: None,
                    hd: false,
                    orig_bytes: None,
                    orig_name: None,
                    orig_mime: None,
                    orig_size: 3,
                }];
                this.writing.staged_for = key;
                this.writing.input.update(cx, |s, cx| s.emplace("mot d'Ada", cx));
            });
            spoken(&mut b);
            {
                let _rt_guard = b._rt.enter();
                b.window.update(|this, _, cx| this.send_chat(&At::Main, cx));
            }
            for _ in 0..500 {
                if got.try_recv().is_ok() {
                    break;
                }
                b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(10)).await });
            }
            if signs_out {
                // What signing out does here, without emptying this computer's own keys.
                b.window.update(|this, _, cx| {
                    this.forget_unsent(cx);
                    this.home_me = None;
                });
                welcome(&mut b, "ben", &store);
            }
            answer.send(()).unwrap();
            for _ in 0..50 {
                b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(10)).await });
                let _rt_guard = b._rt.enter();
                b.window.update(|this, window, cx| this.drain_async_results(window, cx));
            }
            served.join().unwrap();
            let left = spoken(&mut b);
            if signs_out {
                assert!(left.is_empty(), "{left:?}");
                b.window.read(|this, cx| {
                    assert!(this.pending_of(true, "f0").is_empty() && this.writing.staged_files.is_empty());
                    assert_eq!(this.writing.input.read(cx).as_str(), "");
                });
            } else {
                assert_eq!(left, ["private message"], "the same account: it leaves");
            }
        }
    });
}

/// The same for whatever an upload ends with, however the account changed.
#[test]
fn no_result_of_the_last_account_speaks_for_the_next() {
    let results = |here: &str| -> Vec<AsyncResult> {
        let base = here.to_string();
        vec![
            AsyncResult::ServerFileReady {
                server_base: base.clone(),
                msg: Box::new(ClientMessage::Emoji { op: "add".into(), name: Some("chat".into()), file_id: Some("f2".into()), id: None }),
                done: ":chat:".into(),
            },
            AsyncResult::AvatarUploaded { pick: 0, fid: "f3".into(), profile_id: crate::profiles::DEFAULT_PROFILE_ID.into(), server_base: Some(base) },
            AsyncResult::AvatarUploaded { pick: 0, fid: "f4".into(), profile_id: crate::profiles::DEFAULT_PROFILE_ID.into(), server_base: None },
            AsyncResult::SoundUploaded { file: "f5".into(), name: "tada".into() },
        ]
    };
    on_big_stack(move || {
        for (welcomed, expected) in [("ada", 3), ("ben", 0)] {
            let store = tempfile::tempdir().expect("temporary store");
            let mut b = dm_dock_bench();
            b.window.update(|this, _, _| this.home_me = Some("ada".into()));
            welcome(&mut b, "ada", &store);
            let account = b.window.read(|this, _| this.account_tx());
            // Another account answers on the same connection, without going through the door.
            welcome(&mut b, welcomed, &store);
            b.window.update(|this, _, _| this.conn_status = ConnStatus::Online);
            spoken(&mut b);
            let _rt_guard = b._rt.enter();
            b.window.update(|this, window, cx| {
                for res in results(&this.active_server_url) {
                    account.send(res);
                }
                this.drain_async_results(window, cx);
            });
            let mut left = spoken(&mut b);
            left.dedup();
            assert_eq!(left.len(), expected, "{welcomed}: {left:?}");
        }
    });
}
