//! The whole feature behind one handle: what the panel shows, and one method per button.

use crate::api::{Api, Context, Error, Item, Speech};
use crate::http::{Clock, Transport};
use crate::{Ask, Dictation, Draft, Kind, Picture, Step, Words, secret};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock, mpsc};
use std::thread;
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct Config {
    /// The app's public key, `zf_` and 24 characters.
    pub key: String,
    /// The app's version, sent with each feedback.
    pub version: String,
    /// The language spoken and shown, as systems give it: `fr`, `pt-BR`.
    pub language: String,
    /// The app's own data folder for this user. The secret that opens the answers is kept there.
    pub data_dir: PathBuf,
    pub server: String,
    /// The app's own speech server, same request and answer as ours. No sound then goes to ours.
    pub speech_url: Option<String>,
}

impl Config {
    pub fn new(key: &str, version: &str, language: &str, data_dir: impl Into<PathBuf>) -> Self {
        Self {
            key: key.into(),
            version: version.into(),
            language: language.into(),
            data_dir: data_dir.into(),
            server: "https://zenhook.dev".into(),
            speech_url: None,
        }
    }
}

/// The microphone, always shown.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mic {
    #[default]
    Off,
    /// Opening, or the system is asking the person.
    Asking,
    Listening,
    /// The system or the person said no.
    Denied,
    /// No microphone, or no dictation on the server.
    Unavailable,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Progress {
    #[default]
    Idle,
    Busy,
    Done,
    Failed(Error),
}

/// What the panel draws. A copy: hold it as long as you like.
#[derive(Clone, Debug, Default)]
pub struct View {
    pub open: bool,
    /// The person's language can be dictated. If not, show no microphone: it would not open.
    pub can_dictate: bool,
    /// The text, live words included. Locked while `sending` is `Busy`.
    pub text: String,
    /// Where the live words start in `text`, in bytes.
    pub live_from: usize,
    pub pictures: Vec<Picture>,
    /// Some of the text was dictated.
    pub spoken: bool,
    /// Every sentence said has its last words. An app that sends the text itself waits for that.
    pub settled: bool,
    pub mic: Mic,
    /// How loud the voice is, 0 to 1.
    pub level: f32,
    pub sending: Progress,
    /// The last one sent arrived without its pictures: the app received too many today.
    pub without_pictures: bool,
    /// Answers nobody read yet.
    pub unread: usize,
    /// What was sent from this device, latest first. `None` until read once.
    pub items: Option<Vec<Item>>,
    pub reading: Progress,
    /// The feedback last answered, and how that goes. Empty the box on `Done`, not before.
    pub replying: Option<(String, Progress)>,
}

impl View {
    /// The line under the text, empty when there is nothing to say.
    pub fn note(&self, words: &'static Words) -> &'static str {
        match (&self.sending, self.mic) {
            (Progress::Busy, _) => words.sending,
            (Progress::Failed(Error::Empty), _) => words.empty,
            (Progress::Failed(_), _) => words.fail,
            (Progress::Done, _) if self.without_pictures => words.nopics,
            (Progress::Done, _) => words.sent,
            (_, Mic::Listening) => words.listening,
            (_, Mic::Denied) => words.denied,
            (_, Mic::Unavailable) => words.nostt,
            _ => "",
        }
    }
}

/// What reaches the listening thread.
pub(crate) enum Feed {
    Samples(Vec<f32>),
    Broken(Mic),
    HangUp,
}

#[derive(Default)]
struct State {
    view: View,
    draft: Draft,
    dictation: Dictation,
    /// Counts the dictations, so that a thread of an old one changes nothing.
    session: u64,
    line: Option<mpsc::Sender<Feed>>,
    /// Send was pressed: it leaves once the last words are there.
    waiting: Option<Context>,
    /// Made at the first send, or read from the disk.
    secret: Option<String>,
}

type OnChange = Box<dyn Fn() + Send + Sync>;

struct Inner {
    api: Api,
    data_dir: PathBuf,
    state: Mutex<State>,
    on_change: OnChange,
}

/// One per app. Cloning it gives the same one. Dropping the last one turns the microphone off.
#[derive(Clone)]
pub struct Feedback(Arc<Handle>);

struct Handle(Arc<Inner>);

impl Drop for Handle {
    fn drop(&mut self) {
        self.0.stop();
    }
}

impl Feedback {
    /// `on_change` is called from any thread, whenever [`view`](Self::view) has something new.
    #[cfg(feature = "http")]
    pub fn new(config: Config, on_change: impl Fn() + Send + Sync + 'static) -> Self {
        Self::with(
            config,
            crate::Http::default(),
            crate::SystemClock::default(),
            on_change,
        )
    }

    /// The same with the app's own HTTP client.
    pub fn with(
        config: Config,
        transport: impl Transport,
        clock: impl Clock,
        on_change: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        let secret = secret::read(&config.data_dir);
        let sent_before = secret.is_some();
        let inner = Arc::new(Inner {
            api: Api {
                base: config.server.trim_end_matches('/').to_owned(),
                key: config.key,
                speech_url: config.speech_url,
                version: config.version,
                language: RwLock::default(),
                transport: Arc::new(transport),
                clock: Arc::new(clock),
            },
            data_dir: config.data_dir,
            state: Mutex::new(State {
                secret,
                ..State::default()
            }),
            on_change: Box::new(on_change),
        });
        inner.api.speak(&config.language);
        let feedback = Self(Arc::new(Handle(inner)));
        if sent_before {
            feedback.refresh(false);
        }
        feedback
    }

    fn inner(&self) -> &Arc<Inner> {
        &self.0.0
    }

    pub fn view(&self) -> View {
        let state = self.inner().lock();
        View {
            can_dictate: self.inner().api.hears(),
            text: state.draft.text(),
            live_from: state.draft.live_from(),
            pictures: state.draft.pictures().to_vec(),
            spoken: state.draft.spoken(),
            settled: state.draft.settled(),
            level: state.dictation.level(),
            ..state.view.clone()
        }
    }

    /// Opens the panel on what was written before. `picture` is the app as it was before the panel
    /// showed: it joins a draft that has none.
    pub fn open(&self, picture: Option<Picture>) {
        self.inner().change(|s| {
            if !s.view.open && !s.dictation.listening() {
                s.draft.reopen();
            }
            s.view.open = true;
            if s.view.sending != Progress::Busy {
                s.view.sending = Progress::Idle;
                s.draft.take(picture);
            }
        });
    }

    /// Closes the panel and the microphone. The draft stays.
    pub fn close(&self) {
        self.stop_dictation();
        self.inner().change(|s| s.view.open = false);
    }

    /// The app changed language, for the next words said.
    pub fn set_language(&self, tag: &str) {
        self.inner().api.speak(tag);
        self.inner().changed();
    }

    /// Forgets what is written: another person signed in, or the app sent it itself. What was
    /// being said goes with it.
    pub fn discard(&self) {
        self.stop_dictation();
        self.inner().edit(|s| s.draft = Draft::default());
    }

    /// The person typed. Call it when their text box changed, not at every frame.
    pub fn set_text(&self, text: &str) {
        self.inner().edit(|s| s.draft.edit(text));
    }

    /// False when there are six already, or while sending.
    pub fn add_picture(&self, picture: Picture) -> bool {
        self.inner().edit(|s| s.draft.add(picture)).unwrap_or(false)
    }

    pub fn remove_picture(&self, id: u64) {
        self.inner().edit(|s| s.draft.remove(id));
    }

    /// Opens the microphone: the one of this name, or the system's.
    #[cfg(feature = "microphone")]
    pub fn dictate(&self, device: Option<&str>) {
        let Some((session, line, sound)) = self.inner().begin() else {
            return;
        };
        let inner = self.inner().clone();
        let device = device.map(str::to_owned);
        thread::spawn(move || {
            let wanted = || inner.lock().session == session;
            match crate::mic::open(device.as_deref(), &line, &sound, &wanted) {
                Ok(open) => {
                    inner.listen(
                        session,
                        open.rate,
                        open.channels,
                        &sound,
                        Some(crate::mic::SILENT),
                    );
                }
                Err(why) => inner.hang_up(session, why),
            }
        });
    }

    /// Dictation from sound the app already has: push it to what this returns, and drop that when
    /// it ends. `None` when a dictation is running, while sending, or without
    /// [`can_dictate`](View::can_dictate).
    pub fn dictate_from(&self, rate: u32, channels: u16) -> Option<SoundIn> {
        let (session, line, sound) = self.inner().begin()?;
        let inner = self.inner().clone();
        let live = Arc::new(AtomicBool::new(true));
        let still = live.clone();
        thread::spawn(move || {
            inner.listen(session, rate, channels, &sound, None);
            still.store(false, Ordering::Relaxed);
        });
        Some(SoundIn { line, live })
    }

    /// Turns the microphone off. What was being said still becomes words.
    /// Call it too when the app is minimized or hidden.
    pub fn stop_dictation(&self) {
        self.inner().stop();
    }

    /// Sends the draft, once the last words said are in it. On a failure everything stays, and
    /// sending again never files it twice.
    pub fn send(&self, context: Context) {
        let inner = self.inner();
        if inner.lock().view.sending == Progress::Busy {
            return;
        }
        inner.stop();
        inner.change(|s| {
            s.view.sending = Progress::Busy;
            s.draft.leaves();
            s.waiting = Some(context);
        });
        inner.send_if_ready();
    }

    /// Reads what was sent and the answers. `seen` when the person has them before their eyes.
    pub fn refresh(&self, seen: bool) {
        self.inner().refresh(seen);
    }

    /// The author answers the team. A closed feedback opens again.
    pub fn reply(&self, id: &str, text: &str) {
        let inner = self.inner().clone();
        let busy = |s: &State| matches!(s.view.replying, Some((_, Progress::Busy)));
        let Some(secret) = inner.lock().secret.clone() else {
            return;
        };
        if text.trim().is_empty() || busy(&inner.lock()) {
            return;
        }
        let (id, text) = (id.to_owned(), text.to_owned());
        inner.change(|s| s.view.replying = Some((id.clone(), Progress::Busy)));
        thread::spawn(move || {
            let done = inner.api.reply(&secret, &id, &text);
            let sent = done.is_ok();
            let progress = done.map_or_else(Progress::Failed, |()| Progress::Done);
            inner.change(|s| s.view.replying = Some((id, progress)));
            if sent {
                inner.refresh(true);
            }
        });
    }
}

/// Where the app pushes its own sound. Dropping it ends the dictation.
pub struct SoundIn {
    line: mpsc::Sender<Feed>,
    live: Arc<AtomicBool>,
}

impl SoundIn {
    /// Interleaved samples from -1 to 1. Never waits, so it can be called from an audio callback
    /// that may allocate. False once the dictation is over: stop pushing.
    pub fn push(&self, samples: &[f32]) -> bool {
        self.live.load(Ordering::Relaxed) && self.line.send(Feed::Samples(samples.to_vec())).is_ok()
    }
}

impl Drop for SoundIn {
    fn drop(&mut self) {
        let _ = self.line.send(Feed::HangUp);
    }
}

type Line = (u64, mpsc::Sender<Feed>, mpsc::Receiver<Feed>);

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|broken| broken.into_inner())
    }

    /// The app's callback may fail: what we were doing goes on.
    fn changed(&self) {
        let _ = catch_unwind(AssertUnwindSafe(|| (self.on_change)()));
    }

    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let done = change(&mut self.lock());
        self.changed();
        done
    }

    /// A change of the draft by the person. Nothing while it is being sent.
    fn edit<T>(&self, change: impl FnOnce(&mut State) -> T) -> Option<T> {
        let mut state = self.lock();
        if state.view.sending == Progress::Busy {
            return None;
        }
        state.view.sending = Progress::Idle;
        let done = change(&mut state);
        drop(state);
        self.changed();
        Some(done)
    }

    fn begin(&self) -> Option<Line> {
        if !self.api.hears() {
            return None;
        }
        self.edit(|s| {
            if matches!(s.view.mic, Mic::Asking | Mic::Listening) {
                return None;
            }
            let (line, sound) = mpsc::channel();
            s.session += 1;
            s.view.mic = Mic::Asking;
            s.line = Some(line.clone());
            Some((s.session, line, sound))
        })?
    }

    /// Takes the sound until the dictation is over, whoever ends it.
    fn listen(
        self: &Arc<Self>,
        session: u64,
        rate: u32,
        channels: u16,
        sound: &mpsc::Receiver<Feed>,
        silent: Option<Duration>,
    ) {
        let started = self.change(|s| {
            (s.session == session).then(|| {
                s.view.mic = Mic::Listening;
                s.dictation.start(rate, channels)
            })
        });
        let Some(wake) = started else {
            return;
        };
        self.ask(wake);
        loop {
            let feed = match silent {
                Some(most) => sound
                    .recv_timeout(most)
                    .unwrap_or(Feed::Broken(Mic::Unavailable)),
                None => sound.recv().unwrap_or(Feed::HangUp),
            };
            match feed {
                Feed::Samples(samples) if self.hear(session, &samples) => {}
                Feed::Broken(why) => return self.hang_up(session, why),
                _ => return self.hang_up(session, Mic::Off),
            }
        }
    }

    fn hear(self: &Arc<Self>, session: u64, samples: &[f32]) -> bool {
        let now = self.api.clock.now();
        let mut state = self.lock();
        if state.session != session || !state.dictation.listening() {
            return false;
        }
        let step = state.dictation.hear(samples, now);
        step.ended.iter().for_each(|turn| state.draft.ended(*turn));
        drop(state);
        self.ask(step.asks);
        self.changed();
        true
    }

    fn ask(self: &Arc<Self>, asks: impl IntoIterator<Item = Ask>) {
        for ask in asks {
            let inner = self.clone();
            thread::spawn(move || {
                let from = inner.api.clock.now();
                let speech = inner.api.speech(&ask.wav(), ask.kind != Kind::Last);
                let took = inner.api.clock.now().saturating_sub(from);
                inner.answered(&ask, speech, took);
            });
        }
    }

    fn answered(self: &Arc<Self>, ask: &Ask, speech: Speech, took: Duration) {
        let words = match &speech {
            Speech::Words(words) => Some(words.as_str()),
            _ => None,
        };
        let (session, next) = self.change(|s| {
            let (counts, next) = s.dictation.answered(ask, took);
            match (ask.kind, words) {
                (Kind::Last, words) => s.draft.finish(ask.turn, words),
                (Kind::Live, Some(words)) if counts => s.draft.live(ask.turn, words),
                _ => {}
            }
            (s.session, next)
        });
        if matches!(speech, Speech::Off) {
            self.hang_up(session, Mic::Unavailable);
        }
        self.ask(next);
        self.send_if_ready();
    }

    fn stop(self: &Arc<Self>) {
        let session = self.lock().session;
        self.hang_up(session, Mic::Off);
    }

    /// The microphone is off from here on, and says why. The sentence being said is
    /// over, and asked like any other. Nothing if this dictation is over already.
    fn hang_up(self: &Arc<Self>, session: u64, mic: Mic) {
        let step = self.change(|s| {
            if session != s.session || !matches!(s.view.mic, Mic::Asking | Mic::Listening) {
                return Step::default();
            }
            s.view.mic = mic;
            s.session += 1;
            if let Some(line) = s.line.take() {
                let _ = line.send(Feed::HangUp);
            }
            let step = s.dictation.stop();
            step.ended.iter().for_each(|turn| s.draft.ended(*turn));
            step
        });
        self.ask(step.asks);
    }

    fn send_if_ready(self: &Arc<Self>) {
        let mut state = self.lock();
        if !state.draft.settled() {
            return;
        }
        let Some(context) = state.waiting.take() else {
            return;
        };
        if state.draft.is_empty() {
            state.view.sending = Progress::Failed(Error::Empty);
            drop(state);
            return self.changed();
        }
        let secret = state
            .secret
            .get_or_insert_with(|| secret::read_or_make(&self.data_dir))
            .clone();
        let body = self.api.feedback(&secret, &state.draft, &context);
        drop(state);
        let inner = self.clone();
        thread::spawn(move || {
            let sent = inner.api.send(body);
            let received = sent.is_ok();
            inner.change(|s| {
                s.view.without_pictures = sent == Ok(true);
                s.view.sending = sent.map_or_else(Progress::Failed, |_| Progress::Done);
                if received {
                    s.draft = Draft::default();
                }
            });
            if received {
                inner.refresh(false);
            }
        });
    }

    fn refresh(self: &Arc<Self>, seen: bool) {
        let Some(secret) = self.lock().secret.clone() else {
            // Nothing was ever sent from here.
            return self.change(|s| s.view.items = Some(Vec::new()));
        };
        self.change(|s| s.view.reading = Progress::Busy);
        let inner = self.clone();
        thread::spawn(move || {
            let mine = inner.api.mine(&secret, seen);
            inner.change(|s| match mine {
                Ok(mine) => {
                    s.view.reading = Progress::Done;
                    s.view.unread = if seen { 0 } else { mine.unread };
                    s.view.items = Some(mine.items);
                }
                Err(why) => s.view.reading = Progress::Failed(why),
            });
        });
    }
}
