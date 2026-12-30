//! Drawing the whole window each frame: which screen shows, and what lies above it.
use crate::ui::*;

use super::shell_input::with_shell_listeners;

// One file per subject (they were here: what was private is pub(super)).
mod toasts;
mod live_preview;
pub(crate) use self::{
    live_preview::*,
};

impl Render for RooftopApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.log_first_frame();
        self.overlay_cutouts.borrow_mut().clear();
        // Measured again as the pin and search buttons of the active header are painted.
        self.pins_btn_rect.set(None);
        self.prev_search_btn_rect = self.search_btn_rect.get();
        self.search_btn_rect.set(None);

        // Open the lobby as soon as the place has sent its rooms (never hijack Messages).
        if should_auto_open_lobby(&self.active_view, self.left_tab, !self.channels.is_empty()) {
            self.show_rooms_tab();
        }
        self.sync_nav_history();
        self.sync_thread_draft_and_focus(window, cx);
        self.sync_alt_inputs(cx);
        if let Some(d) = window.display(cx) {
            self.main_display_id = Some(d.id());
            let h: f32 = d.bounds().size.height.into();
            let scale = window.scale_factor();
            let scale = if scale.is_finite() && scale > 1.0 { scale } else { 1.0 };
            let cur_h = ((h as f64) * (scale as f64)).round().clamp(0.0, u32::MAX as f64) as u32;
            let other_max = if self.display_max_height == 0 {
                cx.displays()
                    .into_iter()
                    .map(|od| {
                        let oh: f32 = od.bounds().size.height.into();
                        oh.round().clamp(0.0, u32::MAX as f32) as u32
                    })
                    .max()
                    .unwrap_or(0)
            } else {
                0
            };
            self.window_display_height = cur_h.max(other_max);
        } else {
            self.main_display_id = None;
        }
        self.sync_watch_host();
        window.set_rem_size(px(16.0 * self.store.font_scale()));

        let palette = self.store.theme.resolve(os_shell::detect_system_light_theme());
        let t = ThemeTokens::for_palette_with_ambiance(
            palette,
            &self.store.ambiance,
            self.ambiance_custom_image.is_some(),
        );

        let stream_fullscreen = self.sync_stream_os_fullscreen(window, cx);

        if self.active_view == ActiveView::Door {
            return self.render_door_screen(t, window, cx);
        }

        self.prev_chat_list_rect = self.chat_list_rect.get();
        for wr in self.writings_mut() {
            let edited = wr.edit_rect.take();
            wr.prev_edit_rect = edited.filter(|_| wr.editing.is_some());
        }
        self.inline_video_embed_rect.set(None);
        self.chat_list_rect.set(None);
        self.dm_dock_right = 0.;
        let in_video_viewer = self.viewing_kind() == Some(ViewKind::Video);
        if !in_video_viewer && self.video_viewer_os_fullscreen {
            self.video_viewer_os_fullscreen = false;
            if window.is_fullscreen() {
                window.toggle_fullscreen();
            }
        }
        if !in_video_viewer
            && self.inline_video_embed_url.is_some()
            && self.inline_video_embed_view.as_ref() != Some(&self.active_view)
        {
            self.inline_video_embed_url = None;
            self.inline_video_embed_view = None;
        }
        let in_settings = matches!(self.active_view, ActiveView::Settings);
        // Everybody has the rail, a server's guest too; signed out, the door has already drawn its own screen (above).
        let show_rail = !in_settings && !stream_fullscreen;
        let column_folded = self.column_folded();
        let show_rooms_sidebar = show_rail
            && !column_folded
            && matches!(self.active_view, ActiveView::Room { .. } | ActiveView::Place)
            && self.left_tab == LeftTab::Rooms;
        // Friends sidebar stays visible on Messages; channel sidebar shows inside any space.
        let show_friends_sidebar = !in_settings
            && !column_folded
            && matches!(self.active_view, ActiveView::Dm { .. } | ActiveView::Place)
            && self.left_tab == LeftTab::Friends
            && !stream_fullscreen;
        let show_sidebar = show_friends_sidebar || show_rooms_sidebar;
        let preview_still_live = self.hovered_live_preview.as_ref().is_some_and(|p| {
            let is_me = self.me.as_deref() == Some(p.member_id.as_str());
            if is_me {
                self.sharing_screen && self.server_voice_here() == Some(p.channel_id.as_str())
            } else {
                self.members.get(&p.member_id).is_some_and(|m| {
                    m.voice
                        .as_ref()
                        .is_some_and(|v| v.channel == p.channel_id && v.screen == Some(true))
                }) || (self.server_voice_here() == Some(p.channel_id.as_str())
                    && self
                        .live_peers
                        .iter()
                        .any(|lp| lp.id == p.member_id && lp.sharing_screen))
            }
        });
        let suppress_hover = self.overlays().suppresses_background_hover();
        if suppress_hover {
            self.clear_hovered_msg();
        }
        if suppress_hover
            || !show_rooms_sidebar
            || !preview_still_live
        {
            if self.hovered_live_preview.is_some() || self.hovered_live_preview_card {
                self.hovered_live_preview = None;
                self.hovered_live_preview_card = false;
                self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
            }
        }
        // With the column hidden, one's dock would cover the line to write: a call's buttons are then under its stage
        // or in the strip at the top.
        let show_floating_user_dock = !show_sidebar
            && !column_folded
            && !in_settings
            && !stream_fullscreen;

        let workspace = self.render_active_view(t, show_rooms_sidebar, window, cx);
        let workspace = self.wrap_view_fade(workspace, show_rooms_sidebar);

        let dm_dock = dm_dock::render_dm_dock(self, t, window, cx);
        let toasts_box = self.render_toasts_box(t, cx);

        self.sync_file_drag_state(cx);

        let (shake_x, shake_y) = self.wizz_shake_offset();
        let pip_viewing_stage = self.is_viewing_active_voice_stage();
        let pip_src = self.active_pip_source();
        self.in_app_pip
            .sync(pip_viewing_stage, pip_src.as_ref().map(|s| s.0.as_str()));
        let in_app_pip_el = if !stream_fullscreen {
            self.render_in_app_pip(&t, pip_src, cx)
        } else {
            None
        };

        let root = div()
            .track_focus(&self.root_focus)
            .size_full()
            .font(crate::theme::rooftop_ui_font_for_lang(FontWeight::MEDIUM, self.store.lang))
            .relative()
            .flex()
            .flex_col()
            .bg(t.c(t.s0))
            .text_color(t.c(t.t1));
        let root = with_shell_listeners(root, cx);
        with_frameless_resize_handles(
            root
                .when_some(ambiance::render_ambiance_backdrop(self, t), |el, bg| {
                    el.child(bg)
                })
                // Entire shell wrapped for authentic 2D Electron Wizz shake across Hall/Room/DM/Settings!
                .child(self.render_shell_body(
                    ShellBodyCtx {
                        t,
                        stream_fullscreen,
                        show_rail,
                        show_sidebar,
                        show_floating_user_dock,
                        shake_x,
                        shake_y,
                        workspace,
                        in_app_pip_el,
                    },
                    window,
                    cx,
                ))
                .when_some(chrome::render_incoming_ring(self, t, cx), |el, r| {
                    el.child(overlay_layer::defer(r, overlay_layer::z::FLOATING_CHROME))
                })
                .when_some(
                    self.hovered_live_preview
                        .clone()
                        .filter(|_| !suppress_hover),
                    |el, preview| {
                        let w = Words::new(self.store.lang);
                        let ch_id = preview.channel_id;
                        let mid = preview.member_id;
                        let mname = preview.member_name;
                        let is_me = self.me.as_deref() == Some(mid.as_str());
                        let is_watching = is_me || self.watching_streams.contains(&mid);
                        let live_img = if is_me && self.sharing_screen {
                            self.watched_videos.get("self").map(|v| v.image.clone())
                        } else {
                            self.watched_videos.get(&mid).map(|v| v.image.clone())
                        }
                        .or_else(|| {
                            self.stream_preview_cache
                                .get(&format!("{ch_id}:{mid}"))
                                .map(|(img, _)| img.clone())
                        });
                        let vp = window.viewport_size();
                        let fallback_left = if show_rail { 324.0 } else { 268.0 };
                        let (card_left, card_top) = compute_live_preview_pos(
                            preview.anchor,
                            fallback_left,
                            f32::from(vp.width),
                            f32::from(vp.height),
                        );
                        let ch_click = ch_id.clone();
                        let mid_click = mid.clone();
                        let cta_label = if is_me {
                            w.t("Voir", "View")
                        } else if is_watching {
                            w.t("En cours", "Watching")
                        } else {
                            w.t("Regarder", "Watch")
                        };
                        el.child(overlay_layer::defer(
                            div()
                                .id("sidebar-live-preview")
                                .role(gpui::Role::Button)
                                .aria_label(format!("{} {mname}", w.t("Regarder le stream de", "Watch stream of")))
                                .absolute()
                                .occlude()
                                .left(px(card_left))
                                .top(px(card_top))
                                .w(px(LIVE_PREVIEW_CARD_W))
                                .rounded(px(12.))
                                .bg(t.c(t.s1))
                                .border_1()
                                .border_color(t.hairline_strong())
                                .hover(|s| s.border_color(t.c(t.accent_soft)))
                                .shadow(t.floating_shadow())
                                .overflow_hidden()
                                .cursor_pointer()
                                .flex()
                                .flex_col()
                                .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                                    this.set_live_preview_card_hovered(*hovered, cx);
                                }))
                                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.watch_from_live_preview(&ch_click, &mid_click);
                                    cx.notify();
                                }))
                                .child(
                                    div()
                                        .relative()
                                        .w_full()
                                        .h(px(138.))
                                        .bg(rgb(0x09090D))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .when_some(live_img, |box_el, im| {
                                            box_el.child(
                                                gpui::img(im)
                                                    .size_full()
                                                    .object_fit(gpui::ObjectFit::Contain),
                                            )
                                        })
                                        .when(
                                            self.watched_videos
                                                .get(if is_me { "self" } else { mid.as_str() })
                                                .is_none()
                                                && !self
                                                    .stream_preview_cache
                                                    .contains_key(&format!("{ch_id}:{mid}")),
                                            |box_el| {
                                                box_el.child(
                                                    div()
                                                        .flex()
                                                        .flex_col()
                                                        .items_center()
                                                        .gap(px(5.))
                                                        .child(icon("monitor", 20., t.c(t.t3)))
                                                        .child(
                                                            div()
                                                                .text_size(crate::theme::fsz(11.))
                                                                .text_color(t.c(t.t3))
                                                                .child(w.t(
                                                                    "Aperçu du stream…",
                                                                    "Stream preview…",
                                                                )),
                                                        ),
                                                )
                                            },
                                        )
                                        .child(
                                            div()
                                                .absolute()
                                                .top(px(7.))
                                                .left(px(7.))
                                                .px(px(5.))
                                                .py(px(2.))
                                                .rounded(px(4.))
                                                .bg(t.c(t.red))
                                                .text_size(crate::theme::fsz(9.))
                                                .font_weight(FontWeight::EXTRA_BOLD)
                                                .text_color(rgb(0xFFFFFF))
                                                .child("LIVE"),
                                        ),
                                )
                                .child(
                                    div()
                                        .px(px(10.))
                                        .py(px(8.))
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .gap(px(8.))
                                        .child(
                                            div()
                                                .flex_1()
                                                .min_w_0()
                                                .truncate()
                                                .text_size(crate::theme::fsz(12.))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(t.c(t.t1))
                                                .child(mname),
                                        )
                                        .child(
                                            div()
                                                .flex_shrink_0()
                                                .px(px(8.))
                                                .py(px(3.))
                                                .rounded(px(6.))
                                                .bg(if is_watching {
                                                    t.c(t.s3)
                                                } else {
                                                    t.c(t.accent)
                                                })
                                                .flex()
                                                .items_center()
                                                .gap(px(4.))
                                                .text_size(crate::theme::fsz(10.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(if is_watching {
                                                    t.c(t.t1)
                                                } else {
                                                    rgb(0xFFFFFF)
                                                })
                                                .child(icon(
                                                    "eye",
                                                    11.,
                                                    if is_watching {
                                                        t.c(t.t2)
                                                    } else {
                                                        rgb(0xFFFFFF)
                                                    },
                                                ))
                                                .child(cta_label),
                                        ),
                                )
                                .child(menu::track_overlay_cutout(
                                    self.overlay_cutouts.clone(),
                                    12.0,
                                )),
                            overlay_layer::z::FLOATING_CHROME,
                        ))
                    },
                )
                .when_some(dm_dock, |el, d| {
                    el.child(overlay_layer::defer(d, overlay_layer::z::FLOATING_CHROME))
                })
                .when(self.msg_search_open, |el| {
                    el.child(overlay_layer::defer(
                        room::render_msg_search(self, t, window, cx),
                        overlay_layer::z::POPOVER,
                    ))
                })
                .when(self.switcher_open, |el| {
                    el.child(overlay_layer::defer(
                        room::render_switcher(self, t, cx),
                        overlay_layer::z::POPOVER,
                    ))
                })
                .when(self.inbox_open, |el| {
                    el.child(overlay_layer::defer(
                        room::render_inbox_popover(self, t, cx),
                        overlay_layer::z::POPOVER,
                    ))
                })
                .when_some(modals::render_active_modal(self, t, window, cx), |el, m| {
                    el.child(overlay_layer::defer(m, overlay_layer::z::MODAL))
                })
                .when_some(rate_card::render_rate_card(self, t, cx), |el, c| {
                    el.child(overlay_layer::defer(c, overlay_layer::z::RATE_CARD))
                })
                .when_some(menu::render_open_menu(self, t, window, cx), |el, m| {
                    el.child(overlay_layer::defer(m, overlay_layer::z::MENU))
                })
                .when(
                    !self.toasts.is_empty()
                        || !self.friend_voice_toasts.is_empty()
                        || !self.online_toasts.is_empty()
                        || !self.msg_toasts.is_empty()
                        || !self.live_toasts.is_empty()
                        || self.update_toast.is_some()
                        || self.rejoin_prompt.is_some()
                        || self.call_moved.is_some()
                        || self.voice_switch_back.is_some()
                        || self.mic_switch_undo.is_some(),
                    |el| el.child(overlay_layer::defer(toasts_box, overlay_layer::z::TOAST)),
                )
                .when_some(chrome::render_update_overlay(self, t, window, cx), |el, ov| {
                    el.child(overlay_layer::defer(ov, overlay_layer::z::SYSTEM_GATE))
                }),
            window,
        )
        .into_any_element()
    }
}

impl RooftopApp {
    /// Logs, once, how long the first frame took after launch.
    fn log_first_frame(&mut self) {
        if self.first_frame_ms.is_none() {
            let ms = self.startup_instant.elapsed().as_secs_f64() * 1000.0;
            self.first_frame_ms = Some(ms);
            println!("[rooftop-native] first GPUI frame painted in {:.1} ms", ms);
        }
    }

    /// Puts the window in or out of the system's fullscreen with a fullscreen stream; says whether it fills the window.
    fn sync_stream_os_fullscreen(&mut self, window: &Window, cx: &mut Context<Self>) -> bool {
        let mut stream_mode = self.active_stream_mode();
        let want_os_fullscreen = stream_mode == Some(stream_view::StreamMode::Fullscreen);
        match self
            .stream_os_fullscreen
            .sync(want_os_fullscreen, window.is_fullscreen())
        {
            stream_view::OsFullscreenStep::Toggle => {
                let focus_target = want_os_fullscreen.then(|| self.root_focus.clone());
                cx.defer_in(window, move |_, window, cx| {
                    window.toggle_fullscreen();
                    if let Some(target) = focus_target {
                        window.focus(&target, cx);
                    }
                });
            }
            stream_view::OsFullscreenStep::Entered => {
                let focus_target = self.root_focus.clone();
                cx.defer_in(window, move |_, window, cx| window.focus(&focus_target, cx));
            }
            stream_view::OsFullscreenStep::SystemLeft => {
                self.stream_focus = stream_view::leave(&self.stream_focus);
                stream_mode = self.active_stream_mode();
            }
            stream_view::OsFullscreenStep::Nothing => {}
        }
        stream_mode == Some(stream_view::StreamMode::Fullscreen)
    }

    /// Draws the sign-in door screen, with its own keys and the layers that can show above it.
    fn render_door_screen(
        &mut self,
        t: ThemeTokens,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        with_frameless_resize_handles(
            div()
                .track_focus(&self.root_focus)
                .size_full()
                .font(crate::theme::rooftop_ui_font_for_lang(FontWeight::MEDIUM, self.store.lang))
                .relative()
                .on_action(cx.listener(|this, _: &QuitApp, window, cx| {
                    this.request_quit(window, cx);
                }))
                .on_action(cx.listener(|this, _: &CloseWindow, window, cx| {
                    this.handle_window_close(window, cx);
                }))
                .on_action(cx.listener(|this, _: &MinimizeWindow, window, cx| {
                    this.handle_window_minimize(window, cx);
                }))
                .on_action(cx.listener(|_this, _: &ZoomWindow, window, _cx| {
                    window.zoom_window();
                }))
                .on_action(cx.listener(|_this, _: &ToggleFullscreen, window, _cx| {
                    window.toggle_fullscreen();
                }))
                .on_action(cx.listener(|_, _: &HideApp, _, cx| {
                    cx.hide();
                }))
                .on_action(cx.listener(|_, _: &HideOtherApps, _, cx| {
                    cx.hide_other_apps();
                }))
                .on_action(cx.listener(|_, _: &ShowAllApps, _, cx| {
                    cx.unhide_other_apps();
                }))
                .on_action(cx.listener(|this, _: &SubmitInput, window, cx| {
                    this.handle_submit_input(window, cx);
                }))
                .on_action(cx.listener(|this, _: &PasteContent, window, cx| {
                    this.handle_paste_content(window, cx);
                }))
                .on_action(cx.listener(|this, _: &SelectLineStart, window, cx| {
                    this.handle_select_line_edge(NavigationDirection::Back, window, cx);
                }))
                .on_action(cx.listener(|this, _: &SelectLineEnd, window, cx| {
                    this.handle_select_line_edge(NavigationDirection::Forward, window, cx);
                }))
                .on_action(cx.listener(|this, _: &ClosePop, _, cx| {
                    if this.open_menu.is_some() {
                        this.close_menu();
                        cx.notify();
                    } else if this.rate_card.is_some() {
                        this.close_rate_card(cx);
                        cx.notify();
                    } else if let Some(ref modal) = this.active_modal {
                        if matches!(modal, ModalKind::FirstLaunchChoice) {
                            this.complete_first_launch_choice("skipped", cx);
                        } else {
                            this.close_active_modal(cx);
                        }
                    } else if this.door_step != DoorStep::Email {
                        this.door_back(cx);
                    } else if let Some(first_custom) = this.store.custom_servers.first().cloned() {
                        this.open_space(first_custom.url);
                        cx.notify();
                    }
                }))
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                    this.mark_user_activity();
                    if ev.keystroke.key == "escape" && this.active_modal.is_none() && this.open_menu.is_none() {
                        if this.door_step != DoorStep::Email {
                            this.door_back(cx);
                        } else if let Some(first_custom) = this.store.custom_servers.first().cloned() {
                            this.open_space(first_custom.url);
                            cx.notify();
                        }
                    }
                }))
                .child(door::render_door(self, window, cx))
                .children(self.render_gone_toast(t, cx).map(|toast| overlay_layer::defer(toast, overlay_layer::z::TOAST)))
                .when_some(modals::render_active_modal(self, t, window, cx), |el, m| {
                    el.child(overlay_layer::defer(m, overlay_layer::z::MODAL))
                })
                // The list of languages opened at the bottom of the door: no other menu belongs here.
                .when_some(
                    if self.open_menu.as_ref().is_some_and(|m| matches!(m.kind, menu::MenuKind::AppLang)) {
                        menu::render_open_menu(self, t, window, cx)
                    } else {
                        None
                    },
                    |el, m| el.child(overlay_layer::defer(m, overlay_layer::z::MENU)),
                )
                .when_some(rate_card::render_rate_card(self, t, cx), |el, c| {
                    el.child(overlay_layer::defer(c, overlay_layer::z::RATE_CARD))
                })
                .when_some(chrome::render_update_overlay(self, t, window, cx), |el, ov| {
                    el.child(overlay_layer::defer(ov, overlay_layer::z::SYSTEM_GATE))
                }),
            window,
        )
        .into_any_element()
    }

    /// Chooses and draws the main view: Home, a room or DM, settings, games, or a place's empty or loading pane.
    fn render_active_view(
        &mut self,
        t: ThemeTokens,
        show_rooms_sidebar: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        match self.active_view {
            ActiveView::Place if self.left_tab == LeftTab::Friends => {
                room::render_no_conversation(self, t, window, cx).into_any_element()
            }
            ActiveView::Place if show_rooms_sidebar => {
                self.render_space_loading_pane(t, window)
            }
            ActiveView::Place | ActiveView::Home => {
                home_view::render_home(self, t, cx).into_any_element()
            }
            ActiveView::Room { .. } | ActiveView::Dm { .. } => {
                room::render_room_or_dm(self, t, window, cx).into_any_element()
            }
            ActiveView::Settings => settings::render_settings(self, t, window, cx).into_any_element(),
            ActiveView::Discover => discover::render_discover(self, t, cx).into_any_element(),
            ActiveView::Loot => loot::render_loot(self, t, cx).into_any_element(),
            ActiveView::Door => div().into_any_element(),
        }
    }

    /// Draws the pane of a place whose rooms list shows but no room is open: none yet, pick one, or the server's state.
    fn render_space_loading_pane(&self, t: ThemeTokens, window: &Window) -> gpui::AnyElement {
        let w = Words::new(self.store.lang);
        let (label, dot_col, pulse) = if self.rooms_synced {
            if self.channels.is_empty() {
                (w.t("Aucun salon pour l'instant", "No channels yet"), t.t3, false)
            } else {
                (w.t("Choisis un salon à gauche", "Pick a channel on the left"), t.t3, false)
            }
        } else {
            match self.conn_status {
                ConnStatus::Refused => (w.t("Accès refusé par le serveur", "Access denied by server"), t.red, false),
                ConnStatus::Offline => (w.t("Serveur hors ligne · nouvelle tentative…", "Server offline · retrying…"), t.amber, true),
                _ => (w.t("Connexion au serveur…", "Connecting to server…"), t.accent_soft, true),
            }
        };
        let dot = div().w(px(7.)).h(px(7.)).rounded_full().bg(t.c(dot_col));
        let dot = if pulse && window.is_window_active() {
            dot.with_animation("space-sync-dot", motion::anim_live_pulse(), |el, p| {
                el.opacity(motion::pulse_wave(p, 0.35, 1.0))
            })
            .into_any_element()
        } else {
            dot.into_any_element()
        };
        div()
            .id("space-loading-pane")
            .flex_1()
            .min_w_0()
            .h_full()
            .bg(t.shell_chat_bg())
            .flex()
            .items_center()
            .justify_center()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .px(px(14.))
                    .h(px(32.))
                    .rounded_full()
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.hairline())
                    .child(dot)
                    .child(div().text_size(crate::theme::fsz(12.5)).text_color(t.c(t.t2)).child(label)),
            )
            .into_any_element()
    }

    /// Wraps the main view in its box, fading it in on a view switch except for rooms and DMs.
    fn wrap_view_fade(&self, workspace: gpui::AnyElement, show_rooms_sidebar: bool) -> gpui::AnyElement {
        let snap_view = matches!(self.active_view, ActiveView::Room { .. } | ActiveView::Dm { .. })
            || (matches!(self.active_view, ActiveView::Place) && show_rooms_sidebar);
        let workspace_box = div()
            .id(("view-fade", self.view_switch_seq))
            .flex_1()
            .min_w_0()
            .min_h_0()
            .size_full()
            .relative()
            .flex()
            .child(workspace);
        if snap_view {
            workspace_box.into_any_element()
        } else {
            workspace_box
                .with_animation(
                    ("view-fade", self.view_switch_seq),
                    motion::anim_view_fade(),
                    |el, delta| el.opacity(0.4 + 0.6 * delta),
                )
                .into_any_element()
        }
    }

    /// Forgets a file drag that ended outside the window, or keeps the dragged file count current.
    fn sync_file_drag_state(&mut self, cx: &mut Context<Self>) {
        let active_file_drag_count = cx
            .active_drag()
            .and_then(|d| d.value.downcast_ref::<gpui::ExternalPaths>())
            .map(|p| p.paths().len());
        if active_file_drag_count.is_none() && self.file_drag_over {
            self.file_drag_over = false;
            self.file_drag_count = 0;
        } else if let Some(cnt) = active_file_drag_count {
            self.file_drag_count = cnt;
        }
    }

    /// Draws the shell under the layers: top bar, banners, live dock, rail, sidebar, main view, docks and status bar.
    fn render_shell_body(
        &mut self,
        ctx: ShellBodyCtx,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let ShellBodyCtx {
            t,
            stream_fullscreen,
            show_rail,
            show_sidebar,
            show_floating_user_dock,
            shake_x,
            shake_y,
            workspace,
            in_app_pip_el,
        } = ctx;
        let rtl = crate::i18n::is_rtl(self.store.lang);
        let has_user_dock = show_sidebar || show_floating_user_dock;
        let live_dock = (!stream_fullscreen)
            .then(|| chrome::render_live_dock(self, t, show_rail, !has_user_dock, window, cx))
            .flatten();
        div()
            .size_full()
            .flex()
            .flex_col()
            .relative()
            .left(px(shake_x))
            .top(px(shake_y))
            .when(!stream_fullscreen, |el| {
                el.child(chrome::render_top_bar(self, t, window, cx))
            })
            .when_some(chrome::render_streamer_mode_banner(self, t, cx), |e, banner| {
                e.child(banner)
            })
            .when_some(chrome::render_reboot_banner(self, t, cx), |e, banner| {
                e.child(banner)
            })
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .flex()
                    .when(rtl, |row| row.flex_row_reverse())
                    .when(show_rail, |row| {
                        row.child(sidebar::render_space_rail(self, t, cx))
                    })
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .min_h_0()
                            .h_full()
                            .flex()
                            .flex_col()
                            .when(show_rail && !rtl, |el| {
                                el.overflow_hidden()
                                    .rounded_tl(px(10.))
                                    .border_t_1()
                                    .border_l_1()
                                    .border_color(t.hairline())
                                    .bg(t.shell_chat_bg())
                            })
                            .when(show_rail && rtl, |el| {
                                el.overflow_hidden()
                                    .rounded_tr(px(10.))
                                    .border_t_1()
                                    .border_r_1()
                                    .border_color(t.hairline())
                                    .bg(t.shell_chat_bg())
                            })
                            .when_some(live_dock, |el, dock| el.child(dock))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .min_h_0()
                                    .w_full()
                                    .flex()
                                    .when(rtl, |el| el.flex_row_reverse())
                                    .when(show_sidebar, |el| {
                                        el.child(sidebar::render_sidebar(self, t, window, cx))
                                    })
                                    .child(workspace),
                            ),
                    )
                    .when(show_floating_user_dock, |row| {
                        row.child(
                            div()
                                .id("home-user-dock-wrap")
                                .absolute()
                                .when(!rtl, |el| el.left(px(if show_rail { 72. } else { 12. })))
                                .when(rtl, |el| el.right(px(if show_rail { 72. } else { 12. })))
                                .bottom(px(12.))
                                .w(px(264.))
                                .rounded(px(12.))
                                .bg(t.c(t.s1))
                                .border_1()
                                .border_color(t.hairline_strong())
                                .shadow(t.floating_shadow())
                                .overflow_hidden()
                                .child(sidebar::render_user_dock(self, t, true, window, cx))
                                .child(menu::track_overlay_cutout(
                                    self.overlay_cutouts.clone(),
                                    12.0,
                                )),
                        )
                    })
                    .when_some(in_app_pip_el, |row, pip| {
                        row.child(overlay_layer::defer(pip, overlay_layer::z::FLOATING_CHROME))
                    }),
            )
            .when(!stream_fullscreen, |el| {
                el.child(chrome::render_status_bar(self, t, window, cx))
            })
    }
}

/// What the shell body needs from this frame's earlier decisions: the theme, which columns show, the wizz shake, the main view and the picture-in-picture.
struct ShellBodyCtx {
    t: ThemeTokens,
    stream_fullscreen: bool,
    show_rail: bool,
    show_sidebar: bool,
    show_floating_user_dock: bool,
    shake_x: f32,
    shake_y: f32,
    workspace: gpui::AnyElement,
    in_app_pip_el: Option<gpui::AnyElement>,
}
