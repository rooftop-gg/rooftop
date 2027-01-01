//! The viewer, driven as a person does: the buttons, the keys, the mouse.
use super::*;
use crate::local_file::LocalFile;

const W: f32 = 1200.;
const H: f32 = 780.;

fn file_ref(id: &str, name: &str, mime: &str) -> crate::protocol::FileRef {
    serde_json::from_value(serde_json::json!({ "id": id, "name": name, "type": mime, "size": 70, "width": 1600, "height": 900 })).expect("file")
}

/// A room whose last message holds these files, its pictures already here.
fn room_with(files: Vec<crate::protocol::FileRef>) -> (Bench, u64) {
    let mut b = open_room_sized(3, W, H);
    let id = b.last_id() + 1;
    b.frame(|this| {
        for f in files.iter().filter(|f| f.mime.starts_with("image/")) {
            let url = this.attachment_file_url(false, &f.id);
            let pic = crate::video::bgra_to_render_image(1600, 900, vec![0x66; 1600 * 900 * 4]).expect("pic");
            this.images.cache_remote(url, pic);
        }
        let mut m = line(id, 2, 1_765_000_000_000 + id * 60_000);
        m.files = Some(files);
        this.messages.entry(ROOM.into()).or_default().push(m);
    });
    (b, id)
}

fn open(b: &mut Bench, msg: u64, file_id: &str) -> bool {
    let _guard = b._rt.enter();
    let opened = b.window.update(|this, _, cx| {
        let files = this.messages[ROOM].iter().find(|m| m.id == msg).and_then(|m| m.files.clone()).expect("files");
        this.open_attachment(false, msg, &files, file_id, cx)
    });
    b.window.draw();
    opened
}

fn key(b: &mut Bench, key: &str) {
    let _guard = b._rt.enter();
    b.window.simulate_keystroke(key);
    b.window.draw();
}

fn on_screen(b: &mut Bench) -> Option<String> {
    b.window.read(|this, _| this.viewer_open().then(|| this.viewing.file().expect("a file").shown_name()))
}

fn zoom(b: &mut Bench) -> f32 {
    b.window.read(|this, _| this.viewer_zoom)
}

fn drag_to(b: &mut Bench, position: Point<Pixels>) {
    b.window.simulate_event(gpui::MouseMoveEvent { position, modifiers: Default::default(), pressed_button: Some(MouseButton::Left) });
    b.window.draw();
}

/// Lets what was asked for arrive, until `done` or five seconds.
fn wait_for(b: &mut Bench, done: impl Fn(&RooftopApp) -> bool) {
    for _ in 0..250 {
        b._rt.block_on(async { tokio::time::sleep(std::time::Duration::from_millis(20)).await });
        let _guard = b._rt.enter();
        b.window.update(|this, window, cx| {
            this.pump_events(window, cx);
        });
        b.window.draw();
        if b.window.read(|this, _| done(this)) {
            return;
        }
    }
    panic!("nothing came");
}

/// Encrypts `bytes`, puts them on a server of this computer, and gives the room's message their key.
fn sealed(bytes: &[u8], name: &str, mime: &str) -> (LocalFile, crate::protocol::FileRef, rooftop_core::e2ee::E2eeAttachmentDescriptor) {
    let enc = rooftop_crypto::attachment::encrypt_attachment(bytes).expect("encrypted");
    let server = LocalFile::lend(Arc::new(enc.ciphertext), "video/mp4", name).expect("server");
    let mut f = file_ref(&server.url, name, mime);
    f.encrypted = Some(true);
    f.size = Some(bytes.len() as u64);
    let desc = serde_json::from_value(serde_json::json!({
        "id": server.url, "key_b64": enc.meta.key_b64, "iv_b64": enc.meta.iv_b64, "sha256_hex": enc.meta.sha256_hex,
        "name": name, "mime": mime, "size": bytes.len(),
    }))
    .expect("descriptor");
    (server, f, desc)
}

#[test]
fn the_arrows_go_through_the_pictures_of_the_message_and_stop_at_its_ends() {
    on_big_stack(|| {
        let mut hidden = file_ref("s", "surprise.png", "image/png");
        hidden.spoiler = Some(true);
        let (mut b, msg) = room_with(vec![
            file_ref("a", "a.png", "image/png"),
            hidden,
            file_ref("p", "plan.pdf", "application/pdf"),
            file_ref("b", "b.png", "image/png"),
            file_ref("c", "c.png", "image/png"),
        ]);
        assert!(open(&mut b, msg, "b"));
        assert_eq!(b.window.read(|this, _| (this.viewing.at, this.viewing.files.len())), (1, 3), "neither the PDF nor the hidden picture");
        key(&mut b, "right");
        assert_eq!(on_screen(&mut b).as_deref(), Some("c.png"));
        assert!(!buttons(&mut b).contains(&"Suivant".to_string()), "nothing after the last one");
        key(&mut b, "right");
        assert_eq!(on_screen(&mut b).as_deref(), Some("c.png"));
        click_button(&mut b, "Précédent");
        key(&mut b, "left");
        assert_eq!(on_screen(&mut b).as_deref(), Some("a.png"));

        // Zoomed, an arrow moves the picture; the next one opens whole.
        click_button(&mut b, "Zoomer");
        key(&mut b, "right");
        assert_eq!(on_screen(&mut b).as_deref(), Some("a.png"));
        key(&mut b, "0");
        assert_eq!(zoom(&mut b), 1.0);
        key(&mut b, "escape");
        assert_eq!(on_screen(&mut b), None);
        assert!(b.window.read(|this, _| this.viewing.files.is_empty()));
    });
}

/// A photo as the apps send it, in bytes.
fn photo() -> Vec<u8> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_fn(2560, 1920, |x, y| image::Rgb([(x / 10) as u8, (y / 8) as u8, 90]))
        .write_to(&mut bytes, image::ImageFormat::Jpeg)
        .expect("jpeg");
    bytes.into_inner()
}

/// The size of the picture the chat shows, and of the whole one, when they are in memory.
fn kept(app: &RooftopApp, key: &str) -> (Option<(i32, i32)>, Option<(i32, i32)>) {
    let size = |im: Arc<gpui::RenderImage>| (im.size(0).width.0, im.size(0).height.0);
    (app.images.get_remote_chat(key).map(size), app.images.get_remote(key).map(size))
}

/// Shows the photo of the last message, enlarges it, and closes it.
fn the_photo_is_whole_only_while_enlarged(b: &mut Bench, msg: u64, server: LocalFile, key: &str) {
    let small = Some((683, 512));
    wait_for(b, |this| this.images.get_remote_chat(key).is_some());
    assert_eq!(b.window.read(|this, _| kept(this, key)), (small, None), "the chat keeps what it shows, twice as sharp");

    let id = server.url.clone();
    // Not asked to the server again: what was received serves the viewer.
    drop(server);
    assert!(open(b, msg, &id));
    assert_eq!(b.window.read(|this, _| this.viewed_picture_size()), Some((2560., 1920.)), "in its place at once, at its own size");
    wait_for(b, |this| this.images.get_remote(key).is_some());
    assert_eq!(b.window.read(|this, _| kept(this, key)), (small, Some((2560, 1920))));
    assert_eq!(b.window.read(|this, _| this.viewed_picture_size()), Some((2560., 1920.)));

    self::key(b, "escape");
    assert_eq!(b.window.read(|this, _| kept(this, key)), (small, None), "the whole one is let go");
}

#[test]
fn net_loopback_a_photo_is_kept_as_the_chat_shows_it_and_whole_only_while_enlarged() {
    on_big_stack(|| {
        let server = LocalFile::lend(Arc::new(photo()), "image/jpeg", "photo.jpg").expect("server");
        let url = server.url.clone();
        let (mut b, msg) = room_with(Vec::new());
        b.frame(|this| {
            let mut f = file_ref(&url, "photo.jpg", "image/jpeg");
            (f.width, f.height) = (2560, 1920);
            this.messages.get_mut(ROOM).and_then(|m| m.last_mut()).expect("line").files = Some(vec![f]);
        });
        the_photo_is_whole_only_while_enlarged(&mut b, msg, server, &url);
    });
}

#[test]
fn net_loopback_an_encrypted_photo_is_kept_the_same_way() {
    on_big_stack(|| {
        let (server, mut f, desc) = sealed(&photo(), "photo.jpg", "image/jpeg");
        (f.width, f.height) = (2560, 1920);
        let (url, id) = (server.url.clone(), f.id.clone());
        let (mut b, msg) = room_with(Vec::new());
        b.frame(|this| {
            let key = this.attachment_descriptor_key(false, &id);
            this.e2ee_attachments.insert(key, desc);
            this.messages.get_mut(ROOM).and_then(|m| m.last_mut()).expect("line").files = Some(vec![f]);
        });
        the_photo_is_whole_only_while_enlarged(&mut b, msg, server, &format!("e2ee:{url}"));
    });
}

#[test]
fn a_double_click_zooms_a_click_does_nothing_and_only_the_dark_closes() {
    on_big_stack(|| {
        let (mut b, msg) = room_with(vec![file_ref("a", "a.png", "image/png")]);
        open(&mut b, msg, "a");
        let (middle, dark) = (point(px(W / 2.), px(H / 2.)), point(px(40.), px(H / 2.)));
        b.window.simulate_click(middle, MouseButton::Left);
        b.window.draw();
        assert_eq!((on_screen(&mut b).is_some(), zoom(&mut b)), (true, 1.0));

        b.window.update(|this, _, cx| this.viewer_zoom_to(2.5, Some((W / 2., H / 2.)), cx));
        b.window.draw();
        // Dragged from the picture to the edge: it moves, and letting go there closes nothing.
        b.window.simulate_mouse_down(middle, MouseButton::Left);
        drag_to(&mut b, dark);
        b.window.simulate_mouse_up(dark, MouseButton::Left);
        b.window.draw();
        assert!(b.window.read(|this, _| this.viewer_pan_x) < -100.);
        assert!(on_screen(&mut b).is_some());

        key(&mut b, "0");
        // Pressed on the dark and dragged: not a click.
        b.window.simulate_mouse_down(dark, MouseButton::Left);
        drag_to(&mut b, point(px(40.), px(H / 2. + 60.)));
        b.window.simulate_mouse_up(point(px(40.), px(H / 2. + 60.)), MouseButton::Left);
        b.window.draw();
        assert!(on_screen(&mut b).is_some());
        b.window.simulate_click(dark, MouseButton::Left);
        b.window.draw();
        assert_eq!(on_screen(&mut b), None);
    });
}

#[test]
fn net_loopback_an_encrypted_text_is_read_and_copied_in_the_viewer_never_offered_to_a_browser() {
    on_big_stack(|| {
        let text = "# Soirée jeux\n\n- 21 h 00 : tout le monde arrive\n";
        let (_server, f, desc) = sealed(text.as_bytes(), "soiree.md", "text/markdown");
        let id = f.id.clone();
        let (mut b, msg) = room_with(vec![f]);
        b.frame(|this| this.record_attachment_descriptors(false, &[desc]));
        assert!(open(&mut b, msg, &id));
        wait_for(&mut b, |this| this.viewing.text.is_some());
        let seen = buttons(&mut b);
        assert!(seen.contains(&"Télécharger".to_string()) && !seen.contains(&"Ouvrir dans le navigateur".to_string()), "{seen:?}");
        click_button(&mut b, "Copier le texte");
        assert_eq!(b._app.read_from_clipboard().and_then(|c| c.text()).as_deref(), Some(text));
        // Markdown opens rendered. Select the original source before checking exact offsets.
        assert!(!b.window.read(|this, _| this.viewing.text.as_ref().unwrap().raw));
        click_button(&mut b, "Brut");
        assert!(b.window.read(|this, _| this.viewing.text.as_ref().unwrap().raw));
        // A few words, dragged over: Ctrl+C takes them alone.
        let top = b.window.read(|this, _| this.viewing.text.as_ref().unwrap().list.viewport_bounds().origin);
        let copied = drag_and_copy(&mut b, top + point(px(24.), px(8.)), top + point(px(80.), px(8.))).expect("words");
        assert!(copied.len() > 3 && text.starts_with(&copied), "{copied:?}");
        key(&mut b, "escape");
        assert!(b.window.read(|this, _| this.viewing.text.is_none()), "nothing of it stays");
    });
}

#[test]
fn net_loopback_an_encrypted_pdf_opens_in_the_viewer() {
    on_big_stack(|| {
        let (_server, f, desc) = sealed(&blank_pdf(3), "plan.pdf", "application/pdf");
        let id = f.id.clone();
        let (mut b, msg) = room_with(vec![f]);
        b.frame(|this| this.record_attachment_descriptors(false, &[desc]));
        open(&mut b, msg, &id);
        wait_for(&mut b, |this| this.pdf_viewer.page_count() == 3);
        key(&mut b, "end");
        assert_eq!(b.window.read(|this, _| this.pdf_viewer.page), 2);
    });
}

#[test]
fn net_loopback_an_encrypted_video_is_lent_to_the_player_and_taken_back_when_the_viewer_closes() {
    on_big_stack(|| {
        let (_server, f, desc) = sealed(b"not really a video", "clip.mp4", "video/mp4");
        let id = f.id.clone();
        let (mut b, msg) = room_with(vec![f]);
        b.frame(|this| this.record_attachment_descriptors(false, &[desc]));
        open(&mut b, msg, &id);
        wait_for(&mut b, |this| this.viewing.lent.is_some());
        let url = b.window.read(|this, _| this.viewing.playing_url.clone()).expect("an address");
        assert!(url.starts_with("http://127.0.0.1:") && url != id, "{url}");
        // Escape as the app binds it: the whole screen first, then the viewer.
        b._app.update(|cx| cx.bind_keys([gpui::KeyBinding::new("escape", crate::ui::ClosePop, None)]));
        let whole = |b: &mut Bench| b.window.update(|this, window, _| (this.viewer_open(), this.video_viewer_os_fullscreen, window.is_fullscreen()));
        b.window.update(|this, window, cx| this.toggle_video_viewer_os_fullscreen(window, cx));
        assert_eq!(whole(&mut b), (true, true, true));
        key(&mut b, "escape");
        assert_eq!(whole(&mut b), (true, false, false), "the viewer stays");
        key(&mut b, "escape");
        assert!(b.window.read(|this, _| this.viewing.lent.is_none() && this.inline_video.snapshot().active_url.is_none()));
        let gone = b._rt.block_on(crate::assets::fetch_remote_file_bytes(&url, 1024));
        assert!(gone.is_none(), "nobody answers any more");
    });
}

#[test]
fn a_file_that_cannot_be_read_says_so() {
    on_big_stack(|| {
        // Its key never came.
        let mut lost = file_ref("lost", "secret.txt", "text/plain");
        lost.encrypted = Some(true);
        let mut large = file_ref("large", "journal.log", "text/plain");
        large.size = Some(600 * 1024);
        let (mut b, msg) = room_with(vec![lost, large, file_ref("z", "a.zip", "application/zip")]);
        open(&mut b, msg, "lost");
        wait_for(&mut b, |this| this.viewing.fail == Some(ViewFail::Unseal));
        open(&mut b, msg, "large");
        wait_for(&mut b, |this| this.viewing.fail == Some(ViewFail::TooLarge));
        assert!(buttons(&mut b).contains(&"Télécharger".to_string()));
        assert!(!open(&mut b, msg, "z"), "an archive is not read here");
    });
}

#[test]
fn net_loopback_video_viewer_volume_slider_adjusts_and_unmutes_sound() {
    on_big_stack(|| {
        let (_server, f, desc) = sealed(b"not really a video", "clip.mp4", "video/mp4");
        let id = f.id.clone();
        let (mut b, msg) = room_with(vec![f]);
        b.frame(|this| this.record_attachment_descriptors(false, &[desc]));
        open(&mut b, msg, &id);
        wait_for(&mut b, |this| this.viewing.lent.is_some());
        // Stop background ffmpeg decode of the dummy bytes so the viewer stays in playback controls mode.
        b.window.update(|this, _, _| {
            this.inline_video.stop();
            this.viewing.fail = None;
        });
        b.window.draw();

        // Click the viewer's mute button (last match — the viewer sits above the room bar).
        let mute_bounds = labelled_bounds(&mut b, "Couper le son")
            .into_iter()
            .filter(|(l, _)| l == "Couper le son")
            .map(|(_, r)| r)
            .last()
            .expect("viewer mute button");
        b.window.simulate_click(mute_bounds.center(), MouseButton::Left);
        b.window.draw();
        assert!(b.window.read(|this, _| this.inline_video.snapshot().muted));

        // Click the real rendered volume slider at 40% of its width -> unmutes & persists to store.
        let slider_bounds = labelled_bounds(&mut b, "Volume")
            .into_iter()
            .find(|(l, _)| l == "Volume")
            .map(|(_, r)| r)
            .expect("viewer volume slider");
        let at_40 = point(slider_bounds.origin.x + slider_bounds.size.width * 0.4, slider_bounds.center().y);
        b.window.simulate_mouse_down(at_40, MouseButton::Left);
        b.window.simulate_mouse_up(at_40, MouseButton::Left);
        b.window.draw();
        let (muted, vol, saved) = b.window.read(|this, _| {
            let s = this.inline_video.snapshot();
            (s.muted, s.volume, this.store.sounds.video_volume)
        });
        assert!(!muted, "clicking volume slider > 0 unmutes the player");
        assert!((vol - 0.4).abs() < 0.08, "expected ~0.4 got {vol}");
        assert!((saved - vol).abs() < 0.02, "expected saved ~{vol} got {saved}");

        // Setting volume to 0 and clicking unmute restores audible 50%.
        b.window.update(|this, _, cx| this.viewer_set_volume(0.0, cx));
        b.window.draw();
        let unmute_bounds = labelled_bounds(&mut b, "Remettre le son")
            .into_iter()
            .filter(|(l, _)| l == "Remettre le son")
            .map(|(_, r)| r)
            .last()
            .expect("viewer unmute button");
        b.window.simulate_click(unmute_bounds.center(), MouseButton::Left);
        b.window.draw();
        let (muted2, vol2) = b.window.read(|this, _| {
            let s = this.inline_video.snapshot();
            (s.muted, s.volume)
        });
        assert!(!muted2);
        assert!((vol2 - 0.5).abs() < 0.02, "unmuting from 0% restores 50%, got {vol2}");
    });
}
