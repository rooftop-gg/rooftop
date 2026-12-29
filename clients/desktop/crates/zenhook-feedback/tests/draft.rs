use zenhook_feedback::{BadPicture, Draft, MOST_PICTURES, MOST_TEXT, Picture};

fn picture() -> Picture {
    Picture::from_rgba(2, 1, vec![255, 0, 0, 255, 0, 0, 255, 255]).unwrap()
}

#[test]
fn finals_are_written_in_the_order_said() {
    let mut draft = Draft::default();
    draft.edit("Hello.");
    for turn in 0..3 {
        draft.ended(turn);
    }
    draft.finish(2, Some("three"));
    draft.finish(0, Some("one"));
    assert_eq!(&draft.text()[..draft.live_from()], "Hello. one");
    assert!(!draft.settled());
    draft.finish(1, Some("two"));
    assert_eq!(draft.text(), "Hello. one two three");
    assert_eq!(draft.live_from(), draft.text().len());
    assert!(draft.settled() && draft.spoken());
}

#[test]
fn words_that_never_came_keep_what_was_shown() {
    let mut draft = Draft::default();
    draft.live(0, "the button");
    draft.live(0, "");
    draft.ended(0);
    draft.finish(0, None);
    assert_eq!(draft.text(), "the button");
    // Heard, and nothing was said: the live words were a mistake.
    draft.live(1, "hmm");
    draft.finish(1, Some(""));
    assert_eq!(draft.text(), "the button");
}

#[test]
fn a_live_answer_after_the_final_one_changes_nothing() {
    let mut draft = Draft::default();
    draft.ended(0);
    draft.ended(1);
    draft.finish(1, Some("two"));
    draft.live(1, "tw");
    draft.finish(0, Some("one"));
    assert_eq!(draft.text(), "one two");
}

#[test]
fn typing_before_live_words_keeps_them_live_and_inside_takes_them() {
    let mut draft = Draft::default();
    draft.edit("Bug:");
    draft.live(4, "the menu");
    draft.edit("A bug: the menu");
    draft.live(4, "the menu closes");
    assert_eq!(draft.text(), "A bug: the menu closes");
    // Inside them: nothing more is written for that sentence. The next one is another.
    draft.edit("A bug: the main menu closes");
    draft.live(4, "the menu closes it");
    draft.ended(4);
    assert!(!draft.settled());
    draft.live(5, "always");
    draft.finish(4, Some("the menu closes itself"));
    draft.finish(5, Some("always."));
    assert_eq!(draft.text(), "A bug: the main menu closes always.");
    assert!(draft.settled());
}

#[test]
fn a_sentence_that_ends_late_never_takes_the_words_of_the_next() {
    let mut draft = Draft::default();
    draft.live(0, "one");
    draft.ended(0);
    draft.live(1, "two");
    assert_eq!(draft.text(), "one two");
    draft.finish(0, Some("One."));
    assert_eq!(draft.text(), "One. two");
    draft.ended(1);
    draft.finish(1, None);
    assert_eq!(draft.text(), "One. two");
}

#[test]
fn after_the_panel_opens_again_a_late_sentence_takes_its_own_place() {
    let mut draft = Draft::default();
    draft.edit("Hi.");
    draft.live(0, "the men");
    draft.ended(0);
    draft.ended(1);
    draft.live(2, "gone");
    draft.ended(2);
    draft.reopen();
    assert_eq!(draft.text(), "Hi. the men gone");
    // Typed around: it still finds its place. Changed by the person: it is theirs.
    draft.edit("Hi. the men, on my phone");
    assert!(!draft.settled(), "Send waits for them");
    draft.finish(2, Some("Gone!"));
    draft.finish(0, Some("The menu"));
    assert_eq!(draft.text(), "Hi. The menu, on my phone");
    // No word was shown for this one: it comes last.
    draft.finish(1, Some("Thanks."));
    assert_eq!(draft.text(), "Hi. The menu, on my phone Thanks.");
    assert!(draft.settled());
}

#[test]
fn the_text_stops_where_the_server_would_refuse_it() {
    let mut draft = Draft::default();
    draft.edit(&format!("a{}", "😀".repeat(2000)));
    assert_eq!(
        draft.text().encode_utf16().count(),
        MOST_TEXT - 1,
        "no half character"
    );
    draft.ended(0);
    draft.finish(0, Some("too much"));
    assert_eq!(draft.text().encode_utf16().count(), MOST_TEXT);
}

#[test]
fn six_pictures_and_no_more() {
    let mut draft = Draft::default();
    assert!((0..MOST_PICTURES).all(|_| draft.add(picture())));
    assert!(!draft.add(picture()));
    draft.remove(draft.pictures()[2].id());
    assert_eq!(draft.pictures().len(), MOST_PICTURES - 1);
}

#[test]
fn a_picture_is_a_jpeg_that_fits_in_1600_by_2400() {
    let flat = |w: u32, h: u32| Picture::from_rgba(w, h, vec![200; (w * h * 4) as usize]).unwrap();
    let wide = flat(3200, 100);
    assert_eq!(wide.size(), (1600, 50));
    assert_eq!(flat(100, 4800).size(), (50, 2400));
    assert_eq!(flat(300, 200).size(), (300, 200));
    assert_eq!(&wide.jpeg()[..3], [0xff, 0xd8, 0xff]);
    assert_eq!(wide.rgba().len(), 1600 * 50 * 4);
    // What it wrote is a file it reads.
    assert_eq!(
        Picture::from_file_bytes(wide.jpeg()).unwrap().size(),
        (1600, 50)
    );
}

#[test]
fn a_heavy_picture_loses_quality_and_not_size() {
    let mut seed = 1u32;
    let noise = (0..1600 * 1200 * 4).map(|_| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 24) as u8
    });
    let picture = Picture::from_rgba(1600, 1200, noise.collect()).unwrap();
    // Four characters for three bytes, and the 23 that say what it is.
    let url = 23 + picture.jpeg().len().div_ceil(3) * 4;
    assert!(url <= 1_400_000, "{url}");
    assert!(url > 500_000, "no lower than needed: {url}");
    assert_eq!(picture.size(), (1600, 1200));
}

#[test]
fn what_is_not_a_picture_is_refused() {
    let bad = |w, h, bytes: usize| Picture::from_rgba(w, h, vec![0; bytes]).unwrap_err();
    assert_eq!(bad(0, 4, 0), BadPicture::Size);
    assert_eq!(bad(2, 2, 15), BadPicture::Size);
    assert_eq!(bad(2, 2, 20), BadPicture::Size, "a stride");
    assert_eq!(
        Picture::from_file_bytes(b"GIF89a").unwrap_err(),
        BadPicture::Unreadable
    );
}

#[test]
fn a_picture_of_a_message_never_started_is_taken_again() {
    let mut draft = Draft::default();
    let ids = |d: &Draft| d.pictures().iter().map(Picture::id).collect::<Vec<_>>();
    let (first, second) = (picture(), picture());
    let (a, b) = (first.id(), second.id());
    draft.take(Some(first));
    assert_eq!(ids(&draft), [a]);
    draft.take(Some(second));
    assert_eq!(ids(&draft), [b], "the earlier screen is gone");
    draft.take(None);
    assert!(draft.pictures().is_empty(), "no new one, no stale one");

    // Words, a picture of the person's own, or a first Send make it a message.
    draft.take(Some(picture()));
    draft.edit("Look");
    draft.take(Some(picture()));
    assert_eq!(draft.pictures().len(), 1);
    let kept = ids(&draft);
    draft.edit("");
    draft.leaves();
    draft.take(Some(picture()));
    assert_eq!(ids(&draft), kept);
    let mut theirs = Draft::default();
    theirs.add(picture());
    let own = ids(&theirs);
    theirs.take(Some(picture()));
    assert_eq!(ids(&theirs), own);
}
