//! Where the window reopens: the screen it was on, its place there, its size, maximized or not.
//!
//! A place is kept from its screen's corner, never from the whole desktop: on macOS each screen counts from
//! its own corner, and on Windows two screens of different scales overlap once turned into logical pixels.
use super::*;
use crate::store::AppStateStore;

/// What must stay in view for the window to be caught with the mouse: a piece of its top bar.
const GRAB_W: f32 = 120.0;
const GRAB_H: f32 = 20.0;
/// Beyond this gap between the size on screen and the one Windows would restore, the window is snapped to a side.
const SNAP_GAP: f32 = 16.0;

/// A screen, in the coordinates windows open in.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Screen {
    pub id: String,
    pub full: Bounds<Pixels>,
    /// Without the taskbar, the Dock or the menu bar.
    pub usable: Bounds<Pixels>,
}

impl Screen {
    pub fn of(display: &dyn gpui::PlatformDisplay) -> Self {
        let full = display.bounds();
        let mut usable = display.visible_bounds();
        // Windows opens a window, and says its normal place, from the corner of the usable area.
        if cfg!(windows) {
            usable.origin = full.origin;
        }
        Self { id: display.uuid().map(|id| id.to_string()).unwrap_or_default(), full, usable }
    }
}

/// How the window opens.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Opening {
    pub bounds: Bounds<Pixels>,
    /// Its screen in the list given; none: the main one.
    pub screen: Option<usize>,
    pub maximized: bool,
}

/// The place to reopen at. Without a saved one, or when it can no longer be reached (screen unplugged,
/// resolution or scale changed), the window is centred on the main screen.
/// `primary` is none where the system places windows itself (Wayland): only the size then counts.
pub(super) fn opening(store: &AppStateStore, screens: &[Screen], primary: Option<&Screen>) -> Opening {
    let place = store.win_place.as_ref();
    let maximized = place.is_some_and(|p| p.maximized);
    let wanted = size(
        px(store.win_width.unwrap_or(1200.0).max(MIN_WINDOW_W)),
        px(store.win_height.unwrap_or(780.0).max(MIN_WINDOW_H)),
    );
    let Some(primary) = primary else {
        let most = screens.iter().fold(size(px(2400.), px(1500.)), |most, s| most.max(&s.full.size));
        return Opening { bounds: Bounds::new(point(px(0.), px(0.)), wanted.min(&most)), screen: None, maximized };
    };
    let centred = |s: &Screen| {
        let most = size((s.full.size.width - px(40.)).max(px(400.)), (s.full.size.height - px(60.)).max(px(600.)));
        Bounds::centered_at(s.usable.center(), wanted.min(&most).min(&s.usable.size))
    };
    let saved = place.and_then(|p| Some((p, screens.iter().position(|s| s.id == p.screen)?)));
    if let Some((place, i)) = saved {
        let s = &screens[i];
        let Some((x, y)) = place.at else {
            return Opening { bounds: centred(s), screen: Some(i), maximized };
        };
        let bounds = Bounds::new(s.full.origin + point(px(x), px(y)), wanted.min(&s.usable.size));
        if can_be_grabbed(bounds, s.usable) {
            return Opening { bounds: centre_kept_in(bounds, s.usable), screen: Some(i), maximized };
        }
    }
    Opening { bounds: centred(primary), screen: None, maximized }
}

fn can_be_grabbed(window: Bounds<Pixels>, usable: Bounds<Pixels>) -> bool {
    let bar = Bounds::new(window.origin, size(window.size.width, px(crate::theme::rail::TOP_BAR)));
    let seen = bar.intersect(&usable).size;
    seen.width >= px(GRAB_W) && seen.height >= px(GRAB_H)
}

/// GPUI on Windows drops the place and the size of a window whose centre is off its screen: it slides back just enough.
fn centre_kept_in(mut window: Bounds<Pixels>, usable: Bounds<Pixels>) -> Bounds<Pixels> {
    let centre = window.center();
    let inside = |v: Pixels, from: Pixels, to: Pixels| v.max(from + px(1.)).min(to - px(1.));
    window.origin.x += inside(centre.x, usable.left(), usable.right()) - centre.x;
    window.origin.y += inside(centre.y, usable.top(), usable.bottom()) - centre.y;
    window
}

/// The window as it is now, neither hidden nor full screen.
#[derive(Clone, Debug)]
pub(super) struct Seen {
    /// What it covers on screen.
    pub shown: Bounds<Pixels>,
    /// The bounds it goes back to, when the system says them (never for a maximized window on macOS and X11).
    pub normal: Option<Bounds<Pixels>>,
    pub maximized: bool,
    /// None where the system does not say where windows are (Wayland).
    pub screen: Option<Screen>,
}

/// Keeps the window's size and place; true when something changed.
pub(super) fn remember(store: &mut AppStateStore, seen: &Seen) -> bool {
    let before = (store.win_width, store.win_height, store.win_place.clone());
    let Bounds { origin, size: shown } = seen.shown;
    let numbers = [origin.x, origin.y, shown.width, shown.height];
    // Windows puts a minimized window at -32000: it touches no screen, and says nothing of its place.
    let away = seen.screen.as_ref().is_some_and(|s| !s.full.intersects(&seen.shown));
    if away || numbers.iter().any(|v| !v.as_f32().is_finite()) {
        return false;
    }
    let mut place = store.win_place.clone().unwrap_or_default();
    if seen.maximized {
        place.maximized = true;
        if let Some(normal) = seen.normal {
            keep_size(store, normal.size);
        }
        if let Some(s) = &seen.screen {
            let known = place.at.filter(|_| place.screen == s.id).map(|(x, y)| s.full.origin + point(px(x), px(y)));
            let normal_size = size(px(store.win_width.unwrap_or(1200.0)), px(store.win_height.unwrap_or(780.0)));
            // Dragged to another screen, then maximized there: the normal window follows it.
            let at = seen.normal.map(|n| n.origin).or(known).map(|at| Bounds::new(at, normal_size));
            let at = at.map(|b| {
                if seen.shown.contains(&b.center()) { b } else { Bounds::centered_at(seen.shown.center(), normal_size) }
            });
            place.at = at.map(|b| from_corner(b.origin, s));
            place.screen = s.id.clone();
        }
    } else {
        if !keep_size(store, shown) {
            return false;
        }
        place.maximized = false;
        if let Some(s) = &seen.screen {
            // Snapped to a side, Windows still gives the place from before: what is on screen is the right one.
            let normal = seen.normal.filter(|n| {
                (n.size.width - shown.width).abs() <= px(SNAP_GAP) && (n.size.height - shown.height).abs() <= px(SNAP_GAP)
            });
            place.at = Some(from_corner(normal.map_or(origin, |n| n.origin), s));
            place.screen = s.id.clone();
        }
    }
    store.win_place = Some(place);
    before != (store.win_width, store.win_height, store.win_place.clone())
}

fn from_corner(at: Point<Pixels>, screen: &Screen) -> (f32, f32) {
    let at = at - screen.full.origin;
    (at.x.as_f32(), at.y.as_f32())
}

/// The window's normal size, when it is one; the wide size of the old app follows it.
fn keep_size(store: &mut AppStateStore, size: gpui::Size<Pixels>) -> bool {
    let (w, h) = (size.width.as_f32(), size.height.as_f32());
    // At its smallest, rounding may leave a window a few pixels under the limit.
    if !(w >= MIN_WINDOW_W - SNAP_GAP && h >= MIN_WINDOW_H - SNAP_GAP) {
        return false;
    }
    store.win_width = Some(w.max(MIN_WINDOW_W));
    store.win_height = Some(h.max(MIN_WINDOW_H));
    if w >= 800.0 && h >= 560.0 {
        store.extended_width = Some(w);
        store.extended_height = Some(h);
    }
    true
}

/// How the window is put back once open, when the opening itself cannot do it all.
#[derive(Clone, Debug)]
pub(super) struct Settle {
    pub bounds: Bounds<Pixels>,
    pub display: Option<gpui::DisplayId>,
    pub maximized: bool,
}

impl Settle {
    /// From the settings and the screens as they are now.
    pub fn now(store: &AppStateStore, cx: &App) -> Self {
        let displays = cx.displays();
        let screens: Vec<_> = displays.iter().map(|d| Screen::of(&**d)).collect();
        let primary = cx.primary_display().filter(|_| places_windows(cx)).map(|d| Screen::of(&*d));
        let Opening { bounds, screen, maximized } = opening(store, &screens, primary.as_ref());
        Self { bounds, display: screen.map(|i| displays[i].id()), maximized }
    }

    pub fn apply(&self, window: &Window, cx: &App) {
        // GPUI measures the frame on the monitor the window was created on: put back with its own monitor's.
        #[cfg(windows)]
        {
            let frame = os_shell::monitor_frame(self.display.map(u64::from));
            let rect = frame.map(|f| framed(self.bounds, f.scale, f.thickness));
            os_shell::place_window(window, rect, self.maximized, cx);
        }
        #[cfg(not(windows))]
        {
            let _ = (cx, self.bounds, self.display);
            if self.maximized && !window.is_maximized() {
                window.zoom_window();
            }
        }
    }
}

/// A window's frame on Windows, in real pixels, from its content: invisible edges on the left, the right and the
/// bottom. `unframed` is its exact inverse, so a window nobody touches never drifts from one start to the next.
#[cfg(any(windows, test))]
fn framed(content: Bounds<Pixels>, scale: f32, thickness: i32) -> [i32; 4] {
    let real = |v: Pixels| (v.as_f32() * scale).round() as i32;
    let (x, y) = (real(content.origin.x), real(content.origin.y));
    [x - thickness, y, x + real(content.size.width) + thickness, y + real(content.size.height) + thickness]
}

#[cfg(any(windows, test))]
fn unframed([left, top, right, bottom]: [i32; 4], scale: f32, thickness: i32) -> Bounds<Pixels> {
    let logical = |v: i32| px(v as f32 / scale);
    Bounds::new(
        point(logical(left + thickness), logical(top)),
        size(logical(right - left - 2 * thickness), logical(bottom - top - thickness)),
    )
}

/// Reads the window; none while it is hidden, minimized or full screen: the last good place stays.
pub(super) fn seen(window: &Window, cx: &App) -> Option<Seen> {
    if !window.is_visible() || window.is_fullscreen() {
        return None;
    }
    #[cfg(windows)]
    {
        let r = os_shell::window_rects(window)?;
        let display = cx.displays().into_iter().find(|d| u64::from(d.id()) == r.monitor)?;
        let content = |rect| unframed(rect, r.frame.scale, r.frame.thickness);
        Some(Seen {
            shown: content(r.shown),
            normal: Some(content(r.normal)),
            maximized: r.maximized,
            screen: Some(Screen::of(&*display)),
        })
    }
    #[cfg(not(windows))]
    {
        let maximized = window.is_maximized();
        // macOS and X11 do not give a maximized window's normal bounds.
        let told = !maximized || !places_windows(cx);
        Some(Seen {
            shown: Bounds::new(window.bounds().origin, window.viewport_size()),
            normal: told.then(|| window.window_bounds().get_bounds()),
            maximized,
            screen: window.display(cx).filter(|_| places_windows(cx)).map(|d| Screen::of(&*d)),
        })
    }
}

/// Whether an app chooses where its windows go: Wayland does not let it.
pub(super) fn places_windows(cx: &App) -> bool {
    cx.compositor_name() != "Wayland"
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::WindowPlace;

    fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
    }

    /// A screen with a 40 px taskbar at its bottom.
    fn screen(id: &str, x: f32, y: f32, w: f32, h: f32) -> Screen {
        Screen { id: id.into(), full: rect(x, y, w, h), usable: rect(x, y, w, h - 40.) }
    }

    fn saved(w: f32, h: f32, screen: &str, at: Option<(f32, f32)>, maximized: bool) -> AppStateStore {
        let mut store = AppStateStore::default();
        store.win_width = Some(w);
        store.win_height = Some(h);
        store.win_place = Some(WindowPlace { screen: screen.into(), at, maximized });
        store
    }

    fn open(store: &AppStateStore, screens: &[Screen]) -> Opening {
        opening(store, screens, screens.first())
    }

    fn windowed(shown: Bounds<Pixels>, on: &Screen) -> Seen {
        Seen { shown, normal: Some(shown), maximized: false, screen: Some(on.clone()) }
    }

    #[test]
    fn an_old_settings_file_opens_centred_on_the_main_screen() {
        let screens = [screen("a", 0., 0., 1920., 1080.), screen("b", 1920., 0., 1920., 1080.)];
        let centred = Opening { bounds: rect(360., 130., 1200., 780.), screen: None, maximized: false };
        assert_eq!(open(&AppStateStore::default(), &screens), centred);
        let mut old = AppStateStore::default();
        old.win_width = Some(1000.);
        old.win_height = Some(700.);
        assert_eq!(open(&old, &screens).bounds, rect(460., 170., 1000., 700.));
    }

    #[test]
    fn the_window_reopens_where_it_was_on_each_screen() {
        // Left of the main one, above it, and to the right: the corners may be negative.
        let screens = [
            screen("main", 0., 0., 1920., 1080.),
            screen("left", -2560., -200., 2560., 1440.),
            screen("above", 0., -1080., 1920., 1080.),
        ];
        for (i, s) in screens.iter().enumerate() {
            let b = Bounds::new(s.full.origin + point(px(100.), px(50.)), size(px(1000.), px(700.)));
            let mut store = AppStateStore::default();
            assert!(remember(&mut store, &windowed(b, s)));
            assert!(!remember(&mut store, &windowed(b, s)), "nothing moved: nothing to write");
            assert_eq!(open(&store, &screens), Opening { bounds: b, screen: Some(i), maximized: false });
        }
    }

    #[test]
    fn a_wide_window_keeps_its_size() {
        let screens = [screen("a", 0., 0., 3840., 2160.)];
        let store = saved(3400., 2000., "a", Some((10., 20.)), false);
        assert_eq!(open(&store, &screens).bounds, rect(10., 20., 3400., 2000.));
    }

    #[test]
    fn an_unplugged_screen_brings_the_window_back_to_the_main_one() {
        let store = saved(1000., 700., "gone", Some((100., 50.)), false);
        let screens = [screen("main", 0., 0., 1920., 1080.)];
        assert_eq!(open(&store, &screens), Opening { bounds: rect(460., 170., 1000., 700.), screen: None, maximized: false });
        let store = saved(1000., 700., "gone", Some((100., 50.)), true);
        assert!(open(&store, &screens).maximized, "still maximized, on the main screen");
    }

    #[test]
    fn a_screen_that_moved_takes_the_window_along() {
        let store = saved(1000., 700., "b", Some((100., 50.)), false);
        let screens = [screen("a", 0., 0., 1920., 1080.), screen("b", -1920., 0., 1920., 1080.)];
        assert_eq!(open(&store, &screens).bounds, rect(-1820., 50., 1000., 700.));
    }

    #[test]
    fn a_smaller_resolution_or_a_larger_scale_never_loses_the_window() {
        let small = [screen("a", 0., 0., 1280., 720.)];
        // The top bar is past the right edge, or under the taskbar: centred.
        for at in [(1400., 100.), (100., 900.), (1200., 100.), (100., 670.)] {
            let o = open(&saved(1000., 640., "a", Some(at), false), &small);
            assert_eq!((o.bounds, o.screen), (rect(140., 20., 1000., 640.), None), "{at:?}");
        }
        // Still within reach: same corner, no larger than the screen.
        let o = open(&saved(1800., 1000., "a", Some((0., 0.)), false), &small);
        assert_eq!((o.bounds, o.screen), (rect(0., 0., 1280., 680.), Some(0)));
    }

    #[test]
    fn a_top_bar_out_of_reach_recentres_the_window() {
        let screens = [screen("a", 0., 0., 1920., 1080.)];
        for at in [(300., -30.), (-950., 100.), (1850., 100.), (300., 1030.), (-32000., -32000.)] {
            assert_eq!(open(&saved(1000., 700., "a", Some(at), false), &screens).screen, None, "{at:?}");
        }
        let o = open(&saved(1000., 700., "a", Some((-8., -8.)), false), &screens);
        assert_eq!(o.bounds, rect(-8., -8., 1000., 700.), "a slight overlap is a normal place");
    }

    #[test]
    fn a_window_mostly_off_its_screen_slides_until_its_centre_is_on_it() {
        let screens = [screen("a", 0., 0., 1920., 1080.)];
        let o = open(&saved(1000., 700., "a", Some((1700., 900.)), false), &screens);
        assert_eq!((o.bounds, o.screen), (rect(1419., 689., 1000., 700.), Some(0)));
        let o = open(&saved(1000., 700., "a", Some((-800., 100.)), false), &screens);
        assert_eq!(o.bounds, rect(-499., 100., 1000., 700.));
    }

    #[test]
    fn a_minimized_window_keeps_its_last_good_place() {
        let s = screen("a", 0., 0., 1920., 1080.);
        let mut store = saved(1000., 700., "a", Some((100., 50.)), true);
        let before = store.win_place.clone();
        for scale in [1., 1.5, 3.] {
            let mut seen = windowed(rect(-32000. / scale, -32000. / scale, 1000., 700.), &s);
            seen.normal = Some(rect(5., 5., 1000., 700.));
            assert!(!remember(&mut store, &seen));
        }
        assert!(!remember(&mut store, &windowed(rect(0., 0., 160., 28.), &s)), "too small to be the window");
        assert!(!remember(&mut store, &windowed(rect(f32::NAN, 0., 1000., 700.), &s)));
        assert_eq!(store.win_place, before);
    }

    #[test]
    fn maximized_keeps_the_normal_size_and_place_underneath() {
        let s = screen("a", 0., 0., 1920., 1080.);
        let full = rect(0., 0., 1920., 1040.);
        // Windows gives the normal bounds; macOS and X11 do not, and the last known ones stay.
        for normal in [Some(rect(100., 50., 1000., 700.)), None] {
            let mut store = saved(1000., 700., "a", Some((100., 50.)), false);
            assert!(remember(&mut store, &Seen { shown: full, normal, maximized: true, screen: Some(s.clone()) }));
            let o = open(&store, std::slice::from_ref(&s));
            assert_eq!(o, Opening { bounds: rect(100., 50., 1000., 700.), screen: Some(0), maximized: true });
        }
        // Maximized before it was ever moved.
        let mut store = AppStateStore::default();
        assert!(remember(&mut store, &Seen { shown: full, normal: None, maximized: true, screen: Some(s.clone()) }));
        let o = open(&store, std::slice::from_ref(&s));
        assert_eq!(o, Opening { bounds: rect(360., 130., 1200., 780.), screen: Some(0), maximized: true });
    }

    #[test]
    fn maximized_on_another_screen_reopens_on_that_one() {
        let screens = [screen("a", 0., 0., 1920., 1080.), screen("b", 1920., 0., 1920., 1080.)];
        let full = rect(1920., 0., 1920., 1040.);
        for normal in [Some(rect(100., 50., 1000., 700.)), None] {
            let mut store = saved(1000., 700., "a", Some((100., 50.)), false);
            assert!(remember(&mut store, &Seen { shown: full, normal, maximized: true, screen: Some(screens[1].clone()) }));
            let o = open(&store, &screens);
            assert_eq!((o.screen, o.maximized, o.bounds.size), (Some(1), true, size(px(1000.), px(700.))));
            assert!(full.contains(&o.bounds.center()));
        }
        // X11: one screen for all the monitors.
        let all = screen("x", 0., 0., 3840., 1080.);
        let mut store = saved(1000., 700., "x", Some((100., 50.)), false);
        assert!(remember(&mut store, &Seen { shown: full, normal: None, maximized: true, screen: Some(all.clone()) }));
        assert!(full.contains(&open(&store, &[all]).bounds.center()));
    }

    #[test]
    fn a_window_snapped_to_a_side_reopens_there() {
        let s = screen("a", 0., 0., 1920., 1080.);
        let mut store = AppStateStore::default();
        let half = rect(960., 0., 960., 1040.);
        let seen = Seen { shown: half, normal: Some(rect(100., 50., 1200., 780.)), maximized: false, screen: Some(s.clone()) };
        assert!(remember(&mut store, &seen));
        assert_eq!(open(&store, &[s]).bounds, half);
    }

    #[test]
    fn ten_starts_on_windows_never_move_nor_resize_the_window() {
        // The main monitor at 100 %, the window's at each scale, on each side, with a taskbar at its bottom.
        for (scale, thickness) in [(1., 8), (1.25, 9), (1.5, 11), (1.75, 12), (2., 13), (2.25, 15), (3., 19)] {
            for (mx, my) in [(1920, 0), (-2561, -313), (0, -1440)] {
                let logical = |v: i32| v as f32 / scale;
                let own = screen("own", logical(mx), logical(my), logical(3840), logical(2160));
                let screens = [screen("main", 0., 0., 1920., 1080.), own.clone()];
                let smallest = ((640. * scale) as i32 + 1, (520. * scale) as i32 + 1);
                for (w, h) in [smallest, (2347, 1561), (2501, 1777)] {
                    for maximized in [false, true] {
                        let first = [mx + 101 - thickness, my + 53, mx + 101 + w + thickness, my + 53 + h + thickness];
                        let (mut rect, mut store) = (first, AppStateStore::default());
                        let mut kept = None;
                        for start in 0..10 {
                            let normal = unframed(rect, scale, thickness);
                            let shown = if maximized { own.usable } else { normal };
                            remember(&mut store, &Seen { shown, normal: Some(normal), maximized, screen: Some(own.clone()) });
                            let now = (store.win_width, store.win_height, store.win_place.clone());
                            assert_eq!(*kept.get_or_insert(now.clone()), now, "start {start} at {scale}");
                            let o = open(&store, &screens);
                            assert_eq!((o.screen, o.maximized), (Some(1), maximized));
                            rect = framed(o.bounds, scale, thickness);
                            assert_eq!(rect, first, "start {start} at {scale}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn started_hidden_the_place_follows_the_screens_of_the_first_showing() {
        let store = saved(1000., 700., "b", Some((100., 50.)), true);
        let main = screen("main", 0., 0., 1920., 1080.);
        // At login the second screen still sleeps; it is on, at 200 %, when the window is shown.
        assert_eq!(open(&store, std::slice::from_ref(&main)).screen, None);
        let o = open(&store, &[main, screen("b", 960., 0., 1920., 1080.)]);
        assert_eq!(o, Opening { bounds: rect(1060., 50., 1000., 700.), screen: Some(1), maximized: true });
        assert_eq!(framed(o.bounds, 2., 13), [2107, 100, 4133, 1513]);
    }

    #[test]
    fn wayland_keeps_the_size_and_maximized_only() {
        let mut store = saved(900., 600., "x11", Some((100., 50.)), false);
        let shown = rect(0., 0., 1000., 700.);
        assert!(remember(&mut store, &Seen { shown, normal: Some(shown), maximized: false, screen: None }));
        let full = rect(0., 0., 1920., 1080.);
        assert!(remember(&mut store, &Seen { shown: full, normal: Some(shown), maximized: true, screen: None }));
        assert_eq!(store.win_place, Some(WindowPlace { screen: "x11".into(), at: Some((100., 50.)), maximized: true }));
        let o = opening(&store, &[screen("x11", 0., 0., 1920., 1080.)], None);
        assert_eq!(o, Opening { bounds: rect(0., 0., 1000., 700.), screen: None, maximized: true });
        // The outputs may not be known yet.
        assert_eq!(opening(&store, &[], None).bounds.size, size(px(1000.), px(700.)));
    }

    #[test]
    fn the_wide_size_of_the_old_app_is_left_alone_until_the_window_is_wide() {
        let s = screen("a", 0., 0., 1920., 1080.);
        let mut store = AppStateStore::default();
        store.extended_width = Some(1440.);
        store.extended_height = Some(900.);
        assert_eq!(open(&store, std::slice::from_ref(&s)).bounds.size, size(px(1200.), px(780.)));
        assert!(remember(&mut store, &windowed(rect(10., 10., 700., 600.), &s)));
        assert_eq!((store.win_width, store.extended_width), (Some(700.), Some(1440.)));
        assert!(remember(&mut store, &windowed(rect(10., 10., 1300., 800.), &s)));
        assert_eq!((store.extended_width, store.extended_height), (Some(1300.), Some(800.)));
    }
}
