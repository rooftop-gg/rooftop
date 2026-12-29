//! Detached multi-monitor GPUI stream window: displays any watched stream (local or remote)
//! on another monitor (windowed or fullscreen) with zero-copy `Arc<RenderImage>` sharing,
//! proper per-window GPU texture retirement (`window.drop_image`), monitor switching, and re-dock.

use gpui::{
    App, Bounds, Context, FocusHandle, FontWeight, KeyDownEvent, MouseButton, Render,
    RenderImage, SharedString, TitlebarOptions, Window, WindowBounds, WindowHandle, WindowKind,
    WindowOptions, div, point, prelude::*, px, rgb, rgba, size,
};
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

use crate::assets::icon;

const TOPBAR_IDLE_MS: u64 = 2400;

#[derive(Debug, Clone)]
pub struct PopoutDisplayInfo {
    pub index: usize,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub enum PopoutCommand {
    Redock(String),
    ToggleMute(String),
    SetVolume {
        peer_key: String,
        volume: f32,
    },
    MoveToDisplay {
        peer_key: String,
        display_idx: usize,
        fullscreen: bool,
    },
    Closed(String),
}

#[derive(Clone)]
pub struct PopoutSnapshot {
    pub peer_key: String,
    pub peer_name: String,
    pub share_label: String,
    pub frame: Option<Arc<RenderImage>>,
    pub qual_label: String,
    pub has_audio: bool,
    pub audio_muted: bool,
    pub audio_volume: f32,
    pub audio_volume_max: f32,
    pub always_on_top: bool,
    pub is_local: bool,
    pub display_idx: usize,
    pub displays: Vec<PopoutDisplayInfo>,
    pub is_en: bool,
    pub closed: bool,
    /// The app's font size setting (1.0 at the standard 14 px): this window's text follows it too.
    pub font_scale: f32,
}

impl Default for PopoutSnapshot {
    fn default() -> Self {
        Self {
            peer_key: String::new(),
            peer_name: String::new(),
            share_label: String::new(),
            frame: None,
            qual_label: String::new(),
            has_audio: false,
            audio_muted: false,
            audio_volume: 1.0,
            audio_volume_max: 2.0,
            always_on_top: false,
            is_local: false,
            display_idx: 0,
            displays: Vec::new(),
            is_en: false,
            closed: false,
            font_scale: 1.0,
        }
    }
}

impl PopoutSnapshot {
    /// Whether what the window says (names, sound, screens, text size) changed, the picture aside.
    pub fn meta_differs(&self, next: &Self) -> bool {
        self.peer_name != next.peer_name
            || self.share_label != next.share_label
            || self.qual_label != next.qual_label
            || self.has_audio != next.has_audio
            || self.audio_muted != next.audio_muted
            || (self.audio_volume - next.audio_volume).abs() > 0.005
            || self.displays.len() != next.displays.len()
            || (self.font_scale - next.font_scale).abs() > 0.001
    }
}

pub struct StreamPopoutView {
    state: Arc<Mutex<PopoutSnapshot>>,
    cmd_tx: mpsc::UnboundedSender<PopoutCommand>,
    last_image: Option<Arc<RenderImage>>,
    focus_handle: FocusHandle,
    notified_closed: bool,
    topbar_visible: bool,
    idle_gen: u64,
    last_activity_at: Instant,
    vol_dragging: bool,
}

impl StreamPopoutView {
    pub fn new(
        state: Arc<Mutex<PopoutSnapshot>>,
        cmd_tx: mpsc::UnboundedSender<PopoutCommand>,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus_handle = cx.focus_handle();
        let mut view = Self {
            state,
            cmd_tx,
            last_image: None,
            focus_handle,
            notified_closed: false,
            topbar_visible: true,
            idle_gen: 0,
            last_activity_at: Instant::now(),
            vol_dragging: false,
        };
        view.schedule_idle_hide(cx);
        view
    }

    fn schedule_idle_hide(&mut self, cx: &mut Context<Self>) {
        self.idle_gen = self.idle_gen.wrapping_add(1);
        let seq = self.idle_gen;
        self.last_activity_at = Instant::now();
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(TOPBAR_IDLE_MS))
                .await;
            let _ = this.update(cx, |view, cx| {
                if view.idle_gen == seq && !view.vol_dragging {
                    view.topbar_visible = false;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn wake_topbar(&mut self, force_reset: bool, cx: &mut Context<Self>) {
        let was_hidden = !self.topbar_visible;
        if was_hidden {
            self.topbar_visible = true;
            self.schedule_idle_hide(cx);
            cx.notify();
        } else if force_reset || self.last_activity_at.elapsed() >= Duration::from_millis(180) {
            self.schedule_idle_hide(cx);
        }
    }

    fn set_popout_volume(&mut self, peer_key: &str, volume: f32, max_vol: f32, cx: &mut Context<Self>) {
        let clamped = volume.clamp(0.0, max_vol.max(0.01));
        self.state.lock().audio_volume = clamped;
        let _ = self.cmd_tx.send(PopoutCommand::SetVolume {
            peer_key: peer_key.to_string(),
            volume: clamped,
        });
        cx.notify();
    }
}

impl Drop for StreamPopoutView {
    fn drop(&mut self) {
        if !self.notified_closed {
            self.notified_closed = true;
            let key = self.state.lock().peer_key.clone();
            if !key.is_empty() {
                let _ = self.cmd_tx.send(PopoutCommand::Closed(key));
            }
        }
    }
}

impl Render for StreamPopoutView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let snap = self.state.lock().clone();
        window.set_rem_size(px(16.0 * snap.font_scale));
        if snap.closed {
            if let Some(old) = self.last_image.take() {
                let _ = window.drop_image(old);
            }
            self.notified_closed = true;
            window.remove_window();
            return div().size_full().bg(rgb(0x060609)).into_any_element();
        }

        // Retire previous GPU texture from this secondary window's atlas on every frame update.
        match (&self.last_image, &snap.frame) {
            (Some(prev), Some(next)) if !Arc::ptr_eq(prev, next) => {
                if let Some(old) = self.last_image.replace(next.clone()) {
                    let _ = window.drop_image(old);
                }
            }
            (None, Some(next)) => {
                self.last_image = Some(next.clone());
            }
            (Some(_), None) => {
                if let Some(old) = self.last_image.take() {
                    let _ = window.drop_image(old);
                }
            }
            _ => {}
        }

        let is_fs = window.is_fullscreen();
        let en = snap.is_en;
        let header_label = if snap.is_local && !snap.share_label.is_empty() {
            format!("{} · {}", snap.peer_name, snap.share_label)
        } else {
            snap.peer_name.clone()
        };

        let mut monitors_bar = div()
            .flex()
            .items_center()
            .gap(px(3.))
            .p(px(2.))
            .rounded(px(8.))
            .bg(rgba(0x00000078))
            .border_1()
            .border_color(rgba(0xFFFFFF22));

        for disp in &snap.displays {
            let d_idx = disp.index;
            let active = d_idx == snap.display_idx;
            let pk = snap.peer_key.clone();
            let tx = self.cmd_tx.clone();
            let disp_tag = if disp.height > 0 {
                format!("{} · {}p", d_idx + 1, disp.height)
            } else {
                format!("{}", d_idx + 1)
            };
            monitors_bar = monitors_bar.child(
                div()
                    .id(SharedString::from(format!("popout-mon-{d_idx}")))
                    .h(px(24.))
                    .min_w(px(26.))
                    .px(px(7.))
                    .rounded(px(6.))
                    .bg(if active { rgb(0x6554FA) } else { rgba(0x00000000) })
                    .hover(|s| s.bg(if active { rgb(0x6554FA) } else { rgba(0xFFFFFF24) }))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(rooftop_core::theme::fsz(11.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, win, _| {
                        let want_fs = ev.modifiers().shift || win.is_fullscreen();
                        if active && !ev.modifiers().shift {
                            return;
                        }
                        this.notified_closed = true;
                        let _ = tx.send(PopoutCommand::MoveToDisplay {
                            peer_key: pk.clone(),
                            display_idx: d_idx,
                            fullscreen: want_fs,
                        });
                    }))
                    .child(disp_tag),
            );
        }

        let pk_mute = snap.peer_key.clone();
        let tx_mute = self.cmd_tx.clone();
        let pk_dock = snap.peer_key.clone();
        let tx_dock = self.cmd_tx.clone();

        // Inline draggable stream volume slider (0..200% for remote streams, 0..100% for Watch Together)
        let vol_slider = if snap.has_audio && !snap.is_local {
            let max_vol = snap.audio_volume_max.max(0.01);
            let eff_val = if snap.audio_muted {
                0.0
            } else {
                snap.audio_volume.clamp(0.0, max_vol)
            };
            let frac = (eff_val / max_vol).clamp(0.0, 1.0);
            let display_pct = if snap.audio_muted {
                0
            } else {
                (snap.audio_volume.clamp(0.0, max_vol) * 100.0).round() as i32
            };
            let steps = 40usize;
            let mut hits = div()
                .absolute()
                .inset_0()
                .flex()
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|this, _, _, cx| {
                        this.vol_dragging = false;
                        this.wake_topbar(true, cx);
                        cx.notify();
                    }),
                )
                .on_mouse_up_out(
                    MouseButton::Left,
                    cx.listener(|this, _, _, cx| {
                        this.vol_dragging = false;
                        this.wake_topbar(true, cx);
                        cx.notify();
                    }),
                );
            for i in 0..=steps {
                let v = (i as f32 / steps as f32) * max_vol;
                let pk_d = snap.peer_key.clone();
                let pk_m = snap.peer_key.clone();
                hits = hits.child(
                    div()
                        .id(SharedString::from(format!("popout-vol-d-{i}")))
                        .flex_1()
                        .h_full()
                        .cursor_pointer()
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.vol_dragging = true;
                                this.topbar_visible = true;
                                this.set_popout_volume(&pk_d, v, max_vol, cx);
                            }),
                        )
                        .on_mouse_move(cx.listener(move |this, ev: &gpui::MouseMoveEvent, _, cx| {
                            if !this.vol_dragging {
                                return;
                            }
                            if ev.pressed_button == Some(MouseButton::Left) {
                                this.set_popout_volume(&pk_m, v, max_vol, cx);
                            } else {
                                this.vol_dragging = false;
                                this.wake_topbar(true, cx);
                            }
                        }))
                        .on_click(|_, _, cx| cx.stop_propagation()),
                );
            }
            let active_col = if snap.audio_muted {
                rgba(0xFFFFFF55)
            } else {
                rgb(0x7C6DFF)
            };
            Some(
                div()
                    .id("popout-vol-box")
                    .h(px(28.))
                    .px(px(8.))
                    .rounded(px(8.))
                    .bg(rgba(0x00000084))
                    .border_1()
                    .border_color(rgba(0xFFFFFF24))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        div()
                            .relative()
                            .w(px(76.))
                            .h(px(22.))
                            .flex()
                            .items_center()
                            .child(div().w_full().h(px(4.)).rounded_full().bg(rgba(0xFFFFFF2E)))
                            .child(
                                div()
                                    .absolute()
                                    .left_0()
                                    .top(px(9.))
                                    .h(px(4.))
                                    .w(gpui::relative(frac))
                                    .rounded_full()
                                    .bg(active_col),
                            )
                            .child(
                                div()
                                    .absolute()
                                    .top(px(5.))
                                    .left(gpui::relative(frac))
                                    .ml(px(-6.))
                                    .w(px(12.))
                                    .h(px(12.))
                                    .rounded_full()
                                    .bg(rgb(0xFFFFFF)),
                            )
                            .child(hits),
                    )
                    .child(
                        div()
                            .w(px(34.))
                            .font_family("JetBrains Mono")
                            .text_size(rooftop_core::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgba(0xFFFFFFCC))
                            .child(format!("{display_pct}%")),
                    ),
            )
        } else {
            None
        };

        let on_top = snap.always_on_top;
        let show_topbar = self.topbar_visible || self.vol_dragging;

        let top_bar = div()
            .id("popout-topbar")
            .absolute()
            .top_0()
            .left_0()
            .right_0()
            .px(px(12.))
            .pt(px(10.))
            .pb(px(22.))
            .bg(gpui::linear_gradient(
                180.,
                gpui::linear_color_stop(rgba(0x060609E0), 0.0),
                gpui::linear_color_stop(rgba(0x06060900), 1.0),
            ))
            .flex()
            .items_center()
            .gap(px(8.))
            .child(
                div()
                    .flex_shrink_0()
                    .px(px(7.))
                    .py(px(2.))
                    .rounded_full()
                    .bg(rgb(0xE12D39))
                    .text_size(rooftop_core::theme::fsz(10.))
                    .font_weight(FontWeight::EXTRA_BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .child("LIVE"),
            )
            .child(
                div()
                    .max_w(px(260.))
                    .truncate()
                    .text_size(rooftop_core::theme::fsz(13.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0xFFFFFF))
                    .child(header_label),
            )
            .when(!snap.qual_label.is_empty(), |row| {
                row.child(
                    div()
                        .px(px(8.))
                        .py(px(2.))
                        .rounded_full()
                        .bg(rgba(0xFFFFFF1C))
                        .font_family("JetBrains Mono")
                        .text_size(rooftop_core::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgba(0xFFFFFFDD))
                        .child(snap.qual_label.clone()),
                )
            })
            .child(div().flex_1())
            .when(snap.displays.len() > 1, |row| row.child(monitors_bar))
            .when(snap.has_audio, |row| {
                row.child(
                    div()
                        .id("popout-mute")
                        .w(px(28.))
                        .h(px(28.))
                        .rounded(px(8.))
                        .bg(if snap.audio_muted {
                            rgb(0xE12D39)
                        } else {
                            rgba(0x00000084)
                        })
                        .border_1()
                        .border_color(rgba(0xFFFFFF24))
                        .hover(|s| s.bg(if snap.audio_muted { rgb(0xC81E2B) } else { rgba(0xFFFFFF26) }))
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.wake_topbar(true, cx);
                            let _ = tx_mute.send(PopoutCommand::ToggleMute(pk_mute.clone()));
                        }))
                        .child(icon(
                            if snap.audio_muted { "volume-x" } else { "volume-2" },
                            14.,
                            rgb(0xFFFFFF),
                        )),
                )
            })
            .when_some(vol_slider, |row, slider| row.child(slider))
            .child(
                div()
                    .id("popout-pin")
                    .h(px(28.))
                    .px(px(9.))
                    .rounded(px(8.))
                    .bg(if on_top {
                        rgb(0x6554FA)
                    } else {
                        rgba(0x00000084)
                    })
                    .border_1()
                    .border_color(if on_top {
                        rgba(0xFFFFFF44)
                    } else {
                        rgba(0xFFFFFF24)
                    })
                    .hover(|s| {
                        s.bg(if on_top {
                            rgb(0x5544E8)
                        } else {
                            rgba(0xFFFFFF26)
                        })
                    })
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(rooftop_core::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0xFFFFFF))
                    .cursor_pointer()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(|this, _, win, cx| {
                        let next = {
                            let mut st = this.state.lock();
                            st.always_on_top = !st.always_on_top;
                            st.always_on_top
                        };
                        let _ = crate::os_shell::set_window_always_on_top(win, next);
                        this.wake_topbar(true, cx);
                        cx.notify();
                    }))
                    .child(icon("pin", 13., rgb(0xFFFFFF)))
                    .child(if en {
                        "Always on top"
                    } else {
                        "Épingler au premier plan"
                    }),
            )
            .child(
                div()
                    .id("popout-fs")
                    .w(px(28.))
                    .h(px(28.))
                    .rounded(px(8.))
                    .bg(rgba(0x00000084))
                    .border_1()
                    .border_color(rgba(0xFFFFFF24))
                    .hover(|s| s.bg(rgba(0xFFFFFF26)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(|this, _, win, cx| {
                        win.toggle_fullscreen();
                        this.wake_topbar(true, cx);
                        cx.notify();
                    }))
                    .child(icon(
                        if is_fs { "minimize-2" } else { "maximize-2" },
                        14.,
                        rgb(0xFFFFFF),
                    )),
            )
            .child(
                div()
                    .id("popout-redock")
                    .h(px(28.))
                    .px(px(10.))
                    .rounded(px(8.))
                    .bg(rgba(0x00000084))
                    .border_1()
                    .border_color(rgba(0xFFFFFF24))
                    .hover(|s| s.bg(rgba(0xFFFFFF26)))
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(rooftop_core::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0xFFFFFF))
                    .cursor_pointer()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, win, _| {
                        this.notified_closed = true;
                        let _ = tx_dock.send(PopoutCommand::Redock(pk_dock.clone()));
                        win.remove_window();
                    }))
                    .child(icon("app-window", 13., rgb(0xFFFFFF)))
                    .child(if en { "Dock back" } else { "Rattacher" }),
            );

        rooftop_rtc::video::record_stream_picture(div(), &snap.peer_name)
            .id("stream-popout-root")
            .track_focus(&self.focus_handle)
            .relative()
            .size_full()
            .bg(rgb(0x060609))
            .flex()
            .items_center()
            .justify_center()
            .on_mouse_move(cx.listener(|this, _, _, cx| {
                this.wake_topbar(false, cx);
            }))
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, win, cx| {
                this.wake_topbar(true, cx);
                if ev.keystroke.key == "escape" && win.is_fullscreen() {
                    win.toggle_fullscreen();
                    cx.notify();
                }
            }))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, ev: &gpui::MouseDownEvent, win, cx| {
                    this.wake_topbar(true, cx);
                    if ev.click_count >= 2 {
                        win.toggle_fullscreen();
                        cx.notify();
                    }
                }),
            )
            .map(|el| {
                if let Some(frame) = snap.frame {
                    el.child(rooftop_rtc::video::whole_picture(frame))
                } else {
                    el.child(
                        div()
                            .flex()
                            .flex_col()
                            .items_center()
                            .gap_2()
                            .child(icon("monitor", 30., rgba(0xFFFFFF66)))
                            .child(
                                div()
                                    .text_size(rooftop_core::theme::fsz(13.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgba(0xFFFFFFAA))
                                    .child(if en {
                                        "Connecting to stream…"
                                    } else {
                                        "Connexion au flux…"
                                    }),
                            ),
                    )
                }
            })
            .when(show_topbar, |el| el.child(top_bar))
            .into_any_element()
    }
}

/// Open a dedicated secondary GPUI window for a detached stream on `display_idx`
/// (optionally entering fullscreen right away on that monitor).
pub fn open_stream_popout_window(
    state: Arc<Mutex<PopoutSnapshot>>,
    cmd_tx: mpsc::UnboundedSender<PopoutCommand>,
    display_idx: usize,
    start_fullscreen: bool,
    cx: &mut App,
) -> Option<WindowHandle<StreamPopoutView>> {
    let displays = cx.displays();
    let target_disp = displays
        .get(display_idx)
        .cloned()
        .or_else(|| cx.primary_display());
    let target_display_id = target_disp.as_ref().map(|d| d.id());

    let window_bounds = if let Some(disp) = target_disp {
        let db = disp.bounds();
        let bx: f32 = db.origin.x.into();
        let by: f32 = db.origin.y.into();
        let dw: f32 = db.size.width.into();
        let dh: f32 = db.size.height.into();
        if start_fullscreen {
            WindowBounds::Fullscreen(db)
        } else {
            let w = (dw * 0.72).clamp(480.0, 1120.0).min(dw);
            let h = (w * 9.0 / 16.0).clamp(300.0, 660.0).min(dh);
            let ox = bx + ((dw - w) * 0.5).max(0.0);
            let oy = by + ((dh - h) * 0.5).max(0.0);
            WindowBounds::Windowed(Bounds {
                origin: point(px(ox), px(oy)),
                size: size(px(w), px(h)),
            })
        }
    } else {
        WindowBounds::Windowed(Bounds {
            origin: point(px(80.), px(80.)),
            size: size(px(960.), px(540.)),
        })
    };

    let title = {
        let snap = state.lock();
        if snap.peer_name.is_empty() {
            "Rooftop · Stream".to_string()
        } else {
            format!("Rooftop · {}", snap.peer_name)
        }
    };

    let mut opts = WindowOptions::new()
        .titlebar(Some(TitlebarOptions {
            title: Some(SharedString::from(title)),
            ..Default::default()
        }))
        .focus(true)
        .is_movable(true)
        .is_resizable(true)
        .kind(WindowKind::Normal)
        .window_bounds(Some(window_bounds));
    opts.display_id = target_display_id;
    #[cfg(target_os = "linux")]
    {
        opts = opts.app_id(Some("gg.rooftop.Rooftop".to_string()));
    }
    let start_on_top = state.lock().always_on_top;
    cx.open_window(opts, |window, cx| {
        if start_on_top {
            let _ = crate::os_shell::set_window_always_on_top(window, true);
        }
        let view = cx.new(|cx| StreamPopoutView::new(state, cmd_tx, cx));
        let fh = view.read(cx).focus_handle.clone();
        window.focus(&fh, cx);
        view
    })
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TestApp;

    /// A window already open follows a change of the font size setting, even on a still picture.
    #[test]
    fn a_new_font_size_alone_changes_the_window() {
        let shown = PopoutSnapshot::default();
        assert!(!shown.meta_differs(&PopoutSnapshot::default()));
        assert!(shown.meta_differs(&PopoutSnapshot { font_scale: 1.25, ..PopoutSnapshot::default() }));
    }

    /// The detached window shows the whole screen, whatever its shape and the window's.
    #[test]
    fn the_detached_window_shows_the_whole_screen() {
        let mut app = TestApp::with_text_system_and_assets(
            Arc::new(gpui_ce_parley::ParleyTextSystem::new_with_system_font(
                gpui_ce_parley::SystemFonts::Skip,
                "Barlow",
            )),
            Arc::new(crate::assets::RooftopAssets),
        );
        app.update(crate::assets::load_rooftop_fonts);
        let mut failures = Vec::new();
        for (win_w, win_h) in [(1280f32, 800f32), (1920., 1080.), (900., 900.)] {
            for (img_w, img_h) in [(1920u32, 1080u32), (3440, 1440), (1080, 1920)] {
                let image = rooftop_rtc::video::bgra_to_render_image(img_w, img_h, vec![0; (img_w * img_h * 4) as usize])
                    .expect("a test picture");
                let state = Arc::new(Mutex::new(PopoutSnapshot {
                    peer_key: "peer-0".into(),
                    peer_name: "Joueur 0".into(),
                    frame: Some(image),
                    ..PopoutSnapshot::default()
                }));
                let (tx, _rx) = mpsc::unbounded_channel();
                let bounds = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
                let options = WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    ..WindowOptions::default()
                };
                let mut window =
                    app.open_window_with_options(options, move |_, cx| StreamPopoutView::new(state, tx, cx));
                rooftop_rtc::video::STREAM_PICTURES.with(|p| p.borrow_mut().clear());
                window.update(|_, _, cx| cx.notify());
                window.draw();
                let pic = rooftop_rtc::video::STREAM_PICTURES.with(|p| p.borrow().last().map(|(_, b)| *b));
                let case = format!("{win_w}x{win_h} window, {img_w}x{img_h} screen");
                match pic {
                    Some(b)
                        if f32::from(b.origin.x) >= -1.0
                            && f32::from(b.origin.y) >= -1.0
                            && f32::from(b.origin.x + b.size.width) <= win_w + 1.0
                            && f32::from(b.origin.y + b.size.height) <= win_h + 1.0 => {}
                    other => failures.push(format!("{case}: picture {other:?}")),
                }
            }
        }
        assert!(failures.is_empty(), "screens cut:\n{}", failures.join("\n"));
    }

    /// The detached window's text follows the app's font size setting, like the main window.
    #[test]
    fn the_detached_window_follows_the_font_size() {
        let mut app = TestApp::with_text_system_and_assets(
            Arc::new(gpui_ce_parley::ParleyTextSystem::new_with_system_font(
                gpui_ce_parley::SystemFonts::Skip,
                "Barlow",
            )),
            Arc::new(crate::assets::RooftopAssets),
        );
        app.update(crate::assets::load_rooftop_fonts);
        for scale in [1.0f32, 20.0 / 14.0] {
            let state = Arc::new(Mutex::new(PopoutSnapshot {
                peer_name: "Joueur 0".into(),
                font_scale: scale,
                ..PopoutSnapshot::default()
            }));
            let (tx, _rx) = mpsc::unbounded_channel();
            let mut window = app.open_window(move |_, cx| StreamPopoutView::new(state, tx, cx));
            window.draw();
            let rem = window.update(|_, window, _| f32::from(window.rem_size()));
            assert!((rem - 16.0 * scale).abs() < 0.01, "scale {scale}: rem {rem}");
        }
    }
}
