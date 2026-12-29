//! The icon near the clock on Linux.

use tokio::sync::mpsc;

use rooftop_core::store::PresenceStatus;

use super::{TRAY_AVAILABLE, TraySnapshot, composite_tray_unread_dot, tray_tooltip_text};
use crate::os_shell::{OsCommand, register_os_cmd_sender};

static TRAY_UPDATE_TX: std::sync::OnceLock<mpsc::UnboundedSender<TraySnapshot>> =
    std::sync::OnceLock::new();

fn decode_linux_tray_argb(png: &[u8], with_dot: bool) -> (i32, i32, Vec<u8>) {
    match image::load_from_memory(png) {
        Ok(img) => {
            let mut rgba = img.to_rgba8();
            let (w, h) = rgba.dimensions();
            if with_dot {
                composite_tray_unread_dot(rgba.as_mut(), w, h);
            }
            let mut argb = Vec::with_capacity((w * h * 4) as usize);
            for p in rgba.pixels() {
                argb.extend_from_slice(&[p[3], p[0], p[1], p[2]]);
            }
            (w as i32, h as i32, argb)
        }
        Err(_) => (1, 1, vec![0xFF, 0xFF, 0xFF, 0xFF]),
    }
}

/// Native Linux StatusNotifierItem system tray (KDE / GNOME AppIndicator / Hyprland / Sway).
/// Uses pure-Rust `ksni` over D-Bus; silently no-ops when no desktop session bus is present (e.g. Xvfb/CI).
pub fn spawn_system_tray(initial_status: PresenceStatus, os_tx: mpsc::UnboundedSender<OsCommand>) {
    use ksni::TrayMethods;
    register_os_cmd_sender(os_tx.clone());

    struct RooftopTray {
        snap: TraySnapshot,
        os_tx: mpsc::UnboundedSender<OsCommand>,
        off_icon: (i32, i32, Vec<u8>),
        off_dot: (i32, i32, Vec<u8>),
        on_icon: (i32, i32, Vec<u8>),
        on_dot: (i32, i32, Vec<u8>),
    }

    impl ksni::Tray for RooftopTray {
        fn id(&self) -> String {
            "gg.rooftop.Rooftop".into()
        }

        fn title(&self) -> String {
            tray_tooltip_text(&self.snap)
        }

        fn tool_tip(&self) -> ksni::ToolTip {
            ksni::ToolTip {
                title: tray_tooltip_text(&self.snap),
                ..Default::default()
            }
        }

        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            let (w, h, data) = match (self.snap.in_voice, self.snap.unread > 0) {
                (true, true) => &self.on_dot,
                (true, false) => &self.on_icon,
                (false, true) => &self.off_dot,
                (false, false) => &self.off_icon,
            };
            vec![ksni::Icon {
                width: *w,
                height: *h,
                data: data.clone(),
            }]
        }

        fn activate(&mut self, _x: i32, _y: i32) {
            let _ = self.os_tx.send(OsCommand::Focus);
        }

        fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
            use ksni::menu::*;
            let en = self.snap.is_en;
            let status_idx = match self.snap.status {
                PresenceStatus::Online => 0,
                PresenceStatus::Away => 1,
                PresenceStatus::Busy => 2,
                PresenceStatus::Invisible => 3,
            };
            let mute_label = if self.snap.muted {
                if en { "Unmute mic" } else { "Activer le micro" }
            } else if en {
                "Mute mic"
            } else {
                "Couper le micro"
            };
            vec![
                StandardItem {
                    label: if en { "Open Rooftop" } else { "Ouvrir Rooftop" }.into(),
                    activate: Box::new(|this: &mut Self| {
                        let _ = this.os_tx.send(OsCommand::Focus);
                    }),
                    ..Default::default()
                }
                .into(),
                MenuItem::Separator,
                RadioGroup {
                    selected: status_idx,
                    select: Box::new(|this: &mut Self, idx| {
                        let st = match idx {
                            1 => PresenceStatus::Away,
                            2 => PresenceStatus::Busy,
                            3 => PresenceStatus::Invisible,
                            _ => PresenceStatus::Online,
                        };
                        this.snap.status = st;
                        let _ = this.os_tx.send(OsCommand::SetStatus(st));
                    }),
                    options: vec![
                        RadioItem {
                            label: if en { "Online" } else { "En ligne" }.into(),
                            ..Default::default()
                        },
                        RadioItem {
                            label: if en { "Away" } else { "Absent" }.into(),
                            ..Default::default()
                        },
                        RadioItem {
                            label: if en { "Busy" } else { "Occupé" }.into(),
                            ..Default::default()
                        },
                        RadioItem {
                            label: "Invisible".into(),
                            ..Default::default()
                        },
                    ],
                }
                .into(),
                MenuItem::Separator,
                StandardItem {
                    label: mute_label.into(),
                    enabled: self.snap.in_voice,
                    activate: Box::new(|this: &mut Self| {
                        let _ = this.os_tx.send(OsCommand::ToggleMute);
                    }),
                    ..Default::default()
                }
                .into(),
                StandardItem {
                    label: if en { "Leave voice" } else { "Quitter le vocal" }.into(),
                    enabled: self.snap.in_voice,
                    activate: Box::new(|this: &mut Self| {
                        let _ = this.os_tx.send(OsCommand::LeaveVoice);
                    }),
                    ..Default::default()
                }
                .into(),
                MenuItem::Separator,
                StandardItem {
                    label: if en { "Quit Rooftop" } else { "Quitter Rooftop" }.into(),
                    activate: Box::new(|this: &mut Self| {
                        let _ = this.os_tx.send(OsCommand::Quit);
                    }),
                    ..Default::default()
                }
                .into(),
            ]
        }
    }

    let off_png: &[u8] = include_bytes!("../../../../../../../resources/tray/offDark@2x.png");
    let on_png: &[u8] = include_bytes!("../../../../../../../resources/tray/onDark@2x.png");
    let off_icon = decode_linux_tray_argb(off_png, false);
    let off_dot = decode_linux_tray_argb(off_png, true);
    let on_icon = decode_linux_tray_argb(on_png, false);
    let on_dot = decode_linux_tray_argb(on_png, true);

    let (upd_tx, mut upd_rx) = mpsc::unbounded_channel::<TraySnapshot>();
    let _ = TRAY_UPDATE_TX.set(upd_tx);

    tokio::spawn(async move {
        let fallback_tx = os_tx.clone();
        let tray = RooftopTray {
            snap: TraySnapshot {
                status: initial_status,
                ..Default::default()
            },
            os_tx,
            off_icon,
            off_dot,
            on_icon,
            on_dot,
        };
        if let Ok(handle) = tray.spawn().await {
            TRAY_AVAILABLE.store(true, std::sync::atomic::Ordering::Release);
            while let Some(next) = upd_rx.recv().await {
                let _ = handle
                    .update(|t| {
                        t.snap = next;
                    })
                    .await;
            }
            // Keep the tray alive if the sender ever closes unexpectedly.
            std::mem::forget(handle);
        } else {
            TRAY_AVAILABLE.store(false, std::sync::atomic::Ordering::Release);
            // If launched with `--minimized` on a desktop without StatusNotifierItem, surface the window.
            let _ = fallback_tx.send(OsCommand::Focus);
        }
    });
}

pub fn update_system_tray(snap: TraySnapshot) {
    if let Some(tx) = TRAY_UPDATE_TX.get() {
        let _ = tx.send(snap);
    }
}

pub fn destroy_system_tray() {
    TRAY_AVAILABLE.store(false, std::sync::atomic::Ordering::Release);
}
