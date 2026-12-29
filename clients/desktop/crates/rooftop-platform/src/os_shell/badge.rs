//! The unread count on the app's icon: dock, taskbar, or Linux launcher.

#[cfg(target_os = "windows")]
use super::window::windows_hwnd_raw;

#[cfg(target_os = "linux")]
struct BadgeCmd {
    count: u32,
    ack: Option<std::sync::mpsc::SyncSender<()>>,
}

#[cfg(target_os = "linux")]
fn coalesce_badge_batch(
    first: BadgeCmd,
    rx: &std::sync::mpsc::Receiver<BadgeCmd>,
) -> (u32, Vec<std::sync::mpsc::SyncSender<()>>) {
    let mut latest = first.count;
    let mut acks = Vec::new();
    if let Some(a) = first.ack {
        acks.push(a);
    }
    while let Ok(next) = rx.try_recv() {
        latest = next.count;
        if let Some(a) = next.ack {
            acks.push(a);
        }
    }
    (latest, acks)
}

#[cfg(target_os = "linux")]
fn linux_badge_payload(count: u32) -> String {
    let visible = if count > 0 { "true" } else { "false" };
    format!("{{'count': <int64 {count}>, 'count-visible': <{visible}>}}")
}

#[cfg(target_os = "linux")]
fn linux_badge_sender() -> &'static std::sync::mpsc::Sender<BadgeCmd> {
    static BADGE_TX: std::sync::OnceLock<std::sync::mpsc::Sender<BadgeCmd>> =
        std::sync::OnceLock::new();
    BADGE_TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<BadgeCmd>();
        std::thread::Builder::new()
            .name("rooftop-badge".into())
            .spawn(move || {
                while let Ok(first) = rx.recv() {
                    // Coalesce rapid bursts so the dock always settles on the final count in order
                    let (latest, acks) = coalesce_badge_batch(first, &rx);
                    let payload = linux_badge_payload(latest);
                    let _ = std::process::Command::new("gdbus")
                        .args([
                            "emit",
                            "--session",
                            "--object-path",
                            "/gg/rooftop/Rooftop",
                            "--signal",
                            "com.canonical.Unity.LauncherEntry.Update",
                            "application://gg.rooftop.Rooftop.desktop",
                            &payload,
                        ])
                        .output();
                    for ack in acks {
                        let _ = ack.try_send(());
                    }
                }
            })
            .ok();
        tx
    })
}

#[cfg(any(target_os = "windows", test))]
struct WinBadgeCmd {
    hwnd: isize,
    count: u32,
    ack: Option<std::sync::mpsc::SyncSender<()>>,
}

#[cfg(any(target_os = "windows", test))]
fn coalesce_win_badge_batch(
    first: WinBadgeCmd,
    rx: &std::sync::mpsc::Receiver<WinBadgeCmd>,
) -> (isize, u32, Vec<std::sync::mpsc::SyncSender<()>>) {
    let mut latest_hwnd = first.hwnd;
    let mut latest_count = first.count;
    let mut acks = Vec::new();
    if let Some(a) = first.ack {
        acks.push(a);
    }
    while let Ok(next) = rx.try_recv() {
        latest_hwnd = next.hwnd;
        latest_count = next.count;
        if let Some(a) = next.ack {
            acks.push(a);
        }
    }
    (latest_hwnd, latest_count, acks)
}

#[cfg(target_os = "windows")]
fn apply_windows_overlay_badge(
    bar: &mut Option<windows::Win32::UI::Shell::ITaskbarList3>,
    hwnd_raw: isize,
    count: u32,
) {
    use windows::Win32::{
        Foundation::HWND,
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::{
            Shell::{ITaskbarList3, TaskbarList},
            WindowsAndMessaging::{CreateIcon, DestroyIcon, HICON},
        },
    };
    use windows::core::{HSTRING, PCWSTR};

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    // Icon bits as Windows reads them (the way winit and tray-icon build theirs): BGRA, and a mask that is
    // the inverted alpha. Rasterized off the UI thread so bundled font parsing never stalls frames.
    let picture = if count > 0 { badge_picture_rgba(count) } else { None };
    let icon_data: Option<(Vec<u8>, Vec<u8>)> = picture.map(|mut rgba| {
        let mask: Vec<u8> = rgba
            .chunks_exact(4)
            .map(|p| p[3].wrapping_sub(u8::MAX))
            .collect();
        for p in rgba.chunks_exact_mut(4) {
            p.swap(0, 2);
        }
        (mask, rgba)
    });

    // Retry once if `explorer.exe` restarted and invalidated the cached `ITaskbarList3` proxy.
    for attempt in 0..2 {
        unsafe {
            if bar.is_none() {
                if let Ok(created) =
                    CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
                {
                    if created.HrInit().is_ok() {
                        *bar = Some(created);
                    }
                }
            }
            let Some(taskbar) = bar.as_ref() else {
                return;
            };
            let res = match icon_data.as_ref() {
                Some((mask, bgra)) => {
                    if let Ok(icon) = CreateIcon(None, 32, 32, 1, 32, mask.as_ptr(), bgra.as_ptr())
                    {
                        let r = taskbar.SetOverlayIcon(hwnd, icon, &HSTRING::from(count.to_string()));
                        let _ = DestroyIcon(icon);
                        r
                    } else {
                        return;
                    }
                }
                None => taskbar.SetOverlayIcon(hwnd, HICON::default(), PCWSTR::null()),
            };
            if res.is_ok() || attempt == 1 {
                return;
            }
            *bar = None;
        }
    }
}

/// Dedicated Windows COM STA worker for `ITaskbarList3::SetOverlayIcon`.
///
/// Running out-of-process COM STA calls on GPUI's main UI thread pumps a nested Win32 message
/// loop while `AppCell` is mutably borrowed, causing re-entrant foreground tasks to panic with
/// `RefCell already borrowed` or terminate the event pump. Keeping COM STA on a dedicated worker
/// thread eliminates main-thread re-entrancy and moves SVG/font rasterization off the UI thread.
#[cfg(target_os = "windows")]
fn windows_badge_sender() -> &'static std::sync::mpsc::Sender<WinBadgeCmd> {
    static WIN_BADGE_TX: std::sync::OnceLock<std::sync::mpsc::Sender<WinBadgeCmd>> =
        std::sync::OnceLock::new();
    WIN_BADGE_TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<WinBadgeCmd>();
        std::thread::Builder::new()
            .name("rooftop-win-badge".into())
            .spawn(move || {
                use windows::Win32::System::Com::{
                    COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize,
                };
                let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
                let mut bar: Option<windows::Win32::UI::Shell::ITaskbarList3> = None;
                while let Ok(first) = rx.recv() {
                    let (hwnd, count, acks) = coalesce_win_badge_batch(first, &rx);
                    apply_windows_overlay_badge(&mut bar, hwnd, count);
                    for ack in acks {
                        let _ = ack.try_send(());
                    }
                }
                drop(bar);
                if com.is_ok() {
                    unsafe { CoUninitialize() };
                }
            })
            .ok();
        tx
    })
}

/// What is for you, on the app's icon, as Electron does it (`electron/badge.ts`): the Mac's dock takes the
/// number, Windows a picture over the taskbar's icon, and every Linux dock reads the Unity launcher signal.
pub fn set_unread_badge(count: u32, window: &gpui::Window) {
    #[cfg(target_os = "linux")]
    {
        let _ = window;
        let _ = linux_badge_sender().send(BadgeCmd { count, ack: None });
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        // AppKit only on the main thread, where gpui runs the UI.
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let label = (count > 0).then(|| objc2_foundation::NSString::from_str(&count.to_string()));
            objc2_app_kit::NSApplication::sharedApplication(mtm)
                .dockTile()
                .setBadgeLabel(label.as_deref());
        }
    }
    #[cfg(target_os = "windows")]
    if let Some(hwnd) = windows_hwnd_raw(window) {
        let _ = windows_badge_sender().send(WinBadgeCmd {
            hwnd,
            count,
            ack: None,
        });
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (count, window);
    }
}

/// Synchronously clear the OS dock/taskbar badge during clean shutdown so quitting
/// never leaves a stale count stuck on the app icon.
pub fn clear_unread_badge_sync(window: &gpui::Window) {
    #[cfg(target_os = "linux")]
    {
        let _ = window;
        let (ack_tx, ack_rx) = std::sync::mpsc::sync_channel(1);
        if linux_badge_sender()
            .send(BadgeCmd {
                count: 0,
                ack: Some(ack_tx),
            })
            .is_ok()
        {
            let _ = ack_rx.recv_timeout(std::time::Duration::from_millis(500));
        }
    }
    #[cfg(target_os = "windows")]
    if let Some(hwnd) = windows_hwnd_raw(window) {
        let (ack_tx, ack_rx) = std::sync::mpsc::sync_channel(1);
        if windows_badge_sender()
            .send(WinBadgeCmd {
                hwnd,
                count: 0,
                ack: Some(ack_tx),
            })
            .is_ok()
        {
            let _ = ack_rx.recv_timeout(std::time::Duration::from_millis(500));
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        set_unread_badge(0, window);
    }
}

/// The picture Electron lays over the Windows taskbar icon (`src/main.ts` `badgePicture`): a red disc, the count
/// in white Barlow 700, "9+" past nine. Straight-alpha RGBA, 32×32.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn badge_picture_rgba(count: u32) -> Option<Vec<u8>> {
    use resvg::{tiny_skia, usvg};
    let text = if count > 9 { "9+".to_string() } else { count.to_string() };
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="#d4372e"/><text x="16" y="17" text-anchor="middle" dominant-baseline="central" font-family="Barlow" font-weight="700" font-size="20" fill="#ffffff">{text}</text></svg>"##
    );
    let mut opt = usvg::Options::default();
    for font in rooftop_core::assets_gen::FONT_ASSETS {
        opt.fontdb_mut().load_font_data(font.to_vec());
    }
    let tree = usvg::Tree::from_data(svg.as_bytes(), &opt).ok()?;
    let mut pixmap = tiny_skia::Pixmap::new(32, 32)?;
    resvg::render(&tree, tiny_skia::Transform::identity(), &mut pixmap.as_mut());
    Some(
        pixmap
            .pixels()
            .iter()
            .flat_map(|p| {
                let c = p.demultiply();
                [c.red(), c.green(), c.blue(), c.alpha()]
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn badge_picture_is_a_red_disc_with_white_barlow_digits() {
        for (count, shown) in [(3u32, "3"), (12, "9+")] {
            let rgba = badge_picture_rgba(count).expect("badge picture");
            assert_eq!(rgba.len(), 32 * 32 * 4, "{shown}");
            let px = |x: usize, y: usize| &rgba[(y * 32 + x) * 4..(y * 32 + x) * 4 + 4];
            assert_eq!(px(0, 0)[3], 0, "corner stays clear");
            assert_eq!(px(16, 3), &[0xd4, 0x37, 0x2e, 0xff], "disc is Electron's red");
            // The digits were drawn (the font was found): some pixels are white.
            let white = rgba.chunks_exact(4).filter(|p| p[0] > 240 && p[1] > 240 && p[2] > 240 && p[3] == 255).count();
            assert!(white > 20, "{shown}: only {white} white pixels");
            if let Ok(dir) = std::env::var("ROOFTOP_BADGE_PNG") {
                image::RgbaImage::from_raw(32, 32, rgba)
                    .unwrap()
                    .save(format!("{dir}/badge-{count}.png"))
                    .unwrap();
            }
        }
    }

#[cfg(target_os = "linux")]
    #[test]
    fn linux_badge_coalescing_keeps_latest_and_flushes_all_acks() {
        let (tx, rx) = std::sync::mpsc::channel::<BadgeCmd>();
        let (ack1_tx, ack1_rx) = std::sync::mpsc::sync_channel(1);
        let (ack2_tx, ack2_rx) = std::sync::mpsc::sync_channel(1);
        tx.send(BadgeCmd { count: 9, ack: None }).unwrap();
        tx.send(BadgeCmd { count: 3, ack: Some(ack1_tx) }).unwrap();
        tx.send(BadgeCmd { count: 0, ack: Some(ack2_tx) }).unwrap();

        let first = rx.recv().unwrap();
        let (latest, acks) = coalesce_badge_batch(first, &rx);
        assert_eq!(latest, 0);
        assert_eq!(acks.len(), 2);
        for ack in acks {
            ack.try_send(()).unwrap();
        }
        assert!(ack1_rx.try_recv().is_ok());
        assert!(ack2_rx.try_recv().is_ok());
    }

#[test]
    fn windows_badge_batch_coalesces_to_latest_hwnd_count_and_flushes_all_acks() {
        let (tx, rx) = std::sync::mpsc::channel();
        let (ack1_tx, ack1_rx) = std::sync::mpsc::sync_channel(1);
        let (ack2_tx, ack2_rx) = std::sync::mpsc::sync_channel(1);

        tx.send(WinBadgeCmd { hwnd: 101, count: 4, ack: None }).unwrap();
        tx.send(WinBadgeCmd { hwnd: 101, count: 9, ack: Some(ack1_tx) }).unwrap();
        tx.send(WinBadgeCmd { hwnd: 202, count: 0, ack: Some(ack2_tx) }).unwrap();

        let first = rx.recv().unwrap();
        let (hwnd, count, acks) = coalesce_win_badge_batch(first, &rx);
        assert_eq!(hwnd, 202);
        assert_eq!(count, 0);
        assert_eq!(acks.len(), 2);
        for ack in acks {
            ack.try_send(()).unwrap();
        }
        assert!(ack1_rx.try_recv().is_ok());
        assert!(ack2_rx.try_recv().is_ok());
    }

#[cfg(target_os = "linux")]
    #[test]
    fn linux_badge_payload_toggles_visibility_at_zero() {
        assert_eq!(
            linux_badge_payload(0),
            "{'count': <int64 0>, 'count-visible': <false>}"
        );
        assert_eq!(
            linux_badge_payload(9),
            "{'count': <int64 9>, 'count-visible': <true>}"
        );
    }
}
