//! Cross-platform scroll stability & scrollbar regression suite for Desktop GPUI.
//! Verifies:
//! 1. Shared contract (`shared/scroll-contract.json`) invariants & anchor neighbor resolution.
//! 2. Frame-1 thumb accuracy on opening a long room (no 0px unmeasured-row jump, no scroll_to_end overshoot).
//! 3. Preserving scrolled-up room position across Settings round-trip and channel switches.
//! 4. Cross-room jump-to-message never clobbered by unconditional pin-to-bottom on switch.
//! 5. Overlay scrollbar stays silent on programmatic resets/layout clamps and clears hover/drag on switch.
//! 6. Per-server rooms/members scroll isolation and per-DM info scroll isolation.
use super::*;
use crate::ui::app::chat::scroll::{normalize_server_scroll_key, resolve_anchor_message_id};
use crate::ui::scrollbar::is_user_scroll_delta;

#[test]
fn desktop_scroll_helpers_match_shared_contract_invariants() {
    let raw = include_str!("../../../../../shared/scroll-contract.json");
    let contract: serde_json::Value = serde_json::from_str(raw).expect("valid scroll-contract.json");
    let cases = contract["cases"].as_array().expect("cases array");
    assert!(cases.len() >= 13, "expected at least 13 canonical scroll contract cases");

    // Deleted anchor falls back cleanly to nearest surviving neighbor (matches contract case #3).
    // Second tuple element is `exact: bool` (`true` on exact match, `false` on neighbor fallback).
    let visible = vec![18u64, 19, 21, 22, 23];
    assert_eq!(resolve_anchor_message_id(&visible, 20), Some((21, false)));
    assert_eq!(resolve_anchor_message_id(&visible, 21), Some((21, true)));
    assert_eq!(resolve_anchor_message_id(&visible, 99), Some((23, false)));
    assert_eq!(resolve_anchor_message_id(&[], 20), None);

    // Server key normalization isolates distinct servers and collapses trailing slashes / case.
    assert_eq!(
        normalize_server_scroll_key("https://Alpha.Rooftop.gg/"),
        "https://alpha.rooftop.gg"
    );
    assert_ne!(
        normalize_server_scroll_key("https://alpha.rooftop.gg"),
        normalize_server_scroll_key("https://beta.rooftop.gg")
    );
}

#[test]
fn opening_long_room_has_stable_thumb_from_frame_one_without_overshoot() {
    on_big_stack(|| {
        let mut b = open_room(120);
        let mut offsets = Vec::new();
        let mut ratios = Vec::new();
        for _ in 0..4 {
            b.frame(|_| {});
            let (scroll_px, max_px, view_h) = b.window.read(|this, _| {
                let st = &this.chat_list;
                let view_h: f32 = st.viewport_bounds().size.height.into();
                let max_px: f32 = st.max_offset_for_scrollbar().y.into();
                let cur_px: f32 = st.scroll_px_offset_for_scrollbar().y.into();
                ((-cur_px).max(0.0), max_px.max(0.0), view_h.max(1.0))
            });
            assert!(
                max_px > view_h,
                "120-message room must measure taller than 1 viewport on Frame 1 (max_px={max_px}, view_h={view_h})"
            );
            assert!(
                scroll_px <= max_px + 2.0,
                "chat_list must never overshoot max_scroll (scroll_px={scroll_px}, max_px={max_px})"
            );
            let ratio = view_h / (view_h + max_px);
            assert!(
                ratio < 0.45,
                "Frame 1 thumb ratio must reflect all 120 rows, not an unmeasured giant thumb (ratio={ratio})"
            );
            offsets.push(scroll_px);
            ratios.push(ratio);
        }
        let drift = (offsets[3] - offsets[0]).abs();
        assert!(
            drift < 4.0,
            "chat scroll offset must remain stable across Frames 1..4 without jumping: {offsets:?}"
        );
        let ratio_drift = (ratios[3] - ratios[0]).abs();
        assert!(
            ratio_drift < 0.02,
            "chat scrollbar thumb ratio must remain stable across Frames 1..4: {ratios:?}"
        );
    });
}

#[test]
fn scrolled_up_room_survives_settings_roundtrip_and_channel_switch() {
    on_big_stack(|| {
        let mut b = open_room(120);
        b.frame(|this| {
            this.channels.push(
                serde_json::from_value(serde_json::json!({ "id": "room-other", "name": "Aléatoire", "kind": "text" }))
                    .expect("second room"),
            );
            let start = 1_765_000_000_000u64;
            this.messages.insert(
                "room-other".into(),
                (1..=40).map(|id| {
                    let mut m = line(id, 2, start + id * 60_000);
                    m.channel = "room-other".into();
                    m
                }).collect(),
            );
            this.room_history_synced.insert("room-other".into());
        });
        b.frame(|_| {});

        // Scroll Room A up to message index 25 (clearly scrolled up, not at bottom).
        b.frame(|this| {
            this.chat_pinned_bottom = false;
            this.chat_list.scroll_to(gpui::ListOffset { item_ix: 25, offset_in_item: px(12.0) });
        });
        b.frame(|_| {});

        let before_scroll = b.window.read(|this, _| {
            let cur: f32 = this.chat_list.scroll_px_offset_for_scrollbar().y.into();
            let max: f32 = this.chat_list.max_offset_for_scrollbar().y.into();
            ((-cur).max(0.0), max.max(0.0))
        });
        assert!(
            before_scroll.0 > 100.0 && before_scroll.0 < before_scroll.1 - 150.0,
            "precondition: Room A should be mid-history (offset={}, max={})",
            before_scroll.0,
            before_scroll.1
        );

        // Open Settings (with an active smooth scroll velocity) then return to Room A.
        b.frame(|this| {
            this.active_view = ActiveView::Settings;
            let _ = this.settings_smooth_scroll.add_wheel_delta(&this.settings_scroll, px(-120.0));
        });
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: true };
        });
        b.frame(|_| {});

        let (after_settings, settings_still_stepping) = b.window.update(|this, _, _| {
            let cur: f32 = this.chat_list.scroll_px_offset_for_scrollbar().y.into();
            let still_stepping = this.settings_smooth_scroll.step(&this.settings_scroll);
            ((-cur).max(0.0), still_stepping)
        });
        assert!(!settings_still_stepping, "settings_smooth_scroll must be cancelled on leaving Settings");
        assert!(
            (after_settings - before_scroll.0).abs() < 40.0,
            "returning from Settings must restore scrolled-up Room A (before={}, after={})",
            before_scroll.0,
            after_settings
        );

        // Switch to Room B (fresh -> lands at bottom), then return to Room A (restores mid-history).
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: "room-other".into(), read_only: false };
        });
        b.frame(|_| {});
        let (room_b_off, room_b_max) = b.window.read(|this, _| {
            let cur: f32 = this.chat_list.scroll_px_offset_for_scrollbar().y.into();
            let max: f32 = this.chat_list.max_offset_for_scrollbar().y.into();
            ((-cur).max(0.0), max.max(0.0))
        });
        assert!(
            (room_b_max - room_b_off).abs() < 24.0,
            "fresh Room B must open pinned at bottom (off={room_b_off}, max={room_b_max})"
        );

        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: true };
        });
        b.frame(|_| {});
        let after_room_b = b.window.read(|this, _| {
            let cur: f32 = this.chat_list.scroll_px_offset_for_scrollbar().y.into();
            (-cur).max(0.0)
        });
        assert!(
            (after_room_b - before_scroll.0).abs() < 40.0,
            "returning to Room A from Room B must restore mid-history anchor (before={}, after={})",
            before_scroll.0,
            after_room_b
        );
    });
}

#[test]
fn cross_room_jump_to_message_is_not_clobbered_by_pin_to_bottom() {
    on_big_stack(|| {
        let mut b = open_room(120);
        b.frame(|this| {
            this.channels.push(
                serde_json::from_value(serde_json::json!({ "id": "room-jump", "name": "Jump", "kind": "text" }))
                    .expect("jump room"),
            );
            let start = 1_765_000_000_000u64;
            this.messages.insert(
                "room-jump".into(),
                (1..=100).map(|id| {
                    let mut m = line(id, 3, start + id * 60_000);
                    m.channel = "room-jump".into();
                    m
                }).collect(),
            );
            this.room_history_synced.insert("room-jump".into());
        });
        b.frame(|_| {});

        // Switch into room-jump with an explicit jump_to message #15.
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: "room-jump".into(), read_only: false };
            this.jump_to = Some(("room-jump".into(), 15));
            this.new_jump_pending = true;
        });
        b.frame(|_| {});
        b.frame(|_| {});

        let (off, max) = b.window.read(|this, _| {
            let cur: f32 = this.chat_list.scroll_px_offset_for_scrollbar().y.into();
            let max: f32 = this.chat_list.max_offset_for_scrollbar().y.into();
            ((-cur).max(0.0), max.max(0.0))
        });
        assert!(
            off < max - 200.0,
            "cross-room jump_to #15 must land near message #15, never pinned to bottom (off={off}, max={max})"
        );
    });
}

#[test]
fn overlay_scrollbar_ignores_programmatic_resets_and_layout_clamps_and_clears_interaction_on_switch() {
    // Unit-level delta classifier guarantees
    assert!(!is_user_scroll_delta(false, 0.0, 0.0, 400.0, 1000.0), "first seed frame never reveals");
    assert!(!is_user_scroll_delta(true, 400.0, 1000.0, 400.2, 1000.0), "subpixel noise never reveals");
    assert!(!is_user_scroll_delta(true, 800.0, 1000.0, 600.0, 600.0), "max_scroll layout clamp never reveals");
    assert!(is_user_scroll_delta(true, 600.0, 600.0, 520.0, 600.0), "genuine user scroll reveals");

    on_big_stack(|| {
        let mut b = open_room(60);
        b.frame(|_| {});
        b.window.update(|this, _, _| {
            let base_handle = this.members_scroll.0.borrow().base_handle.clone();
            this.set_scroll_handle_programmatic("members", &base_handle, 140.0);
            let sb = this.scrollbars.get("members").expect("members scrollbar seeded");
            assert!(
                sb.last_scrolled_at.is_none(),
                "programmatic scroll handle set must never trigger overlay scrollbar reveal"
            );

            // Simulate stuck hover/drag state on switch
            let sb_mut = this.scrollbars.entry("members".to_string()).or_default();
            sb_mut.container_hover = true;
            sb_mut.track_hover = true;
            sb_mut.drag_grab_y = Some(24.0);
            this.reset_all_scrollbar_interactions();
            let sb_after = this.scrollbars.get("members").unwrap();
            assert!(!sb_after.container_hover, "view switch must clear scrollbar container_hover");
            assert!(!sb_after.track_hover, "view switch must clear scrollbar track_hover");
            assert!(sb_after.drag_grab_y.is_none(), "view switch must clear scrollbar drag");

            // DM info scroll isolation across two distinct DMs
            this.dm_info_scroll_conv = "dm-a".into();
            this.dm_info_scroll_memory.insert("dm-a".into(), (260.0, 1));
            this.dm_info_scroll_memory.insert("dm-b".into(), (0.0, 2));
            this.switch_dm_info_scroll("dm-b");
            assert_eq!(this.dm_info_scroll_conv.as_str(), "dm-b");

            // Deferred server rooms & members scroll restore across uncached Welcome
            let key = normalize_server_scroll_key("https://beta.rooftop.gg/");
            this.active_server_url = "https://beta.rooftop.gg".into();
            this.rooms_synced = false;
            this.channels.clear();
            this.members.clear();
            this.rooms_scroll_memory.insert(key.clone(), (180.0, 1));
            this.members_scroll_memory.insert(key.clone(), (220.0, 1));
            this.restore_rooms_scroll();
            this.restore_members_scroll();
            assert_eq!(this.pending_rooms_scroll_restore, Some((key.clone(), 180.0)));
            assert_eq!(this.pending_members_scroll_restore, Some((key, 220.0)));
        });
    });
}

#[test]
fn screen_switch_reuses_lru_chat_list_without_full_measure_all_stall() {
    use crate::ui::app::chat::scroll::{CHAT_LIST_LRU_CAP, CHAT_MEASURE_ALL_CAP};
    assert!(
        CHAT_MEASURE_ALL_CAP <= 24,
        "CHAT_MEASURE_ALL_CAP must stay <= 24 so opening long rooms never stalls UI thread shaping hundreds of off-screen rows (got {CHAT_MEASURE_ALL_CAP})"
    );
    assert!(CHAT_LIST_LRU_CAP >= 4, "CHAT_LIST_LRU_CAP must keep recent conversations warm");

    on_big_stack(|| {
        let mut b = open_room(120);
        b.frame(|this| {
            this.channels.push(
                serde_json::from_value(serde_json::json!({ "id": "room-fast", "name": "Fast", "kind": "text" }))
                    .expect("second room"),
            );
            let start = 1_765_000_000_000u64;
            this.messages.insert(
                "room-fast".into(),
                (1..=60).map(|id| {
                    let mut m = line(id, 2, start + id * 60_000);
                    m.channel = "room-fast".into();
                    m
                }).collect(),
            );
            this.room_history_synced.insert("room-fast".into());
        });
        b.frame(|_| {});

        // Switch Room A -> Room B: Room A's measured ListState must be parked in the bounded LRU cache.
        let conv_a = b.window.read(|this, _| this.chat_list_conv.clone());
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: "room-fast".into(), read_only: false };
        });
        b.frame(|_| {});
        let parked_a = b.window.read(|this, _| this.chat_list_lru.contains_key(&conv_a));
        assert!(parked_a, "leaving Room A must park its measured ListState in chat_list_lru");

        // Switch Room B -> Room A: Room A must pop from LRU while Room B is parked in LRU.
        let conv_b = b.window.read(|this, _| this.chat_list_conv.clone());
        b.frame(|this| {
            this.active_view = ActiveView::Room { channel_id: ROOM.into(), read_only: false };
        });
        b.frame(|_| {});
        let (a_restored_from_lru, b_parked) = b.window.read(|this, _| {
            (!this.chat_list_lru.contains_key(&conv_a), this.chat_list_lru.contains_key(&conv_b))
        });
        assert!(a_restored_from_lru, "returning to Room A must reuse its parked ListState from LRU");
        assert!(b_parked, "leaving Room B must park its ListState in LRU");

        // Sign-out / account reset clears LRU cleanly.
        b.window.update(|this, _, _| {
            this.clear_chat_list_lru();
            assert!(this.chat_list_lru.is_empty(), "clear_chat_list_lru must empty cached ListStates");
        });
    });
}
