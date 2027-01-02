//! What moves for as long as it is shown (the dots of who writes, a call that rings): the window is drawn again for it
//! [`motion::LOOP_FPS`] times a second, not at each refresh of the screen.
use super::*;
use std::cell::Cell;
use std::rc::Rc;

const STEP_MS: u64 = 5;
/// The rest of the app also asks for a picture now and then (a timer of its own that ends).
const NOW_AND_THEN: u32 = 4;
/// What the dots ask for in a second: enough to move, never the 60 to 240 of a screen.
const PACED: std::ops::RangeInclusive<u32> = 20..=motion::LOOP_FPS as u32 + NOW_AND_THEN;

/// The room in front, with how many times its window was asked to draw again.
fn room_in_front() -> (Bench, Rc<Cell<u32>>) {
    let mut b = open_room(30);
    b.window.activate();
    asked_in(&mut b, &Cell::new(0), 300);
    let asked = Rc::new(Cell::new(0));
    let (root, count) = (b.window.root(), asked.clone());
    b._app.update(|cx| cx.observe(&root, move |_, _| count.set(count.get() + 1)).detach());
    (b, asked)
}

fn writes(b: &mut Bench, who: &str) {
    b.frame(|this| {
        let until = Instant::now() + Duration::from_secs(600);
        this.typing_peers.entry(ROOM.into()).or_default().insert(who.into(), until);
    });
}

/// The pictures asked for while `ms` go by, each drawn when it is asked for, as the screen does.
fn asked_in(b: &mut Bench, asked: &Cell<u32>, ms: u64) -> u32 {
    let rt = b._rt.handle().clone();
    let _rt_guard = rt.enter();
    asked.set(0);
    let mut drawn = 0;
    for _ in 0..ms / STEP_MS {
        b._app.advance_clock(Duration::from_millis(STEP_MS));
        if asked.get() != drawn {
            drawn = asked.get();
            b.window.draw();
        }
    }
    asked.get()
}

/// In a window in front, the keyboard holds the field it types in: let go before the bench ends.
fn put_down(mut b: Bench) {
    for _ in 0..2 {
        b.window.update(|this, window, cx| {
            this.active_view = ActiveView::Settings;
            window.blur(cx);
        });
        b.frame(|_| {});
    }
}

#[test]
fn the_dots_of_who_writes_do_not_follow_the_screen() {
    on_big_stack(|| {
        let (mut b, asked) = room_in_front();
        let still = asked_in(&mut b, &asked, 1000);
        assert!(still <= NOW_AND_THEN, "{still} pictures in a second where nothing moves");
        writes(&mut b, "Nora");
        let one = asked_in(&mut b, &asked, 1000);
        assert!(PACED.contains(&one), "{one} pictures in a second");
        // Someone else starts in between two pictures: the same dots, no more of them.
        asked_in(&mut b, &asked, 15);
        writes(&mut b, "Sam");
        let two = asked_in(&mut b, &asked, 1000);
        assert!(PACED.contains(&two), "{two} pictures in a second with two people");
        put_down(b);
    });
}

/// The window put away, or the words sent, between two pictures: what was due is the last one.
#[test]
fn the_dots_stop_when_the_window_is_put_away_or_nobody_writes() {
    on_big_stack(|| {
        let (mut b, asked) = room_in_front();
        for away in [true, false] {
            writes(&mut b, "Nora");
            assert!(PACED.contains(&asked_in(&mut b, &asked, 1000)));
            asked_in(&mut b, &asked, 15);
            b.frame(|this| if away { this.window_hidden_to_tray = true } else { this.typing_peers.clear() });
            asked_in(&mut b, &asked, 200);
            let after = asked_in(&mut b, &asked, 1000);
            assert!(after <= NOW_AND_THEN, "away: {away}, {after} pictures in a second");
            b.frame(|this| this.window_hidden_to_tray = false);
            asked_in(&mut b, &asked, 50);
        }
        // Back to it: they move again.
        writes(&mut b, "Nora");
        assert!(PACED.contains(&asked_in(&mut b, &asked, 1000)));
        put_down(b);
    });
}

/// A loop written by hand would follow the screen again: they all come from `motion::anim_loop`.
/// Except the bar of the update screen: it slides 144 px in 0.7 s, by steps one would see at this pace, and not for long.
#[test]
fn every_loop_has_its_pace() {
    for loop_ in [motion::anim_typing_loop(), motion::anim_live_pulse(), motion::anim_ring_pulse(), motion::anim_loop(1400)] {
        assert_eq!(loop_.max_fps, Some(motion::LOOP_FPS));
    }
    let mut dirs = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
    let apart = ["ui/motion.rs", "chat_bench/loops.rs", "chrome/updates.rs"];
    let mut read = 0;
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).expect("source folder").flatten() {
            let path = entry.path();
            if path.is_dir() {
                dirs.push(path);
            } else if path.extension().is_some_and(|e| e == "rs") && !apart.iter().any(|a| path.ends_with(a)) {
                let text = std::fs::read_to_string(&path).expect("source file");
                read += 1;
                for by_hand in [".repeat_synced()", ".repeat()", ".repeat_forever()"] {
                    assert!(!text.contains(by_hand), "{}: {by_hand}, use motion::anim_loop", path.display());
                }
            }
        }
    }
    assert!(read > 100, "{read} files read");
}
