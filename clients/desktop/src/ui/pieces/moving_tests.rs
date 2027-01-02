use super::*;
use gpui::{Context, InteractiveElement, ParentElement, Render, TestApp, TestAppWindow, div, px};

const STEP: Duration = Duration::from_millis(5);

fn film_of(count: usize, ms: u32) -> Arc<RenderImage> {
    let frame = || image::Frame::from_parts(image::RgbaImage::new(4, 4), 0, 0, image::Delay::from_numer_denom_ms(ms, 1));
    Arc::new(RenderImage::new((0..count).map(|_| frame()).collect::<Vec<_>>()))
}

struct Wall {
    pictures: Vec<Arc<RenderImage>>,
    drawn: u32,
}

impl Render for Wall {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.drawn += 1;
        div().id("wall").size_full().children(
            self.pictures.iter().enumerate().map(|(i, p)| moving_img(("picture", i), p.clone()).w(px(20.)).h(px(20.))),
        )
    }
}

fn wall(app: &mut TestApp, pictures: Vec<Arc<RenderImage>>) -> TestAppWindow<Wall> {
    let mut window = app.open_window(|_, _| Wall { pictures, drawn: 0 });
    window.activate();
    window.draw();
    window
}

/// How often the wall is drawn while `ms` go by, by a screen that draws only what is asked for.
fn drawn_in(app: &mut TestApp, window: &mut TestAppWindow<Wall>, ms: u64) -> u32 {
    let before = window.read(|w, _| w.drawn);
    for _ in 0..ms / STEP.as_millis() as u64 {
        app.advance_clock(STEP);
        window.update(|_, window, cx| {
            window.simulate_next_frame(cx);
        });
        window.draw();
    }
    window.read(|w, _| w.drawn) - before
}

/// The one asked for by hand in `show`.
fn show(window: &mut TestAppWindow<Wall>, pictures: Vec<Arc<RenderImage>>) {
    window.update(|w, _, cx| {
        w.pictures = pictures;
        cx.notify();
    });
    window.draw();
}

#[test]
fn a_gif_has_the_window_drawn_once_for_each_of_its_images() {
    let mut app = TestApp::new();
    for (ms, wanted) in [(100, 9..=11), (40, 24..=26)] {
        let mut window = wall(&mut app, vec![film_of(7, ms)]);
        let drawn = drawn_in(&mut app, &mut window, 1000);
        assert!(wanted.contains(&drawn), "{drawn} drawings in a second for an image every {ms} ms");
    }
}

#[test]
fn a_still_picture_asks_for_nothing() {
    let mut app = TestApp::new();
    let mut window = wall(&mut app, vec![film_of(1, 100), film_of(0, 100)]);
    assert_eq!(drawn_in(&mut app, &mut window, 1000), 0);
}

/// Each came at its own moment, at its own pace: they still share the beat.
#[test]
fn many_gifs_do_not_add_up() {
    let mut app = TestApp::new();
    let mut pictures = vec![];
    let mut window = wall(&mut app, vec![]);
    for ms in [30, 40, 50, 60, 70, 70, 80, 100, 10] {
        pictures.push(film_of(9, ms));
        show(&mut window, pictures.clone());
        drawn_in(&mut app, &mut window, 15);
    }
    let drawn = drawn_in(&mut app, &mut window, 1000);
    assert!((25..=51).contains(&drawn), "{drawn} drawings in a second");
}

/// The picture is replaced while the window waits for the next image of the old one, a long time away.
#[test]
fn another_picture_does_not_wait_for_the_one_before() {
    let mut app = TestApp::new();
    let mut window = wall(&mut app, vec![film_of(2, 60_000)]);
    assert_eq!(drawn_in(&mut app, &mut window, 200), 0);
    show(&mut window, vec![film_of(5, 100)]);
    let drawn = drawn_in(&mut app, &mut window, 1000);
    assert!((9..=11).contains(&drawn), "{drawn} drawings in a second");
}

/// Gone between two images (scrolled away, the window behind): the drawing already asked for is the last.
#[test]
fn a_gif_out_of_view_or_in_a_window_behind_rests() {
    let mut app = TestApp::new();
    let gif = film_of(5, 100);
    let mut window = wall(&mut app, vec![gif.clone()]);
    drawn_in(&mut app, &mut window, 130);
    show(&mut window, vec![]);
    assert!(drawn_in(&mut app, &mut window, 1000) <= 1);
    show(&mut window, vec![gif]);
    drawn_in(&mut app, &mut window, 130);
    let mut front = app.open_window(|_, _| Wall { pictures: vec![], drawn: 0 });
    front.activate();
    window.draw();
    assert!(drawn_in(&mut app, &mut window, 1000) <= 2);
    window.activate();
    window.draw();
    assert!((9..=11).contains(&drawn_in(&mut app, &mut window, 1000)), "it moves again");
}

/// Closed between two images: nothing is left waiting, and another window goes on.
#[test]
fn a_window_closed_in_between_leaves_nothing_behind() {
    let mut app = TestApp::new();
    let mut closed = wall(&mut app, vec![film_of(5, 100), film_of(5, 30)]);
    drawn_in(&mut app, &mut closed, 15);
    closed.update(|_, window, _| window.remove_window());
    app.advance_clock(Duration::from_millis(500));
    assert!(app.read(|cx| cx.global::<Beat>().awaited.is_empty()));
    let mut window = wall(&mut app, vec![film_of(5, 100)]);
    assert!((9..=11).contains(&drawn_in(&mut app, &mut window, 1000)));
}

#[test]
fn reduced_motion_holds_the_picture() {
    let mut app = TestApp::new();
    app.update(|cx| cx.set_reduce_motion(true));
    let mut window = wall(&mut app, vec![film_of(5, 100)]);
    assert_eq!(drawn_in(&mut app, &mut window, 1000), 0);
}

#[test]
fn the_film_keeps_its_time() {
    let ms = Duration::from_millis;
    let (start, delays) = (Instant::now(), [ms(30), ms(70), ms(100)]);
    let mut film = Film::new(film_of(3, 1).id);
    // Drawn late, early or not at all: the image shown is the one of that moment.
    for (at, frame, next) in [(0, 0, 30), (29, 0, 30), (30, 1, 100), (99, 1, 100), (205, 0, 230), (440, 1, 500), (3_600_000 + 150, 2, 3_600_200)] {
        let due = film.advance(start + ms(at), &delays);
        assert_eq!((film.frame, due), (frame, start + ms(next)), "at {at} ms");
    }
}

/// `gpui::img` moves as soon as it has an id, at the pace of the screen.
#[test]
fn no_picture_moves_by_itself() {
    let mut dirs = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
    let mut read = 0;
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).expect("source folder").flatten() {
            let path = entry.path();
            if path.is_dir() {
                dirs.push(path);
                continue;
            }
            if path.extension().is_none_or(|e| e != "rs") || path.ends_with("moving_tests.rs") {
                continue;
            }
            let text: String = std::fs::read_to_string(&path).expect("source file").split_whitespace().collect();
            read += 1;
            for (at, _) in text.match_indices("img(") {
                if text[..at].ends_with(|c: char| c.is_alphanumeric() || c == '_') {
                    continue;
                }
                let mut depth = 0;
                let end = text[at..].find(|c| {
                    depth += i32::from(c == '(') - i32::from(c == ')');
                    c == ')' && depth == 0
                });
                let after = end.map_or("", |end| &text[at + end + 1..]);
                assert!(!after.starts_with(".id("), "{}: an `img` with an id, use pieces::moving::moving_img", path.display());
            }
        }
    }
    assert!(read > 100, "{read} files read");
}
