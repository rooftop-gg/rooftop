//! Continuous screen and window capture through libwebrtc's desktop capturer, instead of a fresh
//! xcap screenshot for every picture.
//!
//! - Windows: Windows Graphics Capture (a game drawn by DirectX in a borderless window is seen),
//!   with libwebrtc's DirectX duplication as its own fallback. A game in exclusive fullscreen is
//!   black or missing there: its screen is read by `duplication` while it holds it.
//! - macOS 14+: ScreenCaptureKit, for a whole screen. libwebrtc only lets it take the first
//!   display without Apple's own picker, so it is used when the Mac has one screen; windows, and
//!   a chosen screen among several, stay on xcap. The sound is unchanged (`mac_screen_audio.m`).
//! - Linux X11: libwebrtc's X11 capturer, which keeps its copy of the screen and only reads back
//!   what changed (XDamage), and XComposite for a window. Wayland keeps its portal.
//!
//! The capturer keeps its session open and hands the newest picture on each `capture_frame()`.
//! xcap still draws the thumbnails of Rooftop's list, and stays the fallback when this capturer
//! cannot open the chosen source. Ids are xcap's: a window id is the same handle for both; a
//! screen is found again by the name xcap gives it, or is the system's only one (`ScreenKey`).

use livekit::webrtc::video_frame::I420Buffer;
use std::time::Duration;

/// The source libwebrtc should capture, as Rooftop's list named it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wanted {
    /// A window: xcap's id is the system's own window handle (HWND, CGWindowID, X11 window).
    Window(u64),
    /// A screen, found among the capturer's screens.
    Screen(ScreenKey),
}

/// How a screen chosen in xcap's list is found among libwebrtc's screens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenKey {
    /// Same name on both sides: Windows device name (`\\.\DISPLAY1`), X11 RandR output name.
    Name(String),
    /// The capturer cannot be told which screen (macOS ScreenCaptureKit without Apple's picker
    /// takes the first display): only right when the computer has a single screen.
    OnlyScreen { screens_on_system: usize },
}

/// What to tell the capturer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pick {
    /// Select this source id from the capturer's list.
    Source(u64),
    /// Select nothing: the capturer's own default source.
    Default,
}

/// One screen libwebrtc can capture, with the name xcap uses for it.
#[cfg_attr(
    not(any(target_os = "windows", target_os = "macos", target_os = "linux")),
    allow(dead_code)
)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenEntry {
    pub id: u64,
    pub name: String,
}

/// What to select in the capturer, or `None` to stay on xcap (never the wrong screen).
/// A window keeps its id. A screen by name must be found, or be the only screen there is (a single
/// X11 screen without RandR monitors is « the whole desktop »). The default source only stands for
/// the chosen screen when there is one screen.
#[cfg_attr(
    not(any(target_os = "windows", target_os = "macos", target_os = "linux")),
    allow(dead_code)
)]
///
/// `screens_on_system` is what Windows, macOS or X11 count themselves: the capturer leaves out a
/// screen it cannot open (a game in exclusive fullscreen on it), and the only one left in its list
/// is then the wrong one.
pub fn pick_source(
    screens: &[ScreenEntry],
    screens_on_system: usize,
    wanted: &Wanted,
) -> Option<Pick> {
    match wanted {
        Wanted::Window(id) => Some(Pick::Source(*id)),
        Wanted::Screen(ScreenKey::OnlyScreen { screens_on_system }) => {
            (*screens_on_system == 1).then_some(Pick::Default)
        }
        Wanted::Screen(ScreenKey::Name(name)) => {
            if !name.is_empty() {
                if let Some(s) = screens.iter().find(|s| s.name == *name) {
                    return Some(Pick::Source(s.id));
                }
            }
            match screens {
                [only] if screens_on_system == 1 => Some(Pick::Source(only.id)),
                _ => None,
            }
        }
    }
}

/// What one `grab` gave.
#[cfg_attr(
    not(any(target_os = "windows", target_os = "macos", target_os = "linux")),
    allow(dead_code)
)]
pub enum Grab {
    /// A new picture, already scaled and in I420, with the time the system took to give it and
    /// the time the conversion took.
    Frame {
        i420: I420Buffer,
        source_height: u32,
        capture: Duration,
        convert: Duration,
    },
    /// Nothing this time (first picture not there yet, window hidden for a moment).
    Temporary,
    /// The source is gone (window closed, permission refused).
    Permanent,
}

/// True on the systems where this capturer replaces xcap's screenshots.
pub const SUPPORTED: bool = cfg!(any(
    target_os = "windows",
    target_os = "macos",
    target_os = "linux"
));

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
pub use imp::ContinuousCapture;

/// Elsewhere there is nothing to open: xcap (or the Wayland portal) stays.
#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
pub struct ContinuousCapture {
    pub backend: &'static str,
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
impl ContinuousCapture {
    pub fn open(_wanted: &Wanted, _max_w: u32, _max_h: u32) -> Option<Self> {
        None
    }

    pub fn grab(&mut self) -> Grab {
        Grab::Permanent
    }

    pub fn is_on_wanted_screen(&self) -> bool {
        true
    }

    pub fn is_right_way(&self) -> bool {
        true
    }
}

/// The names of the capturer's screens from Windows' own list, both counted by display device.
/// Nothing when one of them is not there: they are not counted alike, and any guess could be the
/// wrong screen.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn name_by_device_index(source_ids: &[u64], devices: &[ScreenEntry]) -> Vec<ScreenEntry> {
    source_ids
        .iter()
        .map(|id| devices.iter().find(|d| d.id == *id).cloned())
        .collect::<Option<Vec<_>>>()
        .unwrap_or_default()
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
mod imp {
    use super::{Grab, Pick, ScreenEntry, ScreenKey, Wanted, pick_source};
    use livekit::webrtc::desktop_capturer::{
        CaptureError, DesktopCaptureSourceType, DesktopCapturer, DesktopCapturerOptions,
    };
    use livekit::webrtc::video_frame::I420Buffer;
    use std::sync::Arc;
    use std::time::Instant;

    #[derive(Default)]
    struct Slot {
        frame: Option<I420Buffer>,
        source_height: u32,
        error: Option<CaptureError>,
        entered: Option<Instant>,
        left: Option<Instant>,
    }

    /// An open libwebrtc session.
    struct Session {
        capturer: DesktopCapturer,
        slot: Arc<parking_lot::Mutex<Slot>>,
        pick: Pick,
    }

    enum Way {
        Webrtc(Session),
        /// A game holds the screen in exclusive fullscreen.
        #[cfg(target_os = "windows")]
        Held(super::super::duplication::HeldScreen),
    }

    /// An open capture session on one screen or window.
    pub struct ContinuousCapture {
        way: Way,
        wanted: Wanted,
        /// Name for the capture bench line (`capture-bench <backend> …`).
        pub backend: &'static str,
    }

    impl ContinuousCapture {
        /// Open the capture of `wanted`, pictures scaled to fit `max_w x max_h`.
        /// `None` when the system or libwebrtc cannot: the caller stays on xcap.
        pub fn open(wanted: &Wanted, max_w: u32, max_h: u32) -> Option<Self> {
            // Never libwebrtc for a game that holds its screen: it would open, and give black.
            #[cfg(target_os = "windows")]
            if let Some((screen, window)) = os::held(wanted) {
                let held = super::super::duplication::HeldScreen::open(screen, window, max_w, max_h)?;
                return Some(Self {
                    way: Way::Held(held),
                    wanted: wanted.clone(),
                    backend: "dxgi",
                });
            }
            let source_type = match wanted {
                Wanted::Window(_) => DesktopCaptureSourceType::Window,
                Wanted::Screen(_) => DesktopCaptureSourceType::Screen,
            };
            let backend = os::backend(source_type)?;
            os::prepare_thread();
            let mut options = DesktopCapturerOptions::new(source_type);
            options.set_include_cursor(true);
            #[cfg(target_os = "macos")]
            options.set_sck_system_picker(false);
            let mut capturer = DesktopCapturer::new(options)?;
            let screens = match wanted {
                Wanted::Screen(ScreenKey::Name(_)) => os::screens(&capturer),
                _ => Vec::new(),
            };
            let pick = pick_source(&screens, os::screens_on_system(), wanted)?;
            let slot = Arc::new(parking_lot::Mutex::new(Slot::default()));
            let cb_slot = slot.clone();
            let mut scratch: Vec<u8> = Vec::new();
            let source = match pick {
                Pick::Default => None,
                Pick::Source(id) => {
                    let found = capturer
                        .get_source_list()
                        .into_iter()
                        .find(|s| s.id() == id);
                    if found.is_none() {
                        rooftop_core::diag::log(format!(
                            "desktop capture: source {id} not offered by libwebrtc ({wanted:?}), xcap kept"
                        ));
                        return None;
                    }
                    found
                }
            };
            capturer.start_capture(source, move |result| {
                let entered = Instant::now();
                let mut s = cb_slot.lock();
                s.entered = Some(entered);
                match result {
                    Ok(frame) => {
                        let (w, h) = (frame.width().max(0) as u32, frame.height().max(0) as u32);
                        s.source_height = h;
                        s.frame = super::super::pixels::packed4_to_scaled_i420(
                            frame.data(),
                            frame.stride(),
                            w,
                            h,
                            max_w,
                            max_h,
                            true,
                            &mut scratch,
                        );
                        if s.frame.is_none() {
                            s.error = Some(CaptureError::Temporary);
                        }
                    }
                    Err(e) => s.error = Some(e),
                }
                s.left = Some(Instant::now());
            });
            Some(Self {
                way: Way::Webrtc(Session { capturer, slot, pick }),
                wanted: wanted.clone(),
                backend,
            })
        }

        /// Whether this still is the way to capture the source: a game takes its screen for itself,
        /// and gives it back, under a running share.
        pub fn is_right_way(&self) -> bool {
            match &self.way {
                #[cfg(target_os = "windows")]
                Way::Webrtc(_) => os::held(&self.wanted).is_none(),
                #[cfg(not(target_os = "windows"))]
                Way::Webrtc(_) => true,
                #[cfg(target_os = "windows")]
                Way::Held(held) => held.still_held(),
            }
        }

        /// Whether the chosen screen still is the one this capture gives. Only Windows renumbers
        /// its screens under a running capture.
        pub fn is_on_wanted_screen(&self) -> bool {
            if !cfg!(target_os = "windows") || !matches!(self.wanted, Wanted::Screen(ScreenKey::Name(_))) {
                return true;
            }
            match &self.way {
                Way::Webrtc(session) => {
                    let screens = os::screens(&session.capturer);
                    pick_source(&screens, os::screens_on_system(), &self.wanted) == Some(session.pick)
                }
                // Opened by the name of the screen, and again by its name.
                #[cfg(target_os = "windows")]
                Way::Held(_) => true,
            }
        }

        /// Ask for the newest picture (the callback runs during `capture_frame`).
        pub fn grab(&mut self) -> Grab {
            let session = match &mut self.way {
                Way::Webrtc(session) => session,
                #[cfg(target_os = "windows")]
                Way::Held(held) => return held.grab(),
            };
            let asked = Instant::now();
            *session.slot.lock() = Slot::default();
            session.capturer.capture_frame();
            let mut s = session.slot.lock();
            match (s.frame.take(), s.error.take()) {
                (Some(i420), _) => {
                    let entered = s.entered.unwrap_or(asked);
                    let left = s.left.unwrap_or(entered);
                    Grab::Frame {
                        i420,
                        source_height: s.source_height,
                        capture: entered.saturating_duration_since(asked),
                        convert: left.saturating_duration_since(entered),
                    }
                }
                (None, Some(CaptureError::Permanent)) => Grab::Permanent,
                _ => Grab::Temporary,
            }
        }
    }

    #[cfg(target_os = "windows")]
    mod os {
        use super::{ScreenEntry, ScreenKey, Wanted};
        use livekit::webrtc::desktop_capturer::{DesktopCaptureSourceType, DesktopCapturer};
        use std::collections::HashMap;

        pub fn backend(_: DesktopCaptureSourceType) -> Option<&'static str> {
            Some("wgc")
        }

        /// The screen a game holds in exclusive fullscreen, when it is the source or shows on it,
        /// with the window for a shared window.
        pub fn held(wanted: &Wanted) -> Option<(String, Option<u64>)> {
            use crate::video::duplication::{is_held, screen_held_by};
            match wanted {
                Wanted::Window(id) => Some((screen_held_by(*id)?, Some(*id))),
                Wanted::Screen(ScreenKey::Name(name)) => is_held(name).then(|| (name.clone(), None)),
                Wanted::Screen(ScreenKey::OnlyScreen { .. }) => None,
            }
        }

        /// Windows Graphics Capture runs on WinRT: the capture thread joins the multithreaded
        /// apartment (harmless when libwebrtc already did).
        pub fn prepare_thread() {
            use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
        }

        fn hmonitor_device_names() -> HashMap<u64, String> {
            use windows::Win32::Foundation::{LPARAM, RECT};
            use windows::Win32::Graphics::Gdi::{
                EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
            };
            use windows::core::BOOL;
            unsafe extern "system" fn cb(
                hmon: HMONITOR,
                _: HDC,
                _: *mut RECT,
                lparam: LPARAM,
            ) -> BOOL {
                let map = unsafe { &mut *(lparam.0 as *mut HashMap<u64, String>) };
                let mut info = MONITORINFOEXW::default();
                info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
                if unsafe { GetMonitorInfoW(hmon, &mut info.monitorInfo as *mut _ as *mut _) }
                    .as_bool()
                {
                    let len = info
                        .szDevice
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(info.szDevice.len());
                    let name = String::from_utf16_lossy(&info.szDevice[..len]);
                    if !name.is_empty() {
                        map.insert(hmon.0 as usize as u64, name.clone());
                        map.insert(hmon.0 as usize as u32 as u64, name);
                    }
                }
                BOOL(1)
            }
            let mut map = HashMap::new();
            unsafe {
                let _ = EnumDisplayMonitors(
                    None,
                    None,
                    Some(cb),
                    LPARAM(&mut map as *mut _ as isize),
                );
            }
            map
        }

        /// Resolve each libwebrtc screen source to its Windows GDI device name (`\\.\DISPLAY1`).
        /// Its own `display_id` (HMONITOR) or title when it gives one, else the number of the display
        /// device. A screen it leaves out is simply not in the list, and `pick_source` then stays on
        /// xcap, pinned to the chosen HMONITOR (never the wrong screen).
        pub fn screens(capturer: &DesktopCapturer) -> Vec<ScreenEntry> {
            use windows::Win32::Graphics::Gdi::{
                DISPLAY_DEVICE_ACTIVE, DISPLAY_DEVICE_ATTACHED_TO_DESKTOP,
                DISPLAY_DEVICE_MIRRORING_DRIVER, DISPLAY_DEVICEW, EnumDisplayDevicesW,
            };
            let sources = capturer.get_source_list();
            if sources.is_empty() {
                return Vec::new();
            }
            let hmon_names = hmonitor_device_names();
            let mut direct = Vec::new();
            for s in &sources {
                let id = s.id();
                let did = s.display_id().max(0) as u64;
                let title = s.title();
                let resolved = (did != 0)
                    .then(|| hmon_names.get(&did).cloned())
                    .flatten()
                    .or_else(|| hmon_names.get(&id).cloned())
                    .or_else(|| {
                        let t = title.trim();
                        t.starts_with(r"\\.\DISPLAY").then(|| t.to_string())
                    });
                if let Some(name) = resolved {
                    direct.push(ScreenEntry { id, name });
                }
            }
            if direct.len() == sources.len() {
                return direct;
            }
            // A single screen on the system: no need of its number.
            if let ([only], 1) = (sources.as_slice(), screens_on_system()) {
                let name = hmon_names.values().next().cloned().unwrap_or_default();
                return vec![ScreenEntry { id: only.id(), name }];
            }
            // Else by the number of the display device, which libwebrtc's DirectX capture uses too.
            let mut gdi = Vec::new();
            for index in 0u32..64 {
                let mut device = DISPLAY_DEVICEW {
                    cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
                    ..Default::default()
                };
                let found = unsafe {
                    EnumDisplayDevicesW(windows::core::PCWSTR::null(), index, &mut device, 0)
                };
                if !found.as_bool() {
                    break;
                }
                if !device.StateFlags.contains(DISPLAY_DEVICE_ACTIVE)
                    || !device.StateFlags.contains(DISPLAY_DEVICE_ATTACHED_TO_DESKTOP)
                    || device.StateFlags.contains(DISPLAY_DEVICE_MIRRORING_DRIVER)
                {
                    continue;
                }
                let len = device
                    .DeviceName
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(device.DeviceName.len());
                gdi.push(ScreenEntry {
                    id: index as u64,
                    name: String::from_utf16_lossy(&device.DeviceName[..len]),
                });
            }
            let ids: Vec<u64> = sources.iter().map(|s| s.id()).collect();
            super::super::name_by_device_index(&ids, &gdi)
        }

        pub fn screens_on_system() -> usize {
            use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CMONITORS};
            unsafe { GetSystemMetrics(SM_CMONITORS) }.max(0) as usize
        }
    }

    #[cfg(target_os = "macos")]
    mod os {
        use super::ScreenEntry;
        use livekit::webrtc::desktop_capturer::{DesktopCaptureSourceType, DesktopCapturer};

        /// ScreenCaptureKit for screens. libwebrtc's window capturer on macOS is the same
        /// CGWindowList screenshot as xcap's: windows stay on xcap.
        pub fn backend(kind: DesktopCaptureSourceType) -> Option<&'static str> {
            (kind == DesktopCaptureSourceType::Screen).then_some("sck")
        }

        pub fn prepare_thread() {}

        /// Screens are never looked up by name on macOS (`ScreenKey::OnlyScreen`).
        pub fn screens(_capturer: &DesktopCapturer) -> Vec<ScreenEntry> {
            Vec::new()
        }

        /// Not read either: `ScreenKey::OnlyScreen` carries it.
        pub fn screens_on_system() -> usize {
            0
        }
    }

    #[cfg(target_os = "linux")]
    pub(super) mod os {
        use super::ScreenEntry;
        use livekit::webrtc::desktop_capturer::{DesktopCaptureSourceType, DesktopCapturer};

        /// X11 only: under Wayland the capturer would open the portal a second time.
        /// A window also needs a window manager: libwebrtc lists windows by their `WM_STATE`
        /// property and, with no such atom on the server, its query kills the process (Xlib
        /// `BadAtom`, seen under a bare Xvfb).
        pub fn backend(kind: DesktopCaptureSourceType) -> Option<&'static str> {
            if crate::video::is_wayland_session() {
                return None;
            }
            if kind == DesktopCaptureSourceType::Window && !window_atoms_exist() {
                rooftop_core::diag::log("desktop capture x11: no window manager atoms, window on xcap");
                return None;
            }
            Some("x11")
        }

        /// The atoms libwebrtc's window list reads (`XAtomCache`), all set up by any EWMH window
        /// manager.
        pub const WINDOW_ATOMS: [&[u8]; 3] = [
            b"WM_STATE",
            b"_NET_WM_WINDOW_TYPE",
            b"_NET_WM_WINDOW_TYPE_NORMAL",
        ];

        pub fn screens_on_system() -> usize {
            xcap::Monitor::all().map_or(0, |all| all.len())
        }

        fn window_atoms_exist() -> bool {
            use x11rb::protocol::xproto::ConnectionExt;
            let Ok((c, _)) = x11rb::connect(None) else {
                return false;
            };
            WINDOW_ATOMS.iter().all(|name| {
                c.intern_atom(true, name)
                    .ok()
                    .and_then(|cookie| cookie.reply().ok())
                    .is_some_and(|r| r.atom != 0)
            })
        }

        pub fn prepare_thread() {}

        /// libwebrtc names an X11 screen by the atom of its RandR monitor's name, which is the
        /// output name xcap gives (`DP-1`); « the whole desktop » (-1) has no name.
        pub fn screens(capturer: &DesktopCapturer) -> Vec<ScreenEntry> {
            use x11rb::protocol::xproto::ConnectionExt;
            let conn = x11rb::connect(None).ok().map(|(c, _)| c);
            capturer
                .get_source_list()
                .into_iter()
                .map(|source| {
                    let id = source.id();
                    let name = u32::try_from(id)
                        .ok()
                        .zip(conn.as_ref())
                        .and_then(|(atom, c)| c.get_atom_name(atom).ok()?.reply().ok())
                        .map(|r| String::from_utf8_lossy(&r.name).into_owned())
                        .unwrap_or_default();
                    ScreenEntry { id, name }
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: u64, name: &str) -> ScreenEntry {
        ScreenEntry {
            id,
            name: name.to_string(),
        }
    }

    #[test]
    fn a_window_keeps_its_id() {
        assert_eq!(
            pick_source(&[], 2, &Wanted::Window(0x0004_0a2c)),
            Some(Pick::Source(0x0004_0a2c))
        );
    }

    #[test]
    fn the_default_source_only_stands_for_a_single_screen() {
        let only = |n| {
            Wanted::Screen(ScreenKey::OnlyScreen {
                screens_on_system: n,
            })
        };
        assert_eq!(pick_source(&[], 1, &only(1)), Some(Pick::Default));
        assert_eq!(
            pick_source(&[], 2, &only(2)),
            None,
            "two screens: xcap, never the wrong one"
        );
        assert_eq!(pick_source(&[], 0, &only(0)), None);
    }

    #[test]
    fn a_screen_by_name_is_found_among_the_screens() {
        let screens = [entry(0, r"\\.\DISPLAY1"), entry(2, r"\\.\DISPLAY3")];
        assert_eq!(
            pick_source(
                &screens,
                2,
                &Wanted::Screen(ScreenKey::Name(r"\\.\DISPLAY3".into()))
            ),
            Some(Pick::Source(2)),
            "the device index, not the position in the list"
        );
        assert_eq!(
            pick_source(
                &screens,
                2,
                &Wanted::Screen(ScreenKey::Name(r"\\.\DISPLAY2".into()))
            ),
            None,
            "two screens and no match: xcap is kept, never the wrong screen"
        );
    }

    #[test]
    fn the_only_screen_is_taken_when_names_differ() {
        let screens = [entry(u64::MAX, "")];
        assert_eq!(
            pick_source(&screens, 1, &Wanted::Screen(ScreenKey::Name("DP-1".into()))),
            Some(Pick::Source(u64::MAX))
        );
        assert_eq!(
            pick_source(&[], 1, &Wanted::Screen(ScreenKey::Name("DP-1".into()))),
            None
        );
    }

    /// Dec. 2026, Counter-Strike in exclusive fullscreen on the first of two screens: the capturer
    /// could not open that screen and left it out, so its list held the second one alone, and the
    /// second screen went out in the call instead of the first.
    #[test]
    fn the_other_screen_never_stands_for_one_the_capturer_left_out() {
        let devices = [entry(0, r"\\.\DISPLAY1"), entry(4, r"\\.\DISPLAY5")];
        let first = Wanted::Screen(ScreenKey::Name(r"\\.\DISPLAY1".into()));
        let all = name_by_device_index(&[0, 4], &devices);
        assert_eq!(pick_source(&all, 2, &first), Some(Pick::Source(0)));
        let left = name_by_device_index(&[4], &devices);
        assert_eq!(left, [entry(4, r"\\.\DISPLAY5")]);
        assert_eq!(pick_source(&left, 2, &first), None, "xcap, never the other screen");
        assert_eq!(pick_source(&[entry(0, "")], 2, &first), None, "nor one without a name");
        // Counted differently on both sides: no guess.
        assert!(name_by_device_index(&[0, 1], &devices).is_empty());
    }

    /// Real run on this Windows computer's screens, best with two of different sizes. Nothing shows,
    /// nothing is kept: `cargo test every_screen_gives_its_own_picture -- --ignored --nocapture`
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore]
    fn every_screen_gives_its_own_picture() {
        use livekit::webrtc::video_frame::VideoBuffer;
        use std::time::Instant;
        for screen in xcap::Monitor::all().expect("screens") {
            let (name, w, h) = (screen.name().unwrap(), screen.width().unwrap(), screen.height().unwrap());
            let wanted = Wanted::Screen(ScreenKey::Name(name.clone()));
            let mut cap = ContinuousCapture::open(&wanted, 3840, 2160).expect("a capture");
            let mut seen = None;
            for _ in 0..60 {
                if let Grab::Frame { i420, source_height, .. } = cap.grab() {
                    seen = Some((i420.width(), i420.height(), source_height));
                    break;
                }
                std::thread::sleep(Duration::from_millis(30));
            }
            let asked = Instant::now();
            for _ in 0..50 {
                assert!(cap.is_on_wanted_screen(), "{name}");
            }
            println!("{name} {w}x{h}: picture {seen:?}, right-screen check {:?} each", asked.elapsed() / 50);
            assert_eq!(seen, Some((w, h, h)), "{name}");
        }
    }

    /// Real X11 run, under Xvfb only (never on a desktop session):
    /// `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 xvfb-run -s "-screen 0 1920x1080x24"
    /// cargo test x11_ -- --ignored --nocapture`
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore]
    fn x11_screen_and_window_capture_under_xvfb() {
        use livekit::webrtc::video_frame::VideoBuffer;
        use std::time::Instant;
        use x11rb::connection::Connection;
        use x11rb::protocol::xproto::{ConnectionExt, CreateWindowAux, WindowClass};
        use x11rb::wrapper::ConnectionExt as _;
        assert!(
            std::env::var("DISPLAY").is_ok() && !crate::video::is_wayland_session(),
            "run under xvfb-run with WAYLAND_DISPLAY unset"
        );
        // A red window on the black screen.
        let (conn, screen_num) = x11rb::connect(None).expect("X server");
        let screen = &conn.setup().roots[screen_num];
        let win = conn.generate_id().unwrap();
        conn.create_window(
            screen.root_depth,
            win,
            screen.root,
            100,
            100,
            640,
            360,
            0,
            WindowClass::INPUT_OUTPUT,
            screen.root_visual,
            &CreateWindowAux::new().background_pixel(0x00ff_0000),
        )
        .unwrap();
        // What a window manager does: its atoms exist, WM_STATE = NormalState on the client.
        for name in imp::os::WINDOW_ATOMS {
            conn.intern_atom(false, name).unwrap().reply().unwrap();
        }
        let wm_state = conn
            .intern_atom(false, b"WM_STATE")
            .unwrap()
            .reply()
            .unwrap()
            .atom;
        conn.change_property32(
            x11rb::protocol::xproto::PropMode::REPLACE,
            win,
            wm_state,
            wm_state,
            &[1, 0],
        )
        .unwrap();
        conn.change_property8(
            x11rb::protocol::xproto::PropMode::REPLACE,
            win,
            x11rb::protocol::xproto::AtomEnum::WM_NAME,
            x11rb::protocol::xproto::AtomEnum::STRING,
            b"Hades II",
        )
        .unwrap();
        conn.map_window(win).unwrap();
        conn.flush().unwrap();
        std::thread::sleep(Duration::from_millis(300));

        let luma_at = |i420: &I420Buffer, x: u32, y: u32| {
            let (sy, _, _) = i420.strides();
            i420.data().0[(y * sy + x) as usize]
        };
        let grab_some = |cap: &mut ContinuousCapture, n: usize| {
            let mut times = Vec::new();
            let mut last = None;
            for _ in 0..n {
                let t = Instant::now();
                if let Grab::Frame { i420, .. } = cap.grab() {
                    times.push(t.elapsed().as_micros() as u32);
                    last = Some(i420);
                }
            }
            let (med, p95) = crate::video::median_and_p95(&mut times);
            (last.expect("a picture"), times.len(), med, p95)
        };

        // The whole screen, found by xcap's monitor name.
        let monitor = xcap::Monitor::all().unwrap().into_iter().next().unwrap();
        let name = monitor.name().unwrap_or_default();
        let wanted = Wanted::Screen(ScreenKey::Name(name.clone()));
        let mut cap = ContinuousCapture::open(&wanted, 1920, 1080).expect("x11 screen capture");
        assert_eq!(cap.backend, "x11");
        let (frame, got, med, p95) = grab_some(&mut cap, 120);
        assert_eq!((frame.width(), frame.height()), (1920, 1080));
        assert!(
            luma_at(&frame, 400, 250) > 60,
            "the red window is in the picture"
        );
        assert!(
            luma_at(&frame, 1500, 900) < 30,
            "the black screen around it"
        );
        let mut xcap_times = Vec::new();
        for _ in 0..30 {
            let t = Instant::now();
            let _ = monitor.capture_image().unwrap();
            xcap_times.push(t.elapsed().as_micros() as u32);
        }
        let (xmed, xp95) = crate::video::median_and_p95(&mut xcap_times);
        println!(
            "x11 screen {name:?}: {got}/120 pictures, capture+convert med={med}us p95={p95}us; xcap screenshot alone med={xmed}us p95={xp95}us"
        );

        // The window alone, by its X11 id (xcap's id).
        let mut cap = ContinuousCapture::open(&Wanted::Window(win as u64), 1920, 1080)
            .expect("x11 window capture");
        let (frame, got, med, p95) = grab_some(&mut cap, 60);
        assert_eq!((frame.width(), frame.height()), (640, 360));
        assert!(luma_at(&frame, 320, 180) > 60, "the window's red");
        println!("x11 window: {got}/60 pictures, med={med}us p95={p95}us");
    }
}
