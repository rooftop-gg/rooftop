//! The seats: who is in the call, who listens.
use super::*;

/// The row of who only listens, under the seats.
pub(in super::super) fn seats_listeners_row(rc: &RoomCtx, listeners: Vec<&SeatInfo>, cx: &mut Context<RooftopApp>) -> Option<gpui::Div> {
    let RoomCtx { t, w, target_id, .. } = *rc;
    if !listeners.is_empty() {
        let mut lrow = div()
            .flex()
            .flex_col()
            .items_center()
            .gap_2()
            .pt_2()
            .child(
                div()
                    .text_size(crate::theme::fsz(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t3))
                    .child(format!(
                        "{} · {}",
                        w.t("En écoute", "Listening"),
                        listeners.len()
                    )),
            );
        let mut chips = div().flex().flex_wrap().justify_center().gap_2();
        for l in listeners {
            let lid_l = l.id.clone();
            let ch_l = target_id.clone();
            let lid_r = l.id.clone();
            let ch_r = target_id.clone();
            chips = chips.child(
                div()
                    .id(SharedString::from(format!("listener-{lid_l}")))
                    .w(px(64.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_1()
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_at(
                                format!("member-{lid_l}"),
                                MenuKind::Member {
                                    member_id: lid_l.clone(),
                                    channel_id: ch_l.clone(),
                                },
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            this.open_menu_at(
                                format!("member-{lid_r}"),
                                MenuKind::Member {
                                    member_id: lid_r.clone(),
                                    channel_id: ch_r.clone(),
                                },
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }),
                    )
                    .child(
                        div()
                            .w(px(40.))
                            .h(px(40.))
                            .rounded_full()
                            .bg(t.c(t.s3))
                            .border_1()
                            .border_color(t.c(t.border))
                            .overflow_hidden()
                            .when_some(l.avatar.clone(), |el, im| {
                                el.child(img(im).size_full().rounded_full())
                            }),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(crate::theme::fsz(10.5))
                            .text_color(t.c(t.t2))
                            .child(l.name.clone()),
                    ),
            );
        }
        lrow = lrow.child(chips);
        Some(lrow)
    } else {
        None
    }
}

/// One seat of the stage: the face (or the camera), its rings and badges, its name, LIVE; added to the seats.
pub(in super::super) fn add_seat_tile(
    app: &RooftopApp,
    rc: &RoomCtx,
    cam_size: Option<(f32, f32)>,
    mut seats: gpui::Div,
    s: &SeatInfo,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let RoomCtx { target_id, t, w, .. } = *rc;
    let pid_click = s.id.clone();
    let pid_rclick = s.id.clone();
    let ch_click = target_id.clone();
    let ch_rclick = target_id.clone();
    let seat_opacity = if s.cut {
        0.55
    } else if s.reconnecting {
        0.76
    } else {
        1.0
    };
    if let Some(cam_im) = s.cam_image.clone() {
        let cam_tile = seat_cam_tile(
            app,
            t,
            w,
            cam_size.unwrap_or((320.0, 200.0)),
            s,
            pid_rclick,
            ch_rclick,
            seat_opacity,
            cam_im,
            cx,
        );
        seats = seats.child(cam_tile);
        return seats;
    }
    let tile_sbx = s.sound_cue.is_some();
    let is_remote_live = s.live && !s.is_self;
    let is_watching_remote = is_remote_live && app.watching_streams.contains(&s.id);
    let tile_w = px(148.);
    let tile_h = px(148.);
    let mut tile = div()
        .id(SharedString::from(format!("seat-{}", s.id)))
        .role(gpui::Role::Button)
        .aria_label(s.name.clone())
        .relative()
        .w(tile_w)
        .h(tile_h)
        .rounded(px(16.))
        .bg(if tile_sbx {
            rgba(0xA855F716)
        } else if s.speaking {
            t.ca(t.green, 0x16)
        } else {
            t.c(t.s2)
        })
        .border_1()
        .border_color(if tile_sbx {
            rgb(0xA855F7)
        } else if s.speaking {
            t.c(t.green)
        } else {
            t.c(t.border)
        })
        .opacity(seat_opacity)
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap_2()
        .cursor_pointer()
        .hover(|st| st.border_color(t.c(t.s4)))
        .transitions(motion::tr_card)
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                if is_remote_live {
                    if is_watching_remote {
                        this.unwatch_stream(&pid_click);
                    } else {
                        this.watch_stream(&pid_click);
                    }
                } else {
                    this.open_menu_at(
                        format!("member-{pid_click}"),
                        MenuKind::Member {
                            member_id: pid_click.clone(),
                            channel_id: ch_click.clone(),
                        },
                        ev.position,
                        false,
                    );
                }
                cx.notify();
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("member-{pid_rclick}"),
                    MenuKind::Member {
                        member_id: pid_rclick.clone(),
                        channel_id: ch_rclick.clone(),
                    },
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        );

    if tile_sbx {
        tile = tile.shadow(vec![BoxShadow {
            color: gpui::rgb_to_hsla(rgba(0xA855F744)).into(),
            offset: point(px(0.), px(0.)),
            blur_radius: px(22.),
            spread_radius: px(0.),
            inset: false,
        }]);
    } else if s.speaking {
        tile = tile.shadow(vec![BoxShadow {
            color: gpui::rgb_to_hsla(t.ca(t.green, 0x44)).into(),
            offset: point(px(0.), px(0.)),
            blur_radius: px(22.),
            spread_radius: px(0.),
            inset: false,
        }]);
    }

    // Keep fixed 74px container size so speaking/soundbox rings never cause 2px vertical jitter.
    let ava_sz = px(74.);
    let seat_cutout = if tile_sbx || s.speaking { t.c(t.s1) } else { t.c(t.s2) };

    // Strict 2-layer `.stage-ava-wrap`: borderless relative container so star & mute badges
    // are ALWAYS painted strictly ON TOP of the circular avatar border.
    let ava_wrap = seat_avatar(s, t, tile_sbx, ava_sz, seat_cutout);

    tile = tile.child(ava_wrap).child(
        div()
            .w_full()
            .px_2()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(2.))
            .child(
                div()
                    .max_w_full()
                    .truncate()
                    .text_xs()
                    .font_weight(FontWeight::BOLD)
                    .text_color(s.name_color)
                    .child(s.name.clone()),
            )
            .when_some(s.mood.clone(), |col, phrase| {
                col.child(
                    div()
                        .max_w_full()
                        .truncate()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(phrase),
                )
            }),
    );

    if s.live {
        let pid_live = s.id.clone();
        let is_self_live = s.is_self;
        let is_watching = if is_self_live {
            app.watching_streams.contains("self")
        } else {
            app.watching_streams.contains(&s.id)
        };
        tile = tile.child(
            div()
                .id(SharedString::from(format!("stage-live-pill-{}", s.id)))
                .absolute()
                .top(px(8.))
                .left(px(8.))
                .px(px(6.))
                .py(px(2.))
                .rounded(px(5.))
                .bg(t.c(t.red))
                .when(is_watching && !is_self_live, |b| {
                    b.border_1().border_color(rgb(0xFFFFFF))
                })
                .hover(|el| el.opacity(0.9))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap(px(4.))
                .text_size(crate::theme::fsz(9.5))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0xFFFFFF))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        if !is_self_live {
                            if is_watching {
                                this.unwatch_stream(&pid_live);
                            } else {
                                this.watch_stream(&pid_live);
                            }
                            cx.notify();
                        }
                    }),
                )
                .child(
                    div()
                        .w(px(5.))
                        .h(px(5.))
                        .rounded_full()
                        .bg(rgb(0xFFFFFF)),
                )
                .child(if is_self_live {
                    "LIVE"
                } else if is_watching {
                    w.t("LIVE · En cours", "LIVE · Watching")
                } else {
                    w.t("LIVE · Regarder", "LIVE · Watch")
                }),
        );
    }

    seats = seats.child(tile);
    seats
}

/// The seats of the call, who only listens under them, and the invites when one is alone.
pub(in super::super) fn seats_stage(
    app: &RooftopApp,
    rc: &RoomCtx,
    seats_data: &[SeatInfo],
    total_occupants: usize,
    hide_non_video: bool,
    seats_sound_overlay_shown: &mut bool,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let RoomCtx { is_dm, target_id, t, w, muted, stacked_room, .. } = *rc;
    let speakers: Vec<&SeatInfo> = seats_data
        .iter()
        .filter(|s| !s.is_listener && (!hide_non_video || s.cam_image.is_some() || s.live))
        .collect();
    let listeners: Vec<&SeatInfo> = if hide_non_video {
        Vec::new()
    } else {
        seats_data.iter().filter(|s| s.is_listener).collect()
    };

    let has_cams = speakers.iter().any(|s| s.cam_image.is_some());
    let cam_size = has_cams.then(|| {
        compute_cam_grid_tile_size(rc.stage_w, speakers.len(), hide_non_video, stacked_room)
    });
    let mut seats = div()
        .flex()
        .flex_wrap()
        .items_center()
        .justify_center()
        .gap(px(if has_cams { 14. } else { 16. }));

    for s in speakers {
        seats = add_seat_tile(app, rc, cam_size, seats, s, cx);
    }

    let listeners_row = seats_listeners_row(rc, listeners, cx);

    // Solo invite chips for up to 4 online friends (matching Electron src/main.ts:7198-7227)
    let online_to_ping: Vec<_> = if total_occupants <= 1 && !is_dm {
        app.friends
            .iter()
            .filter(|f| !f.official && f.online)
            .take(4)
            .cloned()
            .collect()
    } else {
        Vec::new()
    };
    let room_id_solo = target_id.clone();

    *seats_sound_overlay_shown = true;
    let seats_sounds = unseated_sound_cues(app.active_sound_feed(), &[]);
    let seats_sound_overlay = (!seats_sounds.is_empty()).then(|| {
        div()
            .absolute()
            .bottom_full()
            .mb(px(10.))
            .left(px(12.))
            .right(px(12.))
            .flex()
            .flex_col_reverse()
            .items_center()
            .gap(px(4.))
            .children(
                seats_sounds
                    .into_iter()
                    .take(2)
                    .map(|cue| sound_bubble(cue, Some(cue.sender_name.as_str()), 260.)),
            )
    });

    let seats_body = div()
        .w_full()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .pt(px(52.))
        .when(!stacked_room, |d| d.min_h_full().pb_3().gap_5())
        .when(stacked_room, |d| d.gap_2())
        .child(
            div()
                .relative()
                .w_full()
                .flex()
                .justify_center()
                .child(seats)
                .when_some(seats_sound_overlay, |d, o| d.child(o)),
        )
        .when_some(listeners_row, |col, lr| col.child(lr))
        .when(total_occupants <= 1 && !stacked_room && !is_dm, |col| {
            // Solo block: centered text + side-by-side "Copy room link" & online friend ping chips.
            let mut actions_row = div()
                .w_full()
                .px_4()
                .flex()
                .flex_wrap()
                .items_center()
                .justify_center()
                .gap_2()
                .child(
                    div()
                        .id("stage-copy-link")
                        .h(px(34.))
                        .px_4()
                        .rounded_full()
                        .bg(t.btn_pri_bg())
                        .shadow(t.btn_pri_shadow())
                        .hover(|s| s.bg(t.btn_pri_hover_bg()))
                        .transitions(motion::tr_btn)
                        .flex()
                        .items_center()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.copy_room_invite_link(cx);
                        }))
                        .child(w.copy_room_link()),
                );
            for f in online_to_ping {
                let fid = f.id.clone();
                let rid_s = room_id_solo.clone();
                let invited_now = app.is_friend_recently_invited(&fid);
                let shown_name = crate::ui::friend_shown_name(&f);
                let fav = app.resolve_avatar(f.avatar.as_deref(), true, shown_name);
                actions_row = actions_row.child(
                    div()
                        .id(SharedString::from(format!("solo-ping-{fid}")))
                        .h(px(34.))
                        .pl(px(4.))
                        .pr(px(10.))
                        .rounded_full()
                        .bg(if invited_now { t.ca(t.green, 0x1E) } else { t.c(t.s2) })
                        .border_1()
                        .border_color(if invited_now { t.ca(t.green, 0x66) } else { t.hairline_strong() })
                        .when(!invited_now, |el| el.hover(|s| s.border_color(t.c(t.accent)).bg(t.c(t.s3))))
                        .transitions(motion::tr_btn)
                        .flex()
                        .items_center()
                        .gap(px(7.))
                        .when(!invited_now, |el| el.cursor_pointer())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.is_friend_recently_invited(&fid) {
                                this.send_room_invite_dm(&fid, Some(&rid_s));
                                cx.notify();
                            }
                        }))
                        .child(render_avatar(
                            fav,
                            24.,
                            app.presence_for_friend(&f).status,
                            false,
                            false,
                            t.c(t.s2),
                            t,
                        ))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(13.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(if invited_now { t.c(t.green) } else { t.c(t.t1) })
                                .child(if invited_now {
                                    format!("{shown_name} · {}", w.t("Invité", "Invited"))
                                } else {
                                    shown_name.to_string()
                                }),
                        )
                        .child(
                            div()
                                .w(px(18.))
                                .h(px(18.))
                                .rounded_full()
                                .bg(if invited_now { t.ca(t.green, 0x33) } else { t.c(t.s3) })
                                .flex()
                                .items_center()
                                .justify_center()
                                .text_size(crate::theme::fsz(11.5))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(if invited_now { t.c(t.green) } else { t.c(t.t2) })
                                .child(if invited_now { "✓" } else { "+" }),
                        ),
                );
            }
            col.child(
                div()
                    .w_full()
                    .max_w(px(380.))
                    .px_4()
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .w_full()
                            .text_center()
                            .text_size(crate::theme::fsz(13.5))
                            .line_height(crate::theme::fsz(19.))
                            .text_color(t.c(t.t2))
                            .child(if muted {
                                w.t("Ton micro est coupé. Clique sur Micro pour parler.", "Your mic is muted. Unmute to talk.")
                            } else {
                                w.solo_ready()
                            }),
                    )
                    .child(actions_row),
            )
        });
    if stacked_room {
        seats_body.into_any_element()
    } else {
        div()
            .id("stage-seats-scroll")
            .flex_1()
            .min_h_0()
            .w_full()
            .overflow_y_scroll()
            .child(seats_body)
            .into_any_element()
    }
}

/// Who sits on the stage, in a stable alphabetical order: the room's members in its voice, or the people of a call.
pub(in super::super) fn stage_seats(app: &RooftopApp, rc: &RoomCtx) -> Vec<SeatInfo> {
    let RoomCtx { is_dm, t, target_id, muted, deafened, in_this_call, current_channel, .. } = *rc;
    // Who is paused here, as the server tells it (all of them to the owner and mods, one's own to oneself).
    let paused_ids = current_channel.as_ref().and_then(|c| c.pauses.as_ref());
    let now_ms = crate::ui::now_ms();

    let stage_channel_policy = crate::profiles::ChatStyleView::from_opt_str(
        current_channel.as_ref().and_then(|c| c.style_policy.as_deref()),
    );
    let stage_style_view = crate::profiles::effective_style_view(app.store.chat_style_view, stage_channel_policy);
    let self_stage_prof = app.active_profile_for(is_dm);
    let seat_name_color = |explicit_hex: Option<&str>, step: Option<crate::roles::Step>| -> gpui::Rgba {
        if stage_style_view != crate::profiles::ChatStyleView::Sober {
            if let Some(hex) = explicit_hex {
                if !hex.eq_ignore_ascii_case(&crate::theme::BannerAmbiance::default().code()) {
                    return t.c(crate::profiles::adapt_text_color(Some(hex), t.is_light, Some(t.s2)));
                }
            }
        }
        match step {
            Some(crate::roles::Step::Owner) => t.c(t.rank_op),
            Some(crate::roles::Step::Mod) => t.c(t.rank_mod),
            _ => t.c(t.t1),
        }
    };

    let mut seats_data: Vec<SeatInfo> = Vec::new();
    if !is_dm {
        for m in app.members.values() {
            if m.voice.as_ref().map(|v| v.channel.as_str()) == Some(target_id.as_str()) {
                let is_me = app.me.as_deref() == Some(m.id.as_str());
                let speaking = app.is_speaking(&m.id, is_me);
                let v = m.voice.as_ref();
                let m_muted = if is_me {
                    muted
                } else {
                    v.map(|x| x.muted).unwrap_or(false)
                };
                let m_srv_deaf = if is_me {
                    app.audio_shared.server_deafened.load(Ordering::Relaxed)
                        || v.and_then(|x| x.server_deafened).unwrap_or(false)
                } else {
                    v.and_then(|x| x.server_deafened).unwrap_or(false)
                };
                let m_deaf = m_srv_deaf
                    || if is_me {
                        deafened
                    } else {
                        v.map(|x| x.deafened).unwrap_or(false)
                    };
                let m_live = if is_me {
                    app.sharing_screen
                } else {
                    v.and_then(|x| x.screen).unwrap_or(false)
                        || app
                            .live_peers
                            .iter()
                            .any(|p| p.id == m.id && p.sharing_screen)
                };
                let m_rec = v.and_then(|x| x.reconnecting).unwrap_or(false);
                let cut = !is_me && app.audio_shared.get_peer_listen(&m.id).muted;
                // The five steps (`shared/roles.ts`): the owner wears the crown, its mods their colour.
                let step = crate::roles::step_in(current_channel.as_ref(), Some(m));
                let is_host = step == crate::roles::Step::Owner;
                let is_listener = paused_ids.and_then(|p| p.get(&m.id)).is_some_and(|until| *until > now_ms);
                let seat_name = if is_me {
                    self_stage_prof.name.clone()
                } else {
                    m.name.clone()
                };
                let seat_mood = if is_me {
                    self_stage_prof
                        .mood
                        .clone()
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| app.member_mood(m))
                } else {
                    app.member_mood(m)
                };
                let explicit_col = if is_me {
                    Some(self_stage_prof.color.as_str())
                } else {
                    m.color.as_deref()
                };
                let name_color = seat_name_color(explicit_col, Some(step));
                let avatar = if is_me {
                    app.profile_avatar_image(&self_stage_prof)
                } else {
                    app.resolve_avatar(m.avatar.as_deref(), false, &seat_name)
                };
                let cam_image = if is_me {
                    app.local_cam_frame.as_ref().map(|f| f.image.clone())
                } else {
                    app.peer_cams.get(&m.id).map(|f| f.image.clone())
                };
                let sound_cue = app.active_sound_for(&m.id, Some(&seat_name)).cloned();
                seats_data.push(SeatInfo {
                    id: m.id.clone(),
                    name: seat_name,
                    mood: seat_mood,
                    speaking,
                    sound_cue,
                    muted: m_muted,
                    deafened: m_deaf,
                    server_deafened: m_srv_deaf,
                    live: m_live,
                    reconnecting: m_rec,
                    cut,
                    is_self: is_me,
                    is_host,
                    is_listener,
                    name_color,
                    avatar,
                    cam_image,
                });
            }
        }
        if seats_data.is_empty() && in_this_call {
            let own_mood = self_stage_prof
                .mood
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| (!app.store.mood.trim().is_empty()).then(|| app.store.mood.trim().to_string()));
            let self_id = app
                .me
                .clone()
                .or_else(|| app.home_me.clone())
                .unwrap_or_else(|| "me".into());
            let self_name = self_stage_prof.name.clone();
            let self_cue = app.active_sound_for(&self_id, Some(&self_name)).cloned();
            let self_speaking = app.is_speaking(&self_id, true);
            let my_step = app.my_step(current_channel.as_ref());
            seats_data.push(SeatInfo {
                id: self_id,
                name: self_name,
                mood: own_mood,
                speaking: self_speaking,
                sound_cue: self_cue,
                muted,
                deafened,
                server_deafened: app.audio_shared.server_deafened.load(Ordering::Relaxed),
                live: app.sharing_screen,
                reconnecting: false,
                cut: false,
                is_self: true,
                is_host: my_step == crate::roles::Step::Owner,
                is_listener: false,
                name_color: seat_name_color(Some(&self_stage_prof.color), Some(my_step)),
                avatar: app.profile_avatar_image(&self_stage_prof),
                cam_image: app.local_cam_frame.as_ref().map(|f| f.image.clone()),
            });
        }
    } else {
        let own_mood = self_stage_prof
            .mood
            .clone()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| (!app.store.mood.trim().is_empty()).then(|| app.store.mood.trim().to_string()));
        let self_id = app
            .home_me
            .clone()
            .or_else(|| app.me.clone())
            .unwrap_or_else(|| "me".into());
        let self_name = self_stage_prof.name.clone();
        let self_cue = app.active_sound_for(&self_id, Some(&self_name)).cloned();
        let self_speaking = app.is_speaking(&self_id, true);
        seats_data.push(SeatInfo {
            id: self_id,
            name: self_name,
            mood: own_mood,
            speaking: self_speaking,
            sound_cue: self_cue,
            muted,
            deafened,
            server_deafened: false,
            live: app.sharing_screen,
            reconnecting: false,
            cut: false,
            is_self: true,
            is_host: false,
            is_listener: false,
            name_color: seat_name_color(Some(&self_stage_prof.color), None),
            avatar: app.profile_avatar_image(&self_stage_prof),
            cam_image: app.local_cam_frame.as_ref().map(|f| f.image.clone()),
        });
        for p in &app.live_peers {
            let matched_friend = app
                .friends
                .iter()
                .find(|f| f.id == p.id || f.name.eq_ignore_ascii_case(&p.name));
            let peer_name = matched_friend
                .and_then(|f| f.display_name.as_deref())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| p.name.clone());
            let fav = matched_friend
                .and_then(|f| app.resolve_avatar(f.avatar.as_deref(), true, &peer_name));
            let fmood = matched_friend
                .and_then(|f| f.mood.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let peer_color = seat_name_color(
                matched_friend.and_then(|f| f.color.as_deref()),
                None,
            );
            let peer_cue = app.active_sound_for(&p.id, Some(&peer_name)).cloned();
            let dm_lp = app.audio_shared.get_peer_listen(&p.id);
            seats_data.push(SeatInfo {
                id: p.id.clone(),
                name: peer_name,
                mood: fmood,
                speaking: p.speaking,
                sound_cue: peer_cue,
                muted: false,
                deafened: false,
                server_deafened: false,
                live: p.sharing_screen,
                reconnecting: false,
                cut: dm_lp.muted,
                is_self: false,
                is_host: false,
                is_listener: false,
                name_color: peer_color,
                avatar: fav,
                cam_image: app.peer_cams.get(&p.id).map(|f| f.image.clone()),
            });
        }
    }
    // Stable alphabetical seat order: NEVER reorder tiles when someone speaks!
    seats_data.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    seats_data
}
