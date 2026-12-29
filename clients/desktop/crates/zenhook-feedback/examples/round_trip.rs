//! One feedback against a running server, as an app does it, sound included.
//!
//!     cargo run --example round_trip -- http://localhost:3000 zf_YOUR_KEY [voice.wav]
//!
//! It files one feedback under that key. The WAV is 16-bit mono; without one, a tone stands in.

use std::time::{Duration, Instant};
use zenhook_feedback::{Config, Context, Feedback, Mic, Picture, Progress, View};

fn wait(feedback: &Feedback, what: &str, ready: impl Fn(&View) -> bool) -> View {
    let start = Instant::now();
    loop {
        let view = feedback.view();
        if ready(&view) {
            println!("{what}: ok after {} ms", start.elapsed().as_millis());
            return view;
        }
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "{what}: never, {view:?}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn voice(path: Option<String>) -> (u32, Vec<f32>) {
    let Some(path) = path else {
        let tone = |i: u32| (i as f32 * 0.03).sin() * 0.2;
        return (48_000, (0..96_000).map(tone).collect());
    };
    let wav = std::fs::read(path).expect("the WAV opens");
    let rate = u32::from_le_bytes(wav[24..28].try_into().unwrap());
    let sample = |b: &[u8]| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0;
    (
        rate,
        wav[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| sample(b))
            .collect(),
    )
}

fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(server), Some(key)) = (args.next(), args.next()) else {
        panic!("give the server and the key");
    };
    let (rate, voice) = voice(args.next());
    let folder = std::env::temp_dir().join(format!("round-trip-{}", std::process::id()));
    let mut config = Config::new(&key, "1.0.0", "en", &folder);
    config.server = server;
    let feedback = Feedback::new(config, || {});

    let frame = (0..640 * 360).flat_map(|i| [(i % 640 / 3) as u8, (i / 640) as u8, 90, 255]);
    feedback.open(Some(Picture::from_rgba(640, 360, frame.collect()).unwrap()));

    // Said in real time, then a silence.
    let sound = feedback
        .dictate_from(rate, 1)
        .expect("no dictation is running");
    wait(&feedback, "listening", |v| v.mic == Mic::Listening);
    let block = rate as usize / 100;
    let mut shown = String::new();
    let start = Instant::now();
    let silence = vec![0.0; rate as usize];
    for (i, samples) in voice.chunks(block).chain(silence.chunks(block)).enumerate() {
        sound.push(samples);
        let next = Duration::from_millis(10 * (i as u64 + 1));
        std::thread::sleep(next.saturating_sub(start.elapsed()));
        let view = feedback.view();
        if view.text != shown {
            shown = view.text;
            let live = &shown[view.live_from..];
            println!(
                "  {:>5} ms, live {live:?} in {shown:?}",
                start.elapsed().as_millis()
            );
        }
    }
    drop(sound);
    wait(&feedback, "microphone off", |v| v.mic == Mic::Off);

    feedback.send(Context {
        view: "example".into(),
        ..Context::default()
    });
    let view = wait(&feedback, "sent", |v| v.sending != Progress::Busy);
    assert_eq!(view.sending, Progress::Done);
    wait(&feedback, "read back", |v| {
        v.items.as_ref().is_some_and(|i| !i.is_empty())
    });

    let id = feedback.view().items.unwrap()[0].id.clone();
    feedback.reply(&id, "One more thing.");
    let done = |v: &View| matches!(v.replying, Some((_, Progress::Done)));
    wait(&feedback, "replied", done);
    let has = |v: &View| v.items.as_ref().is_some_and(|i| !i[0].messages.is_empty());
    let view = wait(&feedback, "reply read back", has);
    println!("{:#?}", view.items.unwrap());
    std::fs::remove_dir_all(folder).unwrap();
}
