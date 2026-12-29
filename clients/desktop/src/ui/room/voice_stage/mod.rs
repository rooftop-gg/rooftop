//! The voice stage left of the text: the seats or the streams, the pills over them, the dock under them.
use super::*;

// One file per subject (they were here: what was private is pub(super)).
mod pills;
mod cams;
mod streams;
mod pending;
mod stream_controls;
mod seats;
pub(super) use self::{
    pills::*,
    cams::*,
    streams::*,
    pending::*,
    stream_controls::*,
    seats::*,
};
use crate::ui::pieces::button::icon_button;

/// The voice stage left of the text, and the dock apart when the room stacks over its text.
pub(super) fn render_voice_stage(
    app: &mut RooftopApp,
    rc: &RoomCtx,
    room_head: &mut Option<AnyElement>,
    cx: &mut Context<RooftopApp>,
) -> (Option<gpui::Div>, Option<gpui::Div>) {
    let RoomCtx {
        t, w, is_dm, target_id, in_this_call, is_universal_lobby, fullscreen_peer,
        is_fullscreen_active, show_chat, stage_min_w, stacked_room, flush_space, current_channel,
        ..
    } = *rc;
    let can_talk_here = is_dm || app.may_talk_in_room(&target_id);
    let seats_data: Vec<SeatInfo> = stage_seats(app, rc);
    let total_occupants = seats_data.len();
    let has_any_video = seats_data.iter().any(|s| s.cam_image.is_some() || s.live)
        || (in_this_call && (!app.watched_videos.is_empty() || !app.watching_streams.is_empty()));
    let hide_non_video =
        stream_view::effective_hide_non_video(app.store.hide_non_video_tiles, has_any_video);

    let weak_link = app.latency_ms.is_some_and(|ms| ms > 300);
    let offline_stage = !matches!(app.conn_status, crate::net::ConnStatus::Online);
    let ping_suffix = if offline_stage {
        format!(" · {}", w.t("reconnexion", "reconnecting"))
    } else if weak_link {
        format!(" · {}", w.t("liaison faible", "weak link"))
    } else {
        app.latency_ms
            .map(|ms| format!(" · {ms} ms"))
            .unwrap_or_default()
    };
    let stage_dot_col = if offline_stage || weak_link {
        t.amber
    } else {
        t.green
    };
    let mut peer_rec_names: Vec<String> = app.recording_peers.names();
    if is_dm {
        if let Some(recorders) = app.home_call_recorders.get(target_id) {
            for id in recorders {
                if app.home_me.as_deref() == Some(id.as_str()) {
                    continue;
                }
                let label = app.home_person_name(id);
                if !peer_rec_names.iter().any(|n| n == &label) {
                    peer_rec_names.push(label);
                }
            }
        }
    } else {
        let self_member_id = app
            .voice_space
            .as_ref()
            .and_then(|v| v.me.as_deref())
            .or(app.me.as_deref());
        for m in app.voice_members().values() {
            if m.left == Some(true) || self_member_id == Some(m.id.as_str()) {
                continue;
            }
            if let Some(v) = m.voice.as_ref() {
                if v.channel == *target_id && v.recording == Some(true) {
                    let label = m.name.clone();
                    if !peer_rec_names.iter().any(|n| n == &label) {
                        peer_rec_names.push(label);
                    }
                }
            }
        }
    }
    peer_rec_names.sort();

    // Top voice counter + single REC HUD + persistent peer-recording pill
    let top_pills_row = stage_pills_row(
        app,
        rc,
        can_talk_here,
        total_occupants,
        has_any_video,
        weak_link,
        offline_stage,
        ping_suffix,
        stage_dot_col,
        peer_rec_names,
        cx,
    );

    let top_pills = div().flex_shrink_0().flex().flex_col().items_center().child(top_pills_row);

    // Stage center: Watched live streams (1-4 concurrent + fullscreen) OR spotlighted webcam OR Clubhouse seats!
    let watched_list: Vec<&crate::video::DecodedVideoFrame> = stage_watched_frames(
        app,
        is_fullscreen_active,
        fullscreen_peer,
    );
    let pending_watched: Vec<(String, String)> = stage_pending_streams(
        app,
        is_fullscreen_active,
        &seats_data,
        &watched_list,
    );
    let unwatched_live: Vec<&SeatInfo> = seats_data
        .iter()
        .filter(|s| {
            s.live
                && !s.is_self
                && stream_view::stream_cell(
                    app.watching_streams.contains(&s.id),
                    app.watched_videos.contains_key(&s.id),
                ) == StreamCell::LiveCard
        })
        .collect();
    let active_watch_tile = (!is_dm)
        .then(|| {
            current_channel.as_ref().and_then(|c| {
                c.watch
                    .as_ref()
                    .filter(|_| app.is_watch_stage_visible(c))
                    .map(|ws| (c, ws))
            })
        })
        .flatten();
    let fullscreen_cam_key = fullscreen_peer
        .as_deref()
        .and_then(|p| p.strip_prefix("cam:"))
        .map(str::to_string);
    let pinned_cam_frames: Vec<(String, &crate::video::DecodedVideoFrame)> =
        if let Some(ref fs_key) = fullscreen_cam_key {
            let frame = if fs_key == "self" {
                app.local_cam_frame.as_ref()
            } else {
                app.peer_cams.get(fs_key.as_str())
            };
            frame.into_iter().map(|fr| (fs_key.clone(), fr)).collect()
        } else if is_fullscreen_active {
            Vec::new()
        } else {
            app.pinned_cam_peers
                .iter()
                .filter_map(|key| {
                    let fr = if key == "self" {
                        app.local_cam_frame.as_ref()
                    } else {
                        app.peer_cams.get(key.as_str())
                    }?;
                    Some((key.clone(), fr))
                })
                .collect()
        };

    let mut seats_sound_overlay_shown = false;
    let stage_center = if active_watch_tile.is_some()
        || !watched_list.is_empty()
        || !pending_watched.is_empty()
        || !unwatched_live.is_empty()
        || !pinned_cam_frames.is_empty()
    {
        streams_stage(
            app,
            rc,
            &seats_data,
            hide_non_video,
            watched_list,
            pending_watched,
            unwatched_live,
            pinned_cam_frames,
            active_watch_tile,
            cx,
        )
    } else {
        seats_stage(
            app,
            rc,
            &seats_data,
            total_occupants,
            hide_non_video,
            &mut seats_sound_overlay_shown,
            cx,
        )
    };

    // Floating centered translucent voice control dock (322-361px wide, on two lines in a narrower stage)
    // Floating centered machined voice control dock (`12c3f87` continuous border + crisp divider on split controls)
    let dock_wrap = render_voice_dock(app, rc, can_talk_here, cx);

    let mic_suggest_banner = app.audio_shared.suggested_input().map(|suggested| render_mic_suggest_banner(
        t,
        w,
        suggested,
        cx,
    ));

    // In the seats view, sound pills float directly above the participant cards (`seats_body`).
    // In stream / pinned-camera / fullscreen views, fall back to a floating pill well below the room header.
    let floating_sounds = if seats_sound_overlay_shown {
        Vec::new()
    } else {
        unseated_sound_cues(app.active_sound_feed(), &[])
    };
    let sound_overlay = (!floating_sounds.is_empty()).then(|| {
        div()
            .absolute()
            .top(px(if is_fullscreen_active { 14. } else { 68. }))
            .left(px(12.))
            .right(px(12.))
            .flex()
            .flex_col()
            .items_center()
            .gap(px(4.))
            .children(
                floating_sounds
                    .into_iter()
                    .map(|cue| sound_bubble(cue, Some(cue.sender_name.as_str()), 260.)),
            )
    });

    let dock_stack = div()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .items_center()
        .children(mic_suggest_banner)
        .child(dock_wrap);

    let watch_panel = (!is_dm && !is_fullscreen_active)
        .then(|| {
            current_channel
                .as_ref()
                .and_then(|c| crate::ui::watch::render_watch_panel(app, c, t, w, cx))
        })
        .flatten();

    if stacked_room {
        (
            Some(
                div()
                    .w_full()
                    .when(show_chat, |d| d.flex_shrink_0())
                    .when(!show_chat, |d| d.flex_1().min_h_0())
                    .rounded(px(14.))
                    .bg(t.c(t.s1))
                    .border_1()
                    .border_color(t.hairline())
                    .py_2()
                    .px_2()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .overflow_hidden()
                    .relative()
                    .children(room_head.take())
                    .when(is_universal_lobby, |d| d.child(render_lobby_welcome_guide(app, t, w, cx)))
                    .child(top_pills)
                    .children(watch_panel)
                    .child(stage_center)
                    .when_some(sound_overlay, |d, o| d.child(o)),
            ),
            Some(dock_stack),
        )
    } else if is_fullscreen_active {
        // Over the picture, the faces of who is in the voice or the call (friends too, the column of people being
        // gone) top right.
        let dots = stream_voice_dots(rc, &seats_data);
        (
            Some(
                div()
                    .relative()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .child(stage_center)
                    .child(dots)
                    .when_some(sound_overlay, |d, o| d.child(o)),
            ),
            None,
        )
    } else {
        (
            Some(
                div()
                    .flex_1()
                    .min_w(px(stage_min_w))
                    .h_full()
                    .rounded(if flush_space { px(0.) } else { px(14.) })
                    .bg(t.c(t.s1))
                    .when(!flush_space, |el| el.border_1().border_color(t.hairline()))
                    .flex()
                    .flex_col()
                    .justify_between()
                    .overflow_hidden()
                    .relative()
                    .when(!is_fullscreen_active, |d| {
                        d.children(room_head.take())
                            .when(is_universal_lobby, |el| {
                                el.child(render_lobby_welcome_guide(app, t, w, cx))
                            })
                            .child(top_pills)
                    })
                    .children(watch_panel)
                    .child(stage_center)
                    .child(dock_stack)
                    .when_some(sound_overlay, |d, o| d.child(o)),
            ),
            None,
        )
    }
}

/// Responsive camera tile dimensions in server/DM grid view so 1-4 active cameras fill the
/// voice stage comfortably instead of shrinking to tiny fixed thumbnails.
pub(crate) fn compute_cam_grid_tile_size(
    stage_w: f32,
    visible_count: usize,
    hide_non_video: bool,
    stacked_room: bool,
) -> (f32, f32) {
    let count = visible_count.max(1);
    let cols = stream_view::grid_columns(count, stage_w < 620.0).max(1);
    let rows = count.div_ceil(cols);
    let avail_w = (stage_w - 48.0).max(260.0);
    let gap = 14.0;
    let max_tile_w = match count {
        1 => 760.0,
        2 => {
            if hide_non_video {
                700.0
            } else {
                640.0
            }
        }
        3..=4 => 480.0,
        _ => 380.0,
    };
    let max_tile_h = if stacked_room {
        220.0
    } else {
        match rows {
            1 => 438.0,
            2 => 270.0,
            _ => 210.0,
        }
    };
    let raw_w = ((avail_w - gap * (cols.saturating_sub(1) as f32)) / cols as f32).clamp(220.0, max_tile_w);
    let max_w_from_h = max_tile_h / 0.625;
    let w = raw_w.min(max_w_from_h).round();
    let h = (w * 0.625).round().min(max_tile_h);
    (w, h)
}

/// The banner over the dock that offers to switch to a microphone just plugged in.
pub(super) fn render_mic_suggest_banner(
    t: ThemeTokens,
    w: Words,
    suggested: String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let label = if suggested.chars().count() > 36 {
        let cut: String = suggested.chars().take(35).collect();
        format!("{cut}…")
    } else {
        suggested
    };
    div()
        .px_3()
        .pb_2()
        .flex()
        .justify_center()
        .child(
            div()
                .max_w(px(460.))
                .px(px(10.))
                .py(px(7.))
                .rounded(px(12.))
                .bg(t.ca(t.s2, 0xF5))
                .border_1()
                .border_color(t.ca(t.amber, 0x55))
                .shadow(t.floating_shadow())
                .flex()
                .items_center()
                .gap(px(8.))
                .child(
                    div()
                        .flex_shrink_0()
                        .w(px(22.))
                        .h(px(22.))
                        .rounded(px(999.))
                        .bg(t.ca(t.amber, 0x2E))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(icon("mic", 12., t.c(t.amber))),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_size(crate::theme::fsz(12.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .truncate()
                        .child(w.mic_switch_detected(&label)),
                )
                .child(
                    div()
                        .id("mic-suggest-accept")
                        .role(gpui::Role::Button)
                        .aria_label(w.mic_switch_btn())
                        .flex_shrink_0()
                        .px(px(10.))
                        .py(px(4.))
                        .rounded(px(8.))
                        .bg(t.btn_pri_bg())
                        .shadow(t.btn_pri_shadow())
                        .hover(|s| s.bg(t.btn_pri_hover_bg()))
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.accent_ink))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.accept_mic_suggestion();
                            cx.notify();
                        }))
                        .child(w.mic_switch_btn()),
                )
                .child(
                    icon_button("mic-suggest-dismiss", 22., icon("x", 12., t.c(t.t2)), t.c(t.s3))
                        .role(gpui::Role::Button)
                        .aria_label(w.t("Fermer", "Close"))
                        .flex_shrink_0()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.dismiss_mic_suggestion();
                            cx.notify();
                        })),
                ),
        )
}

/// The pills over the stage: the call's count, « Masquer sans vidéo », listening only, who records, REC.
pub(super) fn stage_pills_row(
    app: &RooftopApp,
    rc: &RoomCtx,
    can_talk_here: bool,
    total_occupants: usize,
    has_any_video: bool,
    weak_link: bool,
    offline_stage: bool,
    ping_suffix: String,
    stage_dot_col: u32,
    peer_rec_names: Vec<String>,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let RoomCtx { is_dm, t, w, is_recording, rec_secs, stacked_room, .. } = *rc;
    div()
        .flex_shrink_0()
        .flex()
        .flex_wrap()
        .items_center()
        .justify_center()
        .gap_2()
        .when(!stacked_room, |d| d.pt_3())
        // A call's count and live duration; a room says it in its head (`room_head`).
        .when(is_dm, |row| {
            let timer_suffix = app
                .dm_call_timer_label(&rc.target_id)
                .map(|timer| format!(" · {timer}"))
                .unwrap_or_default();
            let line = format!("{}{timer_suffix}{ping_suffix}", w.in_voice_count(total_occupants));
            row.child(
                div()
                    .id("stage-count")
                    .role(gpui::Role::Status)
                    .aria_label(line.clone())
                    .px_3()
                    .py(px(5.))
                    .rounded_full()
                    .bg(t.c(t.s0))
                    .border_1()
                    .border_color(t.hairline())
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(stage_dot_col)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(12.5))
                            .text_color(if weak_link || offline_stage {
                                t.c(t.amber)
                            } else {
                                t.c(t.t3)
                            })
                            .child(line),
                    ),
            )
        })
        .when(has_any_video, |row| {
            let active = app.store.hide_non_video_tiles;
            row.child(
                div()
                    .id("stage-hide-non-video-btn")
                    .px(px(10.))
                    .py(px(4.))
                    .rounded_full()
                    .bg(if active { t.ca(t.accent, 0x26) } else { t.c(t.s0) })
                    .border_1()
                    .border_color(if active { t.c(t.accent) } else { t.hairline() })
                    .hover(|s| s.bg(if active { t.ca(t.accent, 0x36) } else { t.c(t.s2) }))
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.store.hide_non_video_tiles = !this.store.hide_non_video_tiles;
                        this.store.save();
                        cx.notify();
                    }))
                    .child(icon(
                        if active { "video-off" } else { "video" },
                        12.,
                        if active { t.c(t.accent) } else { t.c(t.t2) },
                    ))
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(if active { t.c(t.accent) } else { t.c(t.t2) })
                            .child(w.t("Masquer sans vidéo", "Hide non-video")),
                    ),
            )
        })
        .when(!can_talk_here, |row| {
            row.child(
                div()
                    .px_3()
                    .py(px(5.))
                    .rounded_full()
                    .bg(t.ca(t.amber, 0x1E))
                    .border_1()
                    .border_color(t.ca(t.amber, 0x55))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(icon("headphones", 12., t.c(t.amber)))
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.amber))
                            .child(w.t("En écoute uniquement", "Listening only")),
                    ),
            )
        })
        .when(!peer_rec_names.is_empty(), |row| {
            row.child(
                div()
                    .px_3()
                    .py_1()
                    .rounded_full()
                    .bg(t.ca(t.red, 0x22))
                    .border_1()
                    .border_color(t.ca(t.red, 0x66))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(t.red)))
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.red_hi))
                            .child(format!(
                                "{} {}",
                                peer_rec_names.join(", "),
                                w.t("enregistre", "is recording")
                            )),
                    ),
            )
        })
        .when(is_recording, |row| stage_recording_pill(app, t, rec_secs, row, cx))
}

