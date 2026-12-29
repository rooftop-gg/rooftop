//! The icon near the clock: what it says, and its unread dot.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod native;

#[cfg(target_os = "linux")]
pub use linux::{destroy_system_tray, spawn_system_tray, update_system_tray};
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub use native::{destroy_system_tray, spawn_system_tray, update_system_tray};

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
use tokio::sync::mpsc;

use rooftop_core::store::PresenceStatus;

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
use crate::os_shell::{OsCommand, register_os_cmd_sender};

static TRAY_AVAILABLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// True once the OS system tray icon has registered cleanly (guards hide-to-tray so a user on a
/// trayless desktop or headless test is never stranded with an invisible window).
pub fn tray_is_available() -> bool {
    TRAY_AVAILABLE.load(std::sync::atomic::Ordering::Acquire)
}

/// Live state mirrored into the OS system tray (icon, tooltip, localized menu, mute/voice state).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraySnapshot {
    pub status: PresenceStatus,
    pub in_voice: bool,
    pub muted: bool,
    pub unread: u32,
    pub room_name: Option<String>,
    pub is_en: bool,
}

impl Default for TraySnapshot {
    fn default() -> Self {
        Self {
            status: PresenceStatus::Online,
            in_voice: false,
            muted: false,
            unread: 0,
            room_name: None,
            is_en: false,
        }
    }
}

pub fn tray_tooltip_text(snap: &TraySnapshot) -> String {
    let room = snap
        .room_name
        .as_deref()
        .map(str::trim)
        .filter(|s| snap.in_voice && !s.is_empty());
    match (room, snap.unread) {
        (Some(r), 0) => format!("Rooftop · {r}"),
        (Some(r), n) => format!("Rooftop · {r} ({n})"),
        (None, 0) => "Rooftop".to_string(),
        (None, 1) => {
            if snap.is_en {
                "Rooftop · 1 unread".to_string()
            } else {
                "Rooftop · 1 non lu".to_string()
            }
        }
        (None, n) => {
            if snap.is_en {
                format!("Rooftop · {n} unread")
            } else {
                format!("Rooftop · {n} non lus")
            }
        }
    }
}

/// Composite a crisp Electron-red unread dot in the top-right corner of a tray RGBA buffer.
fn composite_tray_unread_dot(rgba: &mut [u8], w: u32, h: u32) {
    if w < 12 || h < 12 || rgba.len() < (w * h * 4) as usize {
        return;
    }
    let r = ((w.min(h) as f32) * 0.22).clamp(3.0, 10.0);
    let cx = (w as f32) - r - 1.5;
    let cy = r + 1.5;
    let outer = r + 1.3;
    for y in 0..h {
        let dy = y as f32 + 0.5 - cy;
        if dy.abs() > outer + 1.0 {
            continue;
        }
        for x in 0..w {
            let dx = x as f32 + 0.5 - cx;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= outer {
                let idx = ((y * w + x) * 4) as usize;
                if dist <= r {
                    rgba[idx] = 0xD4;
                    rgba[idx + 1] = 0x37;
                    rgba[idx + 2] = 0x2E;
                    rgba[idx + 3] = 0xFF;
                } else {
                    // Thin dark halo so the dot separates cleanly on bright panels
                    rgba[idx] = 0x12;
                    rgba[idx + 1] = 0x12;
                    rgba[idx + 2] = 0x16;
                    rgba[idx + 3] = 0xDD;
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn spawn_system_tray(_initial_status: PresenceStatus, os_tx: mpsc::UnboundedSender<OsCommand>) {
    register_os_cmd_sender(os_tx);
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn update_system_tray(_snap: TraySnapshot) {}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn destroy_system_tray() {}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn tray_tooltip_and_unread_dot_work() {
        let mut snap = TraySnapshot::default();
        assert_eq!(tray_tooltip_text(&snap), "Rooftop");
        snap.unread = 1;
        assert_eq!(tray_tooltip_text(&snap), "Rooftop · 1 non lu");
        snap.is_en = true;
        snap.unread = 4;
        assert_eq!(tray_tooltip_text(&snap), "Rooftop · 4 unread");
        snap.in_voice = true;
        snap.room_name = Some("Lobby".into());
        assert_eq!(tray_tooltip_text(&snap), "Rooftop · Lobby (4)");
        snap.unread = 0;
        assert_eq!(tray_tooltip_text(&snap), "Rooftop · Lobby");

        let mut buf = vec![0u8; 48 * 48 * 4];
        composite_tray_unread_dot(&mut buf, 48, 48);
        let red_pixels = buf
            .chunks_exact(4)
            .filter(|p| p[0] == 0xD4 && p[1] == 0x37 && p[2] == 0x2E && p[3] == 0xFF)
            .count();
        assert!(red_pixels > 100, "expected red unread dot pixels, got {red_pixels}");
    }
}
