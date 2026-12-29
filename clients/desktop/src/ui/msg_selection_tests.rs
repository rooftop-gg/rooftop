use super::{
    extract_selected_text, selection_range_for_message, MsgSelection, MsgSelectionScope,
};
use gpui::{point, px, SharedString};

fn make_sel(
    anchor_msg_id: u64,
    anchor_offset: usize,
    anchor_text: &str,
    focus_msg_id: u64,
    focus_offset: usize,
    focus_text: &str,
) -> MsgSelection {
    MsgSelection {
        scope: MsgSelectionScope::MainChat,
        anchor_msg_id,
        anchor_offset,
        anchor_text: SharedString::from(anchor_text.to_string()),
        focus_msg_id,
        focus_offset,
        focus_text: SharedString::from(focus_text.to_string()),
        dragging: false,
        down_pos: point(px(0.), px(0.)),
        down_link: None,
    }
}

#[test]
fn single_message_forward_and_backward() {
    let sel_fwd = make_sel(10, 6, "hello world", 10, 11, "hello world");
    assert_eq!(
        selection_range_for_message(&sel_fwd, 10, 11, |_| Some(0)),
        Some(6..11)
    );
    assert_eq!(
        selection_range_for_message(&sel_fwd, 11, 5, |_| Some(1)),
        None
    );
    assert_eq!(
        extract_selected_text(&sel_fwd, &[]).as_deref(),
        Some("world")
    );

    let sel_bwd = make_sel(10, 11, "hello world", 10, 6, "hello world");
    assert_eq!(
        selection_range_for_message(&sel_bwd, 10, 11, |_| Some(0)),
        Some(6..11)
    );
    assert_eq!(
        extract_selected_text(&sel_bwd, &[]).as_deref(),
        Some("world")
    );
}

#[test]
fn single_message_collapsed_returns_none() {
    let sel = make_sel(10, 4, "hello", 10, 4, "hello");
    assert_eq!(selection_range_for_message(&sel, 10, 5, |_| Some(0)), None);
    assert_eq!(extract_selected_text(&sel, &[]), None);
}

#[test]
fn multi_message_forward_with_intermediates() {
    let msgs = vec![
        (1, "first message".to_string()),
        (2, "second full".to_string()),
        (3, "third full".to_string()),
        (4, "fourth message".to_string()),
        (5, "outside".to_string()),
    ];
    let order_of = |id: u64| msgs.iter().position(|(m, _)| *m == id);
    let sel = make_sel(1, 6, "first message", 4, 6, "fourth message");

    assert_eq!(
        selection_range_for_message(&sel, 1, msgs[0].1.len(), order_of),
        Some(6..13)
    );
    assert_eq!(
        selection_range_for_message(&sel, 2, msgs[1].1.len(), order_of),
        Some(0..11)
    );
    assert_eq!(
        selection_range_for_message(&sel, 3, msgs[2].1.len(), order_of),
        Some(0..10)
    );
    assert_eq!(
        selection_range_for_message(&sel, 4, msgs[3].1.len(), order_of),
        Some(0..6)
    );
    assert_eq!(
        selection_range_for_message(&sel, 5, msgs[4].1.len(), order_of),
        None
    );

    assert_eq!(
        extract_selected_text(&sel, &msgs).as_deref(),
        Some("message\nsecond full\nthird full\nfourth")
    );
}

#[test]
fn multi_message_backward_drag() {
    let msgs = vec![
        (10, "alpha beta".to_string()),
        (20, "middle line".to_string()),
        (30, "gamma delta".to_string()),
    ];
    let order_of = |id: u64| msgs.iter().position(|(m, _)| *m == id);
    // Dragged upward from msg 30 offset 5 ("gamma") to msg 10 offset 6 ("beta")
    let sel = make_sel(30, 5, "gamma delta", 10, 6, "alpha beta");

    assert_eq!(
        selection_range_for_message(&sel, 10, msgs[0].1.len(), order_of),
        Some(6..10)
    );
    assert_eq!(
        selection_range_for_message(&sel, 20, msgs[1].1.len(), order_of),
        Some(0..11)
    );
    assert_eq!(
        selection_range_for_message(&sel, 30, msgs[2].1.len(), order_of),
        Some(0..5)
    );
    assert_eq!(
        extract_selected_text(&sel, &msgs).as_deref(),
        Some("beta\nmiddle line\ngamma")
    );
}

#[test]
fn multi_message_non_monotonic_ids() {
    // IDs out of numeric order (e.g., optimistic/hashed IDs); display order must win.
    let msgs = vec![
        (900, "top line".to_string()),
        (12, "mid line".to_string()),
        (5000, "bot line".to_string()),
        (3, "below".to_string()),
    ];
    let order_of = |id: u64| msgs.iter().position(|(m, _)| *m == id);
    let sel = make_sel(900, 4, "top line", 5000, 3, "bot line");

    assert_eq!(
        selection_range_for_message(&sel, 900, 8, order_of),
        Some(4..8)
    );
    assert_eq!(
        selection_range_for_message(&sel, 12, 8, order_of),
        Some(0..8)
    );
    assert_eq!(
        selection_range_for_message(&sel, 5000, 8, order_of),
        Some(0..3)
    );
    assert_eq!(selection_range_for_message(&sel, 3, 5, order_of), None);
    assert_eq!(
        extract_selected_text(&sel, &msgs).as_deref(),
        Some("line\nmid line\nbot")
    );
}

#[test]
fn multi_message_empty_edge_slices_skip_spurious_newlines() {
    let msgs = vec![
        (1, "first".to_string()),
        (2, "second".to_string()),
    ];
    // Anchor at very end of msg 1, focus mid msg 2 -> only msg 2 slice
    let sel_end_start = make_sel(1, 5, "first", 2, 3, "second");
    assert_eq!(
        extract_selected_text(&sel_end_start, &msgs).as_deref(),
        Some("sec")
    );

    // Anchor mid msg 1, focus at offset 0 of msg 2 -> only msg 1 slice
    let sel_zero_end = make_sel(1, 2, "first", 2, 0, "second");
    assert_eq!(
        extract_selected_text(&sel_zero_end, &msgs).as_deref(),
        Some("rst")
    );

    // Both edges empty -> None
    let sel_empty = make_sel(1, 5, "first", 2, 0, "second");
    assert_eq!(extract_selected_text(&sel_empty, &msgs), None);
}

#[test]
fn utf8_multibyte_boundary_safety() {
    // "café 🎉" -> 'é' is 2 bytes (3..5), '🎉' is 4 bytes (6..10)
    // "日本語テスト" -> each char is 3 bytes
    let msgs = vec![
        (1, "café 🎉".to_string()),
        (2, "日本語テスト".to_string()),
    ];
    // Pass mid-codepoint offsets (4 is inside 'é', 7 is inside '🎉', 2 is inside '日')
    let sel_single = make_sel(1, 4, "café 🎉", 1, 7, "café 🎉");
    assert_eq!(
        extract_selected_text(&sel_single, &msgs).as_deref(),
        Some("é 🎉")
    );

    let sel_multi = make_sel(1, 4, "café 🎉", 2, 4, "日本語テスト");
    assert_eq!(
        extract_selected_text(&sel_multi, &msgs).as_deref(),
        Some("é 🎉\n日本")
    );
}

#[test]
fn copying_a_discussion_labels_each_selected_message_after_slicing() {
    let rows = [(1, "début".into()), (2, "fin".into())];
    let label = |i: usize| ["[09:12] Ada: ", "[09:15] Lin: "][i].to_owned();
    for sel in [make_sel(1, 3, "début", 2, 2, "fin"), make_sel(2, 2, "fin", 1, 3, "début")] {
        assert_eq!(super::extract_selected_lines(&sel, &rows, label).as_deref(), Some("[09:12] Ada: but\n[09:15] Lin: fi"));
    }
    let one = make_sel(2, 0, "fin", 2, 2, "fin");
    assert_eq!(super::extract_selected_lines(&one, &rows, label).as_deref(), Some("fi"));
}
