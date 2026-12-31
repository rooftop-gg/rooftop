//! The small picture of my voice room while I look elsewhere.
use crate::ui::*;

impl RooftopApp {
    /// Pick the highest-priority active screen share or remote camera for the Auto In-App PiP.
    /// Returns `(pip_key, peer_id, peer_name, is_screen, is_local, image)`.
    pub(in crate::ui) fn active_pip_source(&self) -> Option<(String, String, String, bool, bool, Arc<RenderImage>)> {
        if self.active_voice_channel.is_none() {
            return None;
        }
        // 1. Prefer focused remote watched stream if active and not popped out.
        if let Some(ref focus) = self.stream_focus {
            if focus.peer != "self"
                && !self.stream_popouts.contains_key(&focus.peer)
                && self.watching_streams.contains(&focus.peer)
                && let Some(fr) = self.watched_videos.get(&focus.peer)
            {
                return Some((
                    format!("screen:{}", fr.peer_id),
                    fr.peer_id.clone(),
                    fr.peer_name.clone(),
                    true,
                    false,
                    fr.image.clone(),
                ));
            }
        }
        // 2. Any watched remote screen share (not popped out).
        let mut remote_screens: Vec<&String> = self
            .watched_videos
            .keys()
            .filter(|k| {
                k.as_str() != "self"
                    && !self.stream_popouts.contains_key(k.as_str())
                    && self.watching_streams.contains(*k)
            })
            .collect();
        remote_screens.sort();
        if let Some(k) = remote_screens.first() {
            if let Some(fr) = self.watched_videos.get(*k) {
                return Some((
                    format!("screen:{}", fr.peer_id),
                    fr.peer_id.clone(),
                    fr.peer_name.clone(),
                    true,
                    false,
                    fr.image.clone(),
                ));
            }
        }
        // 3. Own active screen share preview (if sharing and not popped out).
        if self.sharing_screen
            && !self.stream_popouts.contains_key("self")
            && let Some(fr) = self.watched_videos.get("self")
        {
            return Some((
                "screen:self".to_string(),
                "self".to_string(),
                fr.peer_name.clone(),
                true,
                true,
                fr.image.clone(),
            ));
        }
        // 4. Remote camera (prefer pinned remote camera if active).
        for pinned in &self.pinned_cam_peers {
            if pinned != "self"
                && let Some(fr) = self.peer_cams.get(pinned)
            {
                return Some((
                    format!("cam:{}", fr.peer_id),
                    fr.peer_id.clone(),
                    fr.peer_name.clone(),
                    false,
                    false,
                    fr.image.clone(),
                ));
            }
        }
        let mut cam_keys: Vec<&String> = self.peer_cams.keys().collect();
        cam_keys.sort();
        if let Some(k) = cam_keys.first() {
            if let Some(fr) = self.peer_cams.get(*k) {
                return Some((
                    format!("cam:{}", fr.peer_id),
                    fr.peer_id.clone(),
                    fr.peer_name.clone(),
                    false,
                    false,
                    fr.image.clone(),
                ));
            }
        }
        None
    }

    pub(in crate::ui) fn render_in_app_pip(
        &self,
        t: &ThemeTokens,
        pip_src: Option<(String, String, String, bool, bool, Arc<RenderImage>)>,
        cx: &mut Context<Self>,
    ) -> Option<gpui::AnyElement> {
        let (pip_key, peer_id, peer_name, is_screen, is_local, image) = pip_src?;
        let viewing_stage = self.is_viewing_active_voice_stage();
        if !self.in_app_pip.should_show(viewing_stage, Some(&pip_key)) {
            return None;
        }
        let w = Words::new(self.store.lang);
        let is_muted = if is_screen {
            if is_local {
                self.audio_shared.share_audio_muted.load(Ordering::Relaxed)
            } else {
                self.audio_shared.get_peer_listen(&peer_id).screen_muted
            }
        } else {
            self.audio_shared.get_peer_listen(&peer_id).muted
        };
        let bottom_offset = match &self.active_view {
            ActiveView::Room { .. } | ActiveView::Dm { .. } => 78.0,
            _ => 16.0,
        };
        let mute_peer = peer_id.clone();
        let dismiss_key = pip_key.clone();
        const WIDTH: f32 = 260.;
        const HEIGHT: f32 = 146.;
        const PICTURE_CORNER: f32 = 11.;
        let travel = std::rc::Rc::new(std::cell::Cell::new((0_f32, 0_f32)));
        let measured = travel.clone();
        let card = div()
                .id("in-app-pip")
                .group("in-app-pip")
                .absolute()
                .occlude()
                .map(|card| match self.in_app_pip.position {
                    Some((x, y)) => card.left(gpui::relative(x)).top(gpui::relative(y)),
                    None => card.right(px(16. - WIDTH)).bottom(px(bottom_offset - HEIGHT)),
                })
                .w(px(WIDTH))
                .h(px(HEIGHT))
                .on_mouse_down(MouseButton::Left, cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.in_app_pip.begin_drag((ev.position.x.into(), ev.position.y.into()), travel.get(), bottom_offset);
                }))
                .rounded(px(12.))
                .overflow_hidden()
                .bg(rgb(0x09090D))
                .border_1()
                .border_color(t.hairline_strong())
                .shadow(t.floating_shadow())
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    if this.in_app_pip.moved { return }
                    this.open_active_voice_room();
                    cx.notify();
                }))
                // A screen is shown whole, whatever its shape; a face fills the card.
                .child(if is_screen {
                    crate::video::record_stream_picture(
                        div().absolute().inset_0().child(crate::video::whole_picture(image).rounded(px(PICTURE_CORNER))),
                        &peer_name,
                    )
                    .into_any_element()
                } else {
                    gpui::img(image)
                        .size_full()
                        .rounded(px(PICTURE_CORNER))
                        .object_fit(gpui::ObjectFit::Cover)
                        .into_any_element()
                })
                // Top-left live/cam pill + streamer name
                .child(
                    div()
                        .absolute()
                        .top(px(8.))
                        .left(px(8.))
                        .max_w(px(190.))
                        .px(px(7.))
                        .py(px(3.))
                        .rounded(px(999.))
                        .bg(rgba(0x09090DCC))
                        .border_1()
                        .border_color(rgba(0xFFFFFF22))
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .child(
                            div()
                                .w(px(6.))
                                .h(px(6.))
                                .rounded_full()
                                .flex_shrink_0()
                                .bg(if is_screen { t.c(t.red) } else { t.c(t.green) }),
                        )
                        .child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(rgb(0xFFFFFF))
                                .truncate()
                                .child(peer_name),
                        ),
                )
                // Hover overlay with 3 crisp actions: Return to stream, Mute/Unmute, Dismiss
                .child(
                    div()
                        .absolute()
                        .inset_0()
                        .bg(rgba(0x09090D78))
                        .opacity(0.0)
                        .group_hover("in-app-pip", |s| s.opacity(1.0))
                        .flex()
                        .flex_col()
                        .justify_between()
                        .p(px(8.))
                        .child(
                            div()
                                .w_full()
                                .flex()
                                .justify_end()
                                .gap(px(6.))
                                .child(
                                    div()
                                        .id("in-app-pip-mute")
                                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                        .w(px(28.))
                                        .h(px(28.))
                                        .rounded_full()
                                        .bg(if is_muted {
                                            t.ca(t.red, 0xD8)
                                        } else {
                                            rgba(0x14141AD8)
                                        })
                                        .border_1()
                                        .border_color(rgba(0xFFFFFF28))
                                        .hover(|s| s.bg(if is_muted { t.c(t.red) } else { rgba(0x282834F0) }))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            cx.stop_propagation();
                                            if is_screen {
                                                if is_local {
                                                    this.toggle_share_audio_mute();
                                                } else {
                                                    this.toggle_peer_screen_mute(&mute_peer);
                                                }
                                            } else {
                                                this.toggle_peer_mute(&mute_peer);
                                            }
                                            cx.notify();
                                        }))
                                        .child(icon(
                                            if is_muted { "volume-x" } else { "volume-2" },
                                            13.,
                                            rgb(0xFFFFFF),
                                        )),
                                )
                                .child(
                                    div()
                                        .id("in-app-pip-close")
                                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                        .w(px(28.))
                                        .h(px(28.))
                                        .rounded_full()
                                        .bg(rgba(0x14141AD8))
                                        .border_1()
                                        .border_color(rgba(0xFFFFFF28))
                                        .hover(|s| s.bg(rgba(0x282834F0)))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            cx.stop_propagation();
                                            this.in_app_pip.dismiss(dismiss_key.clone());
                                            cx.notify();
                                        }))
                                        .child(icon("x", 13., rgb(0xFFFFFF))),
                                ),
                        )
                        .child(
                            div()
                                .w_full()
                                .flex()
                                .justify_center()
                                .child(
                                    div()
                                        .px(px(10.))
                                        .py(px(5.))
                                        .rounded_full()
                                        .bg(rgba(0x14141AE0))
                                        .border_1()
                                        .border_color(rgba(0xFFFFFF28))
                                        .flex()
                                        .items_center()
                                        .gap(px(5.))
                                        .child(icon("maximize-2", 11., rgb(0xFFFFFF)))
                                        .child(
                                            div()
                                                .text_size(crate::theme::fsz(11.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(rgb(0xFFFFFF))
                                                .child(w.t("Revenir au stream", "Return to stream")),
                                        ),
                                ),
                        ),
                )
                .child(menu::track_overlay_cutout(
                    self.overlay_cutouts.clone(),
                    12.0,
                ))
                .into_any_element();
        // This transparent area bounds the top-left corner, excluding the chrome and the card itself.
        Some(div().absolute().left(px(0.)).top(px(0.)).right(px(WIDTH)).bottom(px(HEIGHT))
            .child(gpui::canvas(move |bounds, _, _| {
                measured.set((bounds.size.width.into(), bounds.size.height.into()));
            }, |_, _, _, _| {}).absolute().inset_0())
            .child(card).into_any_element())
    }
}
