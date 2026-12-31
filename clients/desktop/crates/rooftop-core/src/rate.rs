//! The « C'était comment ? » card: a 0-5 rating the server asks for (`rate_ask`) after a call or on leaving.
//! The server decides when to ask; this module only keeps the card's state and builds what goes back.

use std::time::{Duration, Instant};

use crate::protocol::{ClientMessage, ServerMessage};

/// Without a click (and the mouse off the card), the card goes away on its own after this long.
pub const AUTO_CLOSE: Duration = Duration::from_secs(20);
/// How long « Merci, c'est noté » stays before the card goes.
pub const THANKS_FOR: Duration = Duration::from_millis(1600);
/// On sign-out or quit, how long to wait for the server's answer to `rate_check`.
pub const CHECK_WAIT: Duration = Duration::from_millis(1500);
pub const TEXT_MAX: usize = 1000;
/// Scores up to this one ask what went wrong.
pub const LOW_MAX: u8 = 2;
/// After the card goes, a moment for its last frame (`rate_skip` or `rate`) to leave before the app does.
pub const FLUSH_FOR: Duration = Duration::from_millis(250);

/// The quick choices offered for a low score: wire key, French, English.
pub const REASONS: [(&str, &str, &str); 4] = [
    ("sound", "Son coupé", "Sound cut out"),
    ("crash", "Ça a planté", "It crashed"),
    ("complicated", "Trop compliqué", "Too complicated"),
    ("other", "Autre", "Other"),
];

/// Which connection asked: the answer goes back on the same one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateLink {
    /// The connection to the rooms' server.
    Room,
    /// The front desk (friends, private calls).
    Home,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateCtx {
    Voice,
    Leave,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RateIn {
    Ask { ask: String, ctx: RateCtx },
    None,
}

impl RateIn {
    pub fn from_server(msg: &ServerMessage) -> Option<Self> {
        match msg {
            ServerMessage::RateAsk { ask, ctx } if !ask.is_empty() => Some(RateIn::Ask {
                ask: ask.clone(),
                ctx: if ctx.as_deref() == Some("leave") { RateCtx::Leave } else { RateCtx::Voice },
            }),
            ServerMessage::RateNone => Some(RateIn::None),
            _ => None,
        }
    }

    /// The front desk's frames arrive as loose JSON.
    pub fn from_json(v: &serde_json::Value) -> Option<Self> {
        match v["t"].as_str()? {
            "rate_ask" | "rate_none" => Self::from_server(&serde_json::from_value(v.clone()).ok()?),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallKind {
    Private,
    Group,
    Room,
}

/// What is counted while a call lasts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CallCounts {
    /// The most people in it at once, us included.
    pub people_max: usize,
    /// Its sound went through at least once.
    pub is_connected: bool,
    pub reconnections: u32,
}

/// A call as it was when it ended, for the card and for what a bad score reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EndedCall {
    /// « Lobby »; None once its room is gone.
    pub room: Option<String>,
    pub kind: CallKind,
    pub lasted: Duration,
    pub counts: CallCounts,
    pub is_muted: bool,
    /// Its last errors (`diag::errors_since`).
    pub errors: String,
}

impl EndedCall {
    pub fn subtitle(&self) -> Option<String> {
        self.room.as_deref().map(|room| call_subtitle(room, self.lasted))
    }
}

/// What a very low score reports, without the words left with it. What follows « more: » changes with each call, and
/// does not make another report.
pub fn low_score_report(score: u8, reasons: &[String], has_text: bool, call: Option<&EndedCall>) -> String {
    let yes_no = |is: bool| if is { "yes" } else { "no" };
    let kind = match call.map(|c| c.kind) {
        Some(CallKind::Private) => "private",
        Some(CallKind::Group) => "group",
        Some(CallKind::Room) => "room",
        None => "unknown",
    };
    // In one order, whatever the one of the clicks: the same reasons are the same report.
    let mut reasons: Vec<&str> = reasons.iter().map(String::as_str).collect();
    reasons.sort_unstable();
    let reasons = if reasons.is_empty() { "none".to_string() } else { reasons.join(",") };
    let mut said = format!("call={kind} score={score} reasons={reasons} more: text={}", yes_no(has_text));
    if let Some(call) = call {
        let CallCounts { people_max, is_connected, reconnections } = call.counts;
        let lasted = match call.lasted.as_secs() {
            secs @ 0..60 => format!("{secs}s"),
            secs => format!("{}min", (secs + 30) / 60),
        };
        said += &format!(
            " lasted={lasted} people_max={people_max} connected={} reconnections={reconnections} muted={} errors: {}",
            yes_no(is_connected),
            yes_no(call.is_muted),
            call.errors,
        );
    }
    said
}

#[derive(Debug, Clone)]
pub struct RateCard {
    pub ask: String,
    pub link: RateLink,
    /// The call it is about, when this app saw it.
    pub call: Option<EndedCall>,
    pub score: Option<u8>,
    pub reasons: Vec<&'static str>,
    pub hovered: bool,
    /// Bumped on each new card so its entry animation plays again.
    pub seq: u64,
    left: Duration,
    ticked: Instant,
    thanked_at: Option<Instant>,
    /// The one reply of this card (`rate` or `rate_skip`) went: the server keeps only the first.
    sent: bool,
}

impl RateCard {
    pub fn new(ask: String, link: RateLink, call: Option<EndedCall>, seq: u64, now: Instant) -> Self {
        Self {
            ask,
            link,
            call,
            score: None,
            reasons: Vec::new(),
            hovered: false,
            seq,
            left: AUTO_CLOSE,
            ticked: now,
            thanked_at: None,
            sent: false,
        }
    }

    /// Time passes; true once the card should go on its own (no click for 20 s, or the thanks were seen).
    pub fn tick(&mut self, now: Instant) -> bool {
        let dt = now.saturating_duration_since(self.ticked);
        self.ticked = now;
        if let Some(at) = self.thanked_at {
            return now.saturating_duration_since(at) >= THANKS_FOR;
        }
        if !self.hovered {
            self.left = self.left.saturating_sub(dt);
        }
        self.left.is_zero()
    }

    /// A click or a keystroke on the card: the 20 s start again.
    pub fn touch(&mut self) {
        self.left = AUTO_CLOSE;
    }

    /// Share of the 20 s still to run (the bar under the scores).
    pub fn fraction_left(&self) -> f32 {
        (self.left.as_secs_f32() / AUTO_CLOSE.as_secs_f32()).clamp(0.0, 1.0)
    }

    pub fn thanked(&self) -> bool {
        self.thanked_at.is_some()
    }

    pub fn asks_why(&self) -> bool {
        self.score.is_some_and(|s| s <= LOW_MAX)
    }

    /// A click on a score keeps it here; it leaves with the rest when the card goes. A second click changes nothing.
    pub fn pick(&mut self, score: u8) {
        if self.score.is_some() || score > 5 {
            return;
        }
        self.score = Some(score);
        self.touch();
    }

    /// Quick choices exist only for a low score.
    pub fn toggle_reason(&mut self, key: &str) {
        if !self.asks_why() {
            return;
        }
        self.touch();
        if let Some(i) = self.reasons.iter().position(|r| *r == key) {
            self.reasons.remove(i);
        } else if let Some((k, _, _)) = REASONS.iter().find(|(k, _, _)| *k == key) {
            self.reasons.push(k);
        }
    }

    /// « Envoyer »: the card's one reply now, then the thanks.
    pub fn send(&mut self, text: &str, now: Instant) -> Option<ClientMessage> {
        self.score?;
        self.thanked_at = Some(now);
        self.finish(text)
    }

    /// The card's one reply, whatever closes it (Envoyer, Passer, Échap, ✕, a click beside it, 20 s, leaving):
    /// a single `rate` with the score, the quick choices and the words, or `rate_skip` without a score.
    pub fn finish(&mut self, text: &str) -> Option<ClientMessage> {
        if self.sent {
            return None;
        }
        self.sent = true;
        let Some(score) = self.score else {
            return Some(ClientMessage::RateSkip { ask: self.ask.clone() });
        };
        let text: String = text.trim().chars().take(TEXT_MAX).collect();
        let reasons: Vec<String> =
            if self.asks_why() { self.reasons.iter().map(|r| r.to_string()).collect() } else { Vec::new() };
        Some(ClientMessage::Rate {
            ask: self.ask.clone(),
            score,
            reasons: (!reasons.is_empty()).then_some(reasons),
            text: (!text.is_empty()).then_some(text),
        })
    }
}

/// What leaving does once the server had its chance to ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitKind {
    SignOut,
    Quit,
}

/// A sign-out or quit held while the server answers `rate_check`, then while the card is up.
#[derive(Debug, Clone)]
pub struct PendingExit {
    /// Told by `end` alone, so that no way out forgets to look out for crashes again.
    kind: ExitKind,
    deadline: Instant,
    /// Connections that have not answered yet.
    waiting: u8,
    /// A card is up: wait for it, not for the clock.
    pub held_by_card: bool,
    /// The card went: leave at this moment.
    go_at: Option<Instant>,
}

impl PendingExit {
    /// An installer or the system may end an app that waits to quit: that is no crash.
    pub fn new(kind: ExitKind, waiting: u8, now: Instant) -> Self {
        if kind == ExitKind::Quit {
            crate::crash_guard::mark_clean_exit();
        }
        Self { kind, deadline: now + CHECK_WAIT, waiting, held_by_card: false, go_at: None }
    }

    /// The wait is over, whatever comes next: a quit puts its things away, or the person signed out and the
    /// app stays. Stuck or ended from here on, it is told again, unless an update is about to end it.
    pub fn end(self, is_updating: bool) -> ExitKind {
        if self.kind == ExitKind::Quit && !is_updating {
            crate::crash_guard::restore_session_sentinel();
        }
        self.kind
    }

    /// One connection said `rate_none`.
    pub fn answered_none(&mut self) {
        self.waiting = self.waiting.saturating_sub(1);
    }

    /// The card went (answered or « Plus tard »): leave once its last frame had time to go.
    pub fn card_done(&mut self, now: Instant) {
        self.held_by_card = false;
        self.waiting = 0;
        self.go_at = Some(now + FLUSH_FOR);
    }

    /// True once leaving should go ahead: every connection said none, or 1.5 s passed, and no card is up.
    pub fn ready(&self, now: Instant) -> bool {
        if self.held_by_card {
            return false;
        }
        match self.go_at {
            Some(at) => now >= at,
            None => self.waiting == 0 || now >= self.deadline,
        }
    }
}

/// « Lobby · 42 min » for the card, from the call just left.
fn call_subtitle(room: &str, lasted: Duration) -> String {
    let mins = (lasted.as_secs() / 60).max(1);
    format!("{room} · {mins} min")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(now: Instant) -> RateCard {
        RateCard::new("a1".into(), RateLink::Room, None, 1, now)
    }

    fn json(m: &ClientMessage) -> serde_json::Value {
        serde_json::to_value(m).unwrap()
    }

    #[test]
    fn rate_ask_and_rate_none_are_read_on_both_connections() {
        let ask: ServerMessage =
            serde_json::from_value(serde_json::json!({"t":"rate_ask","ask":"k9","ctx":"leave"})).unwrap();
        assert_eq!(RateIn::from_server(&ask), Some(RateIn::Ask { ask: "k9".into(), ctx: RateCtx::Leave }));
        let none: ServerMessage = serde_json::from_value(serde_json::json!({"t":"rate_none"})).unwrap();
        assert_eq!(RateIn::from_server(&none), Some(RateIn::None));
        assert_eq!(
            RateIn::from_json(&serde_json::json!({"t":"rate_ask","ask":"k1","ctx":"voice"})),
            Some(RateIn::Ask { ask: "k1".into(), ctx: RateCtx::Voice })
        );
        assert_eq!(RateIn::from_json(&serde_json::json!({"t":"rate_none"})), Some(RateIn::None));
        assert_eq!(RateIn::from_json(&serde_json::json!({"t":"rate_ask"})), None, "no ask id");
        assert_eq!(RateIn::from_json(&serde_json::json!({"t":"rate_ask","ask":""})), None);
        assert_eq!(RateIn::from_json(&serde_json::json!({"t":"pong"})), None);
    }

    #[test]
    fn what_goes_back_matches_the_wire_contract() {
        assert_eq!(json(&ClientMessage::RateCheck), serde_json::json!({"t":"rate_check"}));
        assert_eq!(
            json(&ClientMessage::RateSkip { ask: "a".into() }),
            serde_json::json!({"t":"rate_skip","ask":"a"})
        );
        let now = Instant::now();
        let mut c = card(now);
        c.pick(4);
        c.pick(1);
        assert_eq!(c.score, Some(4), "one score per card");
        assert_eq!(
            json(&c.send("  nickel  ", now).unwrap()),
            serde_json::json!({"t":"rate","ask":"a1","score":4,"text":"nickel"})
        );
        assert!(c.finish("encore").is_none(), "one reply per ask: the server keeps only the first");
    }

    #[test]
    fn a_very_low_score_tells_the_call_as_it_was() {
        let mut call = EndedCall {
            room: Some("Lobby".into()),
            kind: CallKind::Room,
            lasted: Duration::from_secs(41 * 60 + 40),
            counts: CallCounts { people_max: 4, is_connected: true, reconnections: 2 },
            is_muted: false,
            errors: "none".into(),
        };
        assert_eq!(call.subtitle().as_deref(), Some("Lobby · 41 min"));
        let reasons = ["sound".to_string(), "crash".to_string()];
        assert_eq!(
            low_score_report(0, &reasons, true, Some(&call)),
            "call=room score=0 reasons=crash,sound more: text=yes lasted=42min people_max=4 connected=yes \
             reconnections=2 muted=no errors: none"
        );
        assert_eq!(low_score_report(1, &[], false, None), "call=unknown score=1 reasons=none more: text=no");
        // The longest one fits in a report (380): nothing is cut at its end.
        call = EndedCall {
            kind: CallKind::Private,
            lasted: Duration::from_secs(600 * 60),
            counts: CallCounts { people_max: 100, is_connected: true, reconnections: 1000 },
            errors: "é".repeat(crate::diag::ERRORS_MAX),
            ..call
        };
        let all: Vec<String> = REASONS.iter().map(|r| r.0.to_string()).collect();
        assert!(low_score_report(0, &all, true, Some(&call)).chars().count() <= 380);
    }

    #[test]
    fn quick_choices_only_for_zero_to_two() {
        let now = Instant::now();
        let mut high = card(now);
        high.toggle_reason("sound");
        assert!(high.reasons.is_empty(), "nothing before a score");
        high.pick(3);
        assert!(!high.asks_why());
        high.toggle_reason("sound");
        assert!(high.reasons.is_empty());
        assert_eq!(json(&high.send("", now).unwrap()), serde_json::json!({"t":"rate","ask":"a1","score":3}));

        let mut low = card(now);
        low.pick(2);
        assert!(low.asks_why());
        low.toggle_reason("sound");
        low.toggle_reason("crash");
        low.toggle_reason("crash");
        low.toggle_reason("nope");
        assert_eq!(low.reasons, vec!["sound"]);
        let long = "é".repeat(TEXT_MAX + 50);
        let v = json(&low.send(&long, now).unwrap());
        assert_eq!(v["reasons"], serde_json::json!(["sound"]));
        assert_eq!(v["text"].as_str().unwrap().chars().count(), TEXT_MAX);
    }

    #[test]
    fn the_card_goes_after_20_s_without_a_click_paused_under_the_mouse() {
        let t0 = Instant::now();
        let mut c = card(t0);
        assert!(!c.tick(t0 + Duration::from_secs(10)));
        c.hovered = true;
        assert!(!c.tick(t0 + Duration::from_secs(60)), "paused while hovered");
        c.hovered = false;
        assert!(!c.tick(t0 + Duration::from_secs(65)));
        assert!(c.tick(t0 + Duration::from_secs(71)));

        let mut c = card(t0);
        c.tick(t0 + Duration::from_secs(15));
        c.pick(5);
        assert!(!c.tick(t0 + Duration::from_secs(30)), "a click starts the 20 s again");
        c.send("", t0 + Duration::from_secs(30));
        assert!(c.thanked());
        assert!(!c.tick(t0 + Duration::from_millis(31_000)));
        assert!(c.tick(t0 + Duration::from_millis(31_700)));
    }

    #[test]
    fn closing_sends_one_rate_with_everything_or_a_skip_without_a_score() {
        let now = Instant::now();
        let mut c = card(now);
        assert!(c.send("x", now).is_none(), "no Envoyer before a score");
        assert_eq!(json(&c.finish("").unwrap()), serde_json::json!({"t":"rate_skip","ask":"a1"}));
        assert!(c.finish("").is_none());

        let mut c = card(now);
        c.pick(1);
        c.toggle_reason("crash");
        assert_eq!(
            json(&c.finish(" coupé net ").unwrap()),
            serde_json::json!({"t":"rate","ask":"a1","score":1,"reasons":["crash"],"text":"coupé net"}),
            "Passer, Échap, 20 s or leaving after a score: the score and what was typed, not a skip"
        );
        assert!(c.finish("").is_none());
    }

    #[test]
    fn leaving_waits_for_every_answer_at_most_1_5_s_and_for_the_card() {
        let t0 = Instant::now();
        let mut p = PendingExit::new(ExitKind::Quit, 2, t0);
        assert!(!p.ready(t0));
        p.answered_none();
        assert!(!p.ready(t0 + Duration::from_millis(500)));
        p.answered_none();
        assert!(p.ready(t0 + Duration::from_millis(500)));

        let mut p = PendingExit::new(ExitKind::SignOut, 1, t0);
        assert!(p.ready(t0 + CHECK_WAIT), "nobody answered: go after 1.5 s");
        p.held_by_card = true;
        assert!(!p.ready(t0 + Duration::from_secs(30)));
        let gone = t0 + Duration::from_secs(30);
        p.card_done(gone);
        assert!(!p.ready(gone), "its last frame leaves first");
        assert!(p.ready(gone + FLUSH_FOR));
    }

    #[test]
    fn subtitle_names_the_room_and_the_minutes() {
        assert_eq!(call_subtitle("Lobby", Duration::from_secs(42 * 60 + 10)), "Lobby · 42 min");
        assert_eq!(call_subtitle("Kael", Duration::from_secs(20)), "Kael · 1 min");
    }
}
