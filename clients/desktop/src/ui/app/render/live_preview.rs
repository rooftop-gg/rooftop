//! The card that previews a live stream when a row is hovered.
use super::*;

pub(super) const LIVE_PREVIEW_CARD_W: f32 = 256.0;

pub(super) const LIVE_PREVIEW_CARD_H: f32 = 186.0;

/// Position the sidebar stream hover preview directly to the right of the hovered streamer's row,
/// clamped safely inside the window viewport.
pub(crate) fn compute_live_preview_pos(
    anchor: Option<gpui::Bounds<gpui::Pixels>>,
    fallback_left: f32,
    vp_w: f32,
    vp_h: f32,
) -> (f32, f32) {
    let margin = 12.0;
    let max_left = (vp_w - LIVE_PREVIEW_CARD_W - margin).max(margin);
    let max_top = (vp_h - LIVE_PREVIEW_CARD_H - 42.0).max(48.0);
    if let Some(b) = anchor {
        let left = (f32::from(b.right()) + 4.0).clamp(margin, max_left);
        let top = (f32::from(b.top()) - 14.0).clamp(48.0, max_top);
        (left.round(), top.round())
    } else {
        let left = fallback_left.clamp(margin, max_left);
        let top = (vp_h - LIVE_PREVIEW_CARD_H - 72.0).clamp(48.0, max_top);
        (left.round(), top.round())
    }
}

impl RooftopApp {
    pub(in crate::ui) fn show_live_preview(
        &mut self,
        channel_id: String,
        member_id: String,
        member_name: String,
        anchor: Option<gpui::Bounds<gpui::Pixels>>,
    ) {
        self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
        self.hovered_live_preview_card = false;
        self.request_stream_preview(&channel_id, &member_id);
        self.hovered_live_preview = Some(HoveredLivePreview {
            channel_id,
            member_id,
            member_name,
            anchor,
        });
    }

    pub(in crate::ui) fn schedule_hide_live_preview(&mut self, cx: &mut Context<Self>) {
        self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
        let seq = self.hovered_live_preview_seq;
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(260))
                .await;
            let _ = this.update(cx, |app, cx| {
                if app.hovered_live_preview_seq == seq && !app.hovered_live_preview_card {
                    app.hovered_live_preview = None;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub(in crate::ui) fn set_live_preview_card_hovered(&mut self, hovered: bool, cx: &mut Context<Self>) {
        self.hovered_live_preview_card = hovered;
        if hovered {
            self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
        } else {
            self.schedule_hide_live_preview(cx);
        }
    }

    pub(in crate::ui) fn watch_from_live_preview(&mut self, channel_id: &str, member_id: &str) {
        self.hovered_live_preview = None;
        self.hovered_live_preview_card = false;
        self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
        let is_me = self.me.as_deref() == Some(member_id);
        if self.server_voice_here() == Some(channel_id) {
            self.pending_preview_watch = None;
            if !is_me {
                self.watch_stream(member_id);
            }
            self.open_active_voice_room();
        } else if self
            .channels
            .iter()
            .any(|c| c.id == channel_id && c.kind == "voice")
        {
            self.pending_preview_watch = (!is_me).then(|| {
                (
                    self.active_server_url.clone(),
                    channel_id.to_string(),
                    member_id.to_string(),
                    Instant::now(),
                )
            });
            self.request_join_voice(channel_id);
        }
    }
}
