//! A message with files, from the tap to the server (`docs/sending.md`): what its line says and what leaves.
use super::*;
use crate::outbox::{LineState, OutFile, Up, disk::Disk};

const UNCHECKED: &str = r#"upload failed (503 Service Unavailable): {"error":"x","code":"scan_unavailable"}"#;
const MALWARE: &str = r#"upload failed (422 Unprocessable Entity): {"error":"x","code":"malware"}"#;

fn file(name: &str, mime: &str) -> OutFile {
    OutFile::new(name.into(), mime.into(), Arc::new(vec![1, 2, 3]))
}

/// The room, connected, with no upload ticket: the test says what becomes of each file.
fn online() -> Bench {
    let mut b = open_room(3);
    b.window.update(|this, _, _| this.conn_status = ConnStatus::Online);
    b
}

fn says(b: &mut Bench) -> Vec<(String, Vec<String>, String)> {
    let mut out = Vec::new();
    while let Ok(cmd) = b.net_rx.try_recv() {
        if let NetCommand::Say { text, files, nonce, .. } = cmd {
            out.push((text, files.unwrap_or_default(), nonce.expect("a name, so the server writes it once")));
        }
    }
    out
}

/// The spoken names of what is on screen with this role.
fn on_screen(b: &mut Bench, role: gpui::Role) -> Vec<String> {
    b.window.update(|_, window, cx| {
        window.set_a11y_forced(true);
        cx.notify();
    });
    b.window.draw();
    b.window.update(|_, window, _| {
        let tree = window.a11y_tree().expect("tree built while forced");
        tree.nodes.iter().filter(|(_, n)| n.role() == role).filter_map(|(_, n)| n.label().map(str::to_string)).collect()
    })
}

fn send(b: &mut Bench, text: &str, files: Vec<OutFile>) -> (String, Vec<String>) {
    b.window.update(|this, _, _| {
        this.queue_say_with_files(false, ROOM, text, files, None, false, None);
        let one = this.pending_of(false, ROOM).pop().expect("on screen at once");
        (one.nonce, one.files.into_iter().map(|file| file.key).collect())
    })
}

fn news(b: &mut Bench, news: OutboxNews) {
    b.window.update(|this, _, _| this.on_outbox_news(news));
}

fn failed(nonce: &str, key: &str, ago: u64, error: &str) -> OutboxNews {
    let began = Instant::now().checked_sub(Duration::from_secs(ago)).expect("a computer on for a while");
    OutboxNews::Failed { nonce: nonce.into(), key: key.into(), began, error: error.into() }
}

fn state(b: &mut Bench) -> LineState {
    b.window.read(|this, _| this.pending_of(false, ROOM)[0].state)
}

#[test]
fn a_file_nobody_could_check_is_silent_then_ours_then_not_sent_and_one_tap_sends_it() {
    on_big_stack(|| {
        let mut b = online();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        let (nonce, keys) = send(&mut b, "regarde", vec![file("photo.png", "image/png")]);
        assert!(b.row_on_screen("photo.png"), "on screen before anything left");
        assert!(says(&mut b).is_empty(), "its words wait for its file");
        news(&mut b, failed(&nonce, &keys[0], 1, UNCHECKED));
        assert_eq!(state(&mut b), LineState::Sending);
        // The trouble counts from the first try that failed.
        for (ago, expected, words) in [(20, LineState::Ours, "Souci de notre côté"), (90, LineState::NotSent, "Pas envoyé")] {
            b.window.update(|this, _, _| this.outbox.forget_all());
            let (nonce, keys) = send(&mut b, "regarde", vec![file("photo.png", "image/png")]);
            on_screen(&mut b, gpui::Role::Status);
            news(&mut b, failed(&nonce, &keys[0], ago, UNCHECKED));
            assert_eq!(state(&mut b), expected);
            assert!(b.row_on_screen(words), "{words}");
            let told = on_screen(&mut b, gpui::Role::Status);
            assert_eq!(told.iter().filter(|line| line.starts_with(words)).count(), 1, "said aloud: {told:?}");
            assert!(b.window.read(|this, _| this.toasts.is_empty()), "nothing beside the line");
        }
        let buttons = on_screen(&mut b, gpui::Role::Button);
        assert!(buttons.iter().any(|name| name == "photo.png, Pas envoyé, Réessayer"), "the picture itself retries: {buttons:?}");
        let (nonce, key) = b.window.read(|this, _| {
            let one = &this.pending_of(false, ROOM)[0];
            (one.nonce.clone(), one.files[0].key.clone())
        });
        b.window.update(|this, _, _| this.retry_pending(&nonce));
        assert_eq!(state(&mut b), LineState::Sending);
        news(&mut b, OutboxNews::Up { nonce: nonce.clone(), key, up: Up { id: "f1".into(), encrypted: None } });
        assert_eq!(says(&mut b), [("regarde".to_string(), vec!["f1".to_string()], nonce)], "the same message, once");
    });
}

/// Enter right after a paste, the picture not read yet: its message is there at once and leaves with it; a text
/// sent next waits for nothing.
#[test]
fn enter_never_overtakes_a_picture_just_pasted() {
    on_big_stack(|| {
        let mut b = online();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        let picture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/icon.png");
        let write = |b: &mut Bench, text: &str| {
            b.window.update(|this, _, cx| {
                this.writing.input.update(cx, |s, cx| s.emplace(text, cx));
                this.send_chat(&At::Main, cx);
                assert_eq!(this.writing.input.read(cx).as_str(), "", "the field is free at once");
            });
        };
        b.window.update(|this, _, cx| {
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
            this.server_upload_token = Some("token".into());
            this.stage_paths_for_chat(&At::Main, vec![picture], cx);
            assert!(this.writing.staged_files.is_empty(), "still being read");
        });
        write(&mut b, "la photo");
        write(&mut b, "et la suite");
        assert_eq!(says(&mut b).into_iter().map(|one| one.0).collect::<Vec<_>>(), ["et la suite"], "the words of the picture wait for it alone");
        assert!(b.row_on_screen("la photo, Envoi…"), "there while its picture is read");
        for _ in 0..400 {
            std::thread::sleep(Duration::from_millis(10));
            b.window.update(|this, window, cx| this.drain_async_results(window, cx));
            if b.window.read(|this, _| this.files_adding.is_empty()) {
                break;
            }
        }
        b.window.read(|this, _| {
            let shown: Vec<_> = this.pending_of(false, ROOM).iter().map(|one| one.shown()).collect();
            assert_eq!(shown, ["la photo\nicon.png", "et la suite"]);
            assert!(this.writing.staged_files.is_empty() && this.files_adding.is_empty(), "nothing left in the composer");
        });
    });
}

/// A phone photo lies on its side, its way up written beside it. Sent while it is still being read, it stands up in its
/// line, and the size the others get stands up with it.
#[test]
fn a_photo_sent_while_it_is_read_stands_up_with_its_size() {
    on_big_stack(|| {
        let mut b = online();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        let mut photo = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut photo).encode_image(&image::RgbImage::from_pixel(400, 300, image::Rgb([90, 120, 60]))).expect("a photo");
        photo.splice(2..2, *b"\xff\xe1\x00\x22Exif\0\0MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00");
        let folder = std::env::temp_dir().join(format!("rooftop-upright-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("a folder");
        let path = folder.join("portrait.jpg");
        std::fs::write(&path, &photo).expect("the photo");
        b.window.update(|this, _, cx| {
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
            this.server_upload_token = Some("token".into());
            this.stage_paths_for_chat(&At::Main, vec![path], cx);
            this.send_chat(&At::Main, cx);
            assert!(this.pending_of(false, ROOM)[0].files.is_empty(), "sent before it is read");
        });
        // Its picture is made twice: small as it is read, then larger for its line.
        let larger = |b: &mut Bench| {
            b.window.read(|this, _| {
                let file = this.pending_of(false, ROOM).first()?.files.first()?.clone();
                let size = file.thumb?.size(0);
                (size.width.0.max(size.height.0) > 256).then_some(((file.width, file.height), (size.width.0, size.height.0)))
            })
        };
        let mut seen = None;
        for _ in 0..400 {
            std::thread::sleep(Duration::from_millis(10));
            b.window.update(|this, window, cx| this.drain_async_results(window, cx));
            seen = larger(&mut b);
            if seen.is_some() {
                break;
            }
        }
        let _ = std::fs::remove_dir_all(&folder);
        assert_eq!(seen, Some(((300, 400), (300, 400))), "the size told, the picture shown");
    });
}

#[test]
fn a_refused_file_says_why_and_the_rest_leaves_without_it() {
    on_big_stack(|| {
        let mut b = online();
        let _rt = b._rt.handle().clone();
        let _rt_guard = _rt.enter();
        let (nonce, keys) = send(&mut b, "les deux", vec![file("bon.pdf", "application/pdf"), file("virus.zip", "application/zip")]);
        news(&mut b, OutboxNews::Up { nonce: nonce.clone(), key: keys[0].clone(), up: Up { id: "f1".into(), encrypted: None } });
        news(&mut b, failed(&nonce, &keys[1], 1, MALWARE));
        assert_eq!(state(&mut b), LineState::Refused);
        assert!(b.row_on_screen("virus.zip, Ce fichier contient un virus"));
        let buttons = on_screen(&mut b, gpui::Role::Button);
        assert!(buttons.iter().any(|name| name == "Retirer") && !buttons.iter().any(|name| name == "Réessayer"), "{buttons:?}");
        assert!(says(&mut b).is_empty());
        b.window.update(|this, _, _| this.remove_pending_file(&nonce, &keys[1]));
        assert_eq!(says(&mut b), [("les deux".to_string(), vec!["f1".to_string()], nonce)]);
    });
}

#[test]
fn a_restart_gives_the_message_back_to_its_account_alone_and_signing_out_erases_it() {
    fn settle(b: &mut Bench) {
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(5));
            b.window.update(|this, window, cx| this.drain_async_results(window, cx));
        }
    }
    on_big_stack(|| {
        let folder = tempfile::tempdir().expect("temporary folder");
        let start = |owner: &str| {
            let mut b = open_room(3);
            b.window.update(|this, _, _| {
                this.outbox_disk = Some(Disk::open(folder.path().to_path_buf()));
                this.open_outbox(owner);
            });
            settle(&mut b);
            b
        };
        let shown = |b: &mut Bench| b.window.read(|this, _| this.pending_of(false, ROOM).iter().map(|one| one.shown()).collect::<Vec<_>>());
        {
            let mut b = start("ada");
            let _rt = b._rt.handle().clone();
            let _rt_guard = _rt.enter();
            send(&mut b, "demain", vec![file("plan.pdf", "application/pdf")]);
            b.window.update(|this, _, _| this.outbox_disk.as_ref().unwrap().flush());
        }
        assert!(shown(&mut start("ben")).is_empty(), "another account sees nothing of it");
        let mut b = start("ada");
        assert_eq!(shown(&mut b), ["demain\nplan.pdf"]);
        b.window.update(|this, _, cx| {
            this.sign_out(cx);
            this.outbox_disk.as_ref().unwrap().flush();
        });
        assert!(shown(&mut start("ada")).is_empty(), "signed out: gone from the disk");
    });
}
