//! When to ask for words, and which answers still count. No device, no network, no clock.

use crate::sound::{Ear, raise, wav};
use std::collections::VecDeque;
use std::time::Duration;

const SHORTEST_SECONDS: f32 = 0.5;
const GAP: Duration = Duration::from_millis(300);
/// Requests out at once. The server refuses a third one from the same person.
const MOST_OUT: usize = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Silence, to wake a server that went to sleep. Its answer says nothing.
    Wake,
    /// The sentence is still being said: its words replace the live ones.
    Live,
    /// The sentence is over: these are its words.
    Last,
}

/// Sound to turn into words. Every one of them must come back to [`Dictation::answered`].
#[derive(Debug)]
pub struct Ask {
    /// The sentence it belongs to. Later sentences have larger numbers.
    pub turn: u64,
    pub kind: Kind,
    samples: Vec<f32>,
    rate: u32,
}

impl Ask {
    pub fn wav(&self) -> Vec<u8> {
        let mut samples = self.samples.clone();
        raise(&mut samples);
        wav(&samples, self.rate)
    }
}

/// What some sound, or its end, brought.
#[derive(Debug, Default)]
pub struct Step {
    /// The sentences now over, whose last words are asked or will be.
    pub ended: Vec<u64>,
    /// What to ask now.
    pub asks: Vec<Ask>,
}

/// One per app, used again at each dictation, so that a sentence number is never used twice.
#[derive(Default)]
pub struct Dictation {
    ear: Option<Ear>,
    turn: u64,
    out: usize,
    /// Finished sentences waiting for one of the requests out to come back.
    waiting: VecDeque<Ask>,
    /// A live request is out: the next one waits for its answer.
    busy: bool,
    asked_at: Duration,
    took: Duration,
}

impl Dictation {
    /// The microphone opened. Gives the silence that wakes the server before the first words.
    pub fn start(&mut self, rate: u32, channels: u16) -> Option<Ask> {
        let ear = Ear::new(rate, channels);
        let rate = ear.rate();
        self.ear = Some(ear);
        (self.out < MOST_OUT).then(|| {
            self.out += 1;
            let samples = vec![0.0; rate as usize / 2];
            Ask {
                turn: self.turn,
                kind: Kind::Wake,
                samples,
                rate,
            }
        })
    }

    pub fn listening(&self) -> bool {
        self.ear.is_some()
    }

    pub fn level(&self) -> f32 {
        self.ear.as_ref().map_or(0.0, Ear::level)
    }

    /// Interleaved samples, and the time they came.
    pub fn hear(&mut self, samples: &[f32], now: Duration) -> Step {
        let mut step = Step::default();
        let Some(mut ear) = self.ear.take() else {
            return step;
        };
        let rate = ear.rate();
        let was_talking = ear.talking();
        for samples in ear.hear(samples) {
            step.ended.push(self.end(samples, rate));
        }
        step.asks = self.next();
        if ear.talking() && (!was_talking || !step.ended.is_empty()) {
            self.asked_at = now;
        }
        let said = ear.so_far();
        let pause = GAP.max(self.took.mul_f32(1.5));
        if ear.talking()
            && !self.busy
            && self.out < MOST_OUT
            && now.saturating_sub(self.asked_at) > pause
            && said.len() as f32 > SHORTEST_SECONDS * rate as f32
        {
            self.busy = true;
            self.out += 1;
            self.asked_at = now;
            let samples = said.to_vec();
            step.asks.push(Ask {
                turn: self.turn,
                kind: Kind::Live,
                samples,
                rate,
            });
        }
        self.ear = Some(ear);
        step
    }

    fn end(&mut self, samples: Vec<f32>, rate: u32) -> u64 {
        let turn = self.turn;
        self.turn += 1;
        self.waiting.push_back(Ask {
            turn,
            kind: Kind::Last,
            samples,
            rate,
        });
        turn
    }

    /// The finished sentences there is room to ask, first said first.
    fn next(&mut self) -> Vec<Ask> {
        let room = MOST_OUT.saturating_sub(self.out).min(self.waiting.len());
        self.out += room;
        self.waiting.drain(..room).collect()
    }

    /// An answer is back, after `took`. Tells whether its words count, a live one coming after the
    /// end of its sentence being dropped, and gives what waited for this place.
    pub fn answered(&mut self, ask: &Ask, took: Duration) -> (bool, Vec<Ask>) {
        self.out = self.out.saturating_sub(1);
        let counts = match ask.kind {
            Kind::Wake => false,
            Kind::Last => true,
            Kind::Live => {
                self.busy = false;
                self.took = took;
                self.listening() && ask.turn == self.turn
            }
        };
        (counts, self.next())
    }

    /// Stops listening. The sentence that was being said is over.
    pub fn stop(&mut self) -> Step {
        let mut step = Step::default();
        if let Some(mut ear) = self.ear.take()
            && let Some(samples) = ear.finish()
        {
            step.ended.push(self.end(samples, ear.rate()));
            step.asks = self.next();
        }
        step
    }
}
