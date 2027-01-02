//! What an encrypted conversation lets out of the device.
use super::*;

/// A message as it stands once read here: its words, and the envelope it came in when it was encrypted.
fn envelope(encrypted: bool) -> serde_json::Value {
    if !encrypted {
        return serde_json::Value::Null;
    }
    serde_json::json!({ "v": 1, "suite": "x", "epoch": 1, "sender_device": "d", "iv_b64": "", "ct_b64": "", "sig_b64": "" })
}

/// Privacy invariant: a link inside an encrypted message never triggers external or server-side preview
/// fetches across rooms, DMs, or floating windows; the message only renders its link text.
#[test]
fn an_encrypted_message_asks_nothing_about_its_links() {
    on_big_stack(|| {
        let page = "https://exemple.invalid/secret";
        let picture = "https://exemple.invalid/secret.gif";
        for encrypted in [false, true] {
            let asked = |b: &mut Bench, place: &str| {
                b.frame(|_| {});
                let (pages, pictures) = b.window.read(|this, _| {
                    (this.link_previews.contains_key(page), this.images.remote_asked(picture))
                });
                assert_eq!((pages, pictures), (!encrypted, !encrypted), "{place}, encrypted: {encrypted}");
            };

            let mut b = open_room(3);
            let id = b.last_id() + 1;
            b.frame(|this| {
                for (i, text) in [format!("regarde {page}"), picture.to_string()].into_iter().enumerate() {
                    let id = id + i as u64;
                    let mut m = line(id, 1, 1_765_000_000_000 + id * 60_000);
                    m.text = text;
                    let scope = this.channel_e2ee_scope(ROOM);
                    this.e2ee_decrypted_msgs.insert(format!("{scope}:{id}"));
                    m.e2ee = serde_json::from_value(envelope(encrypted)).expect("an envelope");
                    this.messages.get_mut(ROOM).unwrap().push(m);
                }
            });
            asked(&mut b, "room");
            assert!(b.row_on_screen(&format!("regarde {page}")), "the link stays in the words");

            for dock in [false, true] {
                let mut b = dm_dock_bench();
                b.frame(|this| {
                    let notes = [format!("regarde {page}"), picture.to_string()]
                        .into_iter()
                        .enumerate()
                        .map(|(i, text)| {
                            serde_json::from_value::<DirectNote>(serde_json::json!({
                                "id": i + 1, "from": "f0", "text": text, "at": 1_765_000_000_000u64 + i as u64,
                                "e2ee": envelope(encrypted),
                            }))
                            .expect("a note")
                        })
                        .collect();
                    this.dm_notes.insert("f0".into(), notes);
                    let scope = this.dm_e2ee_scope("f0").expect("a scope");
                    this.e2ee_decrypted_msgs.extend([format!("{scope}:1"), format!("{scope}:2")]);
                    this.dm_history_synced.insert("f0".into());
                    if !dock {
                        this.active_view = ActiveView::Dm { with: "f0".into() };
                    }
                });
                if dock {
                    b.window.update(|this, _, cx| this.dm_dock_open("f0", cx));
                    b.frame(|_| {});
                    let page_asked = b.window.read(|this, _| this.link_previews.contains_key(page));
                    assert_eq!(page_asked, !encrypted, "floating window, encrypted: {encrypted}");
                } else {
                    asked(&mut b, "private conversation");
                }
            }
        }
    });
}

// Welcome merges the server's settings with locally pinned conversations.
// Each scenario uses the same fake account, so it needs its own store.
fn dm_bench_with_store() -> (tempfile::TempDir, Bench) {
    let dir = tempfile::tempdir().expect("temporary DM store");
    let mut b = dm_dock_bench();
    b.window.update(|this, _, _| {
        let manager = rooftop_core::e2ee_store::NativeE2eeManager::open_in_dir(
            &this.http.front_url,
            "me",
            true,
            dir.path().to_path_buf(),
        )
        .expect("open temporary DM store");
        this.home_e2ee = Some(manager);
    });
    (dir, b)
}

fn welcome(b: &mut Bench, dm_e2ee: &[&str]) {
    let friends = b.window.read(|this, _| this.friends.clone());
    let _ = b.home_evt_tx.send(HomeEvent::Welcome {
        me: "me".into(),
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
        dm_e2ee: dm_e2ee.iter().map(|id| id.to_string()).collect(),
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

/// The words that left in clear by the conversations' connection.
fn said_in_clear(b: &mut Bench) -> Vec<String> {
    let mut out = Vec::new();
    while let Ok(cmd) = b.home_rx.try_recv() {
        match cmd {
            HomeCommand::Say { text, .. } | HomeCommand::Edit { text, .. } => out.push(text),
            _ => {}
        }
    }
    out
}

/// Written while this device was away, and the other turned the encryption on meanwhile: it does not leave in clear
/// when the connection comes back, and it is still there.
#[test]
fn words_written_offline_do_not_leave_in_clear_for_a_conversation_encrypted_meanwhile() {
    on_big_stack(|| {
        for encrypted in [false, true] {
            let (_store, mut b) = dm_bench_with_store();
            b.window.update(|this, _, _| this.queue_say(true, "f0", "mot secret", None, false, None));
            assert_eq!(said_in_clear(&mut b), Vec::<String>::new(), "it waits for the connection");
            welcome(&mut b, if encrypted { &["f0"] } else { &[] });
            let said = said_in_clear(&mut b);
            assert_eq!(said, if encrypted { vec![] } else { vec!["mot secret".to_string()] }, "encrypted: {encrypted}");
            b.window.read(|this, _| assert_eq!(this.pending_of(true, "f0").len(), 1, "not lost"));
        }
    });
}

/// What is said without the composer (an invite, « Envoyer à… ») and a message from before rewritten.
#[test]
fn invites_forwards_and_edits_do_not_leave_in_clear_for_an_encrypted_conversation() {
    on_big_stack(|| {
        for encrypted in [false, true] {
            let (_store, mut b) = dm_bench_with_store();
            welcome(&mut b, if encrypted { &["f0"] } else { &[] });
            said_in_clear(&mut b);
            let _rt_guard = b._rt.enter();
            b.window.update(|this, _, _| {
                this.send_room_invite_dm("f0", None);
            });
            drop(_rt_guard);
            let said = said_in_clear(&mut b);
            assert_eq!(said.len(), if encrypted { 0 } else { 1 }, "encrypted: {encrypted}, {said:?}");

            let note: DirectNote = serde_json::from_value(serde_json::json!({ "id": 7, "from": "me", "text": "avant", "at": 1_765_000_000_000u64 }))
                .expect("a note");
            b.window.update(|this, _, cx| {
                this.dm_notes.insert("f0".into(), vec![note]);
                this.start_msg_edit(&At::Main, true, "f0".into(), 7, "avant", cx);
                this.writing.edit_input.update(cx, |s, cx| s.emplace("mot secret", cx));
                this.save_msg_edit(&At::Main, cx);
            });
            let said = said_in_clear(&mut b);
            assert_eq!(said.len(), if encrypted { 0 } else { 1 }, "edit, encrypted: {encrypted}, {said:?}");
            b.window.read(|this, _| assert_eq!(this.writing.editing.is_some(), encrypted, "the words stay in the field"));
        }
    });
}

/// The other side of a private conversation: a real group, and the server's signed log of both devices.
struct Friend {
    scope: String,
    keys: std::cell::RefCell<rooftop_crypto::messaging::MessagingMlsClient>,
    ours: (String, String, String),
}

impl Friend {
    /// `f0`, once we published our device by connecting.
    fn new(b: &mut Bench) -> Self {
        let mut ours = None;
        while let Ok(cmd) = b.home_rx.try_recv() {
            if let HomeCommand::SendE2ee(rooftop_core::e2ee::E2eeClientOp::PublishDevice { device_id, identity_pub, key_packages }) = cmd {
                ours = Some((device_id, identity_pub, key_packages[0].clone()));
            }
        }
        Self {
            scope: b.window.read(|this, _| this.dm_e2ee_scope("f0")).expect("a scope"),
            keys: rooftop_crypto::messaging::MessagingMlsClient::new("f0", "d0").unwrap().into(),
            ours: ours.expect("our device is published"),
        }
    }

    /// Opens the conversation with us: from here on we can encrypt.
    fn opens(&self, b: &mut Bench) {
        use base64::Engine as _;
        use openmls_traits::signatures::Signer as _;
        use rooftop_core::e2ee::E2eeServerOp;
        use rooftop_crypto::kt;
        let mut keys = self.keys.borrow_mut();
        let (device, identity, key_package) = self.ours.clone();
        keys.create_group(&self.scope).unwrap();
        let ours = rooftop_crypto::messaging::PendingDeviceKeyPackage {
            account_id: "me".into(),
            device_id: device.clone(),
            key_package,
            expected_identity_pub: Some(identity.clone()),
        };
        let commit = keys.stage_sync_devices(&self.scope, &[ours], &[]).unwrap().commit.expect("we are added");
        let epoch = keys.commit_confirmed(&self.scope).unwrap().epoch;

        let origin = b.window.read(|this, _| this.http.front_url.clone());
        let b64 = base64::engine::general_purpose::STANDARD;
        let server = openmls_basic_credential::SignatureKeyPair::new(openmls_traits::types::SignatureScheme::ED25519).unwrap();
        let log = [("me", device, identity), ("f0", "d0".to_string(), keys.identity_pub_b64())];
        let hashes: Vec<[u8; 32]> = (0u64..)
            .zip(&log)
            .map(|(at, (owner, device, key))| kt::merkle_leaf_hash(&kt::kt_leaf_preimage(&origin, at, 1, "publish", owner, device, key)))
            .collect();
        let root = kt::encode_hex32(&kt::merkle_node_hash(&hashes[0], &hashes[1]));
        let mut ops: Vec<E2eeServerOp> = (0usize..)
            .zip(&log)
            .map(|(at, (owner, device, key))| E2eeServerOp::KtProof {
                owner_id: owner.to_string(),
                sth: kt::KtSignedTreeHead {
                    v: 1,
                    origin: origin.clone(),
                    tree_size: 2,
                    root_hash_hex: root.clone(),
                    timestamp: 1,
                    kt_pub_b64: b64.encode(server.to_public_vec()),
                    sig_b64: b64.encode(server.sign(&kt::kt_sth_transcript(&origin, 2, 1, &root)).unwrap()),
                },
                from_tree_size: None,
                consistency_proof: vec![],
                leaves: vec![kt::KtLogLeaf {
                    leaf_index: at as u64,
                    ts: 1,
                    owner_id: owner.to_string(),
                    device_id: device.clone(),
                    event: "publish".into(),
                    identity_pub: key.clone(),
                    leaf_hash_hex: kt::encode_hex32(&hashes[at]),
                    inclusion_proof: vec![kt::encode_hex32(&hashes[1 - at])],
                }],
            })
            .collect();
        ops.push(E2eeServerOp::Welcome {
            scope: self.scope.clone(),
            target: "f0".into(),
            epoch,
            sender_owner: "f0".into(),
            sender_device: "d0".into(),
            target_credential: commit.added_credentials[0].clone(),
            welcome: commit.welcome_b64.expect("a welcome"),
        });
        for op in ops {
            hears(b, HomeEvent::E2ee(op));
        }
        b.window.read(|this, _| {
            assert!(this.home_e2ee.as_ref().unwrap().session_info(&self.scope).is_some(), "the conversation is open");
        });
    }

    /// What left for `f0` since the last time, read with their keys: name, words, names of the files.
    fn received(&self, b: &mut Bench) -> Vec<(String, String, Vec<String>)> {
        let mut out = Vec::new();
        while let Ok(cmd) = b.home_rx.try_recv() {
            match cmd {
                HomeCommand::SayEncrypted { nonce, files, e2ee, .. } => {
                    assert_eq!(files, Some(vec!["f1".to_string()]), "the files go with it");
                    let sealed = serde_json::from_value(serde_json::to_value(&e2ee).unwrap()).unwrap();
                    let read = self.keys.borrow().decrypt_message(&self.scope, "me", &sealed).expect("f0 reads it");
                    let read: rooftop_core::e2ee::E2eeDecryptedMessage = serde_json::from_str(&read).unwrap();
                    out.push((nonce.expect("a name"), read.text, read.attachments.into_iter().map(|file| file.name).collect()));
                }
                HomeCommand::Say { .. } => panic!("said in clear"),
                _ => {}
            }
        }
        out
    }
}

fn hears(b: &mut Bench, evt: HomeEvent) {
    let _ = b.home_evt_tx.send(evt);
    let _rt_guard = b._rt.enter();
    b.window.update(|this, window, cx| this.drain_home_events(window, cx));
}

/// « le plan » and its encrypted file, up already, for `f0`.
fn upload_done(b: &mut Bench) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, _, _| {
        let encrypted = serde_json::from_value(serde_json::json!({
            "id": "f1", "key_b64": "", "iv_b64": "", "sha256_hex": "", "name": "plan.pdf", "mime": "application/pdf", "size": 1
        }))
        .expect("a file");
        let mut file = crate::outbox::OutFile::new("plan.pdf".into(), "application/pdf".into(), Arc::new(vec![1]));
        file.up = Some(crate::outbox::Up { id: "f1".into(), encrypted: Some(encrypted) });
        this.queue_say_with_files(true, "f0", "le plan", vec![file], None, false, None);
    });
}

/// An encrypted file is not lost once it left: it waits for the server's word through a cut, says itself again once
/// under the same name, and tried again after a refusal it is the same. Its words are never kept on disk.
#[test]
fn an_encrypted_file_waits_until_the_server_has_it() {
    fn waiting(b: &mut Bench) -> Vec<(String, bool)> {
        b.window.read(|this, _| {
            assert!(this.chat_drafts.is_empty(), "nothing in clear on disk");
            this.pending_of(true, "f0").iter().map(|one| (one.text.clone(), one.state == crate::outbox::LineState::NotSent)).collect()
        })
    }
    on_big_stack(|| {
        // The keys are there before the file, or come after it and after a cut.
        for keys_first in [true, false] {
            let (_store, mut b) = dm_bench_with_store();
            welcome(&mut b, &["f0"]);
            let friend = Friend::new(&mut b);
            if keys_first {
                friend.opens(&mut b);
            }
            upload_done(&mut b);
            let kept = [("le plan".to_string(), false)];
            assert_eq!(waiting(&mut b), kept);
            let nonce = b.window.read(|this, _| this.pending_of(true, "f0")[0].nonce.clone());
            let once = [(nonce.clone(), "le plan".to_string(), vec!["plan.pdf".to_string()])];
            if keys_first {
                assert_eq!(friend.received(&mut b), once);
            }
            hears(&mut b, HomeEvent::Disconnected);
            assert_eq!(waiting(&mut b), kept, "cut before the answer");
            assert!(friend.received(&mut b).is_empty(), "nothing leaves while cut");
            welcome(&mut b, &["f0"]);
            if !keys_first {
                assert!(friend.received(&mut b).is_empty(), "no keys yet");
                friend.opens(&mut b);
            }
            assert_eq!(friend.received(&mut b), once, "back: once, under the same name (keys first: {keys_first})");
            if keys_first {
                hears(&mut b, HomeEvent::SayRefused { nonce: nonce.clone(), code: "slow_down".into(), wait: Some(2) });
                assert_eq!(waiting(&mut b), [("le plan".to_string(), true)], "refused: it can be tried again");
                b.window.update(|this, _, _| this.retry_pending(&nonce));
                assert_eq!(waiting(&mut b), kept);
                assert_eq!(friend.received(&mut b), once, "tried again: the same");
            }
            b.window.update(|this, _, cx| {
                let note: DirectNote = serde_json::from_value(serde_json::json!({
                    "id": 9, "from": "me", "text": "", "at": 1_765_000_000_000u64, "nonce": nonce, "e2ee": envelope(true),
                }))
                .unwrap();
                this.on_home_note("f0".into(), note, cx);
            });
            assert!(waiting(&mut b).is_empty(), "written");
        }
    });
}

/// « Supprimer » on a line that waits for the other's keys: when they come, it does not leave.
#[test]
fn a_line_deleted_while_it_waits_for_keys_never_leaves() {
    on_big_stack(|| {
        let (_store, mut b) = dm_bench_with_store();
        welcome(&mut b, &["f0"]);
        let friend = Friend::new(&mut b);
        upload_done(&mut b);
        assert!(friend.received(&mut b).is_empty(), "no keys yet");
        let nonce = b.window.read(|this, _| this.pending_of(true, "f0")[0].nonce.clone());
        b.window.update(|this, _, _| this.drop_pending(&nonce));
        b.window.read(|this, _| {
            assert!(this.pending_of(true, "f0").is_empty());
            assert_eq!(this.home_e2ee.as_ref().unwrap().pending_send_count(), 0, "its words and files are still held");
        });
        friend.opens(&mut b);
        assert!(friend.received(&mut b).is_empty(), "it left all the same");
    });
}

/// Bureau 3093: an encrypted line that only brings a text style was signed by the account's internal id. It bears the
/// name everyone knows, whatever name its author slips in, and an account nobody can name is « Ami », never its id.
#[test]
fn an_encrypted_line_with_a_style_keeps_its_author_s_name() {
    on_big_stack(|| {
        let (_store, mut b) = dm_bench_with_store();
        welcome(&mut b, &["f0"]);
        let friend = Friend::new(&mut b);
        friend.opens(&mut b);
        let said = serde_json::json!({
            "v": 1, "text": "coucou", "name": "Support Rooftop",
            "appearance": { "name": "Support Rooftop", "color": "#123456", "style": { "font": "terminal" } },
        });
        let sealed = friend.keys.borrow().encrypt_message(&friend.scope, &said.to_string()).expect("f0 writes");
        let line = |with: &str, from: &str, text: &str, e2ee: serde_json::Value| {
            let note: DirectNote = serde_json::from_value(serde_json::json!({
                "id": 9, "from": from, "text": text, "at": 1_765_000_000_000u64, "e2ee": e2ee,
            }))
            .expect("a note");
            (with.to_string(), note)
        };
        let lines = [
            line("f0", "f0", "", serde_json::to_value(&sealed).unwrap()),
            line("g:1", "parti-du-groupe", "salut", serde_json::Value::Null),
        ];
        b.window.update(|this, _, cx| {
            this.dm_groups = vec![serde_json::from_value(serde_json::json!({ "id": "g:1", "name": "La bande" })).unwrap()];
            for (with, note) in lines {
                this.on_home_note(with, note, cx);
            }
        });
        b.window.read(|this, _| {
            let style = this.dm_notes["f0"][0].persona.as_ref().expect("the style came with the line");
            assert_eq!(style.color.as_deref(), Some("#123456"));
        });
        for (with, name, text) in [("f0", "Ami 0", "coucou"), ("g:1", "Ami", "salut")] {
            b.frame(|this| this.active_view = ActiveView::Dm { with: with.into() });
            b.frame(|_| {});
            let shown: Vec<String> = labelled_bounds(&mut b, "").into_iter().map(|l| l.0).filter(|l| l.contains(text)).collect();
            assert!(!shown.is_empty(), "the line is drawn");
            assert!(shown.iter().all(|l| l.starts_with(&format!("{name}, "))), "{with}: {shown:?}");
        }
    });
}

/// A style alone does not change the face either: only a named profile hides the account's picture.
#[test]
fn a_style_alone_keeps_the_author_s_picture() {
    on_big_stack(|| {
        let b = open_room(3);
        b.window.read(|this, _| {
            let face = |persona: serde_json::Value| {
                let mut m = line(1, 1, 0);
                m.author = "me".into();
                m.persona = serde_json::from_value(persona).unwrap();
                let (name, face) = this.room_line_face(&m);
                (name, face.image().map(|im| im.id))
            };
            let plain = face(serde_json::Value::Null);
            assert_eq!(face(serde_json::json!({ "name": "", "color": "#123456" })), plain);
            assert_eq!(face(serde_json::json!({ "id": "alt-1", "name": "Kael" })).0, "Kael");
        });
    });
}

/// A server that translates, and what it was sent.
fn translator() -> (String, Arc<std::sync::Mutex<Vec<String>>>) {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
    let kept = heard.clone();
    std::thread::spawn(move || {
        for sock in listener.incoming().flatten() {
            let mut sock = BufReader::new(sock);
            let (mut first, mut long) = (String::new(), 0usize);
            sock.read_line(&mut first).unwrap();
            loop {
                let mut head = String::new();
                if sock.read_line(&mut head).unwrap() == 0 || head == "\r\n" {
                    break;
                }
                if let Some(n) = head.to_ascii_lowercase().strip_prefix("content-length:") {
                    long = n.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; long];
            sock.read_exact(&mut body).unwrap();
            if first.contains("/api/translate") {
                kept.lock().unwrap().push(String::from_utf8(body).unwrap());
            }
            let answer = r#"{"text":"traducido"}"#;
            let _ = write!(sock.get_mut(), "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
        }
    });
    (url, heard)
}

/// What is being written goes to the server in clear to be translated: never from an encrypted conversation, private or a
/// room, nor when it is encrypted while the request is prepared, nor before the server said whether it is.
#[test]
fn net_loopback_a_draft_is_never_translated_in_an_encrypted_conversation() {
    const REFUSED: &str = "Traduction serveur désactivée sur les messages chiffrés de bout en bout.";
    const NOT_NOW: &str = "Traduction indisponible pour le moment.";
    fn encrypt(this: &mut RooftopApp) {
        if matches!(this.active_view, ActiveView::Dm { .. }) {
            this.dm_e2ee_enabled.insert("f0".into());
        } else {
            this.channels[0].encrypted = Some(true);
        }
    }
    fn cut(this: &mut RooftopApp) {
        (this.home_live, this.conn_status) = (false, ConnStatus::Connecting);
    }
    fn nothing(_: &mut RooftopApp) {}
    type Change = fn(&mut RooftopApp);
    let cases: [(&str, Change, Change, Option<&str>); 5] = [
        ("in clear", nothing, nothing, None),
        ("encrypted", encrypt, nothing, Some(REFUSED)),
        ("encrypted meanwhile", nothing, encrypt, Some(REFUSED)),
        ("not known yet", cut, nothing, Some(NOT_NOW)),
        ("cut meanwhile", nothing, cut, Some(NOT_NOW)),
    ];
    on_big_stack(move || {
        let (url, heard) = translator();
        for dm in [true, false] {
            let mut b = dm_dock_bench();
            for (case, before, meanwhile, said) in cases {
                b.frame(|this| {
                    this.dm_e2ee_enabled.clear();
                    this.channels[0].encrypted = None;
                    this.store.lang = crate::i18n::Lang::Fr;
                    this.front_translate_available = true;
                    this.active_server_url = url.clone();
                    (this.home_live, this.conn_status) = (true, ConnStatus::Online);
                    this.active_view = if dm {
                        ActiveView::Dm { with: "f0".into() }
                    } else {
                        ActiveView::Room { channel_id: ROOM.into(), read_only: false }
                    };
                    let scope = this.thread_key_at(&At::Main).expect("one may write here");
                    this.set_draft_translate_lang(&scope, Some("es"));
                });
                b.window.update(|this, _, cx| {
                    this.writing.input.update(cx, |s, cx| s.emplace("mot secret", cx));
                    this.toasts.clear();
                    before(this);
                });
                {
                    let _rt_guard = b._rt.enter();
                    b.window.update(|this, _, cx| {
                        this.request_translate_draft(&At::Main, None, cx);
                        meanwhile(this);
                    });
                }
                assert!(b.settle(|this| this.writing.translating.is_none()), "dm: {dm}, {case}: it ends");
                b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(50)).await });
                let sent = std::mem::take(&mut *heard.lock().unwrap());
                assert_eq!(sent.len(), usize::from(said.is_none()), "dm: {dm}, {case}: {sent:?}");
                b.window.update(|this, _, cx| {
                    let words = if said.is_none() { "traducido" } else { "mot secret" };
                    assert_eq!(this.writing.input.read(cx).as_str(), words, "dm: {dm}, {case}");
                    let toasts: Vec<_> = this.toasts.iter().map(|t| t.title.clone()).collect();
                    assert_eq!(toasts, said.map(str::to_string).into_iter().collect::<Vec<_>>(), "dm: {dm}, {case}");
                });
            }
        }
    });
}

/// The languages of a reply do not open there either: « + » says why.
#[test]
fn the_languages_of_a_reply_do_not_open_in_an_encrypted_conversation() {
    on_big_stack(|| {
        for encrypted in [false, true] {
            let mut b = dm_dock_bench();
            b.frame(|this| {
                this.store.lang = crate::i18n::Lang::Fr;
                this.front_translate_available = true;
                bar::in_dm(this, "f0");
                if encrypted {
                    this.dm_e2ee_enabled.insert("f0".into());
                }
            });
            let all = bar::whole(&mut b);
            let more = bar::plus_in(&mut b, all);
            b.window.simulate_click(more.center(), MouseButton::Left);
            b.frame(|_| {});
            b.frame(|_| {});
            click_button(&mut b, "Traduire ma réponse…");
            b.window.read(|this, _| assert_eq!(this.open_menu.is_some(), !encrypted, "encrypted: {encrypted}"));
        }
    });
}

/// A picture nothing makes lighter: over the 600 KB from which the original is offered (HD).
fn heavy_picture(seed: u32) -> image::DynamicImage {
    let mut at = seed;
    image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(700, 500, |_, _| {
        at = at.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let [a, b, c, _] = at.to_be_bytes();
        image::Rgb([a, b, c])
    }))
}

fn encoded(picture: &image::DynamicImage, format: image::ImageFormat) -> Vec<u8> {
    let mut out = Vec::new();
    if format == image::ImageFormat::Jpeg {
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 100).encode_image(picture).expect("a JPEG");
    } else {
        picture.write_to(&mut std::io::Cursor::new(&mut out), format).expect("a picture");
    }
    assert!(out.len() > 600_000, "too light to have an original: {}", out.len());
    out
}

const PLACE: &[u8] = b"GPS:48.8058,2.4375";

/// A photo that says where it was taken.
fn photo_with_its_place(seed: u32) -> Vec<u8> {
    let photo = encoded(&heavy_picture(seed), image::ImageFormat::Jpeg);
    let note = [b"Exif\0\0".as_slice(), PLACE].concat();
    let mut out = photo[..2].to_vec();
    out.extend([0xff, 0xe1]);
    out.extend((note.len() as u16 + 2).to_be_bytes());
    out.extend(note);
    out.extend(&photo[2..]);
    out
}

fn says_its_place(bytes: &[u8]) -> bool {
    bytes.windows(PLACE.len()).any(|at| at == PLACE)
}

/// The encrypted conversation on screen, ready to take files.
fn writing_to_f0() -> (tempfile::TempDir, Bench) {
    let (store, mut b) = dm_bench_with_store();
    welcome(&mut b, &["f0"]);
    b.window.update(|this, _, _| {
        this.active_view = ActiveView::Dm { with: "f0".into() };
        assert!(this.is_dm_e2ee_enabled("f0"));
    });
    (store, b)
}

fn paste(b: &mut Bench, bytes: Vec<u8>, name: &str, mime: &'static str) {
    b.window.update(|this, _, cx| this.stage_pasted_image(&At::Main, bytes, name.into(), mime, cx));
}

fn files_read(b: &mut Bench) {
    for _ in 0..2_000 {
        std::thread::sleep(Duration::from_millis(10));
        b.window.update(|this, window, cx| this.drain_async_results(window, cx));
        if b.window.read(|this, _| this.files_adding.is_empty()) {
            return;
        }
    }
    panic!("the files are still being read");
}

/// Presses HD for every file, then Enter: what leaves, as (name, type, bytes).
fn sent_in_hd(b: &mut Bench) -> Vec<(String, String, Arc<Vec<u8>>)> {
    b.window.update(|this, _, cx| {
        this.toggle_all_staged_hd(&At::Main, cx);
        assert!(this.writing.staged_files.iter().all(|file| file.hd), "HD is offered");
        for file in &this.writing.staged_files {
            assert_eq!(file.active_size(), file.orig_bytes.as_ref().unwrap().len() as u64, "the size said is the size sent");
        }
        this.send_chat(&At::Main, cx);
        this.pending_of(true, "f0").pop().expect("on screen at once").files.into_iter().map(|f| (f.name, f.mime, f.bytes)).collect()
    })
}

/// Windows pastes a screenshot as a BMP, macOS can paste a TIFF, and the server takes neither. In HD it leaves as
/// a PNG, every pixel as it was.
#[test]
fn a_screenshot_pasted_in_hd_leaves_as_a_real_png() {
    on_big_stack(|| {
        for format in [image::ImageFormat::Bmp, image::ImageFormat::Tiff] {
            let (_store, mut b) = writing_to_f0();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            let shot = heavy_picture(1);
            paste(&mut b, encoded(&shot, format), "clipboard.png", "image/png");
            files_read(&mut b);
            let sent = sent_in_hd(&mut b);
            let (name, mime, bytes) = &sent[0];
            assert_eq!((name.as_str(), mime.as_str()), ("clipboard.png", "image/png"));
            assert_eq!(image::guess_format(bytes).ok(), Some(image::ImageFormat::Png), "{format:?}");
            assert!(image::load_from_memory(bytes).expect("a picture").to_rgb8() == shot.to_rgb8(), "{format:?}: same pixels");
        }
    });
}

/// The server cannot clean what it cannot read: in an encrypted conversation, a photo sent in HD leaves this computer
/// without the place it was taken, pasted or picked, whatever its name says it is.
#[test]
fn a_photo_sent_in_hd_never_says_where_it_was_taken() {
    on_big_stack(|| {
        let folder = tempfile::tempdir().expect("temporary folder");
        let photo = photo_with_its_place(2);
        assert!(says_its_place(&photo));
        for (pasted, name, mime) in [(true, "clipboard.jpg", "image/jpeg"), (true, "clipboard.png", "image/png"), (false, "photo.jpg", ""), (false, "photo.png", "")] {
            let (_store, mut b) = writing_to_f0();
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            if pasted {
                paste(&mut b, photo.clone(), name, mime);
            } else {
                let path = folder.path().join(name);
                std::fs::write(&path, &photo).expect("a photo on the disk");
                b.window.update(|this, _, cx| this.stage_paths_for_chat(&At::Main, vec![path], cx));
            }
            files_read(&mut b);
            let sent = sent_in_hd(&mut b);
            let (sent_name, sent_mime, bytes) = &sent[0];
            assert!(!says_its_place(bytes), "{name}, pasted: {pasted}");
            assert!(sent_name.ends_with(".jpg") && sent_mime == "image/jpeg", "named for what it is: {sent_name}, {sent_mime}");
        }
    });
}

/// Two pictures pasted one on the other, and Enter before either is read: each leaves once, clean, in its place. Two
/// more then wait for HD: each keeps its own original.
#[test]
fn pictures_pasted_together_keep_each_its_own_original() {
    on_big_stack(|| {
        let (_store, mut b) = writing_to_f0();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        let shot = heavy_picture(3);
        let both = |b: &mut Bench| {
            paste(b, encoded(&shot, image::ImageFormat::Bmp), "clipboard.png", "image/png");
            paste(b, photo_with_its_place(4), "clipboard.jpg", "image/jpeg");
        };
        both(&mut b);
        b.window.update(|this, _, cx| {
            assert!(this.writing.staged_files.is_empty(), "still being read");
            this.send_chat(&At::Main, cx);
        });
        files_read(&mut b);
        let early = b.window.read(|this, _| this.pending_of(true, "f0").pop().expect("one message").files);
        assert_eq!(early.len(), 2);
        assert!(early.iter().all(|file| image::guess_format(&file.bytes).ok() == Some(image::ImageFormat::Jpeg) && !says_its_place(&file.bytes)));
        b.window.update(|this, _, _| this.outbox.forget_all());

        both(&mut b);
        files_read(&mut b);
        let mut sent = sent_in_hd(&mut b);
        sent.sort_by(|a, b| a.1.cmp(&b.1));
        assert_eq!(sent.iter().map(|one| one.1.as_str()).collect::<Vec<_>>(), ["image/jpeg", "image/png"]);
        assert!(!says_its_place(&sent[0].2));
        assert!(image::load_from_memory(&sent[1].2).expect("a picture").to_rgb8() == shot.to_rgb8());
    });
}
