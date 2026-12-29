/// Testers on Windows: « Réduire » sometimes did nothing. It was both a system caption button and our
/// own click; it is now our click alone, like every other button (Maximize keeps the system's part
/// for its snap layouts).
#[test]
fn reduire_is_a_plain_button_maximize_keeps_snap_layouts() {
    use super::os_control_area;
    use gpui::WindowControlArea;
    assert_eq!(os_control_area(gpui::WindowButton::Minimize), None);
    assert_eq!(os_control_area(gpui::WindowButton::Maximize), Some(WindowControlArea::Max));
    assert_eq!(os_control_area(gpui::WindowButton::Close), Some(WindowControlArea::Close));
}

use super::{
    TopBarInput, TopBarLayout, TopSearchStyle, rec_clock, window_buttons_width,
};

#[test]
fn rec_clock_shows_hours_only_past_an_hour() {
    assert_eq!(rec_clock(754), "12:34");
    assert_eq!(rec_clock(3600 + 61), "1:01:01");
}

#[test]
fn top_bar_never_overflows_across_all_os_chrome_and_narrow_widths() {
    // (name, pad_left, pad_right, left_win_w, right_win_w, has_brand)
    let platforms = [
        ("windows", 12.0, 0.0, 0.0, window_buttons_width(3, true), true),
        ("macos", 76.0, 12.0, 0.0, 0.0, false),
        ("linux-right", 12.0, 12.0, 0.0, window_buttons_width(3, false), true),
        ("linux-left", 12.0, 12.0, window_buttons_width(3, false), 0.0, true),
    ];
    for (os, pad_left, pad_right, left_win_w, right_win_w, has_brand) in platforms {
        for (has_rec, has_update) in [(false, false), (false, true), (true, false), (true, true)] {
            for width in (480..=2400).step_by(20) {
                let input = TopBarInput {
                    vp_w: width as f32,
                    pad_left,
                    pad_right,
                    left_win_w,
                    right_win_w,
                    has_brand,
                    has_search: true,
                    has_rec,
                    has_update,
                };
                let layout = TopBarLayout::compute(input);
                let used = layout.estimated_total_width(&input);
                assert!(
                    used <= input.vp_w + 0.01,
                    "top bar overflow on {os} at {width}px (rec={has_rec}, upd={has_update}): used={used:.1} > vp_w={}",
                    input.vp_w
                );
                // The search bar stays readable (never collapsed into a tiny sliver)
                match layout.search {
                    TopSearchStyle::FullBar { width_px } => assert!((200..=480).contains(&width_px)),
                    TopSearchStyle::CompactBar { width_px } => assert!((132..=198).contains(&width_px)),
                    TopSearchStyle::IconInRight | TopSearchStyle::Hidden => {}
                }
            }
        }
    }
}

#[test]
fn top_bar_keeps_readable_search_bar_at_narrow_windows_portrait_width() {
    // A narrow Windows window, 840px down to its 640px minimum: 840px once left a lonely 32px magnifying
    // glass stranded in empty space.
    let win_840 = TopBarInput {
        vp_w: 840.0,
        pad_left: 12.0,
        pad_right: 0.0,
        left_win_w: 0.0,
        right_win_w: window_buttons_width(3, true),
        has_brand: true,
        has_search: true,
        has_rec: false,
        has_update: false,
    };
    let layout_840 = TopBarLayout::compute(win_840);
    assert!(matches!(layout_840.search, TopSearchStyle::FullBar { width_px } if width_px >= 200));

    let win_640 = TopBarInput { vp_w: 640.0, ..win_840 };
    let layout_640 = TopBarLayout::compute(win_640);
    assert!(matches!(
        layout_640.search,
        TopSearchStyle::FullBar { .. } | TopSearchStyle::CompactBar { .. }
    ));

    // Too little room for a pill: the search is an icon among the buttons at the right.
    let cramped = TopBarInput { vp_w: 480.0, has_rec: true, has_update: true, ..win_840 };
    let layout_cramped = TopBarLayout::compute(cramped);
    assert_eq!(layout_cramped.search, TopSearchStyle::IconInRight);
    assert!(layout_cramped.estimated_total_width(&cramped) <= 480.01);
}

#[test]
fn top_bar_scales_search_proportionally_on_ultrawide_monitors() {
    let wide = TopBarInput {
        vp_w: 2300.0,
        pad_left: 12.0,
        pad_right: 12.0,
        left_win_w: 0.0,
        right_win_w: window_buttons_width(3, false),
        has_brand: true,
        has_search: true,
        has_rec: false,
        has_update: false,
    };
    let layout = TopBarLayout::compute(wide);
    assert_eq!(layout.search, TopSearchStyle::FullBar { width_px: 480 });
    assert!(layout.estimated_total_width(&wide) <= wide.vp_w);
}

#[test]
fn avatar_component_handles_user_webhook_official_loading_and_empty_states() {
    use super::{Avatar, AvatarShape, AvatarStatus};
    use crate::assets::ResolvedAvatar;
    use crate::theme::{PaletteId, ThemeTokens};

    let t = ThemeTokens::for_palette(PaletteId::Obsidian);
    // All 3 visual kinds + loading/empty states + optional presence dot/ring construct cleanly.
    let _user_loading = Avatar::user(ResolvedAvatar::Loading, 36.)
        .status(AvatarStatus::Online, t.c(t.s1))
        .ring(true)
        .render(t);
    let _user_empty = Avatar::user(ResolvedAvatar::Empty, 32.)
        .fallback_initial("A", t.c(t.s3), t.c(t.t1))
        .render(t);
    let _official = Avatar::official(36.).render(t);
    let _wh_loading = Avatar::webhook(ResolvedAvatar::Loading, 0x22C55E, "rocket", 36.).render(t);
    let _wh_empty = Avatar::webhook(ResolvedAvatar::Empty, 0x5B6CFA, "zap", 16.)
        .shape(AvatarShape::Squircle(5.))
        .render(t);
}

#[test]
fn top_bar_hides_search_in_fullscreen_stream_mode() {
    let input = TopBarInput {
        vp_w: 1280.0,
        pad_left: 12.0,
        pad_right: 0.0,
        left_win_w: 0.0,
        right_win_w: window_buttons_width(3, true),
        has_brand: true,
        has_search: false,
        has_rec: false,
        has_update: false,
    };
    let layout = TopBarLayout::compute(input);
    assert_eq!(layout.search, TopSearchStyle::Hidden);
}

#[test]
fn top_bar_true_center_left_centers_or_falls_back_cleanly() {
    // Asymmetric Linux/Windows rail bar: left brand (94px) vs right inbox + win buttons (174px).
    let left = TopBarLayout::true_center_left(1280.0, 94.0, 174.0, 340.0, 12.0).expect("fits");
    assert!(((left + 170.0) - 640.0).abs() <= 1.0);
    // Cramped width with asymmetric wings falls back to None so flex spacers avoid overlap.
    assert_eq!(TopBarLayout::true_center_left(520.0, 220.0, 174.0, 200.0, 12.0), None);
    assert_eq!(TopBarLayout::true_center_left(1280.0, 94.0, 174.0, 0.0, 12.0), None);
}
