//! What sits on the stage: what is watched, the recording, who views a stream.
use super::*;

/// The people of the call beside the streams, one tile each; a click opens the member's menu.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn build_watching_ribbon(
    t: ThemeTokens,
    w: Words,
    seats_ref: &[SeatInfo],
    watching: &std::collections::HashSet<String>,
    pinned_cams: &[String],
    only_video: bool,
    compact_bar: bool,
    ch_id: &str,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    // The people of the call, always visible beside the streams (grid, big; in fullscreen, their faces top right):
    // one tile each with the face, a green halo for who speaks, the cut mic and a LIVE badge
    // that watches or stops watching. Click opens the member's menu.
    let (tile_w, tile_h, av_sz, name_sz) = if compact_bar {
        (66.0, 58.0, 26.0, 10.5)
    } else {
        (84.0, 74.0, 34.0, 11.5)
    };
    let mut ribbon = div()
        .id("watching-members-ribbon")
        .flex_shrink_0()
        .flex()
        .gap(px(6.));
    ribbon = ribbon
        .w_full()
        .h(px(tile_h + 2.))
        .overflow_x_scroll()
        .items_center()
        .justify_center();

    let speakers: Vec<&SeatInfo> = seats_ref
        .iter()
        .filter(|s| !s.is_listener && (!only_video || s.cam_image.is_some() || s.live))
        .collect();
    let listeners: Vec<&SeatInfo> = if only_video {
        Vec::new()
    } else {
        seats_ref.iter().filter(|s| s.is_listener).collect()
    };

    let make_pill = |s: &SeatInfo,
                     idx_tag: &str,
                     cx: &mut Context<RooftopApp>|
     -> AnyElement {
        let pid_l = s.id.clone();
        let pid_r = s.id.clone();
        let ch_l = ch_id.to_string();
        let ch_r = ch_id.to_string();
        let is_watched = if s.is_self {
            watching.contains("self")
        } else {
            watching.contains(&s.id)
        };
        let pill_opacity = if s.cut {
            0.55
        } else if s.reconnecting {
            0.76
        } else if s.is_listener {
            0.72
        } else {
            1.0
        };
        let initials: String = s.name.chars().take(1).collect::<String>().to_uppercase();
        let is_sbx = s.sound_cue.is_some();
        let (halo, glow) = if is_sbx {
            (Some(rgb(0xA855F7)), rgba(0xA855F738))
        } else if s.speaking {
            (Some(t.c(t.green)), t.ca(t.green, 0x38))
        } else {
            (None, rgba(0x00000000))
        };
        let mut pill = div()
            .id(SharedString::from(format!("watch-member-{idx_tag}-{}", s.id)))
            .flex_shrink_0()
            .w(px(tile_w))
            .h(px(tile_h))
            .rounded(px(11.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(halo.unwrap_or(t.hairline()))
            .when(halo.is_some(), |el| {
                el.shadow(vec![BoxShadow {
                    color: gpui::rgb_to_hsla(glow).into(),
                    offset: point(px(0.), px(0.)),
                    blur_radius: px(16.),
                    spread_radius: px(0.),
                    inset: false,
                }])
            })
            .opacity(pill_opacity)
            .hover(|st| st.bg(t.c(t.s3)))
            .relative()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(if compact_bar { 3. } else { 5. }))
            .cursor_pointer()
            .map(|el| {
                let pill_rect = new_anchor_slot();
                let pill_rect_c = pill_rect.clone();
                el.on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from(
                            format!("member-{pid_l}"),
                            MenuKind::Member {
                                member_id: pid_l.clone(),
                                channel_id: ch_l.clone(),
                            },
                            pill_rect_c.get(),
                            ev.position,
                            true,
                        );
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(pill_rect))
            })
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_at(
                        format!("member-{pid_r}"),
                        MenuKind::Member {
                            member_id: pid_r.clone(),
                            channel_id: ch_r.clone(),
                        },
                        ev.position,
                        true,
                    );
                    cx.notify();
                }),
            )
            .child(
                div()
                    .flex_shrink_0()
                    .w(px(av_sz))
                    .h(px(av_sz))
                    .rounded_full()
                    .overflow_hidden()
                    .bg(t.c(t.s3))
                    .when_some(halo, |el, c| el.border_2().border_color(c))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(px(av_sz * 0.42))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.t2))
                    .map(|el| {
                        if let Some(im) = s.avatar.clone() {
                            el.child(img(im).size_full().rounded_full())
                        } else {
                            el.child(initials)
                        }
                    }),
            )
            .child(
                div()
                    .max_w(px(tile_w - 10.))
                    .truncate()
                    .text_size(crate::theme::fsz(name_sz))
                    .font_weight(FontWeight::BOLD)
                    .text_color(if is_sbx { rgb(0xE9D5FF) } else { s.name_color })
                    .child(if s.is_self {
                        w.t("Toi", "You").to_string()
                    } else {
                        s.name.clone()
                    }),
            );

        let state_icon: Option<AnyElement> = if s.cut {
            Some(icon("volume-x", 12., t.c(t.red_hi)).into_any_element())
        } else if s.deafened {
            // Sound off means the mic is off too: both show, as on the web.
            Some(
                div()
                    .flex()
                    .items_center()
                    .gap(px(3.))
                    .child(icon("mic-off", 12., t.c(t.red_hi)))
                    .child(icon("headphone-off", 12., t.c(t.red_hi)))
                    .into_any_element(),
            )
        } else if s.muted {
            Some(icon("mic-off", 12., t.c(t.red_hi)).into_any_element())
        } else {
            s.sound_cue.as_ref().map(|cue| {
                div()
                    .text_size(crate::theme::fsz(11.))
                    .child(cue.emoji.clone())
                    .into_any_element()
            })
        };
        if let Some(ic) = state_icon {
            pill = pill.child(div().absolute().top(px(5.)).right(px(6.)).child(ic));
        }

        if s.cam_image.is_some() {
            let cam_key = if s.is_self { "self".to_string() } else { s.id.clone() };
            let cam_pinned = pinned_cams.iter().any(|k| k == &cam_key);
            let cam_tip = if cam_pinned {
                format!("{} {}", w.t("Réduire la caméra de", "Minimize camera of"), s.name)
            } else {
                format!("{} {}", w.t("Agrandir la caméra de", "Enlarge camera of"), s.name)
            };
            let badge_el = div()
                .id(SharedString::from(format!("watch-ribbon-cam-{}", s.id)))
                .absolute()
                .when(s.live, |b| b.top(px(23.)).left(px(5.)))
                .when(!s.live, |b| b.top(px(5.)).left(px(5.)))
                .px(px(4.))
                .py(px(2.))
                .rounded(px(4.))
                .bg(if cam_pinned { t.c(t.accent) } else { rgba(0x0A0A0ED8) })
                .border_1()
                .border_color(if cam_pinned { rgb(0xFFFFFF) } else { rgba(0xFFFFFF2E) })
                .hover(|st| st.opacity(0.92))
                .flex()
                .items_center()
                .gap(px(2.))
                .text_size(crate::theme::fsz(8.5))
                .font_weight(FontWeight::EXTRA_BOLD)
                .text_color(rgb(0xFFFFFF))
                .cursor_pointer()
                .tip_button(cam_tip, t)
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.toggle_pin_cam(&cam_key);
                        cx.notify();
                    }),
                )
                .child(icon("video", 9., rgb(0xFFFFFF)))
                .child("CAM");
            pill = pill.child(badge_el);
        }

        if s.live {
            let pid_watch = s.id.clone();
            let is_self_live = s.is_self;
            pill = pill.child(
                div()
                    .id(SharedString::from(format!("watch-ribbon-live-{}", s.id)))
                    .absolute()
                    .top(px(5.))
                    .left(px(5.))
                    .px(px(4.))
                    .py(px(2.5))
                    .rounded(px(4.))
                    .bg(t.c(t.red))
                    .when(is_watched && !is_self_live, |b| {
                        b.border_1().border_color(rgb(0xFFFFFF))
                    })
                    .hover(|st| st.opacity(0.9))
                    .text_size(crate::theme::fsz(8.5))
                    .font_weight(FontWeight::EXTRA_BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .when(!is_self_live, |b| b.cursor_pointer())
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if !is_self_live {
                                if is_watched {
                                    this.unwatch_stream(&pid_watch);
                                } else {
                                    this.watch_stream(&pid_watch);
                                }
                                cx.notify();
                            }
                        }),
                    )
                    .child("LIVE"),
            );
        }
        pill.into_any_element()
    };

    for s in speakers {
        ribbon = ribbon.child(make_pill(s, "spk", cx));
    }
    if !listeners.is_empty() {
        ribbon = ribbon.child(
            div()
                .flex_shrink_0()
                .px(px(8.))
                .py(px(3.))
                .rounded_full()
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.hairline())
                .text_size(crate::theme::fsz(11.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t3))
                .child(format!(
                    "{} · {}",
                    w.t("En écoute", "Listening"),
                    listeners.len()
                )),
        );
        for s in listeners {
            ribbon = ribbon.child(make_pill(s, "lst", cx));
        }
    }
    ribbon.into_any_element()
}

/// The REC pill over the stage while one records: its time, pause and stop.
pub(in super::super) fn stage_recording_pill(
    app: &RooftopApp,
    t: ThemeTokens,
    rec_secs: u64,
    row: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let mins = rec_secs / 60;
    let secs = rec_secs % 60;
    let paused = app.recorder.is_paused();
    row.child(
        div()
            .px_3()
            .py_1()
            .rounded_full()
            .bg(t.ca(t.red, 0x26))
            .border_1()
            .border_color(t.c(t.red))
            .flex()
            .items_center()
            .gap_2()
            .child(
                div()
                    .w(px(7.))
                    .h(px(7.))
                    .rounded_full()
                    .bg(if paused { t.c(t.amber) } else { t.c(t.red) }),
            )
            .child(
                div()
                    .text_xs()
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.red_hi))
                    .child(if paused {
                        format!("PAUSE {:02}:{:02}", mins, secs)
                    } else {
                        format!("REC {:02}:{:02}", mins, secs)
                    }),
            )
            .child(
                div()
                    .id("rec-pause")
                    .px_1()
                    .rounded(px(4.))
                    .hover(|s| s.bg(t.ca(t.red, 0x30)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.recorder.toggle_pause();
                        cx.notify();
                    }))
                    .child(icon(if paused { "play" } else { "pause" }, 11., t.c(t.t1))),
            )
            .child(
                div()
                    .id("rec-stop")
                    .px_2()
                    .rounded(px(5.))
                    .bg(t.c(t.red))
                    .hover(|s| s.opacity(0.9))
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.stop_recording();
                        cx.notify();
                    }))
                    .child("Stop"),
            ),
    )
}

/// The eye pill on a stream: how many watch it, their faces, and the menu of who they are.
pub(in super::super) fn stream_viewers_pill(
    app: &RooftopApp,
    t: ThemeTokens,
    idx: usize,
    peer_key: &String,
    is_local_stream: bool,
    viewers: Vec<(String, String, Option<String>)>,
    viewer_count: usize,
    viewers_menu_open: bool,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    if is_local_stream || viewer_count > 0 {
        let viewers_rect = new_anchor_slot();
        let viewers_rect_c = viewers_rect.clone();
        let peer_viewers = peer_key.clone();
        let mut pill = div()
            .id(SharedString::from(format!("tile-viewers-{idx}")))
            .absolute()
            .top_2()
            .right_3()
            .px(px(9.))
            .py(px(4.))
            .rounded_full()
            .bg(if viewers_menu_open {
                rgba(0x16161EE8)
            } else {
                rgba(0x0A0A0CCC)
            })
            .border_1()
            .border_color(if viewers_menu_open {
                t.c(t.accent_soft)
            } else {
                t.hairline_strong()
            })
            .hover(|s| s.bg(rgba(0x16161EE8)).border_color(t.c(t.accent_soft)))
            .cursor_pointer()
            .flex()
            .items_center()
            .gap(px(6.))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_menu_from(
                        format!("stream-viewers-{peer_viewers}"),
                        MenuKind::StreamViewers {
                            streamer_id: peer_viewers.clone(),
                        },
                        viewers_rect_c.get(),
                        ev.position,
                        false,
                    );
                    cx.notify();
                }),
            )
            .child(track_anchor_bounds(viewers_rect))
            .child(icon(
                "eye",
                13.,
                if viewer_count > 0 {
                    rgb(0xFFFFFF)
                } else {
                    rgba(0xFFFFFF99)
                },
            ));
        if viewer_count > 0 {
            let mut av_stack = div().flex().items_center();
            for (vidx, (vid, vname, vavatar)) in viewers.iter().take(6).enumerate() {
                let is_me_viewer = vid == "self"
                    || app.me.as_deref() == Some(vid.as_str())
                    || app.home_me.as_deref() == Some(vid.as_str());
                let av_img = if is_me_viewer {
                    app.my_avatar_image()
                } else {
                    let is_home =
                        app.active_voice_is_home || !app.members.contains_key(vid);
                    app.resolve_avatar(vavatar.as_deref(), is_home, vname)
                };
                let initials: String =
                    vname.chars().take(1).collect::<String>().to_uppercase();
                let mut slot = div()
                    .flex_shrink_0()
                    .w(px(20.))
                    .h(px(20.))
                    .rounded_full()
                    .border_1()
                    .border_color(rgb(0x0A0A0C))
                    .bg(t.c(t.s3))
                    .overflow_hidden()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(9.))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .map(|d| {
                        if let Some(im) = av_img {
                            d.child(img(im).size_full().rounded_full())
                        } else {
                            d.child(initials)
                        }
                    });
                if vidx > 0 {
                    slot = slot.ml(px(-6.));
                }
                av_stack = av_stack.child(slot);
            }
            if viewer_count > 6 {
                av_stack = av_stack.child(
                    div()
                        .flex_shrink_0()
                        .ml(px(-6.))
                        .w(px(20.))
                        .h(px(20.))
                        .rounded_full()
                        .border_1()
                        .border_color(rgb(0x0A0A0C))
                        .bg(t.c(t.s3))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(crate::theme::fsz(9.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(format!("+{}", viewer_count - 6)),
                );
            }
            pill = pill.child(av_stack);
        }
        pill = pill
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(if viewer_count > 0 {
                        rgb(0xFFFFFF)
                    } else {
                        rgba(0xFFFFFF99)
                    })
                    .child(format!("{viewer_count}")),
            )
            .child(icon(
                "chevron-down",
                11.,
                if viewer_count > 0 || viewers_menu_open {
                    rgba(0xFFFFFFCC)
                } else {
                    rgba(0xFFFFFF77)
                },
            ));
        Some(pill.into_any_element())
    } else {
        None
    }
}
