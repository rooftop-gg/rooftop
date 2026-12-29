//! The microphone path, on sound cards that exist only here: no real microphone is opened.
#![cfg(target_os = "linux")]

use std::time::{Duration, Instant};
use zenhook_feedback::*;

struct Offline;

impl Transport for Offline {
    fn post(&self, _: Request) -> Result<Response, String> {
        Err("offline".into())
    }
}

fn reach(feedback: &Feedback, mic: Mic) {
    let start = Instant::now();
    while feedback.view().mic != mic {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "never {mic:?}: {:?}",
            feedback.view().mic
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn it_opens_closes_and_says_when_it_cannot() {
    let folder = std::env::temp_dir().join(format!("zf-mic-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let cards = folder.join("alsa.conf");
    let config = Config::new("zf_test", "1", "en", &folder);
    let feedback = Feedback::with(config, Offline, SystemClock::default(), || {});
    // SAFETY: the only test of this binary, before any thread that reads the environment.
    unsafe { std::env::set_var("ALSA_CONFIG_PATH", &cards) };

    std::fs::write(&cards, "").unwrap();
    feedback.dictate(None);
    assert_eq!(feedback.view().mic, Mic::Asking);
    reach(&feedback, Mic::Unavailable);

    std::fs::write(&cards, "pcm.!default { type null }\n").unwrap();
    for _ in 0..2 {
        feedback.dictate(None);
        reach(&feedback, Mic::Listening);
        feedback.close();
        assert_eq!(feedback.view().mic, Mic::Off);
    }
    std::fs::remove_dir_all(folder).unwrap();
}
