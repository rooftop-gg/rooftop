//! Who shows the player and where, on each system, while a room watches something together.

use std::sync::Arc;
#[cfg(target_os = "linux")]
use std::sync::atomic::AtomicUsize;

use gpui::RenderImage;
use tokio::sync::mpsc;

use rooftop_net::net::NetCommand;

#[cfg(target_os = "linux")]
use super::linux;
use super::{
    bridge::{BridgeSnapshot, WatchBridge},
    external_window::launch_synced_player_window,
    surface::{WatchInputEvent, WatchSurfaceFrame, WatchSurfaceStatus},
    webview::WatchWebViewDesired,
};

/// Cross-platform native Watch Together player host held by `RooftopApp`.
#[derive(Default)]
pub struct WatchHost {
    bridge: Option<WatchBridge>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    desired_webview: Option<WatchWebViewDesired>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    embed_failed: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    slot_too_small: bool,
    #[cfg(target_os = "linux")]
    inline_surface: Option<linux::ManagedLinuxInlineSurface>,
    #[cfg(target_os = "linux")]
    inline_embed_failed: bool,
    #[cfg(target_os = "linux")]
    external_override: bool,
    #[cfg(target_os = "linux")]
    current_frame: Option<WatchSurfaceFrame>,
    #[cfg(target_os = "linux")]
    last_frame_seq: u64,
    #[cfg(target_os = "linux")]
    managed_player: Option<linux::ManagedLinuxPlayer>,
    #[cfg(target_os = "linux")]
    auto_launched_channel: Option<String>,
    retired_images: Vec<Arc<RenderImage>>,
}

impl WatchHost {
    /// True when the active Watch Together player renders directly as a GPUI `RenderImage`
    /// inside Rooftop's stage tile (Linux `Xvfb` + `x11rb` inline surface).
    pub fn uses_inline_frame_surface(&self) -> bool {
        #[cfg(target_os = "linux")]
        {
            !self.inline_embed_failed
                && !self.external_override
                && (self.inline_surface.is_some() || linux::can_use_linux_inline_surface())
        }
        #[cfg(not(target_os = "linux"))]
        {
            false
        }
    }

    fn ensure_bridge(
        &mut self,
        rt: &tokio::runtime::Handle,
        net_cmd_tx: &mpsc::UnboundedSender<NetCommand>,
    ) -> Option<&WatchBridge> {
        if self.bridge.is_none() {
            match WatchBridge::start(rt, net_cmd_tx.clone()) {
                Ok(b) => self.bridge = Some(b),
                Err(e) => {
                    rooftop_core::diag::log(format!("watch bridge start failed: {e}"));
                    return None;
                }
            }
        }
        self.bridge.as_ref()
    }

    pub fn connected_players(&self) -> usize {
        self.bridge.as_ref().map_or(0, WatchBridge::connected_count)
    }

    pub fn take_player_audio(&self) -> Option<(u8, bool)> {
        self.bridge
            .as_ref()
            .and_then(WatchBridge::take_player_audio)
    }

    pub fn is_embedded_platform(&self) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            !self.embed_failed
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            false
        }
    }

    pub fn is_slot_too_small(&self) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.slot_too_small
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            false
        }
    }

    pub fn surface_status(&self) -> WatchSurfaceStatus {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            if self.embed_failed {
                WatchSurfaceStatus::Failed
            } else {
                WatchSurfaceStatus::Ready
            }
        }
        #[cfg(target_os = "linux")]
        {
            if let Some(surface) = self.inline_surface.as_ref() {
                surface.status()
            } else if self.inline_embed_failed {
                WatchSurfaceStatus::Failed
            } else if self.connected_players() > 0 {
                WatchSurfaceStatus::Ready
            } else {
                WatchSurfaceStatus::Idle
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            if self.connected_players() > 0 {
                WatchSurfaceStatus::Ready
            } else {
                WatchSurfaceStatus::Idle
            }
        }
    }

    pub fn has_live_surface(&self) -> bool {
        #[cfg(target_os = "linux")]
        {
            self.inline_surface.is_some()
        }
        #[cfg(not(target_os = "linux"))]
        {
            false
        }
    }

    pub fn pump_frame(&mut self, retired: &mut Vec<Arc<RenderImage>>) -> bool {
        if !self.retired_images.is_empty() {
            retired.append(&mut self.retired_images);
        }
        #[cfg(target_os = "linux")]
        {
            if let Some(surface) = self.inline_surface.as_ref() {
                if let Some(next) = surface.latest_frame() {
                    if next.seq != self.last_frame_seq {
                        self.last_frame_seq = next.seq;
                        if let Some(prev) = self.current_frame.replace(next) {
                            retired.push(prev.image);
                        }
                        return true;
                    }
                }
            } else if let Some(prev) = self.current_frame.take() {
                self.last_frame_seq = 0;
                retired.push(prev.image);
                return true;
            }
        }
        false
    }

    pub fn current_frame(&self) -> Option<WatchSurfaceFrame> {
        #[cfg(target_os = "linux")]
        {
            self.current_frame.clone()
        }
        #[cfg(not(target_os = "linux"))]
        {
            None
        }
    }

    pub fn send_input(&self, ev: WatchInputEvent) {
        #[cfg(target_os = "linux")]
        {
            if let Some(surface) = self.inline_surface.as_ref() {
                surface.send_input(ev);
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = ev;
        }
    }

    pub fn desired_webview_cloned(&self) -> Option<WatchWebViewDesired> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.desired_webview.clone()
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            None
        }
    }

    pub fn mark_embed_failed(&mut self) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.embed_failed = true;
            self.desired_webview = None;
        }
    }

    pub fn open_external_window(
        &mut self,
        rt: &tokio::runtime::Handle,
        net_cmd_tx: &mpsc::UnboundedSender<NetCommand>,
        snap: BridgeSnapshot,
    ) -> bool {
        let channel = snap.channel.clone();
        let Some(bridge) = self.ensure_bridge(rt, net_cmd_tx) else {
            return false;
        };
        let url = bridge.url(false);
        bridge.publish(snap);
        #[cfg(target_os = "linux")]
        {
            if let Some(surface) = self.inline_surface.take() {
                surface.stop(rt);
            }
            if let Some(prev) = self.current_frame.take() {
                self.retired_images.push(prev.image);
            }
            self.last_frame_seq = 0;
            self.external_override = true;
            if let Some(prev) = self.managed_player.take() {
                prev.stop(rt);
            }
            self.auto_launched_channel = Some(channel);
            if let Some(player) = linux::ManagedLinuxPlayer::start(rt, &url) {
                self.managed_player = Some(player);
                return true;
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = channel;
        }
        launch_synced_player_window(&url)
    }

    /// Synchronously stops any running Watch Together browser and local sync bridge.
    /// Must be called on quit, auto-update relaunch, and drop so no hidden audio/video outlives Rooftop.
    pub fn shutdown_sync(&mut self) {
        #[cfg(target_os = "linux")]
        {
            if let Some(surface) = self.inline_surface.take() {
                surface.stop_sync();
            }
            if let Some(prev) = self.current_frame.take() {
                self.retired_images.push(prev.image);
            }
            self.last_frame_seq = 0;
            self.external_override = false;
            self.inline_embed_failed = false;
            if let Some(player) = self.managed_player.take() {
                player.stop_sync();
            }
            self.auto_launched_channel = None;
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.desired_webview = None;
        }
        self.bridge = None;
    }

    /// Synchronizes the loopback bridge and either the native OS WebView (`WKWebView` on macOS,
    /// owned-popup `WebView2` on Windows) or the supervised non-CDP `--app` browser window on Linux.
    #[allow(clippy::too_many_arguments)]
    pub fn sync(
        &mut self,
        rt: &tokio::runtime::Handle,
        net_cmd_tx: &mpsc::UnboundedSender<NetCommand>,
        snap: BridgeSnapshot,
        slot_bounds: Option<gpui::Bounds<gpui::Pixels>>,
        overlay_covering: bool,
        is_fullscreen: bool,
    ) {
        let has_watch = snap.watch.is_some();
        let want_active = has_watch && snap.visible;
        let channel = snap.channel.clone();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let is_twitch = snap.watch.as_ref().and_then(|w| w.provider.as_deref()) == Some("twitch");
        if !want_active && self.bridge.is_none() {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                self.slot_too_small = false;
            }
            #[cfg(target_os = "linux")]
            {
                self.auto_launched_channel = None;
            }
            return;
        }
        let Some(bridge) = self.ensure_bridge(rt, net_cmd_tx) else {
            return;
        };
        let embed_url = bridge.url(true);
        let standalone_url = bridge.url(false);
        bridge.publish(snap);

        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let _ = (is_fullscreen, standalone_url, channel);
            let slot_ok = slot_bounds.is_some_and(|b| {
                let w = f32::from(b.size.width);
                let h = f32::from(b.size.height);
                if is_twitch {
                    w >= 400.0 && h >= 300.0
                } else {
                    w >= 200.0 && h >= 120.0
                }
            });
            self.slot_too_small =
                want_active && !overlay_covering && slot_bounds.is_some() && !slot_ok;
            let show_webview = want_active && !overlay_covering && slot_ok;
            if show_webview && !self.embed_failed {
                let b = slot_bounds.unwrap();
                let x: f64 = f32::from(b.origin.x) as f64;
                let y: f64 = f32::from(b.origin.y) as f64;
                let w: f64 = (f32::from(b.size.width) as f64).max(200.0);
                let h: f64 = (f32::from(b.size.height) as f64).max(120.0);
                self.desired_webview = Some(WatchWebViewDesired {
                    url: embed_url,
                    html: None,
                    ephemeral: false,
                    bounds: (x, y, w, h),
                    visible: true,
                    #[cfg(target_os = "windows")]
                    cutouts: Vec::new(),
                    #[cfg(target_os = "windows")]
                    dismiss_on_click: false,
                });
            } else if let Some(prev) = self.desired_webview.as_mut() {
                prev.visible = false;
            }
        }
        #[cfg(target_os = "linux")]
        {
            let _ = (slot_bounds, is_fullscreen, overlay_covering);
            if let Some(surface) = self.inline_surface.as_ref() {
                let st = surface.status();
                if st == WatchSurfaceStatus::Failed || !surface.is_alive() {
                    if let Some(dead) = self.inline_surface.take() {
                        dead.stop(rt);
                    }
                    if let Some(prev) = self.current_frame.take() {
                        self.retired_images.push(prev.image);
                    }
                    self.last_frame_seq = 0;
                    if st == WatchSurfaceStatus::Failed {
                        self.inline_embed_failed = true;
                    }
                }
            }
            if let Some(player) = self.managed_player.as_ref() {
                if !player.is_alive() {
                    self.managed_player = None;
                }
            }
            if want_active {
                let prefer_inline = !self.inline_embed_failed
                    && !self.external_override
                    && linux::can_use_linux_inline_surface();
                if prefer_inline {
                    if let Some(player) = self.managed_player.take() {
                        player.stop(rt);
                    }
                    if self.inline_surface.is_none() {
                        let connected_counter = self
                            .bridge
                            .as_ref()
                            .map(WatchBridge::connected_counter)
                            .unwrap_or_else(|| Arc::new(AtomicUsize::new(0)));
                        if let Some(surface) = linux::ManagedLinuxInlineSurface::start(
                            rt,
                            &embed_url,
                            connected_counter,
                        ) {
                            self.inline_surface = Some(surface);
                        } else if std::env::var_os("DISPLAY").is_some()
                            || std::env::var_os("WAYLAND_DISPLAY").is_some()
                        {
                            self.inline_embed_failed = true;
                        }
                    }
                } else if self.managed_player.is_none()
                    && self.auto_launched_channel.as_deref() != Some(channel.as_str())
                {
                    self.auto_launched_channel = Some(channel);
                    self.managed_player = linux::ManagedLinuxPlayer::start(rt, &standalone_url);
                }
            } else {
                self.auto_launched_channel = None;
                self.external_override = false;
                self.inline_embed_failed = false;
                if let Some(surface) = self.inline_surface.take() {
                    surface.stop(rt);
                }
                if let Some(prev) = self.current_frame.take() {
                    self.retired_images.push(prev.image);
                }
                self.last_frame_seq = 0;
                if let Some(player) = self.managed_player.take() {
                    player.stop(rt);
                }
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            let _ = (
                embed_url,
                standalone_url,
                channel,
                slot_bounds,
                overlay_covering,
                is_fullscreen,
            );
        }
    }
}
