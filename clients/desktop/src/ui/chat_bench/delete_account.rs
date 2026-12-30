//! Deleting one's account from the settings, against a small account service of this test.
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::Mutex;

/// Says `goodbye` on `/account`, gives the answers of `deletions` one after the other, and keeps what each was sent.
fn service(goodbye: &'static str, deletions: Vec<(&'static str, &'static str)>) -> (String, Arc<Mutex<Vec<serde_json::Value>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let sent = Arc::new(Mutex::new(Vec::new()));
    let kept = sent.clone();
    std::thread::spawn(move || {
        let mut deletions = deletions.into_iter();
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
            let (status, answer) = if first.starts_with("POST /account/delete ") {
                kept.lock().unwrap().push(serde_json::from_slice(&body).unwrap());
                deletions.next().unwrap()
            } else if first.starts_with("GET /account ") {
                ("200 OK", goodbye)
            } else {
                ("200 OK", "{}")
            };
            let _ = write!(sock.get_mut(), "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
        }
    });
    (url, sent)
}

const ASKS: &str = r#"{"signedIn":true,"goodbye":{"mail":true}}"#;

/// The account's settings of someone signed in to `url`, the window open.
fn leaving(url: &str) -> Bench {
    let mut b = open_room_sized(1, 1200., 900.);
    b._app.update(|cx| cx.bind_keys([gpui::KeyBinding::new("escape", ClosePop, None)]));
    b.frame(|this| {
        this.http = RooftopHttp::new(url.into(), url.into(), url.into(), Some("rooftop.session_token=a".into()));
        this.store.saved_email = "nora@example.com".into();
        this.active_view = ActiveView::Settings;
    });
    open(&mut b);
    b
}

fn open(b: &mut Bench) {
    let _rt_guard = b._rt.enter();
    b.window.update(|this, _, cx| this.open_delete_account(cx));
}

fn until(b: &mut Bench, what: &str, done: impl Fn(&RooftopApp) -> bool) {
    for _ in 0..400 {
        let _rt_guard = b._rt.enter();
        let ok = b.window.update(|this, window, cx| {
            this.drain_async_results(window, cx);
            done(this)
        });
        if ok {
            drop(_rt_guard);
            b.frame(|_| {});
            return;
        }
        b._rt.block_on(tokio::time::sleep(Duration::from_millis(10)));
    }
    panic!("never came: {what}");
}

fn press(b: &mut Bench, name: &str) {
    // The window has finished coming in: it no longer moves.
    let at = labelled_bounds(b, name).pop().unwrap_or_else(|| panic!("no {name}")).1.center();
    let _rt_guard = b._rt.enter();
    b.window.simulate_click(at, MouseButton::Left);
    b.window.draw();
}

/// The node with this name: its role, whether it is pressed, whether it speaks up.
fn node(b: &mut Bench, name: &str) -> Option<(gpui::Role, Option<gpui::Toggled>, bool)> {
    b.window.update(|_, window, _| window.set_a11y_forced(true));
    b.window.draw();
    b.window.update(|_, window, _| {
        let tree = window.a11y_tree().expect("tree built while forced");
        tree.nodes.iter().find(|(_, n)| n.label() == Some(name)).map(|(_, n)| (n.role(), n.toggled(), n.live() == Some(gpui::accesskit::Live::Polite)))
    })
}

fn is_open(b: &Bench) -> bool {
    b.window.read(|this, _| this.active_modal == Some(ModalKind::DeleteAccount))
}

fn typed(b: &Bench) -> String {
    b.window.read(|this, cx| this.goodbye_input.read(cx).as_str().to_string())
}

fn write_why(b: &mut Bench, text: &str) {
    b.window.update(|this, _, cx| this.goodbye_input.update(cx, |s, cx| s.emplace(text, cx)));
    b.window.draw();
}

const NOTE_MAIL: &str = "Sans réponse, on t'enverra un seul email pour te demander pourquoi.";
const NOTE_NO_MAIL: &str = "Merci. On ne t'enverra pas d'email.";

#[test]
fn net_loopback_a_refusal_keeps_the_window_and_the_answer_then_the_account_goes() {
    on_big_stack(|| {
        let (url, sent) = service(ASKS, vec![("403 Forbidden", r#"{"error":"stale"}"#), ("200 OK", "{}")]);
        let mut b = leaving(&url);
        assert_eq!(node(&mut b, "Supprimer ton compte").map(|n| n.0), Some(gpui::Role::Dialog));
        until(&mut b, "the question", |this| this.goodbye.asked.is_some());
        assert_eq!(node(&mut b, NOTE_MAIL), Some((gpui::Role::Status, None, true)));
        assert_eq!(node(&mut b, "Des bugs"), Some((gpui::Role::Button, Some(gpui::Toggled::False), false)));
        press(&mut b, "Des bugs");
        assert_eq!(node(&mut b, "Des bugs").unwrap().1, Some(gpui::Toggled::True));
        assert!(node(&mut b, NOTE_NO_MAIL).is_some() && node(&mut b, NOTE_MAIL).is_none());
        write_why(&mut b, &format!(" {}", "é".repeat(600)));
        assert_eq!(typed(&b).chars().count(), 500);
        write_why(&mut b, " trop de bruit ");

        press(&mut b, "Confirmer la suppression");
        // While it runs, nothing closes the window nor asks twice.
        assert!(b.window.read(|this, _| this.goodbye.running));
        press(&mut b, "Confirmer la suppression");
        press(&mut b, "Annuler");
        b.window.simulate_keystroke("escape");
        assert!(is_open(&b));
        until(&mut b, "the refusal", |this| !this.goodbye.running);
        assert!(is_open(&b));
        assert_eq!(typed(&b), " trop de bruit ");
        assert_eq!(b.window.read(|this, _| this.toasts.last().unwrap().title.clone()), "Session expirée : reconnecte-toi.");

        // Signing in again goes through a closed window: the same person finds their answer, another does not.
        press(&mut b, "Annuler");
        assert!(!is_open(&b));
        open(&mut b);
        until(&mut b, "the question again", |this| this.goodbye.asked.is_some());
        assert_eq!(node(&mut b, "Des bugs").unwrap().1, Some(gpui::Toggled::True));
        press(&mut b, "Confirmer la suppression");
        until(&mut b, "the deletion", |this| !this.goodbye.running);
        assert!(!is_open(&b));
        let said = b.window.read(|this, _| this.toasts.last().map(|c| (c.title.clone(), c.subtitle.clone())).unwrap());
        assert_eq!(said, ("Ton compte est supprimé.".to_string(), Some("Merci pour ta réponse.".to_string())));
        assert_eq!(b.window.read(|this, _| (this.active_view.clone(), this.toasts.len())), (ActiveView::Door, 1));
        assert!(labelled_bounds(&mut b, "Fermer").iter().any(|(_, at)| f32::from(at.origin.x) > 900. && f32::from(at.origin.y) > 700.), "the door shows it");
        assert_eq!(typed(&b), "");
        let answer = serde_json::json!({ "reasons": ["bugs"], "why": "trop de bruit" });
        assert_eq!(*sent.lock().unwrap(), [answer.clone(), answer]);
    });
}

#[test]
fn net_loopback_a_server_that_does_not_ask_gets_the_deletion_alone() {
    on_big_stack(|| {
        let (url, sent) = service(r#"{"signedIn":true}"#, vec![("200 OK", "{}")]);
        let mut b = leaving(&url);
        for _ in 0..20 {
            until(&mut b, "a tick", |_| true);
            b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(10)).await });
        }
        assert!(node(&mut b, "Pourquoi tu pars ?").is_none() && node(&mut b, NOTE_MAIL).is_none() && node(&mut b, "Des bugs").is_none());
        press(&mut b, "Confirmer la suppression");
        until(&mut b, "the deletion", |this| !this.goodbye.running);
        assert_eq!(b.window.read(|this, _| this.toasts.last().unwrap().subtitle.clone()), None);
        assert_eq!(*sent.lock().unwrap(), [serde_json::json!({})]);
    });
}

#[test]
fn net_loopback_escape_or_a_click_beside_it_closes_the_window_and_the_next_account_reads_nothing_of_it() {
    on_big_stack(|| {
        let (url, sent) = service(ASKS, vec![]);
        let mut b = leaving(&url);
        write_why(&mut b, "à moi");
        b.window.simulate_keystroke("escape");
        assert!(!is_open(&b));
        open(&mut b);
        b.window.draw();
        assert_eq!(typed(&b), "à moi");
        b.window.simulate_click(point(px(30.), px(450.)), MouseButton::Left);
        assert!(!is_open(&b));
        b.window.update(|this, _, _| this.store.saved_email = "liam@example.com".into());
        open(&mut b);
        assert_eq!(typed(&b), "");
        assert!(sent.lock().unwrap().is_empty());
    });
}

#[test]
fn net_loopback_an_answer_given_before_signing_in_again_leaves_even_when_the_account_is_not_read_again() {
    on_big_stack(|| {
        let (url, _) = service(ASKS, vec![]);
        let mut b = leaving(&url);
        until(&mut b, "the question", |this| this.goodbye.asked.is_some());
        press(&mut b, "Des bugs");
        press(&mut b, "Annuler");
        // Back, and the account cannot be read this time.
        let (url, sent) = service("not an account", vec![("200 OK", "{}")]);
        b.window.update(|this, _, _| this.http = RooftopHttp::new(url.clone(), url.clone(), url, Some("rooftop.session_token=b".into())));
        open(&mut b);
        for _ in 0..20 {
            until(&mut b, "a tick", |_| true);
            b._rt.block_on(async { tokio::time::sleep(Duration::from_millis(10)).await });
        }
        assert_eq!(node(&mut b, "Des bugs").and_then(|n| n.1), Some(gpui::Toggled::True));
        press(&mut b, "Confirmer la suppression");
        until(&mut b, "the deletion", |this| !this.goodbye.running);
        assert_eq!(*sent.lock().unwrap(), [serde_json::json!({ "reasons": ["bugs"] })]);
    });
}
