//! Streams watched on the stage, and watching together.
use super::*;
use crate::ui::pieces::badge::live_badge;

/// Watch Together among the streams: put big, fullscreen, a thumbnail or one more cell.
pub(in super::super) fn place_watch_together_tile(
    app: &RooftopApp,
    rc: &RoomCtx,
    cells: &mut Vec<(String, AnyElement)>,
    big_cell: &mut Option<AnyElement>,
    stream_count: usize,
    fullscreen_cell: &mut Option<AnyElement>,
    thumbs: &mut Vec<AnyElement>,
    ws: &crate::protocol::WatchState,
    wch: &crate::protocol::Channel,
    cx: &mut Context<RooftopApp>,
) {
    let RoomCtx { t, w, fullscreen_peer, big_peer, .. } = *rc;
    let wkey = crate::watch::WATCH_STREAM_KEY;
    let w_is_fs = fullscreen_peer.as_deref() == Some(wkey);
    let w_is_big = big_peer.as_deref() == Some(wkey);
    let w_can_big = stream_count > 1;
    if big_peer.as_deref().is_some_and(|p| p != wkey) {
        let live_img = app.watch_host.current_frame().map(|f| f.image);
        thumbs.push(
            stream_thumb(
                "big-thumb-watch".to_string(),
                live_img,
                None,
                ws.title.clone(),
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.click_stream(wkey, stream_count);
                cx.notify();
            }))
            .into_any_element(),
        );
    } else if w_is_fs {
        *fullscreen_cell = Some(crate::ui::watch::render_watch_stage_tile(
            app,
            wch,
            ws,
            true,
            false,
            false,
            stream_count,
            t,
            w,
            cx,
        ));
    } else if w_is_big {
        *big_cell = Some(crate::ui::watch::render_watch_stage_tile(
            app,
            wch,
            ws,
            false,
            true,
            w_can_big,
            stream_count,
            t,
            w,
            cx,
        ));
    } else {
        cells.push((
            "watch".to_string(),
            crate::ui::watch::render_watch_stage_tile(
                app,
                wch,
                ws,
                false,
                false,
                w_can_big,
                stream_count,
                t,
                w,
                cx,
            ),
        ));
    }
}

/// One watched stream of the call: its tile in the grid, put big, fullscreen, or a thumbnail beside the big one.
pub(in super::super) fn place_watched_stream(
    app: &RooftopApp,
    rc: &RoomCtx,
    seats_data: &[SeatInfo],
    cells: &mut Vec<(String, AnyElement)>,
    big_cell: &mut Option<AnyElement>,
    stream_count: usize,
    fullscreen_cell: &mut Option<AnyElement>,
    thumbs: &mut Vec<AnyElement>,
    frame: &crate::video::DecodedVideoFrame,
    idx: usize,
    cx: &mut Context<RooftopApp>,
) {
    let RoomCtx { out_fps, in_fps, t, w, big_peer, fullscreen_peer, .. } = *rc;
    let fps_val = if frame.is_local {
        out_fps
    } else {
        in_fps.max(frame.fps)
    };
    let peer_key = if frame.is_local {
        "self".to_string()
    } else {
        frame.peer_id.clone()
    };
    if big_peer.as_ref().is_some_and(|c| *c != peer_key) {
        let peer_thumb = peer_key.clone();
        thumbs.push(
            stream_thumb(
                format!("big-thumb-{peer_key}"),
                Some(frame.image.clone()),
                None,
                frame.peer_name.clone(),
                t,
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.click_stream(&peer_thumb, stream_count);
                cx.notify();
            }))
            .into_any_element(),
        );
        return;
    }
    let is_big = big_peer.as_deref() == Some(peer_key.as_str());
    let can_big = is_big || stream_view::can_put_big(stream_count, frame.is_local);
    let peer_big = peer_key.clone();
    let peer_pop = peer_key.clone();
    let peer_ctx = peer_key.clone();
    let peer_more = peer_key.clone();
    let peer_qual = peer_key.clone();
    let peer_mute = peer_key.clone();
    let peer_fs = peer_key.clone();
    let peer_dbl = peer_key.clone();
    let peer_hide = frame.peer_id.clone();
    let is_local_stream = frame.is_local;
    let is_fs = fullscreen_peer.as_deref() == Some(peer_key.as_str());
    let lp = app.audio_shared.get_peer_listen(&peer_key);
    let smuted = lp.screen_muted;
    let local_sa_muted = app.audio_shared.share_audio_muted.load(Ordering::Relaxed);
    let has_remote_sound = !is_local_stream
        && app
            .live_peers
            .iter()
            .any(|p| p.id == frame.peer_id && p.has_screen_audio);
    let compact_tile = stream_count > 1 && !is_big && !is_fs;
    let qual_label = if is_local_stream {
        // What actually leaves: the sent picture's height and the measured rate.
        let sent = match (frame.height, fps_val) {
            (0, _) => String::new(),
            (h, 0) => format!("{h}p"),
            (h, f) => format!("{h}p{f}"),
        };
        // What leaves now, else what was asked for while the first frames come.
        if sent.is_empty() { app.screen_choice().label() } else { sent }
    } else {
        let vq = app
            .viewer_stream_quality
            .get(&frame.peer_id)
            .map(String::as_str)
            .unwrap_or("auto");
        let tag = match vq {
            "auto" => "Auto",
            "source" => w.t("Image entière", "Full picture"),
            held => held,
        };
        if frame.height > 0 && fps_val > 0 {
            if compact_tile {
                format!("{}p{}", frame.height, fps_val)
            } else {
                format!("{}p{} · {tag}", frame.height, fps_val)
            }
        } else {
            tag.to_string()
        }
    };
    let header_label = if is_local_stream && !app.share_label.is_empty() {
        format!("{} · {}", frame.peer_name, app.share_label)
    } else {
        frame.peer_name.clone()
    };

    // Smooth draggable inline stream volume slider (0..200% + live %) matching menu sliders
    let pid_sv = peer_key.clone();
    let vol_bar = crate::ui::menu::inline_volume_slider(
        format!("tvol-{idx}"),
        lp.screen_volume,
        0.0,
        2.0,
        if is_fs { 104.0 } else if compact_tile { 46.0 } else { 78.0 },
        t.c(t.accent_soft),
        smuted,
        !compact_tile,
        true,
        t,
        move |this, v| this.set_peer_screen_volume(&pid_sv, v),
        cx,
    );

    let viewers = app.viewers_for_stream(&peer_key);
    let viewer_count = viewers.len();
    let viewers_menu_tag = format!("stream-viewers-{peer_key}");
    let viewers_menu_open = app
        .open_menu
        .as_ref()
        .is_some_and(|m| m.tag == viewers_menu_tag);
    // One's own screen when the upload no longer holds what goes out: a word, the choice stays.
    // While the shared game is down in the taskbar, how to get its picture moving again comes first.
    let away = is_local_stream
        && app.video_stats.source_away.load(std::sync::atomic::Ordering::Relaxed);
    let own_note: Option<String> = if away {
        Some(w.t("En pause pour tes amis : reviens dans le jeu.", "Paused for your friends: go back into the game.").to_string())
    } else {
        is_local_stream.then(|| app.screen_tighter()).flatten().map(|better| {
            let label = better.label();
            w.t(
                &format!("Ta connexion tient mieux {label}"),
                &format!("Your connection holds {label} better"),
            )
            .to_string()
        })
    };
    let tighter_note: Option<AnyElement> = own_note
        .map(|note| {
            div()
                .absolute()
                .top_2()
                .left(gpui::relative(0.5))
                .ml(px(-170.))
                .w(px(340.))
                .flex()
                .justify_center()
                .child(
                    div()
                        .px(px(10.))
                        .py(px(4.))
                        .rounded_full()
                        .bg(rgba(0x0A0A0CCC))
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(rgb(0xFFFFFF))
                        .whitespace_nowrap()
                        .id("own-stream-note")
                        .role(gpui::Role::Label)
                        .aria_label(note.clone())
                        .child(note),
                )
                .into_any_element()
        });
    let viewers_pill: Option<AnyElement> = stream_viewers_pill(
        app,
        t,
        idx,
        &peer_key,
        is_local_stream,
        viewers,
        viewer_count,
        viewers_menu_open,
        cx,
    );

    if is_fs {
        fullscreen_stream(
            rc,
            seats_data,
            fullscreen_cell,
            frame,
            peer_key,
            peer_mute,
            is_local_stream,
            smuted,
            has_remote_sound,
            qual_label,
            header_label,
            vol_bar,
            tighter_note,
            viewers_pill,
            cx,
        );
        return;
    }
    let mut tile = crate::video::record_stream_picture(div(), &frame.peer_name)
        .id(SharedString::from(format!("stage-video-tile-{idx}")))
        .role(gpui::Role::Group)
        .aria_label(format!("{} {}", w.t("Stream de", "Stream of"), frame.peer_name))
        .rounded(px(14.))
        .overflow_hidden()
        .bg(rgb(0x050507))
        .border_1()
        .border_color(t.hairline_strong())
        .relative();
    tile = tile.size_full();

    let tile_el = tile
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                this.click_stream_picture(&peer_dbl, stream_count, ev.click_count);
                cx.notify();
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("stream-{peer_ctx}"),
                    MenuKind::StreamTile(peer_ctx.clone()),
                    ev.position,
                    true,
                );
                cx.notify();
            }),
        )
        .child(
            crate::video::whole_picture(frame.image.clone()).rounded(px(13.)),
        )
        .child(
            div()
                .absolute()
                .top_2()
                .left_3()
                .max_w(px(320.))
                .px_2()
                .py_1()
                .rounded_full()
                .bg(rgba(0x0A0A0CCC))
                .border_1()
                .border_color(t.hairline_strong())
                .flex()
                .items_center()
                .gap(px(6.))
                .child(
                    live_badge(t),
                )
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xFFFFFF))
                        .child(header_label),
                ),
        )
        .when_some(viewers_pill, |el, pill| el.child(pill))
        .when_some(tighter_note, |el, note| el.child(note))
        .child(stream_tile_controls(
            app,
            rc,
            stream_count,
            idx,
            is_big,
            can_big,
            peer_big,
            peer_pop,
            peer_more,
            peer_qual,
            peer_mute,
            peer_fs,
            peer_hide,
            is_local_stream,
            is_fs,
            smuted,
            local_sa_muted,
            has_remote_sound,
            qual_label,
            vol_bar,
            cx,
        ))
        .into_any_element();
    if is_big {
        *big_cell = Some(tile_el);
    } else {
        cells.push((format!("screen:{peer_key}"), tile_el));
    }
}

/// The streams whose picture is here to show: the one in fullscreen, else ours and the others watched.
pub(in super::super) fn stage_watched_frames<'a>(
    app: &'a RooftopApp,
    is_fullscreen_active: bool,
    fullscreen_peer: &Option<String>,
) -> Vec<&'a crate::video::DecodedVideoFrame> {
    let mut watched_list: Vec<&crate::video::DecodedVideoFrame> = Vec::new();
    if is_fullscreen_active {
        if let Some(ref fs_key) = *fullscreen_peer {
            if let Some(fr) = app.watched_videos.get(fs_key) {
                watched_list.push(fr);
            }
        }
    }
    if watched_list.is_empty() {
        if let Some(fr) = app.watched_videos.get("self") {
            if app.watching_streams.contains("self") && !app.stream_popouts.contains_key("self") {
                watched_list.push(fr);
            }
        }
        let mut remote_keys: Vec<&String> = app
            .watched_videos
            .keys()
            .filter(|k| {
                k.as_str() != "self"
                    && !app.stream_popouts.contains_key(k.as_str())
                    && stream_view::stream_cell(app.watching_streams.contains(*k), true)
                        == StreamCell::Picture
            })
            .collect();
        remote_keys.sort();
        for k in remote_keys.into_iter().take(stream_view::MAX_WATCHED_STREAMS) {
            if let Some(fr) = app.watched_videos.get(k) {
                watched_list.push(fr);
            }
        }
    }
    watched_list
}

/// Every stream of the call, enlarged cameras, and Watch Together in one grid, a stream put big, or one in fullscreen.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn streams_stage(
    app: &RooftopApp,
    rc: &RoomCtx,
    seats_data: &[SeatInfo],
    hide_non_video: bool,
    watched_list: Vec<&crate::video::DecodedVideoFrame>,
    pending_watched: Vec<(String, String)>,
    unwatched_live: Vec<&SeatInfo>,
    pinned_cams: Vec<(String, &crate::video::DecodedVideoFrame)>,
    active_watch_tile: Option<(&crate::protocol::Channel, &crate::protocol::WatchState)>,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let RoomCtx {
        t, w, target_id, big_peer, is_fullscreen_active, stage_w, stacked_room, ..
    } = *rc;
    // Every stream of the call + enlarged cameras + Watch Together in one unified cinema grid:
    // full stage when alone, side-by-side grid with screen shares/cameras, Make Big, Fullscreen, and Pop-out.
    let mut cells: Vec<(String, AnyElement)> = Vec::new();
    // A stream put big: its full tile, and the others as small thumbnails beside the people.
    let mut big_cell: Option<AnyElement> = None;
    // Every stream and enlarged camera of the call counts (including Watch Together): with only one, nothing to put big.
    let stream_count = watched_list.len()
        + pending_watched.len()
        + unwatched_live.len()
        + pinned_cams.len()
        + usize::from(active_watch_tile.is_some());
    let mut fullscreen_cell: Option<AnyElement> = None;
    let mut thumbs: Vec<AnyElement> = Vec::new();

    if let Some((wch, ws)) = active_watch_tile {
        place_watch_together_tile(
            app,
            rc,
            &mut cells,
            &mut big_cell,
            stream_count,
            &mut fullscreen_cell,
            &mut thumbs,
            ws,
            wch,
            cx,
        )
    }

    for (idx, frame) in watched_list.into_iter().enumerate() {
        place_watched_stream(
            app,
            rc,
            &seats_data,
            &mut cells,
            &mut big_cell,
            stream_count,
            &mut fullscreen_cell,
            &mut thumbs,
            frame,
            idx,
            cx,
        );
    }

    for (cam_key, cam_fr) in pinned_cams {
        place_pinned_cam_tile(
            app,
            rc,
            &seats_data,
            &mut cells,
            &mut fullscreen_cell,
            &mut thumbs,
            cam_key,
            cam_fr,
            stream_count,
            cx,
        );
    }

    for (pidx, (peer_id, peer_name)) in pending_watched.into_iter().enumerate() {
        place_pending_stream(app, t, w, big_peer, &mut cells, &mut thumbs, peer_id, peer_name, pidx, cx)
    }

    if !is_fullscreen_active {
        place_live_cards(app, rc, unwatched_live, &mut cells, &mut thumbs, cx)
    }

    // 2 columns, 3 beyond 4 streams; rows share the height, and adjacent tiles or rows can be
    // individually resized by dragging the divider between them (double-click resets proportions).
    let cols = stream_view::grid_columns(cells.len(), stage_w < 620.0);
    let rows = stream_view::chunk_stage_rows(cells, cols);
    let row_count = rows.len();
    let rtl = crate::i18n::is_rtl(app.store.lang);
    let grid_bounds_slot = app.stage_grid_bounds.clone();
    let row_weights_list: Vec<f32> = (0..row_count)
        .map(|r| stream_view::row_weight(&app.stage_row_weights, r))
        .collect();
    let total_row_weight: f32 = row_weights_list.iter().sum::<f32>().max(0.1);
    let split_tip = w
        .t(
            "Glisser pour redimensionner (double-clic : réinitialiser)",
            "Drag to resize (double-click to reset)",
        )
        .to_string();

    let with_flex_weight = |mut el: gpui::Div, weight: f32| -> gpui::Div {
        let st = el.style();
        st.flex_grow = Some(weight.max(0.1));
        st.flex_shrink = Some(1.0);
        st.flex_basis = Some(px(0.).into());
        el
    };

    let mut grid = div()
        .relative()
        .flex_1()
        .min_h_0()
        .w_full()
        .flex()
        .flex_col()
        .child(
            gpui::canvas(
                move |bounds, _, _| {
                    grid_bounds_slot.set((
                        f32::from(bounds.size.width),
                        f32::from(bounds.size.height),
                    ));
                },
                |_, _, _, _| {},
            )
            .absolute()
            .inset_0(),
        );

    for (row_idx, row_cells) in rows.into_iter().enumerate() {
        let row_len = row_cells.len();
        let tile_weights: Vec<f32> = row_cells
            .iter()
            .map(|(k, _)| stream_view::tile_weight(&app.stage_tile_weights, k))
            .collect();
        let row_total_weight: f32 = tile_weights.iter().sum::<f32>().max(0.1);
        let row_keys: Vec<String> = row_cells.iter().map(|(k, _)| k.clone()).collect();
        let mut row = with_flex_weight(
            div()
                .min_h_0()
                .w_full()
                .flex()
                .when(rtl, |r| r.flex_row_reverse()),
            row_weights_list[row_idx],
        );

        for (col_idx, ((_key, el), weight)) in row_cells
            .into_iter()
            .zip(tile_weights.iter().copied())
            .enumerate()
        {
            let cell = with_flex_weight(div().min_w_0().h_full(), weight).child(el);
            row = row.child(cell);
            if col_idx + 1 < row_len {
                let left_key = row_keys[col_idx].clone();
                let right_key = row_keys[col_idx + 1].clone();
                let left_start = tile_weights[col_idx];
                let right_start = tile_weights[col_idx + 1];
                let dragging_this = matches!(
                    &app.stage_split_drag,
                    Some(stream_view::StageSplitDrag::Col {
                        left_key: lk,
                        right_key: rk,
                        ..
                    }) if *lk == left_key && *rk == right_key
                );
                let splitter_space = (row_len.saturating_sub(1) as f32) * stream_view::STAGE_SPLITTER_PX;
                let fallback_row_w = (stage_w - 24.0 - splitter_space).max(200.0);
                let col_aria = format!(
                    "{} ({}-{})",
                    w.t("Redimensionner la largeur des tuiles", "Resize tile width"),
                    row_idx + 1,
                    col_idx + 1
                );
                row = row.child(
                    div()
                        .id(SharedString::from(format!(
                            "stage-col-split-{row_idx}-{col_idx}"
                        )))
                        .role(gpui::Role::Button)
                        .aria_label(col_aria)
                        .flex_shrink_0()
                        .w(px(stream_view::STAGE_SPLITTER_PX))
                        .h_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .cursor_col_resize()
                        .tooltip(tooltip_pill(split_tip.clone(), t))
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                if ev.click_count >= 2 {
                                    this.stage_tile_weights.clear();
                                    this.stage_row_weights.clear();
                                    this.stage_split_drag = None;
                                } else {
                                    let measured_w = this.stage_grid_bounds.get().0;
                                    let row_width_px = if measured_w > splitter_space + 20.0 {
                                        measured_w - splitter_space
                                    } else {
                                        fallback_row_w
                                    };
                                    this.stage_split_drag =
                                        Some(stream_view::StageSplitDrag::Col {
                                            left_key: left_key.clone(),
                                            right_key: right_key.clone(),
                                            start_x: f32::from(ev.position.x),
                                            left_start,
                                            right_start,
                                            row_total_weight,
                                            row_width_px,
                                        });
                                }
                                cx.notify();
                            }),
                        )
                        .child(
                            div()
                                .w(px(if dragging_this { 4. } else { 3. }))
                                .h(px(if dragging_this { 56. } else { 34. }))
                                .rounded_full()
                                .bg(if dragging_this {
                                    t.c(t.accent)
                                } else {
                                    t.hairline_strong()
                                })
                                .hover(|s| s.w(px(4.)).h(px(56.)).bg(t.c(t.accent))),
                        ),
                );
            }
        }
        grid = grid.child(row);

        if row_idx + 1 < row_count {
            let top_start = row_weights_list[row_idx];
            let bottom_start = row_weights_list[row_idx + 1];
            let dragging_this = matches!(
                &app.stage_split_drag,
                Some(stream_view::StageSplitDrag::Row {
                    top_row,
                    bottom_row,
                    ..
                }) if *top_row == row_idx && *bottom_row == row_idx + 1
            );
            let splitter_space = (row_count.saturating_sub(1) as f32) * stream_view::STAGE_SPLITTER_PX;
            let row_aria = format!(
                "{} ({}-{})",
                w.t("Redimensionner la hauteur des tuiles", "Resize tile height"),
                row_idx + 1,
                row_idx + 2
            );
            grid = grid.child(
                div()
                    .id(SharedString::from(format!("stage-row-split-{row_idx}")))
                    .role(gpui::Role::Button)
                    .aria_label(row_aria)
                    .flex_shrink_0()
                    .w_full()
                    .h(px(stream_view::STAGE_SPLITTER_PX))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_row_resize()
                    .tooltip(tooltip_pill(split_tip.clone(), t))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            if ev.click_count >= 2 {
                                this.stage_tile_weights.clear();
                                this.stage_row_weights.clear();
                                this.stage_split_drag = None;
                            } else {
                                let measured_h = this.stage_grid_bounds.get().1;
                                let grid_height_px = if measured_h > splitter_space + 20.0 {
                                    measured_h - splitter_space
                                } else {
                                    420.0
                                };
                                if this.stage_row_weights.len() < row_count {
                                    this.stage_row_weights.resize(row_count, 1.0);
                                }
                                this.stage_split_drag =
                                    Some(stream_view::StageSplitDrag::Row {
                                        top_row: row_idx,
                                        bottom_row: row_idx + 1,
                                        start_y: f32::from(ev.position.y),
                                        top_start,
                                        bottom_start,
                                        total_weight: total_row_weight,
                                        grid_height_px,
                                    });
                            }
                            cx.notify();
                        }),
                    )
                    .child(
                        div()
                            .h(px(if dragging_this { 4. } else { 3. }))
                            .w(px(if dragging_this { 56. } else { 34. }))
                            .rounded_full()
                            .bg(if dragging_this {
                                t.c(t.accent)
                            } else {
                                t.hairline_strong()
                            })
                            .hover(|s| s.h(px(4.)).w(px(56.)).bg(t.c(t.accent))),
                    ),
            );
        }
    }

    let mut return_big: Option<AnyElement> = None;
    if let Some(big) = big_cell {
        let people = build_watching_ribbon(
            t,
            w,
            &seats_data,
            &app.watching_streams,
            &app.pinned_cam_peers,
            false,
            false,
            &target_id,
            cx,
        );
        let bottom = div()
            .flex_shrink_0()
            .h(px(76.))
            .w_full()
            .flex()
            .items_center()
            .gap(px(6.))
            .child(div().flex_1().min_w_0().child(people))
            .when(!thumbs.is_empty(), |row| {
                row.child(div().w(px(1.)).h(px(64.)).mx(px(6.)).bg(t.hairline_strong()))
                    .child(div().h_full().flex().gap(px(6.)).children(thumbs))
            });
        return_big = Some(
            div()
                .flex_1()
                .min_h_0()
                .w_full()
                .p_2()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(div().flex_1().min_h_0().w_full().child(big))
                .child(bottom)
                .into_any_element(),
        );
    }
    let ribbon_el = if is_fullscreen_active || return_big.is_some() {
        None
    } else if hide_non_video {
        // Even with Hide non-video active, keep video participants reachable when at least one
        // active camera or stream isn't enlarged on the stage yet.
        let has_unshown_video = seats_data.iter().any(|s| {
            let key = if s.is_self { "self" } else { s.id.as_str() };
            let unpinned_cam =
                s.cam_image.is_some() && !app.pinned_cam_peers.iter().any(|k| k == key);
            let unwatched_stream = s.live && !s.is_self && !app.watching_streams.contains(&s.id);
            unpinned_cam || unwatched_stream
        });
        if has_unshown_video {
            Some(build_watching_ribbon(
                t,
                w,
                &seats_data,
                &app.watching_streams,
                &app.pinned_cam_peers,
                true,
                stacked_room,
                &target_id,
                cx,
            ))
        } else {
            None
        }
    } else {
        Some(build_watching_ribbon(
            t,
            w,
            &seats_data,
            &app.watching_streams,
            &app.pinned_cam_peers,
            false,
            stacked_room,
            &target_id,
            cx,
        ))
    };
    let grid = if stacked_room {
        grid.min_h(px(if active_watch_tile.is_some() { 340. } else { 180. }))
    } else {
        grid
    };
    fullscreen_cell.or(return_big).unwrap_or_else(|| {
        div()
            .flex_1()
            .min_h_0()
            .w_full()
            .when(is_fullscreen_active, |d| d.p_1())
            .when(!is_fullscreen_active, |d| d.p_3())
            .flex()
            .flex_col()
            .gap_2()
            .child(grid)
            .when_some(ribbon_el, |d, r| d.child(r))
            .into_any_element()
    })
}
