//! The icon near the clock on Windows and Mac.

use tokio::sync::mpsc;

use rooftop_core::store::PresenceStatus;

use super::{TRAY_AVAILABLE, TraySnapshot, composite_tray_unread_dot, tray_tooltip_text};
#[cfg(target_os = "macos")]
use crate::os_shell::detect_system_light_theme;
use crate::os_shell::{OsCommand, register_os_cmd_sender};

struct NativeTrayState {
    tray: tray_icon::TrayIcon,
    item_open: tray_icon::menu::MenuItem,
    item_online: tray_icon::menu::CheckMenuItem,
    item_away: tray_icon::menu::CheckMenuItem,
    item_busy: tray_icon::menu::CheckMenuItem,
    item_mute: tray_icon::menu::MenuItem,
    item_leave: tray_icon::menu::MenuItem,
    item_quit: tray_icon::menu::MenuItem,
}

thread_local! {
    static TRAY_HOLD: std::cell::RefCell<Option<NativeTrayState>> = const { std::cell::RefCell::new(None) };
}

fn decode_native_tray_icon(in_voice: bool, unread: u32) -> Option<(tray_icon::Icon, bool)> {
    #[cfg(target_os = "macos")]
    let (tray_png, as_template): (&[u8], bool) = if unread > 0 {
        let light = detect_system_light_theme();
        let bytes: &[u8] = match (in_voice, light) {
            (true, true) => include_bytes!("../../../../../../../resources/tray/onLight@2x.png"),
            (true, false) => include_bytes!("../../../../../../../resources/tray/onDark@2x.png"),
            (false, true) => include_bytes!("../../../../../../../resources/tray/offLight@2x.png"),
            (false, false) => include_bytes!("../../../../../../../resources/tray/offDark@2x.png"),
        };
        (bytes, false)
    } else if in_voice {
        (include_bytes!("../../../../../../../resources/tray/onTemplate@2x.png"), true)
    } else {
        (include_bytes!("../../../../../../../resources/tray/offTemplate@2x.png"), true)
    };
    #[cfg(target_os = "windows")]
    let (tray_png, as_template): (&[u8], bool) = if in_voice {
        (include_bytes!("../../../../../../../resources/tray/onDark@2x.png"), false)
    } else {
        (include_bytes!("../../../../../../../resources/icons/48x48.png"), false)
    };

    let img = image::load_from_memory(tray_png).ok()?;
    let mut rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    if unread > 0 {
        composite_tray_unread_dot(rgba.as_mut(), w, h);
    }
    let icon = tray_icon::Icon::from_rgba(rgba.into_raw(), w, h).ok()?;
    Some((icon, as_template))
}

/// Native Windows & macOS system tray using `tray-icon` (created on the main thread before GPUI runs,
/// with menu/click events drained on a lightweight background thread).
pub fn spawn_system_tray(initial_status: PresenceStatus, os_tx: mpsc::UnboundedSender<OsCommand>) {
    use tray_icon::{
        TrayIconBuilder,
        menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    };
    #[cfg(target_os = "windows")]
    use tray_icon::{MouseButton, MouseButtonState, TrayIconEvent};

    register_os_cmd_sender(os_tx.clone());

    let Some((icon, as_template)) = decode_native_tray_icon(false, 0) else {
        return;
    };

    let item_open = MenuItem::with_id("open", "Ouvrir Rooftop", true, None);
    let item_online = CheckMenuItem::with_id(
        "status-online",
        "En ligne",
        true,
        initial_status == PresenceStatus::Online,
        None,
    );
    let item_away = CheckMenuItem::with_id(
        "status-away",
        "Absent",
        true,
        initial_status == PresenceStatus::Away,
        None,
    );
    let item_busy = CheckMenuItem::with_id(
        "status-busy",
        "Occupé",
        true,
        initial_status == PresenceStatus::Busy,
        None,
    );
    let item_mute = MenuItem::with_id("mute", "Couper le micro", false, None);
    let item_leave = MenuItem::with_id("leave", "Quitter le vocal", false, None);
    let item_quit = MenuItem::with_id("quit", "Quitter Rooftop", true, None);

    let menu = Menu::new();
    let _ = menu.append_items(&[
        &item_open,
        &PredefinedMenuItem::separator(),
        &item_online,
        &item_away,
        &item_busy,
        &PredefinedMenuItem::separator(),
        &item_mute,
        &item_leave,
        &PredefinedMenuItem::separator(),
        &item_quit,
    ]);

    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut builder = TrayIconBuilder::new()
        .with_tooltip("Rooftop")
        .with_icon(icon)
        .with_menu(Box::new(menu));
    #[cfg(target_os = "macos")]
    {
        builder = builder.with_icon_as_template(as_template);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = as_template;

    if let Ok(tray) = builder.build() {
        TRAY_AVAILABLE.store(true, std::sync::atomic::Ordering::Release);
        TRAY_HOLD.with(|slot| {
            *slot.borrow_mut() = Some(NativeTrayState {
                tray,
                item_open,
                item_online,
                item_away,
                item_busy,
                item_mute,
                item_leave,
                item_quit,
            });
        });

        let tx_menu = os_tx.clone();
        std::thread::Builder::new()
            .name("rooftop-tray-menu".into())
            .spawn(move || {
                let rx = MenuEvent::receiver();
                while let Ok(ev) = rx.recv() {
                    match ev.id.0.as_str() {
                        "open" => {
                            let _ = tx_menu.send(OsCommand::Focus);
                        }
                        "status-online" => {
                            let _ = tx_menu.send(OsCommand::SetStatus(PresenceStatus::Online));
                        }
                        "status-away" => {
                            let _ = tx_menu.send(OsCommand::SetStatus(PresenceStatus::Away));
                        }
                        "status-busy" => {
                            let _ = tx_menu.send(OsCommand::SetStatus(PresenceStatus::Busy));
                        }
                        "mute" => {
                            let _ = tx_menu.send(OsCommand::ToggleMute);
                        }
                        "leave" => {
                            let _ = tx_menu.send(OsCommand::LeaveVoice);
                        }
                        "quit" => {
                            let _ = tx_menu.send(OsCommand::Quit);
                        }
                        _ => {}
                    }
                }
            })
            .ok();

        #[cfg(target_os = "windows")]
        std::thread::Builder::new()
            .name("rooftop-tray-click".into())
            .spawn(move || {
                let rx = TrayIconEvent::receiver();
                while let Ok(ev) = rx.recv() {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = ev
                    {
                        let _ = os_tx.send(OsCommand::Focus);
                    }
                }
            })
            .ok();
        #[cfg(target_os = "macos")]
        let _ = os_tx;
    } else {
        TRAY_AVAILABLE.store(false, std::sync::atomic::Ordering::Release);
        let _ = os_tx.send(OsCommand::Focus);
    }
}

/// Must be called on the main UI thread (AppKit requires main-thread `NSStatusItem` updates).
pub fn update_system_tray(snap: TraySnapshot) {
    TRAY_HOLD.with(|slot| {
        let borrow = slot.borrow();
        let Some(state) = borrow.as_ref() else {
            return;
        };
        let en = snap.is_en;
        state
            .item_open
            .set_text(if en { "Open Rooftop" } else { "Ouvrir Rooftop" });
        state
            .item_online
            .set_text(if en { "Online" } else { "En ligne" });
        state
            .item_online
            .set_checked(snap.status == PresenceStatus::Online);
        state.item_away.set_text(if en { "Away" } else { "Absent" });
        state
            .item_away
            .set_checked(snap.status == PresenceStatus::Away);
        state.item_busy.set_text(if en { "Busy" } else { "Occupé" });
        state
            .item_busy
            .set_checked(snap.status == PresenceStatus::Busy);
        state.item_mute.set_text(if snap.muted {
            if en { "Unmute mic" } else { "Activer le micro" }
        } else if en {
            "Mute mic"
        } else {
            "Couper le micro"
        });
        state.item_mute.set_enabled(snap.in_voice);
        state
            .item_leave
            .set_text(if en { "Leave voice" } else { "Quitter le vocal" });
        state.item_leave.set_enabled(snap.in_voice);
        state
            .item_quit
            .set_text(if en { "Quit Rooftop" } else { "Quitter Rooftop" });

        let tip = tray_tooltip_text(&snap);
        let _ = state.tray.set_tooltip(Some(tip));
        if let Some((icon, as_template)) = decode_native_tray_icon(snap.in_voice, snap.unread) {
            #[cfg(target_os = "macos")]
            let _ = state.tray.set_icon_with_as_template(Some(icon), as_template);
            #[cfg(not(target_os = "macos"))]
            {
                let _ = as_template;
                let _ = state.tray.set_icon(Some(icon));
            }
        }
    });
}

pub fn destroy_system_tray() {
    TRAY_AVAILABLE.store(false, std::sync::atomic::Ordering::Release);
    TRAY_HOLD.with(|slot| {
        let _ = slot.borrow_mut().take();
    });
}
