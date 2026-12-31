//! Screens and cameras: sharing, watching, full screen, watching together.
use super::*;

/// Testers, Dec. 2026: in « Partager », the pictures to choose from were squeezed to a thin strip.
/// With a game running, a last share, three screens and the sound and quality choices, the sources
/// keep a real height and the window stays inside the app, down to a 1280×720 laptop.
#[test]
fn the_share_window_keeps_room_for_its_pictures() {
    on_big_stack(|| {
        let target = |id: u32, name: &str, is_window: bool, is_game: bool, x: i32| crate::video::CaptureTarget {
            id,
            name: name.into(),
            is_window,
            width: 1920,
            height: 1080,
            pixel_height: 1080,
            thumbnail: None,
            pid: is_window.then_some(100 + id),
            app_name: name.into(),
            is_game,
            is_primary: !is_window && id == 1,
            refresh_hz: (!is_window).then_some(144),
            x,
            y: 0,
            minimized: false,
        };
        let mut failures = Vec::new();
        for (win_w, win_h) in [(1280f32, 720f32), (1366., 768.), (1920., 1080.)] {
            let mut b = open_room_sized(1, win_w, win_h);
            let _rt_guard = b._rt.enter();
            b.frame(|this| {
                this.capture_targets = vec![
                    target(1, "Écran 1", false, false, 0),
                    target(2, "Écran 2", false, false, 1920),
                    target(3, "Écran 3", false, false, 3840),
                    target(11, "Valorant", true, true, 0),
                    target(12, "Navigateur", true, false, 0),
                ];
                this.store.last_share = Some(crate::store::LastShare {
                    name: "Écran 2".into(),
                    id: Some(2),
                    ..Default::default()
                });
                this.screen_picker_tab = crate::ui::share_source::PickerTab::Screens;
                this.active_modal = Some(ModalKind::ScreenPicker);
            });
            let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
            match labelled_bounds(&mut b, "Sources à partager").first() {
                Some((_, area)) if f32::from(area.size.height) >= 200. && inside(*area, window) => {}
                found => failures.push(format!("{win_w}x{win_h}: sources {found:?}")),
            }
            // The buttons under it stay in sight.
            match labelled_bounds(&mut b, "Partager").first() {
                Some((_, go)) if inside(*go, window) => {}
                found => failures.push(format!("{win_w}x{win_h}: Partager {found:?}")),
            }
        }
        assert!(failures.is_empty(), "pictures squeezed:\n{}", failures.join("\n"));
    });
}

/// Dec. 2026: Counter-Strike in exclusive fullscreen goes down to the taskbar as soon as Rooftop is
/// clicked. It is still there to share, the window says when its picture starts, and one's own tile
/// says how to get it moving again.
#[test]
fn a_minimized_game_can_be_shared_and_says_when_its_picture_starts() {
    on_big_stack(|| {
        for lang in [Lang::Fr, Lang::En] {
            share_window_with_a_minimized_game(lang);
        }
    });
}

/// The same in the nine other languages. Alone: the language is the whole process's.
/// `cargo test a_minimized_game_in_every_language -- --ignored`
#[test]
#[ignore]
fn a_minimized_game_in_every_language() {
    on_big_stack(|| {
        for (code, _) in crate::i18n::EXTRA_LANGS {
            crate::i18n::set_extra(Some(code));
            assert_ne!(Lang::En.t("", "MINIMIZED"), "MINIMIZED", "{code} has its words");
            share_window_with_a_minimized_game(Lang::En);
        }
        crate::i18n::set_extra(None);
    });
}

fn share_window_with_a_minimized_game(lang: Lang) {
    let mut b = open_room_sized(1, 1280., 720.);
    let _rt_guard = b._rt.enter();
    let window = Bounds::new(point(px(0.), px(0.)), size(px(1280.), px(720.)));
    b.frame(|this| {
        this.store.lang = lang;
        this.capture_targets = vec![crate::video::CaptureTarget {
            id: 11,
            name: "Counter-Strike 2".into(),
            is_window: true,
            width: 1280,
            height: 960,
            pixel_height: 960,
            thumbnail: None,
            pid: Some(111),
            app_name: "Counter-Strike 2".into(),
            is_game: true,
            is_primary: false,
            refresh_hz: None,
            x: 0,
            y: 0,
            minimized: true,
        }];
        this.screen_picker_tab = crate::ui::share_source::PickerTab::Games;
        this.active_modal = Some(ModalKind::ScreenPicker);
    });
    let card = labelled_bounds(&mut b, "Counter-Strike 2");
    assert_eq!(card.len(), 1, "the game is in the list");
    let line = lang.t("L'image démarre quand tu reviens dans le jeu.", "The picture starts when you go back into the game.");
    let said = labelled_bounds(&mut b, line);
    assert_eq!(said.len(), 1, "{line}");
    assert!(inside(said[0].1, card[0].1), "{line}: {said:?} inside {card:?}");

    // Gone down while shared: how to get the picture moving again, on one's own tile.
    let image = crate::video::bgra_to_render_image(1280, 960, vec![0; 1280 * 960 * 4]).expect("test frame");
    b.frame(|this| {
        this.active_modal = None;
        if let Some(ch) = this.channels.first_mut() {
            ch.kind = "voice".into();
        }
        this.active_voice_channel = Some(ROOM.into());
        this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
        this.sharing_screen = true;
        this.watched_videos.insert(
            "self".into(),
            crate::video::DecodedVideoFrame {
                peer_id: "me".into(),
                peer_name: "Ayk".into(),
                height: 960,
                fps: 60,
                image,
                is_local: true,
                is_camera: false,
            },
        );
        this.watching_streams.insert("self".into());
    });
    let note = lang.t("En pause pour tes amis : reviens dans le jeu.", "Paused for your friends: go back into the game.");
    assert!(labelled_bounds(&mut b, note).is_empty(), "{note}: nothing while the game is up");
    b.frame(|this| this.video_stats.source_away.store(true, std::sync::atomic::Ordering::Relaxed));
    let tile = labelled_bounds(&mut b, note);
    assert_eq!(tile.len(), 1, "{note}");
    assert!(inside(tile[0].1, window), "{note}: {tile:?}");
}

/// A watched screen is always shown whole (never cropped): its picture stays inside its tile and the tile
/// stays inside the window, regardless of aspect ratio, stream count, layout mode, or window size.
#[test]
fn a_watched_screen_is_shown_whole_in_every_layout() {
    use crate::ui::stream_view::{StreamFocus, StreamMode};
    on_big_stack(|| {
        let mut failures = Vec::new();
        for (win_w, win_h) in [(1280f32, 800f32), (1920., 1080.)] {
            let mut b = open_room_sized(5, win_w, win_h);
            let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
            for (img_w, img_h) in [(1920u32, 1080u32), (3440, 1440), (1080, 1920)] {
                let image = crate::video::bgra_to_render_image(img_w, img_h, vec![0; (img_w * img_h * 4) as usize])
                    .expect("a test picture");
                for streams in [1usize, 2, 4] {
                    let mut modes = vec![None, Some(StreamMode::Fullscreen)];
                    if streams > 1 {
                        modes.push(Some(StreamMode::Big));
                    }
                    for mode in modes {
                        b.frame(|this| {
                            if let Some(ch) = this.channels.first_mut() {
                                ch.kind = "voice".into();
                            }
                            this.active_voice_channel = Some(ROOM.into());
                            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
                            this.watched_videos.clear();
                            this.watching_streams.clear();
                            for i in 0..streams {
                                let id = format!("peer-{i}");
                                this.watched_videos.insert(
                                    id.clone(),
                                    crate::video::DecodedVideoFrame {
                                        peer_id: id.clone(),
                                        peer_name: format!("Joueur {i}"),
                                        height: img_h,
                                        fps: 30,
                                        image: image.clone(),
                                        is_local: false,
                                        is_camera: false,
                                    },
                                );
                                this.watching_streams.insert(id);
                            }
                            this.stream_focus =
                                mode.map(|mode| StreamFocus { peer: "peer-0".into(), mode, from_big: false });
                        });
                        b.frame(|_| {});
                        let case = format!("{win_w}x{win_h} window, {img_w}x{img_h} screen, {streams} stream(s), {mode:?}");
                        let tiles = labelled_bounds(&mut b, "Stream de");
                        crate::video::STREAM_PICTURES.with(|p| p.borrow_mut().clear());
                        b.frame(|_| {});
                        let mut pictures = crate::video::STREAM_PICTURES.with(|p| p.borrow().clone());
                        pictures.sort_by(|a, c| a.0.cmp(&c.0));
                        pictures.dedup_by(|a, c| a.0 == c.0);
                        let want = match mode {
                            Some(StreamMode::Fullscreen) => 1,
                            Some(StreamMode::Big) => 1,
                            _ => streams,
                        };
                        if pictures.len() != want || tiles.len() != want {
                            failures.push(format!("{case}: {} tiles, {} pictures, {want} expected", tiles.len(), pictures.len()));
                            continue;
                        }
                        for ((tn, tile), (_, pic)) in tiles.iter().zip(pictures.iter()) {
                            if !inside(*tile, window) || !inside(*pic, *tile) {
                                failures.push(format!("{case}: {tn} tile {tile:?}, picture {pic:?}"));
                            }
                        }
                    }
                }
            }
        }
        assert!(failures.is_empty(), "screens cut:\n{}", failures.join("\n"));
    });
}

/// Voice and text channels are strictly separated: a fullscreen stream in a voice room renders the stream picture and
/// voice participant faces top right, with ZERO text chat overlay and ZERO inline chat composer even if a legacy textId exists.
#[test]
fn a_fullscreen_stream_shows_voice_faces_and_never_overlays_text_chat() {
    on_big_stack(|| {
        let mut b = fullscreen_stream_in_voice("Général", true, false);
        let picture = labelled_bounds(&mut b, "Stream de");
        assert_eq!(picture.len(), 1, "fullscreen stream picture must render");
        assert!(labelled_bounds(&mut b, "Texte par-dessus").is_empty(), "voice streams must never overlay text chat");
        assert!(labelled_bounds(&mut b, "Écrire par-dessus").is_empty(), "voice streams must never render a chat input");
        let dots = labelled_bounds(&mut b, "En vocal");
        assert!(!dots.is_empty(), "the faces of who is in voice must remain visible top right");
        for (name, r) in &dots {
            assert!(f32::from(r.origin.x) > 1440. * 2. / 3. && f32::from(r.origin.y) < 100., "{name} top right: {r:?}");
        }
    });
}

/// « Entrée » with no field focused while a stream is in fullscreen never sends a staged file waiting in another composer.
#[test]
fn enter_in_fullscreen_sends_no_file_waiting_in_the_composer() {
    on_big_stack(|| {
        let mut b = fullscreen_stream_in_voice("Général", true, false);
        b.window.update(|this, window, cx| {
            this.server_upload_token = Some("bench-token".into());
            this.writing.staged_for = this.thread_key_at(&At::Main);
            this.writing.staged_files.push(crate::ui::StagedAttachment {
                id: 1,
                name: "plan.pdf".into(),
                mime: "application/pdf",
                bytes: std::sync::Arc::new(vec![0; 4]),
                disk_path: None,
                size: 4,
                is_image: false,
                is_video: false,
                thumb: None,
                width: 0,
                height: 0,
                duration_sec: None,
                spoiler: false,
                alt: None,
                hd: false,
                orig_bytes: None,
                orig_name: None,
                orig_mime: None,
                orig_size: 4,
            });
            window.blur(cx);
        });
        b.window.simulate_keystroke("a");
        b.window.simulate_keystroke("enter");
        b.window.update(|this, _, cx| {
            assert_eq!(this.writing.input.read(cx).as_str(), "", "unfocused typing in fullscreen never reaches hidden composer");
            assert_eq!(this.writing.staged_files.len(), 1, "the file still waits in the composer");
        });
    });
}

/// A call with friends in fullscreen: their faces top right too (the column of people is no more).
#[test]
fn a_call_in_fullscreen_shows_the_faces_of_who_is_in_it() {
    use crate::ui::stream_view::{StreamFocus, StreamMode};
    on_big_stack(|| {
        let mut b = open_room_sized(2, 1440., 900.);
        let image = crate::video::bgra_to_render_image(1920, 1080, vec![0; 1920 * 1080 * 4]).expect("a test picture");
        b.frame(move |this| {
            this.home_me = Some("me".into());
            this.friends.push(serde_json::from_value(serde_json::json!({ "id": "friend-1", "name": "Heri", "online": true })).unwrap());
            this.active_view = ActiveView::Dm { with: "friend-1".into() };
            this.active_voice_channel = Some("friend-1".into());
            this.active_voice_is_home = true;
            this.watched_videos.insert(
                "friend-1".into(),
                crate::video::DecodedVideoFrame { peer_id: "friend-1".into(), peer_name: "Heri".into(), height: 1080, fps: 30, image, is_local: false, is_camera: false },
            );
            this.watching_streams.insert("friend-1".into());
            this.stream_focus = Some(StreamFocus { peer: "friend-1".into(), mode: StreamMode::Fullscreen, from_big: false });
        });
        b.frame(|_| {});
        let dots = labelled_bounds(&mut b, "En vocal");
        assert!(!dots.is_empty(), "the faces of who is in the call");
        assert!(labelled_bounds(&mut b, "Texte par-dessus").is_empty(), "no room text in a call with friends");
    });
}

/// Testeurs, Dec. 2026: in voice on a server with Watch Together, looking at another server cut the music
/// (« En pause (hors du salon) »). The player keeps playing, its window hidden, like the Radio.
#[test]
fn watch_together_keeps_playing_while_looking_at_another_server_in_voice() {
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, _| {
            let room: Channel = serde_json::from_value(serde_json::json!({
                "id": "vc-watch", "name": "Ciné", "kind": "voice",
                "watch": { "videoId": "abc", "title": "Clip", "playing": true, "atMs": 0, "updatedAt": 0, "by": "ana" }
            }))
            .expect("a voice room with Watch Together");
            this.voice_space = Some(VoiceSpace { url: "http://elsewhere.example".into(), channels: vec![room], ..VoiceSpace::default() });
            this.active_voice_channel = Some("vc-watch".into());
            this.active_voice_is_home = false;
            this.watch_joined.insert("vc-watch".into());
            let snap = this.build_watch_snapshot_for(Some("vc-watch"), true);
            assert!(snap.watch.is_some(), "the kept server's watch is played");
            assert!(snap.visible, "the sound goes on while another server is shown");
        });
    });
}

/// UI containment guardrail: multi-stream control bars must stay strictly inside
/// each stream tile, including local + remote streams with sound sliders.
#[test]
fn ui_guardrail_multi_stream_control_bars_stay_inside_their_tiles() {
    on_big_stack(|| {
        for (win_w, win_h) in [(1280f32, 800f32), (1600., 900.)] {
            let mut b = open_room_sized(2, win_w, win_h);
            let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
            let image = crate::video::bgra_to_render_image(1920, 1080, vec![0; 1920 * 1080 * 4])
                .expect("test frame");
            b.frame(|this| {
                if let Some(ch) = this.channels.first_mut() {
                    ch.kind = "voice".into();
                }
                this.active_voice_channel = Some(ROOM.into());
                this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
                this.sharing_screen = true;
                this.share_sound_ask = true;
                this.watched_videos.clear();
                this.watching_streams.clear();
                this.watched_videos.insert(
                    "self".into(),
                    crate::video::DecodedVideoFrame {
                        peer_id: "me".into(),
                        peer_name: "Ayk".into(),
                        height: 1080,
                        fps: 30,
                        image: image.clone(),
                        is_local: true,
                        is_camera: false,
                    },
                );
                this.watching_streams.insert("self".into());
                for (pid, name) in [("p1", "Capponuts"), ("p2", "Nairo")] {
                    this.watched_videos.insert(
                        pid.into(),
                        crate::video::DecodedVideoFrame {
                            peer_id: pid.into(),
                            peer_name: name.into(),
                            height: 1080,
                            fps: 60,
                            image: image.clone(),
                            is_local: false,
                            is_camera: false,
                        },
                    );
                    this.watching_streams.insert(pid.into());
                    this.live_peers.push(crate::livekit_client::LivePeer {
                        id: pid.into(),
                        name: name.into(),
                        speaking: false,
                        sharing_screen: true,
                        has_screen_audio: true,
                        cam_on: false,
                    });
                }
            });
            b.frame(|_| {});
            let tiles = labelled_bounds(&mut b, "Stream de");
            let bars = labelled_bounds(&mut b, "Stream controls");
            assert_eq!(tiles.len(), 3, "expected 3 stream tiles on {win_w}x{win_h}: {tiles:?}");
            assert_eq!(bars.len(), 3, "expected 3 stream bars on {win_w}x{win_h}: {bars:?}");
            let mut matched_tiles = std::collections::HashSet::new();
            for (bar_name, bar) in &bars {
                assert!(
                    inside(*bar, window),
                    "{bar_name} escaped window on {win_w}x{win_h}: {bar:?}"
                );
                let host = tiles
                    .iter()
                    .enumerate()
                    .find(|(_, (_, tile))| inside(*bar, *tile))
                    .map(|(i, _)| i);
                assert!(
                    host.is_some(),
                    "{bar_name} ({bar:?}) overflowed its stream tile on {win_w}x{win_h}; tiles={tiles:?}"
                );
                matched_tiles.insert(host.unwrap());
            }
            assert_eq!(
                matched_tiles.len(),
                3,
                "each of the 3 stream tiles must host its own distinct control bar on {win_w}x{win_h}"
            );
        }
    });
}

/// Regression test: stream hover preview anchors beside the hovered streamer's row
/// (not bottom-left) and clicking it opens/watches the stream.
#[test]
fn ui_guardrail_stream_hover_preview_anchors_beside_row_and_watches_on_click() {
    on_big_stack(|| {
        // Pure placement unit check: beside row, never bottom-left, clamped inside viewport.
        let row = Bounds::new(point(px(68.), px(210.)), size(px(240.), px(26.)));
        let (lx, ly) = super::super::app::render::compute_live_preview_pos(Some(row), 324., 1600., 900.);
        assert!((lx - 312.0).abs() <= 2.0, "expected preview right beside row: lx={lx}");
        assert!((ly - 196.0).abs() <= 2.0, "expected preview vertically aligned to row: ly={ly}");

        let mut b = open_room_sized(1, 1600., 900.);
        let window = Bounds::new(point(px(0.), px(0.)), size(px(1600.), px(900.)));
        b.frame(|this| {
            if let Some(ch) = this.channels.first_mut() {
                ch.kind = "voice".into();
                ch.name = "Lounge".into();
            }
            this.left_tab = LeftTab::Rooms;
            this.active_voice_channel = Some(ROOM.into());
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
            let streamer: Member = serde_json::from_value(serde_json::json!({
                "id": "cap",
                "name": "Capponuts",
                "online": true,
                "voice": { "channel": ROOM, "muted": false, "deafened": false, "screen": true }
            }))
            .expect("member");
            this.members.insert("cap".into(), streamer);
        });
        b.frame(|_| {});
        // Exercise the real sidebar row hover-to-anchor wiring (not just a synthetic anchor).
        let occ_rows = labelled_bounds(&mut b, "Capponuts, en direct");
        assert_eq!(occ_rows.len(), 1, "expected live streamer sidebar row: {occ_rows:?}");
        let occ_bounds = occ_rows[0].1;
        b.window.simulate_mouse_move(occ_bounds.center());
        b.frame(|_| {});
        let previews = labelled_bounds(&mut b, "Regarder le stream de Capponuts");
        assert_eq!(previews.len(), 1, "preview card must appear on real row hover: {previews:?}");
        let pbounds = previews[0].1;
        assert!(inside(pbounds, window), "preview must stay inside window: {pbounds:?}");
        let dx = f32::from(pbounds.origin.x) - f32::from(occ_bounds.right());
        assert!(
            (0.0..=16.0).contains(&dx),
            "preview must sit right beside the streamer row horizontally (dx={dx}): row={occ_bounds:?}, preview={pbounds:?}"
        );
        let dy = (f32::from(pbounds.origin.y) - f32::from(occ_bounds.origin.y)).abs();
        assert!(
            dy <= 24.0,
            "preview must align vertically with the streamer row (dy={dy}), not bottom-left: row={occ_bounds:?}, preview={pbounds:?}"
        );

        // Suppressing the preview via a modal must clear both preview and card-hover state cleanly.
        b.frame(|this| {
            this.hovered_live_preview_card = true;
            this.active_modal = Some(ModalKind::CreateRoom);
        });
        let (cleared_preview, cleared_flag) = b.window.read(|this, _| {
            (this.hovered_live_preview.is_none(), !this.hovered_live_preview_card)
        });
        assert!(cleared_preview && cleared_flag, "modal suppression must clear hover preview and card flag");

        // Ending the stream while hovered must immediately clear both the preview and hover flag.
        b.frame(|this| {
            this.active_modal = None;
            this.show_live_preview(ROOM.into(), "cap".into(), "Capponuts".into(), Some(occ_bounds));
            this.hovered_live_preview_card = true;
            if let Some(m) = this.members.get_mut("cap")
                && let Some(v) = m.voice.as_mut()
            {
                v.screen = Some(false);
            }
        });
        let (dead_cleared, dead_flag) = b.window.read(|this, _| {
            (this.hovered_live_preview.is_none(), !this.hovered_live_preview_card)
        });
        assert!(dead_cleared && dead_flag, "ending a stream must dismiss its hover preview");

        // Re-enable stream, re-open via hover and click the preview card to start watching.
        b.frame(|this| {
            if let Some(m) = this.members.get_mut("cap")
                && let Some(v) = m.voice.as_mut()
            {
                v.screen = Some(true);
            }
            this.show_live_preview(ROOM.into(), "cap".into(), "Capponuts".into(), Some(occ_bounds));
        });
        b.frame(|_| {});
        let pbounds = labelled_bounds(&mut b, "Regarder le stream de Capponuts")[0].1;
        b.window.simulate_click(pbounds.center(), MouseButton::Left);
        b.frame(|_| {});
        let (watching, still_open) = b.window.read(|this, _| {
            (
                this.watching_streams.contains("cap"),
                this.hovered_live_preview.is_some(),
            )
        });
        assert!(watching, "clicking the stream preview must start watching the stream");
        assert!(!still_open, "clicking the preview must dismiss the hover popover");
    });
}

/// Regression test: in server voice rooms, 2 active cameras in grid view
/// must size comfortably (not tiny 236x148 thumbnails), and users must be able to enlarge 2+
/// cameras side-by-side simultaneously and minimize them individually.
#[test]
fn ui_guardrail_two_cameras_enlarge_side_by_side_in_server_grid() {
    on_big_stack(|| {
        // Pure responsive sizing check across stage widths.
        let (w_wide, h_wide) = crate::ui::room::compute_cam_grid_tile_size(1200.0, 2, false, false);
        assert!(w_wide >= 540.0 && h_wide >= 335.0, "2-cam grid wide stage too small: {w_wide}x{h_wide}");
        let (w_hnv, h_hnv) = crate::ui::room::compute_cam_grid_tile_size(1200.0, 2, true, false);
        assert!(w_hnv >= 560.0 && h_hnv >= 350.0, "2-cam hide-non-video wide stage too small: {w_hnv}x{h_hnv}");
        let (w_mid, h_mid) = crate::ui::room::compute_cam_grid_tile_size(820.0, 2, false, false);
        assert!(w_mid >= 360.0 && h_mid >= 225.0, "2-cam grid mid stage too small: {w_mid}x{h_mid}");

        let mut b = open_room_sized(2, 1600., 900.);
        let window = Bounds::new(point(px(0.), px(0.)), size(px(1600.), px(900.)));
        let cam_img = crate::video::bgra_to_render_image(640, 360, vec![0x44; 640 * 360 * 4])
            .expect("camera test image");

        b.frame(|this| {
            this.left_tab = LeftTab::Rooms;
            this.channels = vec![
                serde_json::from_value(serde_json::json!({
                    "id": ROOM,
                    "name": "Voice Grid",
                    "kind": "voice"
                }))
                .expect("voice channel"),
            ];
            let me_member: Member = serde_json::from_value(serde_json::json!({
                "id": "me",
                "name": "Tavito",
                "online": true,
                "voice": { "channel": ROOM, "muted": false, "deafened": false, "cam": true }
            }))
            .expect("me");
            let friend_member: Member = serde_json::from_value(serde_json::json!({
                "id": "peer-1",
                "name": "Friend",
                "online": true,
                "voice": { "channel": ROOM, "muted": false, "deafened": false, "cam": true }
            }))
            .expect("friend");
            this.members.clear();
            this.members.insert("me".into(), me_member);
            this.members.insert("peer-1".into(), friend_member);
            this.me = Some("me".into());
            this.active_voice_channel = Some(ROOM.into());
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
            this.local_cam_frame = Some(crate::video::DecodedVideoFrame {
                peer_id: "me".into(),
                peer_name: "Tavito".into(),
                height: 720,
                fps: 30,
                image: cam_img.clone(),
                is_local: true,
                is_camera: true,
            });
            this.peer_cams.insert(
                "peer-1".into(),
                crate::video::DecodedVideoFrame {
                    peer_id: "peer-1".into(),
                    peer_name: "Friend".into(),
                    height: 720,
                    fps: 30,
                    image: cam_img.clone(),
                    is_local: false,
                    is_camera: true,
                },
            );
        });
        b.frame(|_| {});

        // 1. Grid view: both cameras render side-by-side cleanly and substantially larger than 236x148.
        let cam_me = labelled_bounds(&mut b, "Caméra de Tavito");
        let cam_fr = labelled_bounds(&mut b, "Caméra de Friend");
        assert_eq!(cam_me.len(), 1, "expected self camera tile in grid: {cam_me:?}");
        assert_eq!(cam_fr.len(), 1, "expected friend camera tile in grid: {cam_fr:?}");
        let r_me = cam_me[0].1;
        let r_fr = cam_fr[0].1;
        assert!(inside(r_me, window), "self cam must stay inside window: {r_me:?}");
        assert!(inside(r_fr, window), "friend cam must stay inside window: {r_fr:?}");
        assert!(
            f32::from(r_me.size.width) >= 380.0 && f32::from(r_me.size.height) >= 230.0,
            "self grid cam too small: {r_me:?}"
        );
        assert!(
            f32::from(r_fr.size.width) >= 380.0 && f32::from(r_fr.size.height) >= 230.0,
            "friend grid cam too small: {r_fr:?}"
        );
        assert!(
            f32::from(r_me.right()) <= f32::from(r_fr.origin.x) + 1.0
                || f32::from(r_fr.right()) <= f32::from(r_me.origin.x) + 1.0,
            "2 grid cameras must sit side-by-side without overlapping: {r_me:?} vs {r_fr:?}"
        );

        // 2. Enlarge Camera 1 via its tile expand button -> enters enlarged cinema stage and keeps
        //    Camera 2's 1-click CAM enlarge toggle visible in the bottom ribbon.
        let pin_me_btn = labelled_bounds(&mut b, "Agrandir la caméra de Tavito");
        assert_eq!(pin_me_btn.len(), 1, "missing enlarge button for self cam: {pin_me_btn:?}");
        b.window.simulate_click(pin_me_btn[0].1.center(), MouseButton::Left);
        b.frame(|_| {});

        let big_me_1 = labelled_bounds(&mut b, "Caméra agrandie Tavito");
        assert_eq!(big_me_1.len(), 1, "self cam should be enlarged: {big_me_1:?}");
        assert!(inside(big_me_1[0].1, window), "enlarged self cam inside window");

        let ribbon_pin_fr = labelled_bounds(&mut b, "Agrandir la caméra de Friend");
        assert_eq!(
            ribbon_pin_fr.len(),
            1,
            "Friend camera enlarge badge must remain reachable in watching ribbon: {ribbon_pin_fr:?}"
        );
        assert!(inside(ribbon_pin_fr[0].1, window), "ribbon CAM badge inside window");

        // 3. Enlarge Camera 2 from the ribbon -> BOTH cameras render enlarged side-by-side!
        b.window.simulate_click(ribbon_pin_fr[0].1.center(), MouseButton::Left);
        b.frame(|_| {});

        let big_me_2 = labelled_bounds(&mut b, "Caméra agrandie Tavito");
        let big_fr_2 = labelled_bounds(&mut b, "Caméra agrandie Friend");
        assert_eq!(big_me_2.len(), 1, "Tavito cam must stay enlarged when Friend is enlarged: {big_me_2:?}");
        assert_eq!(big_fr_2.len(), 1, "Friend cam must also render enlarged: {big_fr_2:?}");
        let b1 = big_me_2[0].1;
        let b2 = big_fr_2[0].1;
        assert!(inside(b1, window) && inside(b2, window), "both enlarged cams inside window: {b1:?}, {b2:?}");
        assert!(
            f32::from(b1.size.width) >= 400.0 && f32::from(b1.size.height) >= 400.0,
            "enlarged Tavito cam should fill half the stage: {b1:?}"
        );
        assert!(
            f32::from(b2.size.width) >= 400.0 && f32::from(b2.size.height) >= 400.0,
            "enlarged Friend cam should fill half the stage: {b2:?}"
        );
        assert!(
            f32::from(b1.right()) <= f32::from(b2.origin.x) + 1.0
                || f32::from(b2.right()) <= f32::from(b1.origin.x) + 1.0,
            "both enlarged cameras must sit side-by-side without overlapping: {b1:?} vs {b2:?}"
        );

        // 4. Minimize only Camera 1 -> Camera 2 remains enlarged.
        let unpin_me = labelled_bounds(&mut b, "Réduire la caméra de Tavito");
        assert!(!unpin_me.is_empty(), "minimize button for Tavito must exist");
        b.window.simulate_click(unpin_me[0].1.center(), MouseButton::Left);
        b.frame(|_| {});
        let remaining_pins = b.window.read(|this, _| this.pinned_cam_peers.clone());
        assert_eq!(remaining_pins, vec!["peer-1".to_string()]);

        // 5. Multi-cam pin cap at MAX_WATCHED_STREAMS and cleanup on unpin.
        b.frame(|this| {
            this.pinned_cam_peers.clear();
            let cap = crate::ui::stream_view::MAX_WATCHED_STREAMS;
            for i in 1..=(cap + 2) {
                this.toggle_pin_cam(&format!("c{i}"));
            }
            let expected: Vec<String> = (3..=(cap + 2)).map(|i| format!("c{i}")).collect();
            assert_eq!(this.pinned_cam_peers, expected);
            this.unpin_cam("c4");
            assert!(!this.pinned_cam_peers.iter().any(|k| k == "c4"));
            assert_eq!(this.pinned_cam_peers.len(), cap - 1);
        });
    });
}

/// Dec. 2026: a game in 4:3 lost its bottom in the small floating picture.
#[test]
fn the_floating_picture_shows_a_screen_whole() {
    on_big_stack(|| {
        for (img_w, img_h) in [(1920u32, 1080u32), (640, 480), (3440, 1440), (1080, 1920)] {
            let mut b = open_room_sized(1, 1280., 800.);
            let image = crate::video::bgra_to_render_image(img_w, img_h, vec![0; (img_w * img_h * 4) as usize])
                .expect("a test picture");
            b.frame(|this| {
                this.active_voice_channel = Some(ROOM.into());
                this.active_view = ActiveView::Home;
                this.sharing_screen = true;
                this.watching_streams.insert("self".into());
                this.watched_videos.insert(
                    "self".into(),
                    crate::video::DecodedVideoFrame {
                        peer_id: "me".into(),
                        peer_name: "Ayk".into(),
                        height: img_h,
                        fps: 60,
                        image,
                        is_local: true,
                        is_camera: false,
                    },
                );
            });
            crate::video::STREAM_PICTURES.with(|p| p.borrow_mut().clear());
            b.frame(|_| {});
            let pictures = crate::video::STREAM_PICTURES.with(|p| p.borrow().clone());
            let (_, at) = pictures.last().expect("the small floating picture");
            assert!(
                at.size.width <= px(260.) && at.size.height <= px(146.),
                "{img_w}x{img_h}: {at:?} goes past its card"
            );
        }
    });
}

#[test]
fn stream_preview_drops_expired_pictures_and_clears_on_space_change() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1280., 800.);
        b.window.update(|this, _, _| {
            let picture = crate::video::bgra_to_render_image(32, 18, vec![0x44; 32 * 18 * 4]).unwrap();
            let key = format!("{ROOM}:streamer");
            this.server_upload_token = None;
            this.stream_preview_cache.insert(key.clone(), (picture.clone(), Instant::now()));
            this.request_stream_preview(ROOM, "streamer");
            assert!(this.stream_preview_cache.contains_key(&key), "fresh picture should be reused");
            this.stream_preview_cache.get_mut(&key).unwrap().1 = Instant::now() - Duration::from_secs(11);
            this.request_stream_preview(ROOM, "streamer");
            assert!(!this.stream_preview_cache.contains_key(&key), "failed refresh left an expired picture");
            this.stream_preview_cache.insert(key, (picture, Instant::now()));
            this.clear_active_space_view();
            assert!(this.stream_preview_cache.is_empty(), "a different space must start without pictures");
        });
    });
}

#[test]
fn stopped_share_discards_its_image_and_late_reply_without_losing_the_next_request() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 1280., 800.);
        b.window.update(|this, window, cx| {
            let picture = crate::video::bgra_to_render_image(32, 18, vec![0x44; 32 * 18 * 4]).unwrap();
            let key = format!("{ROOM}:streamer");
            let mut member: Member = serde_json::from_value(serde_json::json!({
                "id":"streamer", "name":"Streamer", "online":true,
                "voice":{"channel":ROOM, "muted":false, "deafened":false, "screen":true}
            })).unwrap();
            this.members.insert(member.id.clone(), member.clone());
            this.stream_preview_cache.insert(key.clone(), (picture.clone(), Instant::now()));
            this.stream_preview_inflight.insert(key.clone(), 1);
            member.voice.as_mut().unwrap().screen = Some(false);
            this.on_net_event(NetEvent::Member(member), window, cx);
            assert!(!this.stream_preview_cache.contains_key(&key));
            assert!(!this.stream_preview_inflight.contains_key(&key));

            this.stream_preview_inflight.insert(key.clone(), 2);
            for request in [1, 2] {
                this.async_tx.send(AsyncResult::StreamPreviewLoaded {
                    key: key.clone(), request, image: Some(picture.clone()),
                }).unwrap();
                this.drain_async_results(window, cx);
                assert_eq!(this.stream_preview_cache.contains_key(&key), request == 2);
                assert_eq!(this.stream_preview_inflight.contains_key(&key), request == 1);
            }
        });
    });
}

/// Users can individually drag-resize tiles in a multi-tile voice call
/// (e.g. making a shared screen wider/taller than their own camera or a friend's camera), and
/// double-clicking any divider resets all tiles to balanced proportions.
#[test]
fn stage_tiles_can_be_individually_resized_and_reset_on_double_click() {
    on_big_stack(|| {
        let (win_w, win_h) = (1440f32, 900f32);
        let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
        let mut b = open_room_sized(2, win_w, win_h);
        let frame_img = crate::video::bgra_to_render_image(320, 180, vec![0x42; 320 * 180 * 4])
            .expect("stage frame");
        b.frame(|this| {
            this.channels = vec![
                serde_json::from_value(serde_json::json!({
                    "id": ROOM,
                    "name": "Group Call",
                    "kind": "voice"
                }))
                .expect("voice channel"),
            ];
            this.active_voice_channel = Some(ROOM.into());
            this.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: false,
            };
            this.watched_videos.insert(
                "peer-screen".into(),
                crate::video::DecodedVideoFrame {
                    peer_id: "peer-screen".into(),
                    peer_name: "Alice".into(),
                    height: 1080,
                    fps: 60,
                    image: frame_img.clone(),
                    is_local: false,
                    is_camera: false,
                },
            );
            this.watching_streams.insert("peer-screen".into());
            this.local_cam_frame = Some(crate::video::DecodedVideoFrame {
                peer_id: "me".into(),
                peer_name: "Tavito".into(),
                height: 720,
                fps: 30,
                image: frame_img.clone(),
                is_local: true,
                is_camera: true,
            });
            this.peer_cams.insert(
                "peer-cam".into(),
                crate::video::DecodedVideoFrame {
                    peer_id: "peer-cam".into(),
                    peer_name: "Bob".into(),
                    height: 720,
                    fps: 30,
                    image: frame_img.clone(),
                    is_local: false,
                    is_camera: true,
                },
            );
            this.pinned_cam_peers = vec!["self".into(), "peer-cam".into()];
        });
        b.frame(|_| {});
        b.frame(|_| {});

        let screen_before = labelled_bounds(&mut b, "Stream de Alice")[0].1;
        let my_cam_before = labelled_bounds(&mut b, "Caméra agrandie Tavito")[0].1;
        let friend_cam_before = labelled_bounds(&mut b, "Caméra agrandie Bob")[0].1;
        assert!(
            (f32::from(screen_before.size.width) - f32::from(my_cam_before.size.width)).abs() < 4.0,
            "row 0 tiles start equal width: screen={screen_before:?} cam={my_cam_before:?}"
        );
        assert!(
            (f32::from(screen_before.size.height) - f32::from(friend_cam_before.size.height)).abs() < 4.0,
            "row 0 and row 1 start equal height: r0={screen_before:?} r1={friend_cam_before:?}"
        );

        // 1. Drag vertical splitter right by +180px to make the shared screen larger than my camera.
        let col_split = labelled_bounds(&mut b, "Redimensionner la largeur des tuiles")
            .into_iter()
            .next()
            .expect("vertical stage splitter")
            .1;
        let col_start = col_split.center();
        let col_end = point(col_start.x + px(180.), col_start.y);
        b.window.simulate_mouse_down(col_start, MouseButton::Left);
        b.frame(|_| {});
        b.window.simulate_event(gpui::MouseMoveEvent {
            position: col_end,
            modifiers: Default::default(),
            pressed_button: Some(MouseButton::Left),
        });
        b.frame(|_| {});
        b.window.simulate_mouse_up(col_end, MouseButton::Left);
        b.frame(|_| {});

        let screen_after_col = labelled_bounds(&mut b, "Stream de Alice")[0].1;
        let my_cam_after_col = labelled_bounds(&mut b, "Caméra agrandie Tavito")[0].1;
        assert!(
            f32::from(screen_after_col.size.width) > f32::from(my_cam_after_col.size.width) + 200.0,
            "shared screen should be substantially wider after drag: screen={screen_after_col:?} cam={my_cam_after_col:?}"
        );
        assert!(inside(screen_after_col, window) && inside(my_cam_after_col, window));
        assert!(
            f32::from(screen_after_col.right()) <= f32::from(my_cam_after_col.origin.x) + 1.0,
            "resized tiles must not overlap"
        );
        assert!(
            b.window.read(|this, _| this.stream_focus.is_none()),
            "dragging a splitter must not trigger Make Big or Fullscreen"
        );

        // 2. Drag horizontal splitter down by +90px to make Row 0 taller than Row 1.
        let row_split = labelled_bounds(&mut b, "Redimensionner la hauteur des tuiles")
            .into_iter()
            .next()
            .expect("horizontal stage splitter")
            .1;
        let row_start = row_split.center();
        let row_end = point(row_start.x, row_start.y + px(90.));
        b.window.simulate_mouse_down(row_start, MouseButton::Left);
        b.frame(|_| {});
        b.window.simulate_event(gpui::MouseMoveEvent {
            position: row_end,
            modifiers: Default::default(),
            pressed_button: Some(MouseButton::Left),
        });
        b.frame(|_| {});
        b.window.simulate_mouse_up(row_end, MouseButton::Left);
        b.frame(|_| {});

        let screen_after_row = labelled_bounds(&mut b, "Stream de Alice")[0].1;
        let friend_cam_after_row = labelled_bounds(&mut b, "Caméra agrandie Bob")[0].1;
        assert!(
            f32::from(screen_after_row.size.height) > f32::from(friend_cam_after_row.size.height) + 100.0,
            "row 0 should be taller than row 1 after vertical drag: r0={screen_after_row:?} r1={friend_cam_after_row:?}"
        );
        assert!(inside(screen_after_row, window) && inside(friend_cam_after_row, window));

        // 3. Double-click vertical splitter resets all weights to balanced proportions.
        let col_split_now = labelled_bounds(&mut b, "Redimensionner la largeur des tuiles")[0].1;
        b.window.simulate_event(gpui::MouseDownEvent {
            position: col_split_now.center(),
            button: MouseButton::Left,
            modifiers: Default::default(),
            click_count: 2,
            first_mouse: false,
        });
        b.window.simulate_mouse_up(col_split_now.center(), MouseButton::Left);
        b.frame(|_| {});

        let screen_reset = labelled_bounds(&mut b, "Stream de Alice")[0].1;
        let my_cam_reset = labelled_bounds(&mut b, "Caméra agrandie Tavito")[0].1;
        let friend_cam_reset = labelled_bounds(&mut b, "Caméra agrandie Bob")[0].1;
        assert!(
            (f32::from(screen_reset.size.width) - f32::from(my_cam_reset.size.width)).abs() < 4.0,
            "double-click must reset column widths: screen={screen_reset:?} cam={my_cam_reset:?}"
        );
        assert!(
            (f32::from(screen_reset.size.height) - f32::from(friend_cam_reset.size.height)).abs() < 4.0,
            "double-click must reset row heights: r0={screen_reset:?} r1={friend_cam_reset:?}"
        );
    });
}
