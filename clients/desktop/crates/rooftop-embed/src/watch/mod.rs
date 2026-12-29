//! Synchronized Watch Together helpers, local loopback HTTP+WS player bridge, and cross-platform
//! player host (strictly zero CDP / `--remote-debugging-port` so `navigator.webdriver` stays false
//! and YouTube SABR playback never hits the 44 s `ump.spsrejectfailure` cutoff):
//! - Windows: embeds native Microsoft Edge WebView2 (`wry`) inside a borderless Win32 owned
//!   `WS_POPUP` (`WS_EX_TOOLWINDOW`) overlay HWND anchored to Rooftop's main window at 0-frame lag
//!   above GPUI's DirectComposition `topmost=true` swapchain, hiding cleanly on modals/menus/tray
//!   and falling back to a synced browser window if WebView2 is unavailable.
//! - macOS: embeds native OS `WKWebView` (`wry`) directly inside the GPUI stage rect,
//!   hiding cleanly whenever GPUI modals/menus open and falling back to a synced window if unavailable.
//! - Linux (Wayland & X11): renders 100% inline inside Rooftop's GPUI stage tile (and Big,
//!   Fullscreen, and Popout views) by running a supervised non-CDP, non-headless Chromium/Brave
//!   process inside a private hidden `Xvfb` display (`DISPLAY=:NN`, `--ozone-platform=x11 --kiosk`,
//!   `O_CLOEXEC` pipe + process-group supervision) with pure-Rust `x11rb` BGRA frame capture and
//!   XTest mouse/scroll/keyboard forwarding, falling back to a supervised `--app` window only if
//!   `Xvfb` is not installed on the host. Zero GTK/WebKitGTK ABI dependencies in offline AppImages.
//!
//! Strictly complies with YouTube API Developer Policies & Twitch Developer Services Agreement:
//! official visible `youtube-nocookie.com` / `player.twitch.tv` / `clips.twitch.tv` embeds (>= 400x300 for Twitch),
//! individual client playback, zero scraping/restreaming/ad tampering, pauses automatically when hidden or left.

mod bridge;
mod external_window;
mod host;
mod links;
#[cfg(target_os = "linux")]
mod linux;
mod page;
mod surface;
mod webview;

pub use bridge::BridgeSnapshot;
pub use external_window::launch_synced_player_window;
pub use host::WatchHost;
pub use links::{WATCH_PRESETS, parse_watch_target};
pub use surface::{WatchInputEvent, WatchSurfaceStatus, map_tile_point_to_viewport};
pub use webview::*;

use rooftop_core::protocol::WatchState;

/// Sentinel peer key used when Watch Together participates in Rooftop's unified stage grid,
/// `StreamMode::Big`, `StreamMode::Fullscreen`, and multi-monitor `StreamPopoutView`.
pub const WATCH_STREAM_KEY: &str = "__watch__";

/// Computes expected playback position in milliseconds at `now_ms` (`0` for livestreams).
pub fn watch_position_ms(w: &WatchState, now_ms: u64) -> u64 {
    if w.live == Some(true) {
        return 0;
    }
    if !w.playing {
        return w.at_ms;
    }
    w.at_ms.saturating_add(now_ms.saturating_sub(w.updated_at))
}

pub fn fmt_watch_time(ms: u64) -> String {
    let total = ms / 1000;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

/// Synchronously terminates any active supervised Watch Together browser trees.
/// Safe to call from quit, auto-update relaunch, and drop paths on every platform.
pub fn shutdown_all_cdp_browsers_sync() {
    #[cfg(target_os = "linux")]
    linux::shutdown_all_watch_browsers_sync();
}

/// Non-deadlocking emergency teardown for panic hooks (uses `try_lock` on internal state).
pub fn shutdown_all_cdp_browsers_from_panic() {
    #[cfg(target_os = "linux")]
    linux::shutdown_all_watch_browsers_from_panic();
}

/// Cleans up orphaned Watch Together browsers left behind by crashed or older Rooftop instances
/// (both legacy `watch-cdp-*` and supervised `watch-app-*` directories on Linux).
pub fn reap_orphaned_cdp_browsers() {
    #[cfg(target_os = "linux")]
    linux::reap_orphaned_watch_browsers();
}
