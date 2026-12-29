//! GPUI Watch Together panel rendered at the top of the voice stage (`native/src/ui/room.rs`).
//! 1:1 parity with `src/watch-ui.ts`: URL paste + Rooftop Live,
//! Play/Pause/Next/Stop, host-only lock toggle, Mute-on-join room switch, and shared queue.

use gpui::{
    AnyElement, Context, Focusable, FontWeight, KeyDownEvent, KeyUpEvent, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, ScrollDelta, ScrollWheelEvent,
    SharedString, div, prelude::*, px, rgb, rgba,
};

use crate::{
    assets::icon,
    i18n::{Lang, Words},
    protocol::{Channel, ClientMessage, RadioState, WatchState},
    radio::{RADIO_PRESETS, RadioStatus, clean_radio_title, find_radio_preset, parse_radio_stream_url},
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        menu::track_anchor_bounds,
        motion, stream_view::StreamMode, styled_text_input, tooltip_pill,
    },
    watch::{
        WATCH_STREAM_KEY, WatchSurfaceStatus, fmt_watch_time, parse_watch_target,
        watch_position_ms,
    },
};

// One file per subject (they were here: what was private is pub(super)).
mod drawer;
mod stage_tile;
mod radio;
mod launcher;
pub use self::{
    stage_tile::*,
};
use self::{
    drawer::*,
    radio::*,
    launcher::*,
};

pub fn render_watch_panel(
    app: &RooftopApp,
    ch: &Channel,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    let watch = ch.watch.as_ref();
    let radio = if watch.is_none() { ch.radio.as_ref() } else { None };
    let picker_open = app.watch_picker_room.as_deref() == Some(ch.id.as_str());
    if watch.is_none() && radio.is_none() && !picker_open {
        return None;
    }
    // Active Watch Together now renders directly as a first-class full-stage cinema tile inside `room.rs`.
    // Only render this compact top banner when Watch is dismissed or popped out to another monitor.
    if watch.is_some() && app.is_watch_stage_visible(ch) {
        return None;
    }
    let can_lead = app.can_manage_room(ch) || app.is_hub_staff();
    let host_only = watch
        .and_then(|s| s.host_only)
        .or_else(|| radio.and_then(|r| r.host_only))
        .unwrap_or(false);
    let can_control = (!host_only && !app.is_self_guest()) || can_lead;
    let is_en = app.store.lang == Lang::En;

    if let Some(ws) = watch {
        Some(render_active_watch_banner(app, ch, ws, can_lead, can_control, is_en, t, w, cx))
    } else if let Some(rs) = radio {
        Some(render_active_radio(app, ch, rs, can_lead, can_control, is_en, t, w, cx))
    } else {
        Some(render_watch_launcher(app, ch, can_lead, can_control, is_en, t, w, cx))
    }
}

fn send_watch_op(app: &mut RooftopApp, channel: String, op: &str) {
    app.send_server_raw(ClientMessage::Watch {
        channel,
        op: op.to_string(),
        video_id: None,
        provider: None,
        kind: None,
        title: None,
        live: None,
        at_ms: None,
        item_id: None,
        host_only: None,
    });
}

impl RooftopApp {
    /// Submits a Watch Together (or Radio when `allow_radio` is true) URL from any native Watch input:
    /// handles single YouTube/Twitch links or HTTPS radio streams.
    pub(in crate::ui) fn submit_watch_input(
        &mut self,
        channel_id: String,
        raw: String,
        start_now: bool,
        allow_radio: bool,
        cx: &mut Context<Self>,
    ) {
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        let w = Words::new(self.store.lang);
        if let Some(target) = parse_watch_target(&trimmed) {
            if start_now {
                self.sounds.radio.stop_room(&channel_id);
                self.watch_joined.insert(channel_id.clone());
            }
            self.send_server_raw(ClientMessage::Watch {
                channel: channel_id,
                op: if start_now { "start" } else { "queue_add" }.to_string(),
                video_id: Some(target.video_id),
                provider: (target.provider == "twitch").then(|| "twitch".to_string()),
                kind: target.kind.map(str::to_string),
                title: target.title,
                live: target.live,
                at_ms: None,
                item_id: None,
                host_only: None,
            });
            self.watch_url_input.update(cx, |s, cx| s.emplace("", cx));
            if start_now {
                self.watch_picker_room = None;
                self.watch_drawer_open = false;
            }
            return;
        }
        if allow_radio {
            if let Some(valid) = parse_radio_stream_url(&trimmed) {
                let rname = self
                    .channels
                    .iter()
                    .find(|c| c.id == channel_id)
                    .map(|c| c.name.clone())
                    .unwrap_or_default();
                let preset = find_radio_preset(&valid);
                let pid = preset.map(|p| p.id.to_string());
                let title = clean_radio_title(None, &valid, pid.as_deref());
                let genre = preset.map(|p| p.genre_fr.to_string());
                self.watch_url_input.update(cx, |s, cx| s.emplace("", cx));
                self.start_room_radio(channel_id, rname, valid, pid, Some(title), genre, cx);
                return;
            }
            self.push_toast(w.t(
                "Lien YouTube, Twitch ou flux radio HTTPS public requis.",
                "Valid YouTube, Twitch, or public HTTPS radio URL required.",
            ));
            return;
        }
        self.push_toast(w.t(
            "Lien YouTube ou Twitch invalide.",
            "Invalid YouTube or Twitch link.",
        ));
    }
}

fn render_url_bar(
    app: &RooftopApp,
    cid: &str,
    has_active: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let cid_play = cid.to_string();
    let cid_q = cid.to_string();
    let mut row = div().w_full().flex().items_center().gap(px(8.));
    row = row
        .child(
            styled_text_input(
                "wt-url-input",
                app.watch_url_input.downgrade(),
                w.t(
                    "Lien YouTube ou Twitch (live, VOD, clip)…",
                    "YouTube or Twitch link (live, VOD, clip)…",
                ),
                t.c(t.input_well),
                t.c(t.accent),
                t.c(t.t1),
                t.c(t.t3),
            )
            .flex_1()
            .h(px(32.))
            .px(px(10.))
            .py(px(5.))
            .rounded(px(9.)),
        )
        .child(
            div()
                .id("wt-url-play")
                .flex_shrink_0()
                .h(px(32.))
                .px(px(12.))
                .rounded(px(9.))
                .bg(t.btn_pri_bg())
                .shadow(t.btn_pri_shadow())
                .hover(|s| s.bg(t.btn_pri_hover_bg()))
                .cursor_pointer()
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xFFFFFF))
                .on_click(cx.listener(move |this, _, _, cx| {
                    let raw = this.watch_url_input.read(cx).as_str().to_string();
                    this.submit_watch_input(cid_play.clone(), raw, true, false, cx);
                    cx.notify();
                }))
                .child(if has_active {
                    w.t("Lire", "Play")
                } else {
                    w.t("Lancer", "Start")
                }),
        );
    if has_active {
        row = row.child(
            div()
                .id("wt-url-queue")
                .flex_shrink_0()
                .h(px(32.))
                .px(px(10.))
                .rounded(px(9.))
                .bg(t.btn_soft_bg())
                .border_1()
                .border_color(t.hairline_strong())
                .hover(|s| s.bg(t.btn_soft_hover_bg()))
                .cursor_pointer()
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t1))
                .on_click(cx.listener(move |this, _, _, cx| {
                    let raw = this.watch_url_input.read(cx).as_str().to_string();
                    this.submit_watch_input(cid_q.clone(), raw, false, false, cx);
                    cx.notify();
                }))
                .child(w.t("+ File", "+ Queue")),
        );
    }
    row
}

#[allow(clippy::too_many_arguments)]
fn render_media_mode_tabs(
    radio_id: &'static str,
    watch_id: &'static str,
    radio_tab: bool,
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    div()
        .p(px(3.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .gap(px(4.))
        .self_start()
        .child(
            div()
                .id(radio_id)
                .h(px(28.))
                .px(px(11.))
                .rounded(px(7.))
                .bg(if radio_tab {
                    t.c(t.s2)
                } else {
                    gpui::rgba(0x00000000)
                })
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if radio_tab { t.c(t.t1) } else { t.c(t.t3) })
                .on_click(cx.listener(|this, _, _, cx| {
                    this.watch_launcher_radio = true;
                    cx.notify();
                }))
                .child(icon(
                    "music",
                    13.,
                    if radio_tab { t.c(t.green) } else { t.c(t.t3) },
                ))
                .child(w.t("Radio · En fond", "Radio · Background")),
        )
        .child(
            div()
                .id(watch_id)
                .h(px(28.))
                .px(px(11.))
                .rounded(px(7.))
                .bg(if !radio_tab {
                    t.c(t.s2)
                } else {
                    gpui::rgba(0x00000000)
                })
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(crate::theme::fsz(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if !radio_tab { t.c(t.t1) } else { t.c(t.t3) })
                .on_click(cx.listener(|this, _, _, cx| {
                    this.watch_launcher_radio = false;
                    cx.notify();
                }))
                .child(icon(
                    "film",
                    13.,
                    if !radio_tab {
                        t.c(t.accent_soft)
                    } else {
                        t.c(t.t3)
                    },
                ))
                .child(w.t("YouTube / Twitch", "YouTube / Twitch")),
        )
}
