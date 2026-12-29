use super::disk::Disk;
use super::*;

const UP: Link = Link { up: true, device: true };
const PLACE_DOWN: Link = Link { up: false, device: true };
const OFFLINE: Link = Link { up: false, device: false };

fn file(name: &str) -> OutFile {
    OutFile::new(name.into(), "image/png".into(), Arc::new(name.as_bytes().to_vec()))
}
fn draft(dm: bool, target: &str, text: &str, files: Vec<OutFile>) -> Draft {
    Draft { dm, place: if dm { String::new() } else { "s1".into() }, target: target.into(), text: text.into(), files, ..Default::default() }
}
fn up(id: &str) -> Up {
    Up { id: id.into(), encrypted: None }
}
fn texts(list: &[Pending]) -> Vec<&str> {
    list.iter().map(|one| one.text.as_str()).collect()
}
fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}
fn state(out: &Outbox, nonce: &str, now: Instant, link: Link) -> LineState {
    out.find(nonce).unwrap().state(now, 1, link)
}

#[test]
fn a_message_waits_for_the_connection_then_goes_once() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(false, "general", "j'arrive", vec![]), 1, false, now);
    assert_eq!(state(&out, &one, now + secs(3600), OFFLINE), LineState::Offline, "offline, it never fails");
    out.connection_back(false, "s1");
    let went = out.due_says(false, "s1", now, 1);
    assert_eq!((went.len(), went[0].nonce.as_str()), (1, one.as_str()));
    assert!(out.due_says(false, "s1", now, 1).is_empty(), "on its way");
    assert!(out.settle(&one) && !out.settle(&one));
}

#[test]
fn a_message_goes_to_its_own_server_only() {
    let mut out = Outbox::default();
    let now = Instant::now();
    out.push(draft(false, "general", "room", vec![]), 1, true, now);
    assert!(out.due_says(false, "s2", now, 1).is_empty(), "another server with a room of the same name");
    assert!(out.of(false, "s2", "general", now, 1, UP).is_empty());
    assert!(out.due_says(true, "", now, 1).is_empty());
    assert_eq!(out.due_says(false, "s1", now, 1).len(), 1);
    out.forget_all();
    assert!(out.all().is_empty());
}

/// Silent, then ours, then not sent, and it still leaves by itself under the same name.
#[test]
fn trouble_is_silent_then_ours_then_not_sent_and_it_still_leaves() {
    let mut out = Outbox::default();
    let t0 = Instant::now();
    let one = out.push(draft(true, "f", "regarde", vec![file("a.png")]), 1, true, t0);
    assert!(out.due_says(true, "", t0, 1).is_empty(), "its file first");
    let mut now = t0;
    let mut tries = 0;
    while now < t0 + secs(120) {
        for (nonce, file) in out.due_uploads(true, "", now, 1) {
            assert_eq!(nonce, one);
            tries += 1;
            out.upload_failed(&nonce, &file.key, now, now);
        }
        let expected = match now.duration_since(t0).as_secs() {
            0..10 => LineState::Sending,
            10..60 => LineState::Ours,
            _ => LineState::NotSent,
        };
        assert_eq!(state(&out, &one, now, UP), expected, "{:?}", now.duration_since(t0));
        now += secs(1);
    }
    assert!((6..=10).contains(&tries), "2, 4, 8… and never a storm: {tries}");
    now += secs(60);
    let (nonce, file) = out.due_uploads(true, "", now, 1).remove(0);
    out.upload_done(&nonce, &file.key, up("f1"));
    assert_eq!(state(&out, &one, now, UP), LineState::Sending);
    let went = out.due_says(true, "", now, 1);
    assert_eq!((went[0].nonce.as_str(), went[0].files[0].up.as_ref().unwrap().id.as_str()), (one.as_str(), "f1"));
}

#[test]
fn waits_double_up_to_a_minute_and_never_fall_together() {
    let full: Vec<u64> = (1..=8).map(|n| wait_after(n, 1.0).as_secs()).collect();
    assert_eq!(full, [2, 4, 8, 16, 32, 60, 60, 60]);
    assert_eq!(wait_after(3, 0.0), secs(4), "half at least");
    let drawn: std::collections::HashSet<_> = (0..50).map(|_| wait_after(6, draw())).collect();
    assert!(drawn.len() > 40 && drawn.iter().all(|wait| (secs(30)..=secs(60)).contains(wait)));
}

#[test]
fn a_connection_back_or_a_tap_goes_at_once() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(false, "g", "", vec![file("a")]), 1, true, now);
    let fail = |out: &mut Outbox| {
        let (nonce, file) = out.due_uploads(false, "s1", now, 1).remove(0);
        out.upload_failed(&nonce, &file.key, now, now);
        assert!(out.due_uploads(false, "s1", now, 1).is_empty(), "it sits its wait out");
    };
    fail(&mut out);
    out.connection_back(false, "s1");
    fail(&mut out);
    out.again();
    fail(&mut out);
    out.retry(&one, 1);
    assert_eq!(out.due_uploads(false, "s1", now, 1).len(), 1);
}

#[test]
fn after_a_day_it_waits_for_a_tap() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(true, "f", "hier", vec![]), 1, false, now);
    let late = ALONE_MS + 10;
    out.connection_back(true, "");
    assert!(out.due_says(true, "", now, late).is_empty());
    assert_eq!(out.of(true, "", "f", now, late, UP)[0].state, LineState::NotSent);
    out.retry(&one, late);
    assert_eq!(out.due_says(true, "", now, late).len(), 1);
}

/// The file is refused, the others go up, the message waits. That file taken off, the rest leaves.
#[test]
fn a_refused_file_is_taken_off_and_the_rest_leaves() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(false, "g", "", vec![file("bad"), file("good")]), 1, true, now);
    let next = out.push(draft(false, "g", "la suite", vec![]), 2, true, now);
    let going = out.due_uploads(false, "s1", now, 1);
    out.upload_refused(&one, &going[0].1.key, "malware");
    out.upload_done(&one, &going[1].1.key, up("f2"));
    assert_eq!(state(&out, &one, now, UP), LineState::Refused);
    assert_eq!(out.due_says(false, "s1", now, 1)[0].nonce, next, "the next one is not held");
    out.connection_back(false, "s1");
    out.retry(&one, 1);
    assert!(out.due_uploads(false, "s1", now + secs(600), 1).is_empty(), "never sent again");
    out.remove_file(&one, &going[0].1.key);
    let went = out.due_says(false, "s1", now, 1);
    assert!(went.iter().any(|sent| sent.nonce == one && sent.files.len() == 1));
    // Alone, without a word: nothing is left to send.
    let alone = out.push(draft(false, "g", "", vec![file("bad")]), 1, true, now);
    let key = out.find(&alone).unwrap().files[0].key.clone();
    out.remove_file(&alone, &key);
    assert!(out.find(&alone).is_none());
}

#[test]
fn messages_with_files_leave_in_order_ten_seconds_at_most_and_a_text_waits_for_none() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let film = out.push(draft(false, "g", "film", vec![file("a")]), 1, true, now);
    let photo = out.push(draft(false, "g", "photo", vec![file("b")]), 2, true, now);
    out.push(draft(false, "g", "un", vec![]), 3, true, now);
    out.push(draft(false, "g", "deux", vec![]), 4, true, now);
    assert_eq!(texts(&out.due_says(false, "s1", now, 1)), ["un", "deux"], "texts wait for no file");
    let keys: Vec<_> = out.due_uploads(false, "s1", now, 1).into_iter().map(|(_, file)| file.key).collect();
    out.upload_done(&photo, &keys[1], up("f2"));
    assert!(out.due_says(false, "s1", now, 1).is_empty(), "the photo stays behind the film");
    out.upload_failed(&film, &keys[0], now, now);
    assert!(out.due_says(false, "s1", now + secs(9), 1).is_empty());
    assert_eq!(texts(&out.due_says(false, "s1", now + SILENT, 1)), ["photo"], "stuck for 10 s: it holds nothing");
}

#[test]
fn a_message_is_there_while_its_file_is_read_and_leaves_with_it() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(Draft { reading: vec![7], ..draft(false, "g", "photo", vec![]) }, 1, true, now);
    assert!(out.reads(7) && out.due_says(false, "s1", now, 1).is_empty(), "never without its file");
    assert_eq!(out.files_read(7, vec![file("a")]), Some(one.clone()));
    let (_, going) = out.due_uploads(false, "s1", now, 1).remove(0);
    out.upload_done(&one, &going.key, up("f1"));
    assert_eq!(texts(&out.due_says(false, "s1", now, 1)), ["photo"]);

    let empty = out.push(Draft { reading: vec![8], ..draft(false, "g", "", vec![]) }, 2, true, now);
    out.files_read(8, vec![]);
    assert!(out.find(&empty).is_none(), "nothing could be read, nothing to send");
}

#[test]
fn no_answer_is_said_again_and_a_refusal_waits_for_a_tap() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(Draft { reply: Some(4), quiet: true, ..draft(true, "f", "tu viens ?", vec![file("a")]) }, 1, true, now);
    let (_, going) = out.due_uploads(true, "", now, 1).remove(0);
    out.upload_done(&one, &going.key, up("f1"));
    assert_eq!(out.due_says(true, "", now, 1)[0].reply, Some(4));
    let late = now + SEND_WAIT;
    out.tick(late);
    assert!(out.due_says(true, "", late, 1).is_empty());
    let again = out.due_says(true, "", late + secs(2), 1);
    assert_eq!((again[0].nonce.as_str(), again[0].quiet), (one.as_str(), true), "the same name: written once");
    assert!(out.refuse(&one, Some("slow_down".into()), Some(5)));
    assert_eq!(out.find(&one).unwrap().failure_info(), Some((Some("slow_down"), Some(5))));
    assert_eq!(state(&out, &one, late, UP), LineState::NotSent);
    out.connection_back(true, "");
    assert!(out.due_says(true, "", late + secs(600), 1).is_empty());
    out.retry(&one, 1);
    assert_eq!(out.find(&one).unwrap().failure_info(), None, "retry clears refusal reason");
    assert!(out.due_uploads(true, "", late, 1).is_empty(), "its file is there already");
    assert_eq!(out.due_says(true, "", late, 1).len(), 1);
    out.refuse(&one, None, None);
    out.retry(&one, 1);
    assert_eq!(out.due_uploads(true, "", late, 1).len(), 1, "refused twice: the server may have lost the file");
}

#[test]
fn a_cut_is_told_once_it_lasts_and_a_server_alone_down_is_ours() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(false, "g", "a", vec![]), 1, true, now);
    out.due_says(false, "s1", now, 1);
    out.connection_lost(false, "s1", now);
    assert_eq!(state(&out, &one, now + secs(1), OFFLINE), LineState::Sending);
    assert_eq!(state(&out, &one, now + secs(300), OFFLINE), LineState::Offline);
    assert_eq!(state(&out, &one, now + secs(12), PLACE_DOWN), LineState::Ours);
    assert_eq!(state(&out, &one, now + secs(70), PLACE_DOWN), LineState::NotSent);
}

#[test]
fn two_files_at_once_at_most_and_their_progress_is_one() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(false, "g", "", vec![file("aa"), file("bb"), file("cc")]), 1, true, now);
    let going = out.due_uploads(false, "s1", now, 1);
    assert_eq!(going.len(), 2);
    out.upload_done(&one, &going[0].1.key, up("f"));
    out.upload_moves(&one, &going[1].1.key, 50);
    assert_eq!(out.find(&one).unwrap().percent(), 50);
    assert_eq!(out.due_uploads(false, "s1", now, 1).len(), 1);
}

#[test]
fn a_conversation_encrypted_meanwhile_sends_its_files_again() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let one = out.push(draft(true, "f", "", vec![file("a")]), 1, true, now);
    let (_, going) = out.due_uploads(true, "", now, 1).remove(0);
    out.upload_done(&one, &going.key, up("clear"));
    out.due_says(true, "", now, 1);
    out.seal_again(&one);
    assert!(out.find(&one).unwrap().sealed && out.due_says(true, "", now, 1).is_empty());
    assert_eq!(out.due_uploads(true, "", now, 1).len(), 1);
}

fn on_disk(root: &std::path::Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut todo = vec![root.to_path_buf()];
    while let Some(dir) = todo.pop() {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.path().is_dir() { todo.push(entry.path()) } else { out.push((entry.file_name().to_string_lossy().into_owned(), std::fs::read(entry.path()).unwrap())) }
        }
    }
    out
}

fn throwaway(name: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("rooftop-outbox-{name}-{}", new_nonce()))
}

/// Written, the app closed, opened again: the same message, its file, its nonce. Nothing in clear meanwhile, nothing for
/// another account, and nothing at all once signed out.
#[test]
fn a_restart_loses_nothing_and_the_disk_tells_nothing() {
    let root = throwaway("restart");
    let now = Instant::now();
    let mut out = Outbox::default();
    let secret = OutFile { spoiler: true, alt: Some("ALT-SECRET".into()), width: 40, height: 30, ..file("BYTES-SECRET") };
    let one = out.push(Draft { sealed: true, reply: Some(7), ..draft(true, "f", "WORDS-SECRET", vec![secret, file("deux")]) }, 1000, true, now);
    let gone = out.push(draft(false, "g", "écrit", vec![file("trois")]), 1000, true, now);
    let mut disk = Disk::open(root.clone());
    disk.save("ada-lovelace", out.all());
    let (_, going) = out.due_uploads(true, "", now, 1000).remove(0);
    out.upload_done(&one, &going.key, up("f1"));
    out.settle(&gone);
    disk.save("ada-lovelace", out.all());
    disk.flush();
    let files = on_disk(&root);
    assert_eq!(files.iter().filter(|(name, _)| name.starts_with("f-")).count(), 2, "the file of the message written is gone");
    for (name, bytes) in &files {
        for word in ["SECRET", "ada-lovelace"] {
            assert!(!bytes.windows(word.len()).any(|w| w == word.as_bytes()), "{word} in clear in {name}");
        }
        assert!(!name.contains("SECRET"));
    }

    let disk = Disk::open(root.clone());
    assert!(disk.reader("ben", 2000)().is_empty(), "another account");
    assert!(disk.reader("ada-lovelace", 1000 + 31 * ALONE_MS)().is_empty(), "a month later");
    let mut back = Outbox::default();
    let newer = back.push(draft(true, "f", "après", vec![]), 3000, true, now);
    back.restore(disk.reader("ada-lovelace", 2000)());
    back.restore(disk.reader("ada-lovelace", 2000)());
    assert_eq!(back.all().iter().map(|one| one.nonce.as_str()).collect::<Vec<_>>(), [one.as_str(), newer.as_str()], "in order, once");
    let first = back.find(&one).unwrap();
    assert_eq!((first.text.as_str(), first.sealed, first.reply, first.files.len()), ("WORDS-SECRET", true, Some(7), 2));
    assert_eq!((first.files[0].bytes.as_slice(), first.files[0].spoiler, first.files[0].alt.as_deref(), first.files[0].width), (&b"BYTES-SECRET"[..], true, Some("ALT-SECRET"), 40));
    assert_eq!(first.files[0].up, Some(up("f1")), "not sent twice");
    assert_eq!(back.due_uploads(true, "", now, 2000).len(), 1);

    let mut disk = disk;
    disk.wipe();
    assert!(on_disk(&root).is_empty() && disk.reader("ada-lovelace", 2000)().is_empty(), "signed out");
}

#[test]
fn an_empty_queue_leaves_no_folder_and_a_message_too_many_stays_in_memory() {
    let root = throwaway("bounds");
    let mut disk = Disk::open(root.clone());
    let mut out = Outbox::default();
    for n in 0..disk::MAX_MESSAGES + 5 {
        out.push(draft(false, "g", &format!("{n}"), vec![]), 1, true, Instant::now());
    }
    disk.save("ada-lovelace", out.all());
    disk.flush();
    assert_eq!(disk.reader("ada-lovelace", 1)().len(), disk::MAX_MESSAGES);
    out.forget_all();
    disk.save("ada-lovelace", out.all());
    disk.flush();
    assert_eq!(on_disk(&root).iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["key"]);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn server_switch_normalizes_urls_and_never_resends_to_another_server() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let a_msg = out.push(
        Draft {
            dm: false,
            place: "https://Alpha.Rooftop.gg/".into(),
            owner: "m-a".into(),
            target: "general".into(),
            text: "hello alpha".into(),
            ..Default::default()
        },
        1_000,
        false,
        now,
    );
    assert_eq!(out.of(false, "https://ALPHA.rooftop.gg", "general", now, 1_000, UP).len(), 1);
    assert!(out.of(false, "https://beta.rooftop.gg", "general", now, 1_000, UP).is_empty());
    out.connection_lost(false, "https://alpha.rooftop.gg/", now + secs(2));
    assert!(out.due_says(false, "https://beta.rooftop.gg", now + secs(3), 4_000).is_empty());
    out.connection_back(false, "https://alpha.rooftop.gg");
    let resent = out.due_says(false, "https://ALPHA.rooftop.gg/", now + secs(10), 11_000);
    assert_eq!(resent.len(), 1);
    assert_eq!((resent[0].nonce.as_str(), resent[0].text.as_str()), (a_msg.as_str(), "hello alpha"));
}

#[test]
fn prune_channels_marks_missing_forbidden_and_prune_wrong_owner_is_scoped() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let ch_set = |ids: &[&str]| ids.iter().map(|s| (*s).to_string()).collect::<HashSet<_>>();
    let keep = out.push(
        Draft { place: "https://alpha.rooftop.gg".into(), owner: "m1".into(), target: "c1".into(), text: "keep".into(), ..Default::default() },
        1_000,
        false,
        now,
    );
    let hidden = out.push(
        Draft { place: "https://alpha.rooftop.gg".into(), owner: "m1".into(), target: "c-hidden".into(), text: "never lose me".into(), ..Default::default() },
        1_200,
        false,
        now,
    );
    let wrong_owner = out.push(
        Draft { place: "https://alpha.rooftop.gg".into(), owner: "m-other".into(), target: "c1".into(), text: "other".into(), ..Default::default() },
        1_300,
        false,
        now,
    );
    let other_srv = out.push(
        Draft { place: "https://beta.rooftop.gg".into(), owner: "m-other".into(), target: "c-hidden".into(), text: "beta".into(), ..Default::default() },
        1_400,
        false,
        now,
    );

    assert!(out.prune_wrong_owner(false, "https://alpha.rooftop.gg/", "m1"));
    assert!(out.find(&wrong_owner).is_none());
    assert!(out.find(&other_srv).is_some(), "other server untouched");
    assert!(out.prune_channels("https://alpha.rooftop.gg", &ch_set(&["c1"])));
    assert!(!out.prune_channels("https://alpha.rooftop.gg", &ch_set(&["c1"])), "idempotent");
    let hidden_item = out.of(false, "https://alpha.rooftop.gg", "c-hidden", now, 2_000, UP);
    assert_eq!(hidden_item.len(), 1);
    assert_eq!(hidden_item[0].nonce, hidden);
    assert_eq!(hidden_item[0].text, "never lose me");
    assert_eq!(hidden_item[0].state, LineState::NotSent);
    assert_eq!(hidden_item[0].failure_info(), Some((Some("forbidden"), None)));
    assert_eq!(out.due_says(false, "https://alpha.rooftop.gg", now, 2_000).iter().map(|p| p.nonce.as_str()).collect::<Vec<_>>(), [keep.as_str()]);
    assert_eq!(out.of(false, "https://beta.rooftop.gg", "c-hidden", now, 2_000, UP)[0].state, LineState::Sending);
}

#[test]
fn cap_evicts_oldest_refused_first_then_oldest_overall() {
    let mut out = Outbox::default();
    let now = Instant::now();
    let base_ms = 1_800_000_000_000u64;
    let oldest_sending = out.push(draft(true, "f1", "s0", vec![]), base_ms, false, now);
    for i in 1..199u64 {
        out.push(draft(true, "f1", &format!("s{i}"), vec![]), base_ms + i, false, now);
    }
    let fail_old = out.push(draft(true, "f1", "f-old", vec![]), base_ms + 500, false, now);
    out.refuse(&fail_old, Some("bad".into()), None);
    assert_eq!(out.len(), MAX_OUTBOX_ITEMS);

    let newest = out.push(draft(true, "f1", "s-new", vec![]), base_ms + 600, false, now);
    assert_eq!(out.len(), MAX_OUTBOX_ITEMS);
    assert!(out.find(&fail_old).is_none(), "oldest refused evicted first");
    assert!(out.find(&oldest_sending).is_some(), "sending item preserved over refused");
    assert!(out.find(&newest).is_some());

    let extra = out.push(draft(true, "f1", "s-extra", vec![]), base_ms + 700, false, now);
    assert_eq!(out.len(), MAX_OUTBOX_ITEMS);
    assert!(out.find(&oldest_sending).is_none(), "oldest overall evicted when no refused remain");
    assert!(out.find(&extra).is_some());
}

#[test]
fn pace_at_staggers_reconnect_burst_in_order() {
    let mut out = Outbox::default();
    let t0 = Instant::now();
    let mut nonces = Vec::new();
    for i in 0..7u64 {
        nonces.push(out.push(draft(false, "g", &format!("m{i}"), vec![]), 1_000 + i, false, t0));
    }
    out.connection_back(false, "s1");
    let due = out.due_says(false, "s1", t0, 2_000);
    assert_eq!(due.len(), 7);
    for (idx, one) in due.into_iter().enumerate().skip(OUTBOX_RESEND_BURST) {
        let delay = Duration::from_millis(OUTBOX_RESEND_PACE_MS * (idx - OUTBOX_RESEND_BURST + 1) as u64);
        out.pace_at(&one.nonce, t0 + delay);
    }
    assert!(out.due_says(false, "s1", t0 + Duration::from_millis(50), 2_050).is_empty());
    let fifth = out.due_says(false, "s1", t0 + Duration::from_millis(80), 2_080);
    assert_eq!(fifth.iter().map(|p| p.nonce.as_str()).collect::<Vec<_>>(), [nonces[5].as_str()]);
    let sixth = out.due_says(false, "s1", t0 + Duration::from_millis(160), 2_160);
    assert_eq!(sixth.iter().map(|p| p.nonce.as_str()).collect::<Vec<_>>(), [nonces[6].as_str()]);
}

#[test]
fn disk_roundtrips_refusal_code_wait_and_metadata_without_plaintext_leak() {
    let root = throwaway("refusal-meta");
    let now = Instant::now();
    let mut out = Outbox::default();
    let one = out.push(
        Draft {
            dm: true,
            owner: "u1".into(),
            target: "f1".into(),
            text: "TOP_SECRET_REFUSED".into(),
            sealed: true,
            ..Default::default()
        },
        1_000,
        true,
        now,
    );
    out.refuse(&one, Some("slow_down".into()), Some(12));
    let mut disk = Disk::open(root.clone());
    disk.save("ada", out.all());
    disk.flush();
    for (name, bytes) in on_disk(&root) {
        for word in ["TOP_SECRET_REFUSED", "slow_down"] {
            assert!(!bytes.windows(word.len()).any(|w| w == word.as_bytes()), "{word} in clear in {name}");
        }
    }
    let back = disk.reader("ada", 2_000)();
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].owner, "u1");
    assert_eq!(back[0].failure_info(), Some((Some("slow_down"), Some(12))));
    let _ = std::fs::remove_dir_all(root);
}
