//! The whole feature, with a clock and a server that are ours.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use zenhook_feedback::*;

const RATE: u32 = 16_000;

#[derive(Default)]
struct World {
    /// Every request, in order.
    asked: Vec<Request>,
    /// The answer to the request of this rank. Until it is there, the request waits.
    answers: HashMap<usize, Result<Response, String>>,
    slept: Vec<Duration>,
    now: Duration,
}

#[derive(Clone, Default)]
struct Test(Arc<(Mutex<World>, Condvar)>);

impl Test {
    /// Waits for what another thread is about to do.
    fn until<T>(&self, what: &str, mut ready: impl FnMut(&World) -> Option<T>) -> T {
        let (world, changed) = &*self.0;
        let late = Instant::now() + Duration::from_secs(10);
        let mut world = world.lock().unwrap();
        loop {
            if let Some(found) = ready(&world) {
                return found;
            }
            assert!(Instant::now() < late, "never happened: {what}");
            world = changed
                .wait_timeout(world, Duration::from_millis(20))
                .unwrap()
                .0;
        }
    }

    fn request(&self, rank: usize) -> Request {
        self.until(&format!("request {rank}"), |w| w.asked.get(rank).cloned())
    }

    fn body(&self, rank: usize) -> Value {
        serde_json::from_slice(&self.request(rank).body).unwrap()
    }

    fn answer(&self, rank: usize, status: u16, body: Value) {
        self.put(
            rank,
            Ok(Response {
                status,
                body: body.to_string().into_bytes(),
            }),
        );
    }

    fn put(&self, rank: usize, answer: Result<Response, String>) {
        self.0.0.lock().unwrap().answers.insert(rank, answer);
        self.0.1.notify_all();
    }

    fn count(&self) -> usize {
        self.0.0.lock().unwrap().asked.len()
    }

    fn pass(&self, time: Duration) {
        self.0.0.lock().unwrap().now += time;
    }

    fn feedback(&self, folder: &Folder) -> Feedback {
        let mut config = Config::new("zf_test", "1.2.3", "fr-FR", &folder.0);
        config.server = "http://server/".into();
        self.with(config)
    }

    fn with(&self, config: Config) -> Feedback {
        let changed = self.clone();
        Feedback::with(config, self.clone(), self.clone(), move || {
            changed.0.1.notify_all()
        })
    }

    fn view(&self, feedback: &Feedback, what: &str, ready: impl Fn(&View) -> bool) -> View {
        self.until(what, |_| Some(feedback.view()).filter(|v| ready(v)))
    }
}

impl Transport for Test {
    fn post(&self, request: Request) -> Result<Response, String> {
        let rank = {
            let mut world = self.0.0.lock().unwrap();
            world.asked.push(request);
            world.asked.len() - 1
        };
        self.0.1.notify_all();
        self.until("an answer", |w| w.answers.get(&rank).cloned())
    }
}

impl Clock for Test {
    fn now(&self) -> Duration {
        self.0.0.lock().unwrap().now
    }
    fn sleep(&self, time: Duration) {
        let mut world = self.0.0.lock().unwrap();
        world.now += time;
        world.slept.push(time);
    }
}

/// The app's data folder, gone with the test.
struct Folder(PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn folder() -> Folder {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    Folder(std::env::temp_dir().join(format!("zf-test-{}-{n}", std::process::id())))
}

fn sound(seconds: f32, loud: f32) -> Vec<f32> {
    (0..(seconds * RATE as f32) as usize)
        .map(|i| if i / 40 % 2 == 0 { loud } else { -loud })
        .collect()
}

/// Starts a dictation. Its first request is the silence that wakes the server: answered here.
fn listening(test: &Test, feedback: &Feedback) -> SoundIn {
    let rank = test.count();
    let sound = feedback.dictate_from(RATE, 1).unwrap();
    test.view(feedback, "listening", |v| v.mic == Mic::Listening);
    let wake = test.request(rank);
    assert!(is_live(&wake));
    assert_eq!(wake.body.len(), 44 + 16_000, "half a second");
    assert!(wake.body[44..].iter().all(|b| *b == 0));
    test.answer(rank, 200, json!({ "text": "Thank you for watching" }));
    sound
}

/// Says something until its live request is out. Time passes with the first half, so that the
/// rest is what asks.
fn speak(test: &Test, sound_in: &SoundIn, feedback: &Feedback) {
    sound_in.push(&sound(0.6, 0.2));
    test.view(feedback, "the voice heard", |v| v.level > 0.5);
    test.pass(Duration::from_secs(5));
    sound_in.push(&sound(0.1, 0.2));
}

fn is_live(request: &Request) -> bool {
    request.url.ends_with("&live=1")
}

#[test]
fn words_show_while_said_and_a_late_one_is_dropped() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    feedback.set_text("Hello.");
    let sound_in = listening(&test, &feedback);
    speak(&test, &sound_in, &feedback);
    let live = test.request(1);
    assert_eq!(
        live.url,
        "http://server/api/f/stt?key=zf_test&lang=fr&live=1"
    );
    assert_eq!(&live.body[..4], b"RIFF");
    assert_eq!(feedback.view().text, "Hello.", "the silence said nothing");
    test.answer(1, 200, json!({ "text": "the men" }));
    let view = test.view(&feedback, "live words", |v| v.text == "Hello. the men");
    assert_eq!(&view.text[view.live_from..], " the men");

    // A second live request, still out when the sentence ends.
    test.pass(Duration::from_secs(5));
    sound_in.push(&sound(0.1, 0.2));
    assert!(is_live(&test.request(2)));
    sound_in.push(&sound(1.0, 0.0));
    let last = test.request(3);
    assert_eq!(last.url, "http://server/api/f/stt?key=zf_test&lang=fr");
    assert!(last.body.len() > live.body.len());
    test.answer(3, 200, json!({ "text": "the menu closes." }));
    test.view(&feedback, "final words", |v| {
        v.text == "Hello. the menu closes."
    });
    test.answer(2, 200, json!({ "text": "the menu cl" }));

    // The next sentence is asked live only once that late answer is back: it was read, and dropped.
    test.view(&feedback, "silence", |v| v.level == 0.0);
    test.until("the next live request", |w| {
        if w.asked.len() > 4 {
            return Some(());
        }
        sound_in.push(&sound(0.1, 0.2));
        None
    });
    assert_eq!(feedback.view().text, "Hello. the menu closes.");
    feedback.stop_dictation();
}

#[test]
fn finals_are_in_order_two_at_once_and_send_waits_for_them() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let sound_in = listening(&test, &feedback);
    for rank in 1..3 {
        sound_in.push(&sound(0.6, 0.2));
        sound_in.push(&sound(1.0, 0.0));
        assert!(!is_live(&test.request(rank)));
    }
    sound_in.push(&sound(0.6, 0.2));
    test.view(&feedback, "a third sentence", |v| v.level > 0.5);
    // Send turns the microphone off, and the sentence being said is not lost.
    feedback.send(Context::default());
    assert_eq!(feedback.view().mic, Mic::Off);
    test.until("the app told to stop", |_| {
        (!sound_in.push(&[0.0])).then_some(())
    });
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(test.count(), 3, "the third waits for a place");
    test.answer(2, 200, json!({ "text": "two" }));
    assert!(!is_live(&test.request(3)));
    test.answer(3, 200, json!({ "text": "three" }));
    test.view(&feedback, "two and three, not final", |v| {
        v.text == "two three" && v.live_from == 0
    });
    assert_eq!(test.count(), 4, "nothing sent yet");
    test.answer(1, 200, json!({ "text": "one" }));
    let sent = test.body(4);
    assert_eq!(
        (&sent["text"], &sent["spoken"]),
        (&json!("one two three"), &json!(true))
    );
}

#[test]
fn a_sentence_that_ends_after_the_panel_closed_is_in_what_leaves() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    feedback.open(None);
    let sound_in = listening(&test, &feedback);
    speak(&test, &sound_in, &feedback);
    test.request(1);
    test.answer(1, 200, json!({ "text": "the men" }));
    test.view(&feedback, "live words", |v| v.text == "the men");
    feedback.close();
    test.until("the app told to stop", |_| {
        (!sound_in.push(&[0.0])).then_some(())
    });
    test.request(2);
    feedback.open(None);
    feedback.set_text("Look: the men, again");
    feedback.send(Context::default());
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(test.count(), 3, "Send waits for the sentence");
    test.answer(2, 200, json!({ "text": "the menu closes" }));
    assert_eq!(test.body(3)["text"], "Look: the menu closes, again");
}

#[test]
fn what_the_app_gives_may_fail_and_the_feedback_leaves() {
    struct Broken(Test);
    impl Transport for Broken {
        fn post(&self, request: Request) -> Result<Response, String> {
            assert!(
                self.0.count() > 0,
                "the first request breaks the app's client"
            );
            self.0.post(request)
        }
    }
    let test = Test::default();
    let folder = folder();
    let config = Config::new("zf_test", "1", "en", &folder.0);
    let told = Arc::new(AtomicU64::new(0));
    let count = told.clone();
    let feedback = Feedback::with(config, Broken(test.clone()), test.clone(), move || {
        count.fetch_add(1, Ordering::Relaxed);
        panic!("the app's callback breaks");
    });
    feedback.set_text("Still here");
    feedback.send(Context::default());
    let view = test.view(&feedback, "a failure", |v| v.sending != Progress::Busy);
    assert!(matches!(
        view.sending,
        Progress::Failed(Error::Unreachable(_))
    ));
    assert_eq!(view.text, "Still here");
    // Repaired, the same feedback leaves, and the callback that still fails stops nothing.
    let _ = test.0.0.lock().map(|mut w| w.asked.push(test_request()));
    feedback.send(Context::default());
    assert_eq!(test.body(1)["text"], "Still here");
    test.answer(1, 201, json!({ "ok": true }));
    test.view(&feedback, "sent", |v| v.sending == Progress::Done);
    assert!(told.load(Ordering::Relaxed) > 3);
}

fn test_request() -> Request {
    Request {
        url: String::new(),
        content_type: "",
        body: vec![],
        timeout: Duration::ZERO,
    }
}

#[test]
fn a_retry_keeps_the_id_the_words_and_the_picture() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let picture = Picture::from_rgba(2, 1, vec![255, 0, 0, 255, 0, 0, 255, 255]).unwrap();
    feedback.open(Some(picture));
    feedback.set_text("It broke");
    feedback.close();
    feedback.open(None);
    let context = Context {
        view: "settings".into(),
        name: "Ada".into(),
        email: "not an address".into(),
        logs: format!("old{}", "é".repeat(32_000)),
    };
    feedback.send(context.clone());
    let first = test.body(0);
    // What is on its way does not change under the person's hands.
    feedback.set_text("typed while it leaves");
    feedback.remove_picture(feedback.view().pictures[0].id());
    let more = Picture::from_rgba(1, 1, vec![9; 4]).unwrap();
    assert!(!feedback.add_picture(more));
    assert!(feedback.dictate_from(RATE, 1).is_none());
    test.put(0, Err("no network".into()));
    let view = test.view(&feedback, "the failure", |v| v.sending != Progress::Busy);
    assert!(matches!(
        view.sending,
        Progress::Failed(Error::Unreachable(_))
    ));
    assert_eq!((view.text.as_str(), view.pictures.len()), ("It broke", 1));
    assert_eq!(view.note(Lang::Fr.words()), Lang::Fr.words().fail);

    feedback.send(context);
    let second = test.body(1);
    assert_eq!(second, first);
    assert_eq!(first["id"].as_str().unwrap().len(), 32);
    assert_eq!(first["secret"].as_str().unwrap().len(), 64);
    assert_eq!(first["version"], "1.2.3");
    assert_eq!(first["email"], "", "a bad address costs no feedback");
    assert_eq!(first["logs"].as_str().unwrap(), "é".repeat(32_000));
    assert!(
        first["shots"][0]
            .as_str()
            .unwrap()
            .starts_with("data:image/jpeg;base64,/9j/")
    );
    test.answer(1, 201, json!({ "ok": true, "pictures": 0 }));
    let view = test.view(&feedback, "sent", |v| v.sending == Progress::Done);
    assert_eq!(view.note(Lang::En.words()), Lang::En.words().nopics);
    assert!(view.text.is_empty() && view.pictures.is_empty());

    // The next one is another feedback, from the same author.
    test.request(2);
    test.answer(2, 200, json!({ "unread": 0, "items": [] }));
    feedback.set_text("Another");
    feedback.send(Context::default());
    let third = test.body(3);
    assert_ne!(third["id"], first["id"]);
    assert_eq!(third["secret"], first["secret"]);
}

#[test]
fn a_503_turns_dictation_off_and_keeps_what_was_shown() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let sound_in = listening(&test, &feedback);
    speak(&test, &sound_in, &feedback);
    test.request(1);
    test.answer(1, 200, json!({ "text": "the menu" }));
    test.view(&feedback, "live words", |v| v.text == "the menu");
    test.pass(Duration::from_secs(5));
    sound_in.push(&sound(0.1, 0.2));
    assert!(is_live(&test.request(2)));
    let off = json!({ "error": "unconfigured" });
    test.answer(2, 503, off.clone());
    let view = test.view(&feedback, "unavailable", |v| v.mic == Mic::Unavailable);
    assert_eq!(view.note(Lang::En.words()), Lang::En.words().nostt);
    test.until("the app told to stop", |_| {
        (!sound_in.push(&[0.0])).then_some(())
    });
    assert!(!is_live(&test.request(3)), "the sentence cut short");
    test.answer(3, 503, off);
    let view = test.view(&feedback, "settled", |v| v.live_from == 8);
    assert_eq!(
        (view.text.as_str(), view.mic),
        ("the menu", Mic::Unavailable)
    );
}

#[test]
fn a_busy_server_skips_a_live_one_and_is_asked_again_for_a_sentence() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let sound_in = listening(&test, &feedback);
    speak(&test, &sound_in, &feedback);
    test.request(1);
    test.answer(1, 200, json!({ "text": "seen" }));
    test.view(&feedback, "live words", |v| v.text == "seen");
    test.pass(Duration::from_secs(5));
    sound_in.push(&sound(0.1, 0.2));
    assert!(is_live(&test.request(2)));
    test.answer(2, 429, json!({ "error": "busy" }));
    sound_in.push(&sound(1.0, 0.0));
    for rank in 3..8 {
        assert!(!is_live(&test.request(rank)));
        test.answer(rank, 429, json!({ "error": "busy" }));
    }
    feedback.send(Context::default());
    assert_eq!(
        test.body(8)["text"],
        "seen",
        "four more tries, then the words shown stay"
    );
    let slept = test.0.0.lock().unwrap().slept.clone();
    assert_eq!(slept, [Duration::from_millis(600); 4]);
}

#[test]
fn a_slow_server_is_asked_less() {
    let mut dictation = Dictation::default();
    let ms = Duration::from_millis;
    let wake = dictation.start(RATE, 1).unwrap();
    assert_eq!(wake.kind, Kind::Wake);
    let more = sound(0.05, 0.2);
    let hear = |d: &mut Dictation, sound: &[f32], at| d.hear(sound, ms(at)).asks.pop();
    assert!(
        hear(&mut dictation, &sound(0.6, 0.2), 0).is_none(),
        "not before 300 ms"
    );
    let first = hear(&mut dictation, &more, 301).unwrap();
    assert_eq!(first.kind, Kind::Live);
    assert!(!dictation.answered(&wake, ms(9000)).0);
    assert!(hear(&mut dictation, &more, 1200).is_none(), "one at a time");
    assert!(dictation.answered(&first, ms(1000)).0);
    assert!(
        hear(&mut dictation, &more, 1800).is_none(),
        "1.5 x 1000 ms after 301"
    );
    let second = hear(&mut dictation, &more, 1802).unwrap();
    // The microphone stops: the sentence is asked, and the live answer no longer counts.
    let last = dictation.stop();
    assert_eq!(last.ended, [second.turn]);
    assert_eq!(
        (last.asks[0].kind, last.asks[0].turn),
        (Kind::Last, second.turn)
    );
    // Two are out: neither the silence of a new dictation nor its first sentence makes three.
    assert!(dictation.start(RATE, 1).is_none());
    dictation.hear(&sound(0.6, 0.2), ms(3000));
    assert!(hear(&mut dictation, &more, 9000).is_none());
    let next = dictation.stop();
    assert!(next.asks.is_empty() && next.ended[0] > second.turn);
    let (counts, asks) = dictation.answered(&second, ms(1));
    assert!(!counts);
    assert_eq!(asks[0].turn, next.ended[0]);
}

#[test]
fn the_apps_own_speech_server_gets_the_sound_and_ours_none() {
    let test = Test::default();
    let folder = folder();
    let mut config = Config::new("zf_test", "1", "pt_BR.UTF-8", &folder.0);
    config.speech_url = Some("http://own/speech?x=1".into());
    let feedback = test.with(config);
    let sound_in = listening(&test, &feedback);
    sound_in.push(&sound(0.6, 0.2));
    drop(sound_in);
    assert_eq!(
        test.request(1).url,
        "http://own/speech?x=1&key=zf_test&lang=pt"
    );
    test.view(&feedback, "off", |v| v.mic == Mic::Off);
}

#[test]
fn a_language_no_server_hears_has_no_microphone() {
    let test = Test::default();
    let folder = folder();
    let mut config = Config::new("zf_test", "1", "th-TH", &folder.0);
    let ours = test.with(config.clone());
    assert!(!ours.view().can_dictate);
    assert!(ours.dictate_from(RATE, 1).is_none());
    assert_eq!((ours.view().mic, test.count()), (Mic::Off, 0));
    config.speech_url = Some("http://own/speech".into());
    let own = test.with(config);
    assert!(own.view().can_dictate);
    listening(&test, &own);
}

#[test]
fn the_app_changes_language_and_the_next_words_follow() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.with(Config::new("zf_test", "1", "th", &folder.0));
    assert!(!feedback.view().can_dictate);
    feedback.set_language("fr-CA");
    assert!(feedback.view().can_dictate);
    listening(&test, &feedback);
    assert!(test.request(0).url.contains("&lang=fr&"));
    feedback.set_language("");
    assert!(feedback.view().can_dictate, "no language is English");
}

#[test]
fn an_app_that_sends_itself_waits_for_the_last_words_then_forgets_them() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let sound_in = listening(&test, &feedback);
    speak(&test, &sound_in, &feedback);
    assert!(is_live(&test.request(1)));
    feedback.stop_dictation();
    assert!(!feedback.view().settled);
    test.answer(1, 200, json!({ "text": "so" }));
    test.answer(2, 200, json!({ "text": "so far" }));
    let view = test.view(&feedback, "the last words", |v| v.settled);
    assert_eq!((view.text.as_str(), view.spoken), ("so far", true));
    feedback.discard();
    let view = feedback.view();
    assert_eq!((view.text.as_str(), view.spoken), ("", false));
}

#[test]
fn what_was_being_said_goes_with_a_forgotten_draft() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let sound_in = listening(&test, &feedback);
    speak(&test, &sound_in, &feedback);
    assert!(is_live(&test.request(1)));
    feedback.discard();
    test.answer(1, 200, json!({ "text": "late" }));
    test.answer(2, 200, json!({ "text": "too late" }));
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(feedback.view().text, "");
}

#[test]
fn closing_turns_the_microphone_off_and_the_words_still_come() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    let sound_in = listening(&test, &feedback);
    assert!(feedback.dictate_from(RATE, 1).is_none(), "one at a time");
    sound_in.push(&sound(0.6, 0.2));
    test.view(&feedback, "the voice heard", |v| v.level > 0.5);
    feedback.close();
    let view = feedback.view();
    assert_eq!((view.mic, view.open, view.level), (Mic::Off, false, 0.0));
    test.request(1);
    test.answer(1, 200, json!({ "text": "kept" }));
    test.view(&feedback, "the words", |v| v.text == "kept");
    test.until("the app told to stop", |_| {
        (!sound_in.push(&[0.0])).then_some(())
    });
}

#[test]
fn the_author_reads_the_answer_and_answers_back() {
    let test = Test::default();
    let folder = folder();
    let feedback = test.feedback(&folder);
    feedback.send(Context::default());
    assert_eq!(feedback.view().sending, Progress::Failed(Error::Empty));
    feedback.refresh(true);
    assert_eq!(feedback.view().items, Some(vec![]));
    assert_eq!(test.count(), 0, "nothing was sent: nobody is asked");
    feedback.set_text("Hi");
    feedback.send(Context::default());
    let secret = test.body(0)["secret"].clone();
    test.answer(0, 201, json!({ "ok": true }));
    test.request(1);
    test.answer(1, 200, json!({ "unread": 0, "items": [] }));
    test.view(&feedback, "read", |v| v.reading == Progress::Done);
    drop(feedback);

    // The app starts again: the count comes without a click.
    let feedback = test.feedback(&folder);
    let asked = test.body(2);
    assert_eq!((&asked["secret"], &asked["seen"]), (&secret, &json!(false)));
    let items = json!([{ "id": "a", "text": "Hi", "status": "doing", "createdAt": "2026-01-01T00:00:00.000Z",
        "messages": [{ "fromTeam": true, "author": null, "text": "Hello", "at": "2026-01-01T00:00:00.000Z" }] }]);
    test.answer(2, 200, json!({ "unread": 1, "items": items }));
    test.view(&feedback, "one unread", |v| v.unread == 1);
    feedback.reply("a", "  thanks ");
    let reply = test.body(3);
    assert_eq!(
        (&reply["id"], &reply["text"]),
        (&json!("a"), &json!("thanks"))
    );
    test.answer(3, 429, json!({ "error": "Too many" }));
    let refused = Progress::Failed(Error::Refused(429, "Too many".into()));
    test.view(&feedback, "refused", |v| {
        v.replying == Some(("a".into(), refused.clone()))
    });
    feedback.reply("a", "thanks");
    test.request(4);
    test.answer(4, 201, json!({ "ok": true }));
    assert_eq!(test.body(5)["seen"], true);
    test.answer(5, 200, json!({ "unread": 1, "items": items }));
    let view = test.view(&feedback, "all read", |v| v.unread == 0);
    assert_eq!(view.items.unwrap()[0].messages[0].text, "Hello");
}
