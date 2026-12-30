//! Real crashes, each in a process of its own, and what the next launch finds of them.
#![cfg(unix)]
use rooftop_core::crash_guard::{self, PendingCrash, SESSION_ALIVE_FILE};
use rooftop_core::rate::{ExitKind, PendingExit};
use std::{path::PathBuf, process::Command, sync::Once, time::Instant};

const KIND: &str = "ROOFTOP_TEST_CRASH";

#[inline(never)]
fn dig(depth: u64) -> u64 {
    let room = std::hint::black_box([depth; 64]);
    if depth == u64::MAX { 0 } else { dig(depth + 1) + room[(depth % 64) as usize] }
}

extern "C" fn called_from_c() {
    panic!("said by the panic");
}

/// Not a test: the process that crashes, started by the ones below.
#[test]
#[ignore = "started by the other tests"]
fn crashes() {
    let Ok(kind) = std::env::var(KIND) else { return };
    // No core file on the machine that runs the tests.
    let none = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    unsafe { libc::setrlimit(libc::RLIMIT_CORE, &none) };
    crash_guard::init_runtime_session("3910");
    // As the app does: the first panic only.
    static ONCE: Once = Once::new();
    std::panic::set_hook(Box::new(|info| {
        let said = info.payload().downcast_ref::<&str>().copied().unwrap_or("panic").to_string();
        ONCE.call_once(|| crash_guard::persist_panic(&said));
    }));
    match kind.as_str() {
        "overflow" => {
            std::hint::black_box(dig(0));
        }
        "panic_in_c" => called_from_c(),
        "abort" => std::process::abort(),
        // Ended from outside at three moments of a quit, and after a sign-out that took its place.
        "quit_waits" | "quit_tears_down" | "quit_updates" | "signed_out" => {
            let exit = PendingExit::new(ExitKind::Quit, 1, Instant::now());
            if kind != "quit_waits" {
                exit.end(kind == "quit_updates");
            }
            if kind != "signed_out" {
                crash_guard::note_closing();
            }
            unsafe { libc::raise(libc::SIGKILL) };
        }
        other => panic!("unknown crash {other}"),
    }
}

fn crash(kind: &str) -> PendingCrash {
    report_after(kind).expect("a report")
}

fn report_after(kind: &str) -> Option<PendingCrash> {
    let home: PathBuf = std::env::temp_dir().join(format!("rooftop-crash-{kind}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    let ended = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "crashes", "--ignored"])
        .env(KIND, kind)
        .env("ROOFTOP_CONFIG_DIR", &home)
        .output()
        .unwrap();
    assert!(!ended.status.success());
    let dir = home.join("rooftop-native");
    let now = crash_guard::now_epoch_secs();
    crash_guard::init_session_in(&dir, "3911", "rust-linux-x86_64", now);
    assert!(dir.join(SESSION_ALIVE_FILE).exists());
    let found = crash_guard::read_valid_pending_crash(&dir, now);
    let _ = std::fs::remove_dir_all(&home);
    found
}

#[test]
fn a_full_stack_is_a_crash_not_a_dirty_exit() {
    let found = crash("overflow");
    assert_eq!(found.where_tag, "native_crash", "{found:?}");
    assert!(["sig=11 ", "sig=7 ", "sig=10 "].iter().any(|s| found.message.starts_with(s)), "{found:?}");
}

#[test]
fn a_panic_in_a_function_called_from_c_keeps_its_words() {
    let found = crash("panic_in_c");
    assert_eq!((found.where_tag.as_str(), found.message.as_str()), ("panic", "said by the panic"));
}

#[test]
fn an_abort_without_a_panic_is_still_told() {
    let found = crash("abort");
    assert_eq!(found.where_tag, "native_crash");
    assert!(found.message.starts_with("sig=6 "), "{found:?}");
}

#[test]
fn a_quit_is_no_crash_while_it_waits_and_is_one_again_once_it_goes_on() {
    assert_eq!(report_after("quit_waits"), None);
    assert_eq!(report_after("quit_updates"), None, "the installer ends it");
    let stuck = crash("quit_tears_down");
    assert!(stuck.message.contains("end=closing "), "{stuck:?}");
    let stayed = crash("signed_out");
    assert!(stayed.message.contains("end=running "), "{stayed:?}");
}
