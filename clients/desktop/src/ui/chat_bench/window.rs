//! The window: closing, restarting, opening, the top bar, font size, signing out, settings, coming back.
use super::*;

/// The buttons of the call are under the stage of its room, and the column can be hidden from the top bar: the stage
/// or the text takes its place, the way back stays where it was, and one keeps the call's buttons.
#[test]
fn the_column_hides_and_the_call_keeps_its_buttons() {
    on_big_stack(|| {
        for (win_w, win_h) in [(640f32, 700f32), (1280., 800.)] {
            let mut b = fullscreen_stream_in_voice("Général", true, false);
            let _rt_guard = b._rt.enter();
            b.window.simulate_resize(size(px(win_w), px(win_h)));
            b.frame(|this| this.stream_focus = None);
            let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
            // The column's own card, then the stage's bar.
            let leaves = labelled_bounds(&mut b, "Quitter le vocal");
            assert_eq!(leaves.len(), 2, "{win_w}: {leaves:?}");
            assert!(leaves.iter().all(|(_, at)| inside(*at, window)), "{win_w}: {leaves:?}");

            let hide = labelled_bounds(&mut b, "Masquer la colonne")[0].1;
            b.window.simulate_click(hide.center(), MouseButton::Left);
            b.frame(|_| {});
            assert!(b.window.read(|this, _| this.store.column_hidden));
            let leaves = labelled_bounds(&mut b, "Quitter le vocal");
            assert_eq!(leaves.len(), 1, "{win_w}: the stage's: {leaves:?}");
            assert!(inside(leaves[0].1, window));
            assert_eq!(labelled_bounds(&mut b, "Afficher la colonne")[0].1, hide, "the way back has not moved");

            // The text beside: the strip at the top has the call's buttons, nothing covers the line to write.
            b.frame(|this| this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: true });
            assert_eq!(labelled_bounds(&mut b, "Quitter le vocal").len(), 1, "{win_w}: the strip's");

            // Messages with no conversation open: the column is what one chooses from, it shows and nothing hides it.
            b.frame(|this| this.land_on_messages());
            assert!(labelled_bounds(&mut b, "Afficher la colonne").is_empty(), "{win_w}");
            assert_eq!(labelled_bounds(&mut b, "Nouveau groupe").len(), 1, "{win_w}: the column of friends");

            b.frame(|this| {
                this.left_tab = crate::ui::LeftTab::Rooms;
                this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: true };
            });
            b.window.simulate_click(hide.center(), MouseButton::Left);
            b.frame(|_| {});
            assert!(!b.window.read(|this, _| this.store.column_hidden));
        }
    });
}

#[test]
fn after_an_update_restart_the_resumed_server_is_the_one_connected() {
    // The restart put us back on our own server: signing in connects to it, not only to the hub
    // (whose welcome would be dropped, leaving « Connexion… » and a server click that does nothing).
    on_big_stack(|| {
        let mut b = open_room(1);
        let _rt_guard = b._rt.enter();
        let ours = "http://127.0.0.1:9/s/squad".to_string();
        b.window.update(|this, _, _| {
            this.active_server_url = ours.clone();
            this.connect_home_and_hub();
        });
        let mut asked = Vec::new();
        while let Ok(cmd) = b.net_rx.try_recv() {
            if let NetCommand::Connect { server_url, .. } = cmd {
                asked.push(server_url);
            }
        }
        assert_eq!(asked, vec![ours]);
    });
}

/// Closed in a room or on Home, Rooftop opens on Messages, as on the web and the phone; closed in a conversation, it opens
/// on that one. An update in between comes back where one was, whatever the cache says.
#[test]
fn a_start_opens_messages_and_only_a_conversation_comes_back() {
    let home = |kind: &str, tab: &str| crate::startup_cache::HomeCache {
        left_tab: tab.into(),
        active_kind: kind.into(),
        last_dm: Some("lya".into()),
        ..Default::default()
    };
    let space = |server_url: String| crate::startup_cache::SpaceDiskCache {
        server_url,
        last_room: Some(ROOM.into()),
        channels: vec![serde_json::from_value(serde_json::json!({ "id": ROOM, "name": "Général", "kind": "text" })).unwrap()],
        ..Default::default()
    };
    on_big_stack(move || {
        for (kind, tab, want) in [
            ("room", "rooms", ActiveView::Place),
            ("home", "rooms", ActiveView::Place),
            ("place", "friends", ActiveView::Place),
            ("dm", "friends", ActiveView::Dm { with: "lya".into() }),
        ] {
            let mut b = open_room(5);
            b.frame(|this| {
                this.land_on_messages();
                let server_url = this.active_server_url.clone();
                this.apply_startup_cache(home(kind, tab), Some(space(server_url)));
            });
            b.frame(|_| {});
            b.window.read(|this, _| {
                assert_eq!(this.active_view, want, "closed on {kind}");
                assert!(this.left_tab == LeftTab::Friends, "closed on {kind}: Messages is lit");
            });
        }
    });
}

#[test]
fn top_bar_controls_stay_inside_window_without_overlap_at_every_width() {
    on_big_stack(|| {
        let mut failures = Vec::new();
        let bar_h = super::super::chrome::TOPBAR_H;
        for (lang, home_lbl, add_lbl, search_lbl, inbox_lbl, admin_lbl, new_lbl, name) in [
            (
                crate::i18n::Lang::Fr,
                "Accueil",
                "Ajouter un serveur",
                "Rechercher un ami ou un salon…",
                "Boîte de réception",
                "Administration Rooftop",
                "Lancer un salon",
                "Castella",
            ),
            (
                crate::i18n::Lang::En,
                "Home",
                "Add a server",
                "Search friends or rooms…",
                "Inbox",
                "Rooftop Administration",
                "Start a room",
                "SuperLongUsername123",
            ),
        ] {
            for (win_w, win_h) in [
                (1280f32, 800f32),
                (1024., 768.),
                (920., 760.),
                (840., 1020.),
                (740., 700.),
                (640., 520.),
            ] {
                let mut b = open_room_sized(1, win_w, win_h);
                let name_owned = name.to_string();
                b.frame(move |this| {
                    this.active_view = ActiveView::Home;
                    this.home_me = Some("u-castella".into());
                    this.is_platform_staff = true;
                    this.store.lang = lang;
                    this.store.saved_name = name_owned;
                });
                b.window.update(|_, window, _| window.set_a11y_forced(true));
                b.window.draw();
                let (topbar_nodes, rail_nodes): (Vec<(String, Bounds<Pixels>)>, Vec<(String, Bounds<Pixels>)>) =
                    b.window.update(|_, window, _| {
                        let tree = window.a11y_tree().expect("tree built while forced");
                        let want_top = [
                            home_lbl,
                            "Messages",
                            search_lbl,
                            inbox_lbl,
                            admin_lbl,
                            new_lbl,
                            "Réduire la fenêtre",
                            "Agrandir la fenêtre",
                            "Restaurer la fenêtre",
                            "Fermer la fenêtre",
                            "Minimize window",
                            "Maximize window",
                            "Restore window",
                            "Close window",
                        ];
                        let want_rail = [home_lbl, "Messages", add_lbl];
                        let mut top = Vec::new();
                        let mut rail = Vec::new();
                        for (id, n) in &tree.nodes {
                            if n.role() != gpui::Role::Button {
                                continue;
                            }
                            let Some(lbl) = n.label() else { continue };
                            let Some(bounds) = window.a11y_node_bounds(*id) else { continue };
                            let y = f32::from(bounds.origin.y);
                            let x = f32::from(bounds.origin.x);
                            if y < bar_h && (want_top.iter().any(|w| *w == lbl) || lbl.starts_with(name)) {
                                top.push((lbl.to_string(), bounds));
                            } else if y >= bar_h && x < 60.0 && want_rail.iter().any(|w| *w == lbl) {
                                rail.push((lbl.to_string(), bounds));
                            }
                        }
                        top.sort_by(|a, c| f32::from(a.1.origin.x).total_cmp(&f32::from(c.1.origin.x)));
                        rail.sort_by(|a, c| f32::from(a.1.origin.y).total_cmp(&f32::from(c.1.origin.y)));
                        (top, rail)
                    });

                // Signed-in views show Home/Messages in the left rail and Admin in the profile menu,
                // keeping the slim top bar to centered search + inbox bell (+ OS window buttons on Linux/Windows).
                if topbar_nodes.len() < 2 {
                    failures.push(format!(
                        "{lang:?} {win_w}x{win_h}: expected >= 2 topbar controls, found {}: {:?}",
                        topbar_nodes.len(),
                        topbar_nodes.iter().map(|(l, _)| l.as_str()).collect::<Vec<_>>()
                    ));
                    continue;
                }
                for req in [search_lbl, inbox_lbl] {
                    if !topbar_nodes.iter().any(|(l, _)| l == req) {
                        failures.push(format!("{lang:?} {win_w}x{win_h}: missing required topbar control '{req}'"));
                    }
                }
                for moved in [home_lbl, "Messages", admin_lbl, new_lbl] {
                    if topbar_nodes.iter().any(|(l, _)| l == moved) {
                        failures.push(format!("{lang:?} {win_w}x{win_h}: '{moved}' should not be in the topbar"));
                    }
                }
                for req in [home_lbl, "Messages", add_lbl] {
                    if !rail_nodes.iter().any(|(l, _)| l == req) {
                        failures.push(format!("{lang:?} {win_w}x{win_h}: missing required rail control '{req}'"));
                    }
                }
                let rail_bounds = Bounds::new(point(px(0.), px(bar_h)), size(px(60.), px(win_h - bar_h)));
                for (lbl, rect) in &rail_nodes {
                    if !inside(*rect, rail_bounds) {
                        failures.push(format!("{lang:?} {win_w}x{win_h}: rail '{lbl}' outside rail: {rect:?}"));
                    }
                }
                for pair in rail_nodes.windows(2) {
                    let (l1, r1) = &pair[0];
                    let (l2, r2) = &pair[1];
                    let bottom1: f32 = (r1.origin.y + r1.size.height).into();
                    let top2: f32 = r2.origin.y.into();
                    if bottom1 > top2 + 0.5 {
                        failures.push(format!(
                            "{lang:?} {win_w}x{win_h}: rail '{l1}' (bottom={bottom1:.1}) overlaps '{l2}' (top={top2:.1})"
                        ));
                    }
                }
                let top_bounds = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(bar_h)));
                for (lbl, rect) in &topbar_nodes {
                    if !inside(*rect, top_bounds) {
                        failures.push(format!("{lang:?} {win_w}x{win_h}: '{lbl}' outside topbar: {rect:?}"));
                    }
                    let h: f32 = rect.size.height.into();
                    let is_win_btn = lbl.ends_with("la fenêtre") || lbl.ends_with("window");
                    let max_h = if is_win_btn { bar_h } else { 30.0 };
                    if !(24.0..=max_h).contains(&h) {
                        failures.push(format!("{lang:?} {win_w}x{win_h}: '{lbl}' unexpected height {h:.1}px (wrapped?)"));
                    }
                }
                for pair in topbar_nodes.windows(2) {
                    let (l1, r1) = &pair[0];
                    let (l2, r2) = &pair[1];
                    let right1: f32 = (r1.origin.x + r1.size.width).into();
                    let left2: f32 = r2.origin.x.into();
                    if right1 > left2 + 0.5 {
                        failures.push(format!(
                            "{lang:?} {win_w}x{win_h}: '{l1}' (right={right1:.1}) overlaps '{l2}' (left={left2:.1})"
                        ));
                    }
                }
                // At 840px portrait width, the search bar must stay a readable bar (>= 195px), not a stranded 32px icon.
                if (win_w - 840.0).abs() < 1.0 {
                    let (_, search_rect) = topbar_nodes
                        .iter()
                        .find(|(l, _)| l == search_lbl)
                        .expect("search node");
                    let sw: f32 = search_rect.size.width.into();
                    if sw < 195.0 {
                        failures.push(format!("{lang:?} 840x1020: search bar shrunk to {sw:.1}px (expected >= 195px)"));
                    }
                }
                if (win_w - 1280.0).abs() < 1.0 {
                    let (_, search_rect) = topbar_nodes
                        .iter()
                        .find(|(l, _)| l == search_lbl)
                        .expect("search node");
                    let mid = f32::from(search_rect.origin.x) + f32::from(search_rect.size.width) * 0.5;
                    if (mid - win_w * 0.5).abs() > 2.0 {
                        failures.push(format!(
                            "{lang:?} 1280x800: search bar midpoint {mid:.1}px is off-center (expected {:.1}px)",
                            win_w * 0.5
                        ));
                    }
                }
            }
        }
        assert!(failures.is_empty(), "topbar layout regressions:\n{}", failures.join("\n"));
    });
}

/// Capponuts (1549, Windows): the font size setting left part of the app's text at its old size. At
/// « Très grand » (20 px, +43 %), every text of every screen is shaped bigger than at the standard 14 px.
#[test]
fn every_text_grows_with_the_font_size_setting() {
    fn room(_: &mut RooftopApp) {}
    fn home(this: &mut RooftopApp) {
        this.home_me = Some("me".into());
        this.active_view = ActiveView::Home;
        // Two unread pills, short counters: « 7 » unread here, « @4 » mentions there.
        this.catchup_items = [("general", 7, 0), ("annonces", 0, 4)]
            .into_iter()
            .map(|(room, unread, mentions)| {
                serde_json::from_value(serde_json::json!({
                    "serverSlug": "squad", "serverName": "Squad", "channelId": room, "textChannelId": room,
                    "channelName": room, "channelKind": "text", "unread": unread, "mentions": mentions,
                    "lastAt": 1_700_000_000_000u64, "lastAuthor": "Castella", "lastSnippet": "On a refait la home",
                }))
                .expect("catch-up fixture")
            })
            .collect();
    }
    fn friends(this: &mut RooftopApp) {
        this.home_me = Some("me".into());
        this.friends = vec![
            serde_json::from_value(serde_json::json!({ "id": "u-ludus", "name": "Ludus", "online": true, "mood": "En partie" }))
                .expect("friend fixture"),
        ];
        this.left_tab = LeftTab::Friends;
        this.active_view = ActiveView::Dm { with: "u-ludus".into() };
    }
    fn settings(this: &mut RooftopApp) {
        this.open_settings(SettingsTab::Appearance);
    }
    on_big_stack(|| {
        let mut failures = Vec::new();
        for (name, show) in [("room", room as fn(&mut RooftopApp)), ("home", home), ("friends", friends), ("settings", settings)] {
            let normal = shaped_sizes(14, (1280., 800.), show);
            let large = shaped_sizes(20, (1280., 800.), show);
            let mut both = 0;
            for (text, small) in &normal {
                let Some(big) = large.get(text) else { continue };
                both += 1;
                if *big < small * 1.25 {
                    failures.push(format!("{name}: {text:?} {small} px -> {big} px"));
                }
            }
            assert!(both >= 8, "{name}: only {both} texts drawn at both sizes");
            // The short counters are there, at both sizes (each of them is then held to the same rule).
            if name == "home" {
                for counter in ["7", "@4"] {
                    assert!(normal.contains_key(counter) && large.contains_key(counter), "home: the counter {counter:?} is drawn");
                }
            }
        }
        failures.sort();
        failures.dedup();
        assert!(failures.is_empty(), "texts that do not follow the font size:\n{}", failures.join("\n"));
    });
}

/// UI layout guardrail (X report on v2309): at 14/18/20 px font sizes in EN and FR,
/// 1. Settings sidebar nav tabs must never vertically overlap each other even when labels wrap.
/// 2. Settings content column must be symmetrically centered inside the right pane (no Taffy
///    `mx_auto` right-shift void on the left) and keep its full ~760 px max width on wide windows.
/// 3. In-game overlay preview pill must stay cleanly separated from the corner quadrant label.
#[test]
fn ui_guardrail_settings_layout_centering_and_large_font_nav() {
    on_big_stack(|| {
        for (font_size, lang, win_w, win_h) in [
            (18u8, crate::i18n::Lang::En, 1495f32, 1056f32),
            (20u8, crate::i18n::Lang::En, 1495f32, 1056f32),
            (20u8, crate::i18n::Lang::Fr, 820f32, 700f32),
            (14u8, crate::i18n::Lang::En, 1495f32, 1056f32),
        ] {
            let mut b = open_room_with(
                1,
                win_w,
                win_h,
                Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts()),
                font_size,
            );
            let window = Bounds::new(point(px(0.), px(0.)), size(px(win_w), px(win_h)));
            b.frame(|this| {
                this.store.lang = lang;
                this.open_settings(SettingsTab::Profile);
            });
            b.window.update(|_, window, _| window.set_a11y_forced(true));
            b.window.draw();

            // 1. Collect all 6 sidebar nav tabs via a11y tree (Role::Tab) and verify zero overlap.
            let mut tabs: Vec<(String, Bounds<Pixels>)> = b.window.update(|_, window, _| {
                let tree = window.a11y_tree().expect("a11y tree");
                tree.nodes
                    .iter()
                    .filter(|(_, n)| n.role() == gpui::Role::Tab)
                    .filter_map(|(id, n)| {
                        Some((n.label()?.to_string(), window.a11y_node_bounds(*id)?))
                    })
                    .collect()
            });
            assert_eq!(
                tabs.len(),
                6,
                "fs={font_size} {lang:?} {win_w}x{win_h}: expected 6 settings nav tabs, got {tabs:?}"
            );
            tabs.sort_by(|a, b| {
                f32::from(a.1.origin.y)
                    .partial_cmp(&f32::from(b.1.origin.y))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            for (lbl, rect) in &tabs {
                assert!(
                    inside(*rect, window),
                    "fs={font_size} {lang:?} {win_w}x{win_h}: tab {lbl:?} {rect:?} escaped window {window:?}"
                );
            }
            for pair in tabs.windows(2) {
                let (l1, r1) = &pair[0];
                let (l2, r2) = &pair[1];
                assert!(
                    f32::from(r1.bottom()) <= f32::from(r2.origin.y) + 0.5,
                    "fs={font_size} {lang:?} {win_w}x{win_h}: nav tabs {l1:?} ({r1:?}) and {l2:?} ({r2:?}) overlapped!"
                );
            }

            // 2. Verify settings content column is full-width (up to 760 px) and symmetrically
            //    centered inside the right pane on wide windows (never shifted flush-right).
            if win_w >= 1400.0 {
                let sidebar_right = tabs
                    .iter()
                    .map(|(_, r)| f32::from(r.right()))
                    .fold(0.0f32, f32::max)
                    + 16.0;
                let headings: Vec<(String, Bounds<Pixels>)> = b.window.update(|_, window, _| {
                    let tree = window.a11y_tree().expect("a11y tree");
                    tree.nodes
                        .iter()
                        .filter(|(_, n)| n.role() == gpui::Role::Heading)
                        .filter_map(|(id, n)| {
                            Some((n.label()?.to_string(), window.a11y_node_bounds(*id)?))
                        })
                        .collect()
                });
                let profile_lbl = if lang == crate::i18n::Lang::Fr { "Profil" } else { "Profile" };
                let (_, h_rect) = headings
                    .iter()
                    .find(|(l, _)| l == profile_lbl)
                    .unwrap_or_else(|| panic!("missing heading {profile_lbl:?} in {headings:?}"));
                let h_w = f32::from(h_rect.size.width);
                assert!(
                    (700.0..=764.0).contains(&h_w),
                    "fs={font_size} {lang:?}: settings content width should be ~760px, got {h_w} ({h_rect:?})"
                );
                let pane_right = win_w - 12.0; // pr_3 on scroll wrapper
                let left_gap = f32::from(h_rect.origin.x) - sidebar_right;
                let right_gap = pane_right - f32::from(h_rect.right());
                assert!(
                    (left_gap - right_gap).abs() <= 24.0,
                    "fs={font_size} {lang:?}: settings content must be centered (left_gap={left_gap:.1} vs right_gap={right_gap:.1}, rect={h_rect:?}, sidebar_right={sidebar_right:.1})"
                );
            }

            // 3. Verify In-game overlay preview pill clears the bottom-aligned Top left label.
            if font_size == 18 && lang == crate::i18n::Lang::En {
                b.frame(|this| {
                    this.store.overlay.corner = crate::store::OverlayCorner::TopLeft;
                    this.store.overlay.offset_x = 16;
                    this.store.overlay.offset_y = 16;
                    this.scroll_settings_to(SettingsTab::Appearance);
                });
                b.frame(|_| {});
                let tl = labelled_bounds(&mut b, "Top left");
                let pill = labelled_bounds(&mut b, "Overlay preview");
                assert_eq!(tl.len(), 1, "expected Top left overlay corner zone");
                assert_eq!(pill.len(), 1, "expected Overlay preview pill");
                let clearance_for_label = f32::from(tl[0].1.bottom()) - f32::from(pill[0].1.bottom());
                assert!(
                    clearance_for_label >= 28.0,
                    "overlay preview pill {:?} leaves only {clearance_for_label:.1}px below inside Top left {:?}",
                    pill[0].1,
                    tl[0].1
                );
            }
        }
    });
}

#[test]
fn voice_return_banner_sits_below_top_bar_inside_l_frame_and_avoids_duplicate_controls() {
    on_big_stack(|| {
        let mut b = open_room_sized(3, 1280., 800.);
        b.frame(|app| {
            let mut voice_ch = app.channels[0].clone();
            voice_ch.id = "voice-gen".into();
            voice_ch.name = "Vocal général".into();
            voice_ch.kind = "voice".into();
            let mut afk_ch = app.channels[0].clone();
            afk_ch.id = "voice-afk".into();
            afk_ch.name = "AFK".into();
            afk_ch.kind = "voice".into();
            app.channels.push(voice_ch);
            app.channels.push(afk_ch);
            app.active_voice_channel = Some("voice-gen".into());
            app.active_voice_is_home = false;
            app.livekit_channel = Some("voice-gen".into());
            app.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: false,
            };
        });

        // 1. In a text channel while connected to voice: emerald strip sits strictly below the 40px OS/app top bar
        //    and strictly right of the 60px server rail inside the L-frame, with zero duplicate audio controls.
        let banner = labelled_bounds(&mut b, "En vocal · Vocal général");
        assert_eq!(banner.len(), 1, "expected emerald voice banner in text channel: {banner:?}");
        let br = banner[0].1;
        assert!(
            f32::from(br.origin.y) >= 40.0,
            "voice banner {:?} must clear the 40px OS/app top bar",
            br
        );
        assert!(
            f32::from(br.origin.x) >= 60.0,
            "voice banner {:?} must sit right of the 60px server rail inside the L-frame",
            br
        );
        assert!(
            f32::from(br.bottom()) <= 82.0,
            "voice banner {:?} should stay compact (~36px tall)",
            br
        );

        let ret = labelled_bounds(&mut b, "Revenir");
        assert_eq!(ret.len(), 1, "expected Return button in voice banner: {ret:?}");
        assert!(f32::from(ret[0].1.origin.y) >= 40.0 && f32::from(ret[0].1.right()) <= 1280.0);

        // User dock is visible in the sidebar, so top strip must NOT duplicate mic/headphones/leave buttons.
        let top_mic: Vec<_> = labelled_bounds(&mut b, "Couper le micro")
            .into_iter()
            .filter(|(_, r)| f32::from(r.origin.y) < 120.0)
            .collect();
        assert!(
            top_mic.is_empty(),
            "top voice banner should not duplicate mic button while bottom-left user dock is visible: {top_mic:?}"
        );

        // 2. In Settings (rail + user dock hidden): strip spans full width below the 40px top bar and reveals quick controls.
        b.frame(|app| {
            app.active_view = ActiveView::Settings;
        });
        let set_banner = labelled_bounds(&mut b, "En vocal · Vocal général");
        assert_eq!(set_banner.len(), 1, "expected emerald voice banner in Settings: {set_banner:?}");
        assert!(
            f32::from(set_banner[0].1.origin.y) >= 40.0,
            "Settings voice banner {:?} must clear the 40px OS/app top bar",
            set_banner[0].1
        );
        assert!(
            f32::from(set_banner[0].1.origin.x) < 40.0,
            "Settings voice banner {:?} should span full width when server rail is hidden",
            set_banner[0].1
        );
        for lbl in ["Couper le micro", "Couper le son", "Quitter le vocal", "Revenir"] {
            let found: Vec<_> = labelled_bounds(&mut b, lbl)
                .into_iter()
                .filter(|(_, r)| f32::from(r.origin.y) >= 40.0 && f32::from(r.bottom()) <= 82.0)
                .collect();
            assert_eq!(found.len(), 1, "expected {lbl:?} in Settings top voice strip, got {found:?}");
            assert!(f32::from(found[0].1.right()) <= 1280.0);
        }

        // 3. Clicking Return jumps straight back to the active voice room and hides the banner.
        click_button(&mut b, "Revenir");
        b.window.read(|app, _| {
            assert_eq!(
                app.active_view,
                ActiveView::Room {
                    channel_id: "voice-gen".into(),
                    read_only: false,
                }
            );
        });
        assert!(
            labelled_bounds(&mut b, "En vocal · Vocal général").is_empty(),
            "voice banner must hide once viewing the active voice stage"
        );

        // 4. AFK voice channels do not show the emerald voice strip.
        b.frame(|app| {
            app.active_voice_channel = Some("voice-afk".into());
            app.active_view = ActiveView::Room {
                channel_id: ROOM.into(),
                read_only: false,
            };
        });
        assert!(
            labelled_bounds(&mut b, "En vocal · AFK").is_empty(),
            "AFK voice room must not render the active voice strip"
        );
    });
}

#[test]
fn alt_tab_focus_regain_never_jumps_scroll_to_unread_mention() {
    let mut b = open_room(20);
    // Simulate Alt+Tabbing away, receiving a mention while unfocused, then Alt+Tabbing back.
    b.frame(|this| {
        this.last_window_focused = true;
        this.chat_pinned_bottom = true;
        this.new_jump_pending = false;
        this.room_unread.insert(ROOM.into(), 3);
        this.room_mentions.insert(ROOM.into(), 1);
        this.room_fresh_id.insert(ROOM.into(), 12);
        this.clear_active_unread();
    });
    b.frame(|this| {
        assert_eq!(this.room_unread.get(ROOM), None, "unread count cleared on focus regain");
        assert_eq!(this.room_mentions.get(ROOM), None, "mention count cleared on focus regain");
        assert!(this.new_banner.is_some(), "new-messages pill banner stays available for manual click");
        assert!(
            !this.new_jump_pending,
            "Alt+Tab focus regain must NEVER force-jump scroll to the earlier mention"
        );
        assert!(
            this.chat_pinned_bottom,
            "chat must stay pinned where the user left it"
        );
    });
}

/// Regression test: Hindi (`हिन्दी`) in the translation language selector must shape
/// with real Devanagari glyphs (zero `.notdef` tofu boxes) on every platform even without OS fonts.
#[test]
fn rooftop_ui_font_shapes_hindi_devanagari_without_tofu_boxes() {
    use gpui::PlatformTextSystem;
    let text_system = Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts());
    let mut fonts: Vec<std::borrow::Cow<'static, [u8]>> =
        rooftop_core::assets_gen::FONT_ASSETS
            .iter()
            .map(|b| std::borrow::Cow::Borrowed(*b))
            .collect();
    fonts.push(std::borrow::Cow::Borrowed(crate::assets::ROOFTOP_EMOJI_FONT));
    text_system.add_fonts(fonts).expect("load bundled Rooftop fonts");

    let devanagari_id = text_system
        .font_id(&gpui::Font {
            family: "Noto Sans Devanagari".into(),
            weight: gpui::FontWeight::NORMAL,
            ..Default::default()
        })
        .expect("bundled Noto Sans Devanagari must resolve");
    let ui_font = crate::theme::rooftop_ui_font(gpui::FontWeight::NORMAL);
    let sample = "हिन्दी";
    let line = text_system.layout_text(gpui::TextLayoutRequest {
        text: sample,
        font_size: px(14.0),
        runs: &[gpui::TextRun {
            len: sample.len(),
            font: ui_font,
            ..Default::default()
        }],
        options: Default::default(),
    });
    assert!(
        !line.paint_fragments.is_empty(),
        "expected shaped fragments for Hindi {sample:?}"
    );
    let mut total_glyphs = 0usize;
    for frag in &line.paint_fragments {
        assert_eq!(
            frag.font_id, devanagari_id,
            "Hindi must shape with bundled Noto Sans Devanagari, got {:?}",
            frag.font_id
        );
        for g in frag.glyphs.iter() {
            assert_ne!(g.id.0, 0, "Hindi glyph must never be .notdef tofu box");
            total_glyphs += 1;
        }
    }
    assert!(total_glyphs >= 3, "expected multiple Devanagari glyphs for {sample:?}, got {total_glyphs}");
}

/// Stream quality pills (`1440p30 · Auto`) and monospace counters must shape digits with
/// bundled Barlow when JetBrains Mono / OS monospace fonts are absent, NEVER Rooftop Emoji keycaps.
#[test]
fn rooftop_mono_font_shapes_stream_digits_without_emoji_keycaps() {
    use gpui::PlatformTextSystem;
    let text_system = Arc::new(gpui_ce_parley::ParleyTextSystem::without_system_fonts());
    let mut fonts: Vec<std::borrow::Cow<'static, [u8]>> =
        rooftop_core::assets_gen::FONT_ASSETS
            .iter()
            .map(|b| std::borrow::Cow::Borrowed(*b))
            .collect();
    fonts.push(std::borrow::Cow::Borrowed(crate::assets::ROOFTOP_EMOJI_FONT));
    text_system.add_fonts(fonts).expect("load bundled Rooftop fonts");

    let emoji_id = text_system
        .font_id(&gpui::Font {
            family: "Rooftop Emoji".into(),
            weight: gpui::FontWeight::NORMAL,
            ..Default::default()
        })
        .expect("bundled Rooftop Emoji must resolve");
    let mono_font = crate::theme::rooftop_mono_font(gpui::FontWeight::SEMIBOLD);
    let sample = "1440p30 · Auto";
    let line = text_system.layout_text(gpui::TextLayoutRequest {
        text: sample,
        font_size: px(11.0),
        runs: &[gpui::TextRun {
            len: sample.len(),
            font: mono_font,
            ..Default::default()
        }],
        options: Default::default(),
    });
    assert!(!line.paint_fragments.is_empty(), "expected shaped fragments for {sample:?}");
    let mut total_glyphs = 0usize;
    for frag in &line.paint_fragments {
        assert_ne!(
            frag.font_id, emoji_id,
            "stream quality digits {sample:?} must NEVER fall back to Rooftop Emoji keycaps"
        );
        for g in frag.glyphs.iter() {
            assert_ne!(g.id.0, 0, "stream quality glyph must never be .notdef");
            total_glyphs += 1;
        }
    }
    assert!(total_glyphs >= 10, "expected shaped glyphs for {sample:?}, got {total_glyphs}");
}

/// Guardrail: desktop UI must always use `rooftop_mono_font(...)` instead of raw
/// `.font_family("JetBrains Mono")` / `.font_family("monospace")`, which bypasses bundled Barlow.
#[test]
fn desktop_ui_has_zero_raw_mono_font_family_calls() {
    fn walk(dir: &std::path::Path, bad: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).expect("read ui dir") {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                walk(&path, bad);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs")
                && !path.ends_with("chat_bench/window.rs")
            {
                let text = std::fs::read_to_string(&path).expect("read rs file");
                if text.contains(r#".font_family("JetBrains Mono")"#)
                    || text.contains(r#".font_family("monospace")"#)
                {
                    bad.push(path.display().to_string());
                }
            }
        }
    }
    let ui_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/ui");
    let mut offenders = Vec::new();
    walk(&ui_dir, &mut offenders);
    assert!(
        offenders.is_empty(),
        "use crate::theme::rooftop_mono_font(...) instead of raw mono .font_family(...) in: {offenders:?}"
    );
}

/// Overflowing room chats must compute a valid scrollbar thumb and scroll smoothly when dragged.
#[test]
fn chat_scrollbar_thumb_renders_and_drags_on_overflowing_room() {
    on_big_stack(|| {
        let mut b = open_room(45);
        b.frame(|_| {});
        let mut track_h = 0.0f32;
        let mut thumb_top = 0.0f32;
        let mut thumb_h = 0.0f32;
        b.frame(|this| {
            let vp = f32::from(this.chat_list.viewport_bounds().size.height);
            assert!(vp > 100.0, "expected laid out chat viewport, got {vp}");
            track_h = vp - 8.0;
            let (top, h, max) = crate::ui::chat_thumb(&this.chat_list, track_h)
                .expect("overflowing room chat must produce a visible scrollbar thumb");
            assert!(max > 50.0, "expected scrollable overflow > 50px, got {max}");
            assert!(h >= 28.0, "thumb must stay >= 28px tall, got {h}");
            thumb_top = top;
            thumb_h = h;
        });
        // Grab the thumb near the bottom and drag it upward to scroll into history.
        let _rt_guard = b._rt.enter();
        b.window.update(|this, _, cx| {
            this.chat_scrollbar_down(thumb_top + thumb_h * 0.5, 0.0, track_h, cx);
            this.chat_scrollbar_move(20.0, 0.0, track_h, cx);
            this.chat_scrollbar_up(cx);
        });
        drop(_rt_guard);
        b.frame(|this| {
            assert!(!this.chat_pinned_bottom, "dragging chat scrollbar upward must unpin from bottom");
            assert!(
                this.chat_px_below() > 40.0,
                "dragging chat scrollbar upward must scroll away from bottom, below={}",
                this.chat_px_below()
            );
        });
    });
}

/// The share window stays whole in the window, its title and its buttons too, from the smallest window to a big one.
#[test]
fn the_share_window_fits_the_window() {
    on_big_stack(|| {
        for (w, h) in [(960., crate::ui::launch::MIN_WINDOW_H), (1280., 700.), (1920., 1200.)] {
            let mut b = open_room_sized(3, w, h);
            b.frame(|this| {
                this.capture_targets = (0..12u32)
                    .map(|i| crate::video::CaptureTarget {
                        id: i,
                        name: format!("Fenêtre {i}"),
                        is_window: true,
                        width: 1280,
                        height: 720,
                        pixel_height: 720,
                        thumbnail: None,
                        pid: None,
                        app_name: String::new(),
                        is_game: false,
                        is_primary: false,
                        refresh_hz: None,
                        x: 0,
                        y: 0,
                        minimized: false,
                    })
                    .collect();
                this.screen_picker_tab = crate::ui::share_source::PickerTab::Windows;
                this.active_modal = Some(ModalKind::ScreenPicker);
            });
            // The card has settled once its opening motion is over.
            std::thread::sleep(Duration::from_millis(400));
            b.frame(|_| {});
            let window = Bounds::new(point(px(0.), px(0.)), size(px(w), px(h)));
            let button = labelled_bounds(&mut b, "Partager").into_iter().find(|(l, _)| l == "Partager").expect("the share button").1;
            // The card is centred: as much room above it as under it, 13 px below its button.
            assert!(inside(button, window), "{w}x{h}: the button is at {button:?}");
            let under = h - f32::from(button.bottom());
            assert!(under >= 20.0, "{w}x{h}: only {under} px under the button");
            assert!(h - 2.0 * under <= 680.0, "{w}x{h}: the card is never higher than 680 px");
        }
    });
}

/// A key does one thing: the one held to talk or to mute takes it from the clip, and no shortcut takes it from them.
#[test]
fn a_held_key_and_a_shortcut_never_share_a_key() {
    use crate::ptt::VoiceToggleAction;
    use crate::store::InputMode;
    on_big_stack(|| {
        let mut b = open_room(1);
        b.window.update(|this, _, _| {
            let clip = |this: &mut RooftopApp| {
                this.store.clip_hotkey = Some("f8".into());
                *this.audio_shared.clip_hotkey.lock() = "f8".into();
            };
            clip(this);
            this.bind_ptt_key("f8".into());
            assert_eq!(this.store.clip_hotkey, None, "push to talk takes the clip's key");
            assert!(this.audio_shared.clip_hotkey.lock().is_empty());
            clip(this);
            this.bind_ptm_key(Some("f8".into()));
            assert_eq!(this.store.clip_hotkey, None, "push to mute takes the clip's key");
            assert!(this.audio_shared.clip_hotkey.lock().is_empty());

            this.set_input_mode(InputMode::Voice);
            this.bind_voice_hotkey(VoiceToggleAction::Mute, Some("f8"));
            assert_eq!(this.store.mute_hotkey, "", "the key held to mute is not taken");
            assert!(this.hotkey_notice.is_some(), "and it is said");
            // Push to mute does nothing in push to talk: its key is free there.
            this.bind_ptt_key("f7".into());
            this.set_input_mode(InputMode::Ptt);
            this.bind_voice_hotkey(VoiceToggleAction::Mute, Some("f8"));
            assert_eq!(this.store.mute_hotkey, "f8");
        });
    });
}

#[test]
fn home_voice_friend_has_one_speaker_beside_the_room_and_a_join_target() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 960., 740.);
        b.frame(|this| {
            this.home_me = Some("me".into());
            this.active_view = ActiveView::Home;
            this.friends = vec![serde_json::from_value(serde_json::json!({
                "id": "peer", "name": "Mika", "online": true, "room": "Général"
            })).unwrap()];
        });
        let join = labelled_bounds(&mut b, "Rejoindre Mika dans Général");
        assert_eq!(join.len(), 1);
        assert!(join[0].1.size.height >= px(46.));
        // Decorative SVGs do not appear in the accessibility tree.
        let source = include_str!("../home_view/presence.rs");
        let tile = source.split_once("voice_row = voice_row.child(").unwrap().1
            .split_once("rail = rail.child(").unwrap().0;
        assert_eq!(tile.matches("icon(\"volume-2\"").count(), 1);
        assert!(!tile.contains(".absolute()"), "no badge layered over the avatar");
    });
}

#[test]
fn changing_sign_in_address_clears_remember_choice() {
    on_big_stack(|| {
        let mut b = open_room_sized(1, 960., 740.);
        b.window.update(|this, _, cx| {
            this.door_remember_email = true;
            this.email_input.update(cx, |s, cx| s.emplace("other@example.com", cx));
        });
        assert!(!b.window.read(|this, _| this.door_remember_email));
    });
}
