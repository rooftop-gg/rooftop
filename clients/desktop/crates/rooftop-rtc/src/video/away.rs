//! A shared window that is down in the taskbar, seen on Windows with games in exclusive fullscreen
//! (and on X11, with any window):
//! they go down as soon as the player clicks elsewhere. The share waits for the window instead of
//! ending: the last picture of the game stays, with a pause sign.

use livekit::webrtc::video_frame::{I420Buffer, VideoBuffer};
use std::time::{Duration, Instant};

/// A still picture is sent again this often, so that someone who starts watching has one.
const PAUSE_PICTURE_EVERY: Duration = Duration::from_secs(1);
/// A game takes a few seconds to change the screen's mode when it comes back: its capture is asked
/// again for this long before settling for screenshots.
const COMING_BACK: Duration = Duration::from_secs(10);
const ASK_AGAIN_EVERY: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Away {
    /// The window is on the screen, as it was.
    Here,
    /// It has just gone down: its capture has nothing more to give.
    Left,
    /// Still down.
    Down,
    /// It has just come back: its capture has to be opened again.
    Back,
}

/// Follows a shared window going down to the taskbar and coming back.
#[derive(Default)]
pub(super) struct WindowAway {
    down: bool,
    pictured: Option<Instant>,
    back_at: Option<Instant>,
    asked_at: Option<Instant>,
}

impl WindowAway {
    pub(super) fn step(&mut self, minimized: bool, now: Instant) -> Away {
        match (self.down, minimized) {
            (false, false) => Away::Here,
            (true, true) => Away::Down,
            (false, true) => {
                *self = Self { down: true, ..Self::default() };
                Away::Left
            }
            (true, false) => {
                *self = Self { back_at: Some(now), ..Self::default() };
                Away::Back
            }
        }
    }

    pub(super) fn is_down(&self) -> bool {
        self.down
    }

    /// Whether a pause picture goes out now.
    pub(super) fn picture_due(&mut self, now: Instant) -> bool {
        let due = self.pictured.is_none_or(|at| now.duration_since(at) >= PAUSE_PICTURE_EVERY);
        if due {
            self.pictured = Some(now);
        }
        due
    }

    /// The window came back so recently that a capture that does not open yet may still.
    pub(super) fn coming_back(&self, now: Instant) -> bool {
        self.back_at.is_some_and(|at| now.duration_since(at) < COMING_BACK)
    }

    /// Whether to ask for the capture again now, while the window comes back.
    pub(super) fn ask_again(&mut self, now: Instant) -> bool {
        let due = self.coming_back(now)
            && self.asked_at.is_none_or(|at| now.duration_since(at) >= ASK_AGAIN_EVERY);
        if due {
            self.asked_at = Some(now);
        }
        due
    }

    /// The window is up but another capture is now the right one: asked for like a return.
    pub(super) fn reopen(&mut self, now: Instant) {
        *self = Self { back_at: Some(now), ..Self::default() };
    }

    /// The capture gives pictures again.
    pub(super) fn settled(&mut self) {
        self.back_at = None;
    }
}

/// Before the first picture of a game that is down: a dark ground with the pause sign.
pub(super) fn waiting_picture() -> I420Buffer {
    let mut picture = I420Buffer::new(1280, 720);
    let (y, u, v) = picture.data_mut();
    // Video range: 16 is black, 235 white, 128 no colour.
    y.fill(26);
    u.fill(128);
    v.fill(128);
    mark_paused(&mut picture);
    picture
}

/// The last picture of the game with the pause sign, on a copy: the encoder may still be reading the picture
/// it was given, and drawing on that one would show half a sign.
pub(super) fn paused_picture(last: &I420Buffer) -> I420Buffer {
    let (stride_y, stride_u, stride_v) = last.strides();
    let mut picture = I420Buffer::with_strides(last.width(), last.height(), stride_y, stride_u, stride_v);
    let (from_y, from_u, from_v) = last.data();
    let (y, u, v) = picture.data_mut();
    y.copy_from_slice(from_y);
    u.copy_from_slice(from_u);
    v.copy_from_slice(from_v);
    mark_paused(&mut picture);
    picture
}

/// The word under the sign, five letters of 5 x 7 dots with a dot between them.
const PAUSE_WORD: [&[u8; 29]; 7] = [
    b"####..###..#...#..####.#####.",
    b"#...#.#...#.#...#.#.....#....",
    b"#...#.#...#.#...#.#.....#....",
    b"####..#####.#...#..###..####.",
    b"#.....#...#.#...#.....#.#....",
    b"#.....#...#.#...#.....#.#....",
    b"#.....#...#..###..####..#####",
];

/// Two light bars and the word PAUSE on a dark plate in the middle: the last picture of the game
/// stays in view, and nobody takes it for a crash. A sign alone was read as « it is loading ».
fn mark_paused(picture: &mut I420Buffer) {
    let (w, h) = (picture.width(), picture.height());
    if w < 64 || h < 64 {
        return;
    }
    let (stride_y, stride_u, stride_v) = picture.strides();
    let (y, u, v) = picture.data_mut();
    let mut fill = |left: u32, top: u32, width: u32, height: u32, light: u8| {
        for row in top..top + height {
            let start = (row * stride_y + left) as usize;
            y[start..start + width as usize].fill(light);
        }
        for row in top / 2..(top + height).div_ceil(2) {
            let (from, len) = ((left / 2) as usize, width.div_ceil(2) as usize);
            let (at_u, at_v) = ((row * stride_u) as usize + from, (row * stride_v) as usize + from);
            u[at_u..at_u + len].fill(128);
            v[at_v..at_v + len].fill(128);
        }
    };
    // A fifth of the height: readable in a small tile, small enough to leave the game in view.
    let plate = (w.min(h) / 5) & !1;
    let (left, top) = (((w - plate) / 2) & !1, ((h - plate) / 2) & !1);
    fill(left, top, plate, plate, 26);
    let (columns, rows) = (PAUSE_WORD[0].len() as u32, PAUSE_WORD.len() as u32);
    let word_w = plate * 4 / 5;
    let worded = word_w >= columns;
    let (bar_w, bar_h) = ((plate / 8).max(1), plate * 9 / 20);
    // Higher when the word goes under them, else in the middle.
    let bar_top = top + if worded { plate * 3 / 20 } else { plate / 4 };
    for bar_left in [left + plate / 2 - bar_w * 3 / 2, left + plate / 2 + bar_w / 2 + 1] {
        fill(bar_left, bar_top, bar_w, bar_h, 225);
    }
    if !worded {
        return;
    }
    let word_h = word_w * rows / columns;
    let (word_left, word_top) = (left + (plate - word_w) / 2, top + plate * 7 / 10);
    for row in 0..word_h {
        let dots = PAUSE_WORD[(row * rows / word_h) as usize];
        for column in 0..word_w {
            if dots[(column * columns / word_w) as usize] == b'#' {
                y[((word_top + row) * stride_y + word_left + column) as usize] = 225;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_game_that_goes_down_and_comes_back_is_waited_for() {
        let t0 = Instant::now();
        let at = |ms| t0 + Duration::from_millis(ms);
        let mut away = WindowAway::default();
        assert_eq!(away.step(false, at(0)), Away::Here);
        assert!(!away.coming_back(at(0)), "a share that starts on a window seen is not coming back");
        assert_eq!(away.step(true, at(10)), Away::Left);
        assert_eq!(away.step(true, at(3_600_000)), Away::Down, "however long the game stays down");
        assert_eq!(away.step(false, at(3_600_100)), Away::Back);
        assert!(!away.is_down());
        assert!(away.ask_again(at(3_600_100)));
        assert!(!away.ask_again(at(3_600_200)), "not at every picture");
        assert!(away.ask_again(at(3_600_600)));
        assert!(!away.coming_back(at(3_610_200)), "then screenshots");
        assert_eq!(away.step(false, at(3_610_300)), Away::Here);
        // Down again before the end of the wait: the count starts over.
        assert_eq!(away.step(true, at(3_610_400)), Away::Left);
        assert!(!away.coming_back(at(3_610_400)));
    }

    #[test]
    fn a_share_started_on_a_minimized_game_waits_at_once() {
        let mut away = WindowAway::default();
        assert_eq!(away.step(true, Instant::now()), Away::Left);
        assert!(away.is_down());
    }

    #[test]
    fn the_pause_picture_goes_out_once_a_second() {
        let t0 = Instant::now();
        let mut away = WindowAway::default();
        away.step(true, t0);
        assert!(away.picture_due(t0));
        assert!(!away.picture_due(t0 + Duration::from_millis(999)));
        assert!(away.picture_due(t0 + Duration::from_secs(1)));
    }

    /// How many light bars cross the middle row, and the light in a corner.
    fn bars(picture: &I420Buffer) -> (usize, u8) {
        lights(picture, picture.height() / 2)
    }

    fn lights(picture: &I420Buffer, row: u32) -> (usize, u8) {
        let stride = picture.strides().0;
        let y = picture.data().0;
        let line = &y[(row * stride) as usize..(row * stride + picture.width()) as usize];
        (line.windows(2).filter(|p| p[0] < 100 && p[1] >= 200).count(), y[0])
    }

    #[test]
    fn the_last_picture_of_the_game_stays_with_a_pause_sign() {
        for (w, h) in [(1440, 1080), (1280, 960), (854, 480), (608, 1080), (65, 67)] {
            let mut picture = I420Buffer::new(w, h);
            let (y, u, v) = picture.data_mut();
            y.fill(90);
            u.fill(90);
            v.fill(160);
            mark_paused(&mut picture);
            assert_eq!((picture.width(), picture.height()), (w, h));
            assert_eq!(bars(&picture), (2, 90), "{w}x{h}: two bars, the game around them");
            let kept = picture.data().0.iter().filter(|&&l| l == 90).count();
            assert!(kept * 10 >= (w * h * 9) as usize, "{w}x{h}: the game stays in view ({kept})");
        }
        // Too small for a sign: left as it is.
        mark_paused(&mut I420Buffer::new(16, 16));
    }

    #[test]
    fn the_pause_sign_is_drawn_on_a_copy() {
        // Rows longer than the picture, as a capture may give them.
        let mut sent = I420Buffer::with_strides(322, 241, 384, 192, 192);
        let (y, u, v) = sent.data_mut();
        y.iter_mut().enumerate().for_each(|(i, l)| *l = (i % 200) as u8);
        u.fill(90);
        v.fill(160);
        let before = sent.data().0.to_vec();
        let paused = paused_picture(&sent);
        assert!(sent.data().0 == before && sent.data().1.iter().all(|&c| c == 90) && sent.data().2.iter().all(|&c| c == 160), "the picture sent is as it was");
        assert_eq!((paused.width(), paused.height(), paused.strides()), (322, 241, sent.strides()));
        assert_ne!(paused.data().0, before, "the copy has the sign");
        assert_eq!(paused.data().0[..384 * 40], before[..384 * 40], "and the game around it");
        assert!(paused.data().1[..192 * 20].iter().all(|&c| c == 90) && paused.data().2[..192 * 20].iter().all(|&c| c == 160), "with its colours");
    }

    #[test]
    fn a_game_not_seen_yet_has_a_dark_picture_with_the_sign_and_the_word() {
        let picture = waiting_picture();
        assert_eq!(bars(&picture), (2, 26));
        // Across the middle of PAUSE: P, A, the two sides of U, S, E.
        let plate = 720 / 5;
        let word = (720 - plate) / 2 + plate * 7 / 10 + plate * 4 / 5 * 7 / 29 / 2;
        assert_eq!(lights(&picture, word), (6, 26));
    }
}
