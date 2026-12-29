//! The feedback window from the first word said to the server, against a small server of this test.
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::Mutex;

/// Hears « ça coupe » while a sentence is said and « ça coupe en vocal » at its end. Refuses the first feedback.
struct Desk {
    url: String,
    received: Arc<Mutex<Vec<serde_json::Value>>>,
}

fn desk() -> Desk {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let received = Arc::new(Mutex::new(Vec::new()));
    let kept = received.clone();
    std::thread::spawn(move || {
        for sock in listener.incoming().flatten() {
            let kept = kept.clone();
            std::thread::spawn(move || {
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
                let (status, answer) = if first.contains("/api/feedback/stt") {
                    let words = if first.contains("live=1") { "ça coupe" } else { "ça coupe en vocal" };
                    ("200 OK", serde_json::json!({ "text": words }))
                } else {
                    let mut kept = kept.lock().unwrap();
                    kept.push(serde_json::from_slice(&body).unwrap());
                    if kept.len() == 1 { ("413 Too Large", serde_json::json!({})) } else { ("200 OK", serde_json::json!({ "ok": true })) }
                };
                let answer = answer.to_string();
                let _ = write!(sock.get_mut(), "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
            });
        }
    });
    Desk { url, received }
}

/// The window's own tick for this dialog, until `done`.
fn until(b: &mut Bench, what: &str, done: impl Fn(&RooftopApp) -> bool) {
    for _ in 0..400 {
        let _rt_guard = b._rt.enter();
        let ok = b.window.update(|this, window, cx| {
            this.drain_async_results(window, cx);
            this.follow_feedback_words(cx);
            done(this)
        });
        if ok {
            return;
        }
        b._rt.block_on(tokio::time::sleep(Duration::from_millis(10)));
    }
    panic!("never came: {what}");
}

fn field(b: &mut Bench) -> String {
    b.window.update(|this, _, cx| this.feedback_input.read(cx).as_str().to_string())
}

fn say(b: &mut Bench, seconds: f32) {
    b.window.update(|this, _, _| {
        let sound = (0..(seconds * 48_000.) as usize).map(|i| if i / 100 % 2 == 0 { 0.2 } else { -0.2 }).collect();
        this.audio_shared.feedback_mic_tx.lock().as_ref().expect("the microphone is lent").send(sound).unwrap();
    });
}

/// As a voice, little by little: the words are asked again as time passes.
fn speak(b: &mut Bench) {
    for _ in 0..8 {
        say(b, 0.2);
        b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(100)).await });
    }
}

fn open_and_dictate(b: &mut Bench, desk: &Desk) {
    b.window.update(|this, _, cx| {
        this.active_server_url = desk.url.clone();
        *this.feedback_server.lock() = desk.url.clone();
        this.finish_open_feedback_modal(Err("no screen here".into()), cx);
        this.feedback_voice = crate::feedback_voice::start_feedback_from_shared(this.audio_shared.clone(), &this.feedback_words);
        assert!(this.feedback_voice.is_some());
    });
}

fn picture(b: &mut Bench) {
    b.window.update(|this, _, _| {
        let (url, thumb) = os_shell::encode_feedback_image(image::DynamicImage::new_rgba8(4, 4)).unwrap();
        this.push_feedback_shot(url, thumb, false);
    });
}

#[test]
fn net_loopback_feedback_shows_the_words_as_they_are_said_and_sends_the_last_ones() {
    on_big_stack(|| {
        let desk = desk();
        let mut b = open_room(3);
        open_and_dictate(&mut b, &desk);
        picture(&mut b);
        speak(&mut b);
        until(&mut b, "the words, while still speaking", |this| this.feedback_words.view().text == "ça coupe");
        assert_eq!(field(&mut b), "ça coupe");
        b.frame(|_| {});

        // Send in the middle of a sentence: the window closes, the end of the sentence is waited for.
        b.window.update(|this, _, cx| this.submit_feedback(cx));
        b.window.update(|this, _, _| assert!(this.active_modal.is_none()));
        until(&mut b, "refused, and given back", |this| this.feedback_leaving.is_none() && this.feedback_shots.len() == 1);
        assert_eq!(field(&mut b), "ça coupe en vocal");

        // Opened again, nothing is lost, and the same feedback leaves under the same number.
        b.window.update(|this, _, cx| {
            this.finish_open_feedback_modal(Err("no screen here".into()), cx);
            assert_eq!(this.feedback_shots.len(), 1, "its picture is still there");
            this.submit_feedback(cx);
        });
        let received = desk.received.clone();
        until(&mut b, "received", |_| received.lock().unwrap().len() == 2);
        let got = desk.received.lock().unwrap();
        assert_eq!(got[0]["text"], "ça coupe en vocal");
        assert_eq!(got[0]["spoken"], true);
        assert_eq!(got[1]["text"], got[0]["text"]);
        assert_eq!(got[1]["id"], got[0]["id"]);
        assert_eq!(got[1]["shots"].as_array().unwrap().len(), 1);
        drop(got);
        assert_eq!(field(&mut b), "", "and the field is free for the next one");
    });
}

#[test]
fn net_loopback_what_is_typed_while_dictating_is_never_written_over() {
    on_big_stack(|| {
        let desk = desk();
        let mut b = open_room(3);
        open_and_dictate(&mut b, &desk);
        speak(&mut b);
        until(&mut b, "the words", |this| this.feedback_words.view().text == "ça coupe");
        b.window.update(|this, _, cx| this.feedback_input.update(cx, |s, cx| s.emplace("le son coupe", cx)));
        b.window.update(|this, _, _| this.stop_feedback_voice());
        until(&mut b, "the last words", |this| this.feedback_words.view().settled);
        assert_eq!(field(&mut b), "le son coupe");
    });
}

#[test]
fn sign_out_empties_the_feedback_begun() {
    on_big_stack(|| {
        let mut b = open_room(3);
        b.window.update(|this, _, cx| {
            this.finish_open_feedback_modal(Err("no screen here".into()), cx);
            this.feedback_input.update(cx, |s, cx| s.emplace("mon avis", cx));
        });
        picture(&mut b);
        b.window.update(|this, _, cx| this.forget_feedback(cx));
        assert_eq!(field(&mut b), "");
        b.window.update(|this, _, _| {
            assert!(this.active_modal.is_none() && this.feedback_shots.is_empty());
            assert_eq!(this.feedback_words.view().text, "");
        });
    });
}

/// Hidden, a part of the screen is nowhere in what leaves, nor in what comes back when the server refuses it.
#[test]
fn net_loopback_what_is_hidden_on_a_capture_is_gone_from_what_is_sent_and_given_back() {
    on_big_stack(|| {
        let desk = desk();
        let mut b = open_room(3);
        let white = image::RgbaImage::from_pixel(400, 200, image::Rgba([255, 255, 255, 255]));
        let (original, thumb) = os_shell::encode_feedback_image(image::DynamicImage::ImageRgba8(white)).unwrap();
        b.window.update(|this, _, cx| {
            this.active_server_url = desk.url.clone();
            *this.feedback_server.lock() = desk.url.clone();
            this.finish_open_feedback_modal(Err("no screen here".into()), cx);
            this.feedback_input.update(cx, |s, cx| s.emplace("regarde", cx));
            this.push_feedback_shot(original.clone(), thumb, true);
            this.feedback_tool = shot_marks::MarkTool::Hide;
            this.begin_feedback_mark((0.5, 0.0), cx);
            this.extend_feedback_mark((1.0, 1.0), cx);
            this.end_feedback_mark(cx);
            this.submit_feedback(cx);
        });
        until(&mut b, "refused, and given back", |this| this.feedback_leaving.is_none() && this.feedback_shots.len() == 1);
        let sent = desk.received.lock().unwrap()[0]["shots"][0].to_string();
        assert!(!sent.contains(&original), "the picture without its box never leaves");
        let back = b.window.read(|this, _| (this.feedback_shots[0].data_url.clone(), this.feedback_shots[0].marks.len()));
        assert_eq!(back.1, 0, "the box is in the pixels, no longer a mark to undo");
        assert_ne!(back.0, original);
        let picture = os_shell::decode_feedback_image(&back.0).unwrap();
        let at = |x: f32| picture.get_pixel((picture.width() as f32 * x) as u32, picture.height() / 2).0;
        assert!(at(0.25)[..3].iter().all(|c| *c > 240) && at(0.75)[..3].iter().all(|c| *c < 15), "{:?} {:?}", at(0.25), at(0.75));
    });
}
