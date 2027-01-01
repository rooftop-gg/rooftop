//! A Mac whose screen goes off, or is locked, while it is shared: the share waits with the pause picture, then goes on.
//! It turns off the screen of the Mac it runs on, and on again: asked for by name, never with the others. The terminal
//! it runs from must be allowed to record the screen.
//!   cargo test -p rooftop-rtc --test mac_screen_off -- --ignored --nocapture
//! ROOFTOP_SCREEN_BACK: what wakes the screen, a shell command, for a Mac that asks for its password.
#![cfg(target_os = "macos")]

use livekit::webrtc::video_source::{VideoResolution, native::NativeVideoSource};
use rooftop_core::screen_quality::Choice;
use rooftop_rtc::video::{DecodedVideoFrame, VideoStats, start_screen_capture};
use std::{
    process::Command,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

const SOON: Duration = Duration::from_secs(20);
/// The plate of the pause sign, as the app draws it.
const PLATE: f32 = 12.0;

fn run(command: &str) {
    let done = Command::new("/bin/sh").args(["-c", command]).status();
    assert!(done.is_ok_and(|status| status.success()), "`{command}` failed");
}

/// How light the picture is in the middle, where the pause sign is drawn, and in a corner, where it never is.
fn light(picture: &DecodedVideoFrame) -> (f32, f32) {
    let size = picture.image.size(0);
    let (w, h) = (size.width.0 as usize, size.height.0 as usize);
    let pixels = picture.image.as_bytes(0).expect("a picture has its pixels");
    let mean = |left: usize, top: usize, width: usize, height: usize| {
        let sum: u64 = (top..top + height)
            .flat_map(|y| (left..left + width).map(move |x| (y * w + x) * 4))
            .map(|at| pixels[at..at + 3].iter().map(|c| *c as u64).sum::<u64>())
            .sum();
        sum as f32 / (width * height * 3) as f32
    };
    // The top left corner of the sign's plate, without its bars: dark whatever the screen shows.
    let plate = w.min(h) / 5;
    let corner = plate / 10;
    (mean((w - plate) / 2 + 2, (h - plate) / 2 + 2, corner, corner), mean(w / 20, h / 2, w / 10, h / 10))
}

/// Keeps what is waiting for the app drawn, as the app does, and gives the last one.
fn last(pictures: &mut UnboundedReceiver<DecodedVideoFrame>, stats: &VideoStats) -> (usize, Option<DecodedVideoFrame>) {
    let (mut count, mut last) = (0, None);
    while let Ok(picture) = pictures.try_recv() {
        stats.release_local_preview_slot();
        count += 1;
        last = Some(picture);
    }
    (count, last)
}

#[test]
#[ignore = "turns off the screen of the Mac it runs on"]
fn a_share_waits_for_a_screen_that_is_off_and_goes_on_after() {
    let back = std::env::var("ROOFTOP_SCREEN_BACK").unwrap_or_else(|_| "caffeinate -u -t 1".into());
    let runtime = tokio::runtime::Runtime::new().expect("a runtime");
    let _inside = runtime.enter();
    let stats = VideoStats::new();
    let (picture_tx, mut pictures) = unbounded_channel();
    let (error_tx, mut errors) = unbounded_channel();
    let source = NativeVideoSource::new(VideoResolution { width: 1280, height: 720 }, true);
    let share = start_screen_capture(
        source,
        "me".into(),
        "Me".into(),
        None,
        false,
        None,
        Choice { size: 720, fps: 30 },
        true,
        false,
        true,
        stats.clone(),
        picture_tx,
        Some(error_tx),
    );
    let mut wait_for = |what: &str, is: &mut dyn FnMut(&DecodedVideoFrame) -> bool| {
        let (since, mut got, mut seen) = (Instant::now(), 0, None);
        loop {
            let (count, picture) = last(&mut pictures, &stats);
            got += count;
            if let Some(picture) = picture {
                seen = Some(light(&picture));
                if is(&picture) {
                    return (since.elapsed(), light(&picture));
                }
            }
            assert_eq!(errors.try_recv().ok(), None, "{what}: the share ended");
            assert!(since.elapsed() < SOON, "{what}: not within {SOON:?}, {got} pictures, the last one {seen:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let away = || stats.source_away.load(Ordering::Relaxed);

    let (_, (middle, side)) = wait_for("the first picture", &mut |_| !away());
    println!("shared: light {middle:.0} in the middle, {side:.0} on the side");
    assert!(side > 8.0, "the screen is black: is this terminal allowed to record it?");
    assert!((middle - PLATE).abs() > 12.0, "the middle of this screen is as dark as the pause sign: nothing to compare");

    for turn in 1..=3 {
        run("pmset displaysleepnow");
        let (took, (paused, still)) = wait_for("the pause", &mut |_| away());
        println!("turn {turn}, off: paused in {} ms, light {paused:.0} in the middle, {still:.0} on the side", took.as_millis());
        assert!((paused - PLATE).abs() < 4.0, "no pause sign on the picture");
        assert!((still - side).abs() < 12.0, "the last picture is no longer behind the sign");
        // Long enough for the capture to end by itself, as it does a few seconds after the screen.
        std::thread::sleep(Duration::from_secs(5));
        assert!(away(), "the share left its pause with the screen still off");

        run(&back);
        let (took, (again, _)) = wait_for("the return", &mut |picture| !away() && (light(picture).0 - middle).abs() < 8.0);
        println!("turn {turn}, back: in {} ms, light {again:.0} in the middle", took.as_millis());
        let sent = stats.outbound_frames.load(Ordering::Relaxed);
        wait_for("the pictures after", &mut |_| stats.outbound_frames.load(Ordering::Relaxed) > sent + 10);
    }
    // And it never comes to that by itself during a film: the share holds the screen on, until it ends.
    let held = || {
        let said = Command::new("pmset").args(["-g", "assertions"]).output().expect("pmset");
        String::from_utf8_lossy(&said.stdout).contains("Rooftop is sharing")
    };
    assert!(held(), "the screen may go off by itself during a share");
    runtime.block_on(share.stop_async());
    assert!(!held(), "the screen is still held on after the share");
}
