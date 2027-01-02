//! C18 bench: the real room page drawn in a gpui test window (no screen, no GPU), with a room
//! of 10 000 lines. It times one frame, one new line and one reaction.
//!
//! `cargo test chat_bench -- --ignored --nocapture` (numbers in the C18 entry of the chat plan).
//! The quick test below checks the same window with a few lines on every `cargo test`.

use super::*;
use crate::protocol::Reaction;
use crate::store::AppStateStore;
use crate::video::VideoStats;
use gpui::{TestApp, TestAppWindow};

// One file per subject (they were here: what was private is pub(super)).
mod window;
mod streams;
mod rooms;
mod small_cases;
mod accounts;
mod blocking;
mod calls;
mod clips;
mod profile_card;
mod selection;
mod outbox;
mod reconnect;
mod messages;
mod dm_dock;
mod keyboard;
mod loops;
mod outage;
mod bar;
mod encrypted;
mod feedback;
mod folders;
mod custom_servers;
mod carried_photo;
mod delete_account;
mod leave_server;
mod viewer;
mod scroll_stability;

const ROOM: &str = "room-bench";

struct Bench {
    // Field order is drop order: the window and its app before the runtime they point at.
    window: TestAppWindow<RooftopApp>,
    _app: TestApp,
    _rt: tokio::runtime::Runtime,
    /// What the window asked the network to do.
    net_rx: mpsc::UnboundedReceiver<NetCommand>,
    /// And the conversations' connection.
    home_rx: mpsc::UnboundedReceiver<HomeCommand>,
    /// Feed simulated Home WebSocket events into the window.
    home_evt_tx: mpsc::UnboundedSender<HomeEvent>,
    /// And what a server said.
    net_evt_tx: mpsc::UnboundedSender<NetEvent>,
    /// What the window asked of the call.
    media_rx: mpsc::UnboundedReceiver<MediaCommand>,
}

fn line(id: u64, author: usize, at: u64) -> Message {
    let words = [
        "on y va ce soir ?",
        "je lance la partie dans cinq minutes, qui est chaud pour une ranked",
        "gg à tous",
        "quelqu'un a vu le patch ? les dégâts du sniper ont encore changé, c'est n'importe quoi franchement",
        "ok",
    ];
    serde_json::from_value(serde_json::json!({
        "id": id,
        "channel": ROOM,
        "author": format!("m{author}"),
        "name": format!("Joueur {author}"),
        "text": words[(id as usize) % words.len()],
        "at": at,
    }))
    .expect("a bench line")
}

fn open_room(n: u64) -> Bench {
    open_room_sized(n, 1200., 780.)
}

fn open_room_sized(n: u64, win_w: f32, win_h: f32) -> Bench {
    open_room_with(n, win_w, win_h, Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()), 0)
}

/// The bench window with its own text system (to watch what it shapes) and a chosen font size (0: default).
fn open_room_with(
    n: u64,
    win_w: f32,
    win_h: f32,
    text_system: Arc<dyn gpui::PlatformTextSystem>,
    font_size: u8,
) -> Bench {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
    let _rt_guard = rt.enter();
    let mut app = TestApp::with_text_system_and_assets(text_system, Arc::new(RooftopAssets));
    app.update(load_rooftop_fonts);
    let cfg = UiLaunchConfig {
        server_url: "http://127.0.0.1:9".into(),
        place_url: "http://127.0.0.1:9".into(),
        display_name: "Moi".into(),
        auto_connect: false,
        auto_join_voice: false,
        auto_share_screen: false,
        synthetic_screen: false,
        start_minimized: false,
        start_view: None,
        scene: None,
        startup_instant: Instant::now(),
        rt_handle: rt.handle().clone(),
    };
    let mut store = AppStateStore { ephemeral: true, ..AppStateStore::default() };
    if font_size != 0 {
        store.font_size = font_size;
    }
    let http = RooftopHttp::new(cfg.server_url.clone(), cfg.server_url.clone(), cfg.server_url.clone(), None);
    let sounds = SoundPlayer::new();
    let recorder = CallRecorder::new(false, 30);
    let audio_shared = AudioShared::new(false, sounds.clone(), recorder.clone());
    let (net_cmd_tx, net_rx) = mpsc::unbounded_channel();
    let (net_evt_tx, net_evt_rx) = mpsc::unbounded_channel();
    let (home_cmd_tx, home_rx) = mpsc::unbounded_channel();
    let (home_evt_tx, home_evt_rx) = mpsc::unbounded_channel();
    let (media_cmd_tx, media_rx) = mpsc::unbounded_channel();
    let (_media_evt_tx, media_evt_rx) = mpsc::unbounded_channel();
    let (_os_cmd_tx, os_cmd_rx) = mpsc::unbounded_channel();
    let bounds = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
    let options = WindowOptions::default().window_bounds(Some(WindowBounds::Windowed(bounds)));
    let window = app.open_window_with_options(options, move |window, cx| {
        let mut this = RooftopApp::new(
            cfg,
            store,
            http,
            ImageLibrary::new(),
            sounds,
            recorder,
            audio_shared,
            VideoStats::new(),
            net_cmd_tx,
            net_evt_rx,
            home_cmd_tx,
            home_evt_rx,
            media_cmd_tx,
            media_evt_rx,
            os_cmd_rx,
            window,
            cx,
        );
        this.me = Some("me".into());
        this.channels = vec![
            serde_json::from_value(serde_json::json!({ "id": ROOM, "name": "Général", "kind": "text" }))
                .expect("a bench room"),
        ];
        let start = 1_765_000_000_000u64;
        this.messages
            .insert(ROOM.into(), (1..=n).map(|id| line(id, (id as usize / 3) % 7, start + id * 60_000)).collect());
        this.room_history_synced.insert(ROOM.into());
        this.rooms_synced = true;
        // The front answered, and has GIFs.
        this.front_gifs_available = Some(true);
        this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: true };
        this
    });
    drop(_rt_guard);
    Bench { window, _app: app, _rt: rt, net_rx, home_rx, home_evt_tx, net_evt_tx, media_rx }
}

impl Bench {
    /// One whole frame (render, layout, prepaint, paint) after `change`, in milliseconds.
    fn frame(&mut self, change: impl FnOnce(&mut RooftopApp)) -> f64 {
        let _rt_guard = self._rt.enter();
        self.window.update(|this, _, cx| {
            change(this);
            cx.notify();
        });
        let t0 = Instant::now();
        self.window.draw();
        t0.elapsed().as_secs_f64() * 1000.0
    }

    fn last_id(&mut self) -> u64 {
        self.window.read(|this, _| this.messages[ROOM].last().map_or(0, |m| m.id))
    }

    /// Whether a message row whose spoken sentence holds `words` is in the screen-reader tree.
    fn row_on_screen(&mut self, words: &str) -> bool {
        self.window.update(|_, window, _| {
            window.set_a11y_forced(true);
        });
        self.window.draw();
        self.window.update(|_, window, _| {
            let tree = window.a11y_tree().expect("tree built while forced");
            tree.nodes
                .iter()
                .any(|(_, n)| n.role() == gpui::Role::ListItem && n.label().is_some_and(|l| l.contains(words)))
        })
    }
}

/// The room page is one deep render: a debug build needs more than a test thread's 2 MB of stack.
fn on_big_stack(f: impl FnOnce() + Send + 'static) {
    std::thread::Builder::new().stack_size(64 << 20).spawn(f).expect("bench thread").join().unwrap();
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    v[v.len() / 2]
}

fn measure(n: u64) -> (f64, f64, f64, f64) {
    let mut b = open_room(n);
    let first = b.frame(|_| {});
    let frames = median((0..5).map(|_| b.frame(|_| {})).collect());
    let mut adds = Vec::new();
    let mut reacts = Vec::new();
    for _ in 0..3 {
        let id = b.last_id() + 1;
        adds.push(b.frame(|this| {
            this.messages.get_mut(ROOM).unwrap().push(line(id, 1, 1_765_000_000_000 + id * 60_000));
            this.record_recent_msg(id);
        }));
        reacts.push(b.frame(|this| {
            let last = this.messages.get_mut(ROOM).unwrap().last_mut().unwrap();
            last.reactions.get_or_insert_with(Vec::new).push(Reaction { emoji: "👍".into(), by: vec!["m2".into()] });
        }));
    }
    (first, frames, median(adds), median(reacts))
}

#[test]
#[ignore = "bench: run by hand with --ignored --nocapture"]
fn chat_bench_ten_thousand_lines() {
    on_big_stack(|| {
        for n in [200u64, 10_000] {
            let (first, frame, add, react) = measure(n);
            println!(
                "C18 bench, {n} lines: open {first:.1} ms · one frame {frame:.1} ms · new line {add:.1} ms · reaction {react:.1} ms"
            );
        }
    });
}

#[test]
fn the_room_draws_only_the_lines_on_screen_and_finds_the_others() {
    on_big_stack(|| {
        let mut b = open_room(2_000);
        b.frame(|this| this.messages.get_mut(ROOM).unwrap()[0].text = "ligne du haut".into());
        let id = b.last_id() + 1;
        b.frame(|this| {
            let mut m = line(id, 2, 1_765_000_000_000 + id * 60_000);
            m.text = "tout en bas".into();
            this.messages.get_mut(ROOM).unwrap().push(m);
        });
        assert!(b.row_on_screen("tout en bas"), "a new line shows at the bottom");
        assert!(!b.row_on_screen("ligne du haut"), "the top of a long room is not drawn");
        let drawn = b.window.update(|_, window, _| {
            let tree = window.a11y_tree().expect("tree built while forced");
            tree.nodes.iter().filter(|(_, n)| n.role() == gpui::Role::ListItem).count()
        });
        assert!(drawn < 120, "{drawn} rows drawn for 2 001 lines");

        // A touchpad scroll up leaves the bottom, a jump brings back the first line.
        let view = b.window.read(|this, _| this.chat_list.viewport_bounds());
        assert!(view.size.height > px(300.), "the thread has room on screen: {view:?}");
        b.window.simulate_mouse_move(view.center());
        b.window.simulate_scroll(view.center(), point(px(0.), px(2_000.)));
        b.frame(|_| {});
        assert!(!b.window.read(|this, _| this.chat_pinned_bottom), "scrolled up, no longer held at the bottom");
        assert!(!b.row_on_screen("tout en bas"));
        b.frame(|this| this.jump_to_chat_message(1));
        assert!(b.row_on_screen("ligne du haut"), "a jump draws the line asked for");

        // « En bas » holds the bottom again, and a new line shows there.
        b.frame(|this| this.pin_chat_to_bottom());
        let id = b.last_id() + 1;
        b.frame(|this| {
            let mut m = line(id, 3, 1_765_000_000_000 + id * 60_000);
            m.text = "encore une".into();
            this.messages.get_mut(ROOM).unwrap().push(m);
        });
        assert!(b.row_on_screen("encore une"));

        // A mouse wheel glides up over a few frames, and lets go of the bottom.
        b.window.simulate_event(gpui::ScrollWheelEvent {
            position: view.center(),
            delta: gpui::ScrollDelta::Lines(point(0., 10.)),
            modifiers: Default::default(),
            touch_phase: gpui::TouchPhase::Moved,
        });
        for _ in 0..40 {
            b.frame(|_| {});
        }
        let (pinned, below) = b.window.read(|this, _| (this.chat_pinned_bottom, this.chat_px_below()));
        assert!(!pinned && below > 100.0, "the wheel moved the thread up: {below} px below");
    });
}

#[test]
fn the_room_page_draws_its_last_line_in_a_test_window() {
    on_big_stack(|| {
    let mut b = open_room(30);
    b.frame(|_| {});
    let id = b.last_id() + 1;
    b.frame(|this| {
        let mut m = line(id, 2, 1_765_000_000_000 + id * 60_000);
        m.text = "tout en bas".into();
        this.messages.get_mut(ROOM).unwrap().push(m);
    });
    assert!(b.row_on_screen("tout en bas"), "a new line shows at the bottom");
    assert!(!b.row_on_screen("ligne du haut"), "nothing made up");
    });
}

/// Labels of the buttons a screen reader finds in the window.
fn buttons(b: &mut Bench) -> Vec<String> {
    b.window.update(|_, window, _| window.set_a11y_forced(true));
    b.window.draw();
    b.window.update(|_, window, _| {
        let tree = window.a11y_tree().expect("tree built while forced");
        tree.nodes
            .iter()
            .filter(|(_, n)| n.role() == gpui::Role::Button)
            .filter_map(|(_, n)| n.label().map(str::to_string))
            .collect()
    })
}

/// Window-space bounds of the screen-reader nodes whose name starts with `prefix`, by name.
fn labelled_bounds(b: &mut Bench, prefix: &str) -> Vec<(String, Bounds<Pixels>)> {
    b.window.update(|_, window, _| window.set_a11y_forced(true));
    b.window.draw();
    b.window.update(|_, window, _| {
        let tree = window.a11y_tree().expect("tree built while forced");
        let mut out: Vec<(String, Bounds<Pixels>)> = tree
            .nodes
            .iter()
            .filter_map(|(id, n)| {
                let label = n.label()?.to_string();
                if !label.starts_with(prefix) {
                    return None;
                }
                Some((label, window.a11y_node_bounds(*id)?))
            })
            .collect();
        out.sort_by(|a, c| a.0.cmp(&c.0));
        out
    })
}

fn inside(inner: Bounds<Pixels>, outer: Bounds<Pixels>) -> bool {
    let e = 1.0;
    f32::from(inner.origin.x) >= f32::from(outer.origin.x) - e
        && f32::from(inner.origin.y) >= f32::from(outer.origin.y) - e
        && f32::from(inner.origin.x + inner.size.width) <= f32::from(outer.origin.x + outer.size.width) + e
        && f32::from(inner.origin.y + inner.size.height) <= f32::from(outer.origin.y + outer.size.height) + e
}

/// A fullscreen stream watched from the voice room « Général », beside a standalone text channel holding 6 lines.
fn fullscreen_stream_in_voice(text_name: &str, linked: bool, readonly: bool) -> Bench {
    use crate::ui::stream_view::{StreamFocus, StreamMode};
    let mut b = open_room_sized(6, 1440., 900.);
    let image = crate::video::bgra_to_render_image(1920, 1080, vec![0; 1920 * 1080 * 4]).expect("a test picture");
    let text_name = text_name.to_string();
    b.frame(move |this| {
        this.channels = vec![
            serde_json::from_value(serde_json::json!({ "id": ROOM, "name": text_name, "kind": "text", "readonly": readonly.then_some(true) }))
                .expect("a bench text"),
            serde_json::from_value(serde_json::json!({ "id": "voice-bench", "name": "Général", "kind": "voice", "textId": linked.then_some(ROOM) }))
                .expect("a bench voice room"),
        ];
        this.active_view = ActiveView::Room { channel_id: "voice-bench".into(), read_only: false };
        this.active_voice_channel = Some("voice-bench".into());
        this.watched_videos.insert(
            "peer-0".into(),
            crate::video::DecodedVideoFrame {
                peer_id: "peer-0".into(),
                peer_name: "Heri".into(),
                height: 1080,
                fps: 30,
                image,
                is_local: false,
                is_camera: false,
            },
        );
        this.watching_streams.insert("peer-0".into());
        this.stream_focus = Some(StreamFocus { peer: "peer-0".into(), mode: StreamMode::Fullscreen, from_big: false });
    });
    b.frame(|_| {});
    b
}

/// Labels of the list rows a screen reader finds in the window.
fn list_items(b: &mut Bench) -> Vec<String> {
    b.window.update(|_, window, _| window.set_a11y_forced(true));
    b.window.draw();
    b.window.update(|_, window, _| {
        let tree = window.a11y_tree().expect("tree built while forced");
        tree.nodes
            .iter()
            .filter(|(_, n)| n.role() == gpui::Role::ListItem)
            .filter_map(|(_, n)| n.label().map(str::to_string))
            .collect()
    })
}

/// A small valid PDF of `n` blank pages, for the viewer tests.
fn blank_pdf(n: usize) -> Vec<u8> {
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    let mut obj = |out: &mut Vec<u8>, id: usize, body: &str| {
        offsets.push(out.len());
        out.extend_from_slice(format!("{id} 0 obj\n{body}\nendobj\n").as_bytes());
    };
    obj(&mut out, 1, "<< /Type /Catalog /Pages 2 0 R >>");
    let kids: Vec<String> = (0..n).map(|i| format!("{} 0 R", 3 + i)).collect();
    obj(&mut out, 2, &format!("<< /Type /Pages /Kids [{}] /Count {n} >>", kids.join(" ")));
    for i in 0..n {
        obj(&mut out, 3 + i, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>");
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).as_bytes());
    for off in &offsets {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", offsets.len() + 1).as_bytes(),
    );
    out
}

/// Clicks the screen-reader button named `label`.
fn click_button(b: &mut Bench, label: &str) {
    let found = labelled_bounds(b, label);
    let (_, at) = found.iter().find(|(l, _)| l == label).unwrap_or_else(|| panic!("{label} in {found:?}"));
    b.window.simulate_click(at.center(), MouseButton::Left);
    b.window.draw();
}

/// The bench's text system, keeping every text it is asked to shape and the size it is shaped at.
struct ShapedSizes {
    inner: gpui_ce_parley::ParleyTextSystem,
    seen: std::sync::Mutex<HashMap<String, f32>>,
}

impl ShapedSizes {
    fn new() -> Self {
        Self { inner: gpui_ce_parley::ParleyTextSystem::without_system_fonts(), seen: Default::default() }
    }

    /// Every text with a letter or a digit, short counters too (« 3 », « @12 »), but a lone initial: it is
    /// sized with its fixed avatar circle. A text shaped at several sizes keeps its smallest: one copy left
    /// at its old size is not hidden by a bigger one.
    fn note(&self, text: &str, size: Pixels) {
        let text = text.trim();
        let mut chars = text.chars();
        let initial = matches!((chars.next(), chars.next()), (Some(c), None) if c.is_alphabetic());
        if initial || !text.chars().any(char::is_alphanumeric) {
            return;
        }
        let size = f32::from(size);
        let mut seen = self.seen.lock().unwrap();
        let kept = seen.entry(text.to_string()).or_insert(size);
        *kept = kept.min(size);
    }
}

impl gpui::PlatformTextSystem for ShapedSizes {
    fn add_fonts(&self, fonts: Vec<std::borrow::Cow<'static, [u8]>>) -> anyhow::Result<()> {
        self.inner.add_fonts(fonts)
    }
    fn all_font_names(&self) -> Vec<String> {
        self.inner.all_font_names()
    }
    fn font_generation(&self) -> u64 {
        self.inner.font_generation()
    }
    fn font_id(&self, descriptor: &gpui::Font) -> anyhow::Result<gpui::FontId> {
        self.inner.font_id(descriptor)
    }
    fn prewarm_fonts(&self, font_ids: &[gpui::FontId]) {
        self.inner.prewarm_fonts(font_ids)
    }
    fn font_metrics(&self, font_id: gpui::FontId) -> gpui::FontMetrics {
        self.inner.font_metrics(font_id)
    }
    fn typographic_bounds(&self, font_id: gpui::FontId, glyph_id: gpui::GlyphId) -> anyhow::Result<Bounds<f32>> {
        self.inner.typographic_bounds(font_id, glyph_id)
    }
    fn advance(&self, font_id: gpui::FontId, glyph_id: gpui::GlyphId) -> anyhow::Result<gpui::Size<f32>> {
        self.inner.advance(font_id, glyph_id)
    }
    fn glyph_for_char(&self, font_id: gpui::FontId, ch: char) -> Option<gpui::GlyphId> {
        self.inner.glyph_for_char(font_id, ch)
    }
    fn rasterize_glyph(&self, params: &gpui::RenderGlyphParams) -> anyhow::Result<gpui::RasterizedGlyph> {
        self.inner.rasterize_glyph(params)
    }
    fn prepare_raster_style(&self, request: gpui::RasterStyleRequest) -> gpui::PreparedRasterStyle {
        self.inner.prepare_raster_style(request)
    }
    fn layout_text(&self, request: gpui::TextLayoutRequest<'_>) -> gpui::LineLayout {
        self.note(request.text, request.font_size);
        self.inner.layout_text(request)
    }
    fn layout_inline(&self, request: gpui::InlineLayoutRequest<'_>) -> gpui::InlineLayout {
        for style in request.text_styles {
            if let Some(part) = request.text.get(style.range.clone()) {
                self.note(part, style.font_size);
            }
        }
        self.inner.layout_inline(request)
    }
    fn recommended_rendering_mode(&self, font_id: gpui::FontId, font_size: Pixels) -> gpui::TextRenderingMode {
        self.inner.recommended_rendering_mode(font_id, font_size)
    }
}

/// Every text one screen shapes, with its size, at the given font size setting.
fn shaped_sizes(font_size: u8, (win_w, win_h): (f32, f32), show: fn(&mut RooftopApp)) -> HashMap<String, f32> {
    let sizes = Arc::new(ShapedSizes::new());
    let mut b = open_room_with(5, win_w, win_h, sizes.clone(), font_size);
    b.frame(show);
    b.frame(|_| {});
    drop(b);
    let seen = sizes.seen.lock().unwrap().clone();
    seen
}

/// A conversation with Ludus open on one message he sent, `text`; and an x inside its words.
fn open_received_dm(text: &str) -> (Bench, Pixels) {
    let friend: crate::home::FriendPerson =
        serde_json::from_value(serde_json::json!({ "id": "u-ludus", "name": "Ludus", "online": true }))
            .expect("friend fixture");
    let note: crate::home::DirectNote = serde_json::from_value(serde_json::json!({
        "id": 201, "from": "u-ludus", "name": "Ludus", "text": text, "at": 1_765_000_060_000u64,
    }))
    .expect("note fixture");
    let mut b = open_room_sized(1, 1280., 820.);
    b.frame(move |this| {
        this.home_me = Some("u-ayk".into());
        this.friends = vec![friend];
        this.dm_notes.insert("u-ludus".into(), vec![note]);
        this.dm_history_synced.insert("u-ludus".into());
        this.active_view = ActiveView::Dm { with: "u-ludus".into() };
    });
    b.frame(|_| {});
    let rows = labelled_bounds(&mut b, "Ludus,");
    let (_, row) = rows.first().expect("the received message").clone();
    (b, row.origin.x + px(110.))
}

/// The top of each piece of message 201 the window draws (a message with a list or a quote is drawn in
/// pieces): a press down the line `x` says where words are, and a piece starts after each gap.
fn piece_tops(b: &mut Bench, x: Pixels) -> Vec<Pixels> {
    let mut pieces: Vec<Pixels> = Vec::new();
    let mut on_words = false;
    let mut y = px(60.);
    while y < px(780.) {
        let at = point(x, y);
        b.window.simulate_mouse_down(at, MouseButton::Left);
        b.window.simulate_mouse_up(at, MouseButton::Left);
        let hit = b.window.read(|this, _| this.msg_selection.as_ref().is_some_and(|s| s.anchor_msg_id == 201));
        b.window.update(|this, _, _| this.msg_selection = None);
        if hit && !on_words {
            pieces.push(y);
        }
        on_words = hit;
        y += px(3.);
    }
    b.window.draw();
    pieces
}

/// Presses at `from`, drags to `to` in small steps (a frame after each, as on screen), releases, then
/// copies with Ctrl+C: what the clipboard holds.
fn drag_and_copy(b: &mut Bench, from: Point<Pixels>, to: Point<Pixels>) -> Option<String> {
    b.window.update(|this, _, _| this.msg_selection = None);
    b._app.write_to_clipboard(ClipboardItem::new_string(String::new()));
    b.window.simulate_mouse_move(from);
    b.window.draw();
    b.window.simulate_mouse_down(from, MouseButton::Left);
    b.window.draw();
    for k in 1..=10 {
        let f = k as f32 / 10.;
        let at = point(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f);
        b.window.simulate_event(gpui::MouseMoveEvent {
            position: at,
            modifiers: Default::default(),
            pressed_button: Some(MouseButton::Left),
        });
        b.window.draw();
    }
    b.window.simulate_mouse_up(to, MouseButton::Left);
    b.window.draw();
    b.window.simulate_keystroke("ctrl-c");
    b._app.read_from_clipboard().and_then(|c| c.text()).filter(|t| !t.is_empty())
}

/// A bench with three friends who can write, signed in as "me".
fn dm_dock_bench() -> Bench {
    dm_dock_bench_sized(1280., 800.)
}

fn dm_dock_bench_sized(width: f32, height: f32) -> Bench {
    let mut b = open_room_sized(5, width, height);
    b.frame(|this| {
        this.home_me = Some("me".into());
        this.dm_dock_account = Some("me".into());
        this.store.notify_desktop = false;
        this.friends = (0..3)
            .map(|i| {
                serde_json::from_value::<FriendPerson>(serde_json::json!({ "id": format!("f{i}"), "name": format!("Ami {i}"), "online": true }))
                    .expect("a friend")
            })
            .collect();
    });
    b
}

fn dm_dock_note(b: &mut Bench, with: &str, from: &str, id: u64) {
    let with = with.to_string();
    let note: DirectNote = serde_json::from_value(serde_json::json!({ "id": id, "from": from, "text": "on joue ?", "at": 1_765_000_000_000u64 + id }))
        .expect("a note");
    b.window.update(move |this, _, cx| this.on_home_note(with, note, cx));
}

impl Bench {
    /// Runs what was handed to threads (an image read, files staged) until `done`, a few seconds at most.
    fn settle(&mut self, done: impl Fn(&RooftopApp) -> bool) -> bool {
        for _ in 0..200 {
            let _rt_guard = self._rt.enter();
            let ok = self.window.update(|this, window, cx| {
                this.drain_async_results(window, cx);
                done(this)
            });
            if ok {
                return true;
            }
            self._rt.block_on(tokio::time::sleep(Duration::from_millis(20)));
        }
        false
    }
}
