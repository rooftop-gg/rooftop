//! In-app feedback for desktop apps: everything but the window.
//!
//! [`Feedback`] holds the draft, the dictation, the pictures, what was sent and the answers.
//! The app draws [`Feedback::view`] with its own toolkit and calls a method per button.
//! No call blocks: requests and the microphone live on their own threads, and
//! `on_change` says when to draw again.
//!
//! The rules under it ([`Draft`], [`Dictation`], [`Ear`]) touch no device, no network and no clock.

mod api;
#[cfg(feature = "capture")]
mod capture;
mod dictation;
mod draft;
mod feedback;
mod http;
#[cfg(feature = "microphone")]
mod mic;
mod picture;
mod secret;
mod sound;
mod words;

pub use api::{Answer, Context, Error, Item};
#[cfg(feature = "capture")]
pub use capture::{Mark, NotPossible, capture_own_window};
pub use dictation::{Ask, Dictation, Kind, Step};
pub use draft::Draft;
pub use feedback::{Config, Feedback, Mic, Progress, SoundIn, View};
#[cfg(feature = "http")]
pub use http::Http;
pub use http::{Clock, Request, Response, SystemClock, Transport};
pub use picture::{BadPicture, Picture};
#[cfg(feature = "capture")]
pub use raw_window_handle;
pub use sound::{Ear, wav};
pub use words::{Lang, Words};

/// Pictures in one feedback, at most.
pub const MOST_PICTURES: usize = 6;
/// Length of a text, at most, counted as the server counts it (UTF-16 units).
pub const MOST_TEXT: usize = 4000;

/// The start of `text`, `most` UTF-16 units long at most, never cutting a character.
pub(crate) fn clip(text: &str, most: usize) -> &str {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        units += c.len_utf16();
        if units > most {
            return &text[..at];
        }
    }
    text
}

/// `bytes` random bytes, in hex.
pub(crate) fn random_hex(bytes: usize) -> String {
    let mut raw = vec![0u8; bytes];
    getrandom::fill(&mut raw).expect("the system gives random bytes");
    raw.iter().map(|b| format!("{b:02x}")).collect()
}
