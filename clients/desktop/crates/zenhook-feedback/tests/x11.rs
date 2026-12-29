//! Real windows on a real X server of our own (Xvfb), covered by another one.
#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use x11rb::connection::Connection;
use x11rb::protocol::composite::{ConnectionExt as _, Redirect};
use x11rb::protocol::xproto::{
    ConnectionExt as _, CreateGCAux, CreateWindowAux, Rectangle, WindowClass,
};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;
use zenhook_feedback::raw_window_handle::{
    HandleError, HasWindowHandle, RawWindowHandle, WindowHandle, XlibWindowHandle,
};
use zenhook_feedback::{NotPossible, capture_own_window};

const RED: u32 = 0x00ff_0000;
const GREEN: u32 = 0x0000_ff00;
const BLUE: u32 = 0x0000_00ff;

struct Window(u32);

impl HasWindowHandle for Window {
    fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
        let raw = RawWindowHandle::Xlib(XlibWindowHandle::new(self.0.into()));
        // SAFETY: an X11 window is a number, checked by the server.
        Ok(unsafe { WindowHandle::borrow_raw(raw) })
    }
}

struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn window(x: &RustConnection, at: i16, size: u16, color: u32) -> u32 {
    let screen = &x.setup().roots[0];
    let id = x.generate_id().unwrap();
    let look = CreateWindowAux::new()
        .background_pixel(color)
        .override_redirect(1);
    let class = WindowClass::INPUT_OUTPUT;
    x.create_window(0, id, screen.root, at, at, size, size, 0, class, 0, &look)
        .unwrap();
    x.map_window(id).unwrap();
    x.sync().unwrap();
    id
}

/// The upper half of `ours` in green.
fn paint(x: &RustConnection, ours: u32) {
    let pen = x.generate_id().unwrap();
    x.create_gc(pen, ours, &CreateGCAux::new().foreground(GREEN))
        .unwrap();
    let half = Rectangle {
        x: 0,
        y: 0,
        width: 100,
        height: 50,
    };
    x.poly_fill_rectangle(ours, pen, &[half]).unwrap();
    x.sync().unwrap();
}

#[test]
fn only_our_window_and_only_when_it_has_its_own_image() {
    // Started again as another process: it shows a window, says its number, and waits.
    if std::env::var_os("ZF_OTHER").is_some() {
        let (x, _) = x11rb::connect(None).unwrap();
        println!("window={}", window(&x, 300, 50, BLUE));
        std::thread::sleep(std::time::Duration::from_secs(60));
        return;
    }
    let server = Command::new("Xvfb")
        .args([
            "-displayfd",
            "1",
            "-screen",
            "0",
            "640x480x24",
            "-nolisten",
            "tcp",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(server) = server else {
        eprintln!("no Xvfb here: nothing tested");
        return;
    };
    let mut server = Server(server);
    let mut number = String::new();
    BufReader::new(server.0.stdout.take().unwrap())
        .read_line(&mut number)
        .unwrap();
    // SAFETY: the only test of this binary: no other thread reads the environment.
    unsafe { std::env::set_var("DISPLAY", format!(":{}", number.trim())) };

    let (x, _) = x11rb::connect(None).unwrap();
    let ours = window(&x, 10, 100, RED);
    let cover = window(&x, 60, 100, BLUE);
    paint(&x, ours);

    // No compositor: the cover would be in the picture, so there is none.
    assert_eq!(
        capture_own_window(&Window(ours)).unwrap_err(),
        NotPossible::NotAlone
    );

    // A compositor: our window whole, and nothing of the one that covers it.
    let (compositor, _) = x11rb::connect(None).unwrap();
    compositor
        .composite_query_version(0, 4)
        .unwrap()
        .reply()
        .unwrap();
    let root = x.setup().roots[0].root;
    compositor
        .composite_redirect_subwindows(root, Redirect::AUTOMATIC)
        .unwrap()
        .check()
        .unwrap();
    x.clear_area(false, ours, 0, 0, 0, 0).unwrap();
    paint(&x, ours);
    let picture = capture_own_window(&Window(ours)).unwrap();
    assert_eq!(picture.size(), (100, 100));
    let pixels = picture.rgba();
    let near = |at: usize, color: [u8; 3]| {
        pixels[at * 4..][..3]
            .iter()
            .zip(color)
            .all(|(a, b)| a.abs_diff(b) < 12)
    };
    assert!((0..100 * 40).all(|i| near(i, [0, 255, 0])), "green above");
    assert!(
        (100 * 60..100 * 100).all(|i| near(i, [255, 0, 0])),
        "red under, no blue"
    );

    // One color is no proof of anything drawn.
    assert_eq!(
        capture_own_window(&Window(cover)).unwrap_err(),
        NotPossible::Blank
    );
    x.unmap_window(ours).unwrap();
    x.sync().unwrap();
    assert_eq!(
        capture_own_window(&Window(ours)).unwrap_err(),
        NotPossible::Hidden
    );

    // The window of another process, then no window at all.
    let other = Command::new(std::env::current_exe().unwrap())
        .arg("--nocapture")
        .env("ZF_OTHER", "1")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut other = Server(other);
    let theirs = BufReader::new(other.0.stdout.take().unwrap())
        .lines()
        .find_map(|l| l.unwrap().split_once("window=")?.1.parse().ok())
        .unwrap();
    assert_eq!(
        capture_own_window(&Window(theirs)).unwrap_err(),
        NotPossible::NotOurs
    );
    assert_eq!(
        capture_own_window(&Window(0x00ff_ffff)).unwrap_err(),
        NotPossible::NotOurs
    );
}
