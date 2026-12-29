//! How a watched stream is shown: in the grid, put big by whoever watches it, or in the system's
//! fullscreen.
//! Pure state, so the rules can be tested without a window.

/// Maximum number of concurrent remote streams watched simultaneously (3x3 grid).
pub const MAX_WATCHED_STREAMS: usize = 9;

/// Normalized 0..1 position of a physical monitor inside a proportional multi-monitor map.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MonitorMapBox {
    pub id: u32,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
}

/// Normalize OS monitor rectangles (including negative left/top monitors) into 0..1 fractions
/// along with the overall aspect ratio (`span_w / span_h`).
pub fn normalize_monitor_map(monitors: &[(u32, i32, i32, u32, u32)]) -> (f32, Vec<MonitorMapBox>) {
    if monitors.is_empty() {
        return (16.0 / 9.0, Vec::new());
    }
    let min_x = monitors.iter().map(|m| m.1).min().unwrap_or(0);
    let min_y = monitors.iter().map(|m| m.2).min().unwrap_or(0);
    let max_x = monitors
        .iter()
        .map(|m| m.1.saturating_add(m.3.max(1) as i32))
        .max()
        .unwrap_or(1920);
    let max_y = monitors
        .iter()
        .map(|m| m.2.saturating_add(m.4.max(1) as i32))
        .max()
        .unwrap_or(1080);
    let span_w = (max_x - min_x).max(1) as f32;
    let span_h = (max_y - min_y).max(1) as f32;
    let boxes = monitors
        .iter()
        .map(|&(id, x, y, w, h)| MonitorMapBox {
            id,
            left: (x - min_x) as f32 / span_w,
            top: (y - min_y) as f32 / span_h,
            width: w.max(1) as f32 / span_w,
            height: h.max(1) as f32 / span_h,
        })
        .collect();
    (span_w / span_h, boxes)
}

/// Pick the best display index for a newly detached stream: prefer another display than `avoid`.
pub fn pick_popout_display_idx(display_count: usize, avoid: Option<usize>) -> usize {
    if display_count <= 1 {
        return 0;
    }
    if let Some(a) = avoid {
        for idx in 0..display_count {
            if idx != a {
                return idx;
            }
        }
    }
    1
}

/// The two ways to watch one stream large.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamMode {
    /// « Mettre en grand »: the stream takes the stage, the other streams small below it. Nothing
    /// else moves: the rooms panel and the room's text stay as they were.
    Big,
    /// The window goes fullscreen: only the stream and the people's column stay.
    Fullscreen,
}

/// The stream being watched large, and how.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StreamFocus {
    pub peer: String,
    pub mode: StreamMode,
    /// Fullscreen entered from a stream put big goes back to it when it ends, else to the grid.
    pub from_big: bool,
}

/// What a live stream shows in the grid.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamCell {
    /// Not watched: a LIVE card with the face, the name and « Regarder », never a picture.
    LiveCard,
    /// Watched, the first picture has not arrived yet.
    Connecting,
    /// Watched, with its picture.
    Picture,
}

/// Nobody sees a stream without clicking « Regarder » first.
pub fn stream_cell(watching: bool, has_picture: bool) -> StreamCell {
    match (watching, has_picture) {
        (false, _) => StreamCell::LiveCard,
        (true, false) => StreamCell::Connecting,
        (true, true) => StreamCell::Picture,
    }
}

/// Columns of the stream grid: one stream fills the stage, 2 columns up to 4, 3 beyond.
/// A narrow stage stacks everything in one column.
pub fn grid_columns(tiles: usize, narrow: bool) -> usize {
    match tiles {
        0 | 1 => 1,
        _ if narrow => 1,
        2..=4 => 2,
        _ => 3,
    }
}

/// Minimum and maximum relative flex weights for individually resized stage tiles and rows.
pub const MIN_TILE_WEIGHT: f32 = 0.35;
pub const MAX_TILE_WEIGHT: f32 = 4.0;
/// Minimum share (18%) of the dragged pair so neither adjacent tile can collapse to zero.
pub const MIN_PAIR_SHARE: f32 = 0.18;
/// Width/height in px of the draggable splitter hit target placed between adjacent stage tiles or rows.
pub const STAGE_SPLITTER_PX: f32 = 10.0;

/// Active pointer drag on a stage grid divider (column split inside a row, or row split between rows).
#[derive(Clone, Debug, PartialEq)]
pub enum StageSplitDrag {
    Col {
        left_key: String,
        right_key: String,
        start_x: f32,
        left_start: f32,
        right_start: f32,
        row_total_weight: f32,
        row_width_px: f32,
    },
    Row {
        top_row: usize,
        bottom_row: usize,
        start_y: f32,
        top_start: f32,
        bottom_start: f32,
        total_weight: f32,
        grid_height_px: f32,
    },
}

/// Read a stored tile flex weight, falling back to `1.0` and clamping invalid/non-finite values.
pub fn tile_weight(weights: &std::collections::HashMap<String, f32>, key: &str) -> f32 {
    weights
        .get(key)
        .copied()
        .filter(|w| w.is_finite() && *w > 0.0)
        .map(|w| w.clamp(MIN_TILE_WEIGHT, MAX_TILE_WEIGHT))
        .unwrap_or(1.0)
}

/// Read a stored row flex weight, falling back to `1.0` and clamping invalid/non-finite values.
pub fn row_weight(weights: &[f32], row_idx: usize) -> f32 {
    weights
        .get(row_idx)
        .copied()
        .filter(|w| w.is_finite() && *w > 0.0)
        .map(|w| w.clamp(MIN_TILE_WEIGHT, MAX_TILE_WEIGHT))
        .unwrap_or(1.0)
}

/// Resize two adjacent tiles or rows while preserving their combined weight budget so unrelated
/// siblings stay completely still.
pub fn resize_pair_weights(
    first_start: f32,
    second_start: f32,
    delta_px: f32,
    total_weight: f32,
    span_px: f32,
) -> (f32, f32) {
    let a0 = if first_start.is_finite() && first_start > 0.0 {
        first_start.clamp(MIN_TILE_WEIGHT, MAX_TILE_WEIGHT)
    } else {
        1.0
    };
    let b0 = if second_start.is_finite() && second_start > 0.0 {
        second_start.clamp(MIN_TILE_WEIGHT, MAX_TILE_WEIGHT)
    } else {
        1.0
    };
    if !delta_px.is_finite()
        || !span_px.is_finite()
        || span_px < 1.0
        || !total_weight.is_finite()
        || total_weight <= 0.0
    {
        return (a0, b0);
    }
    let pair_sum = a0 + b0;
    let delta_w = (delta_px / span_px) * total_weight;
    let min_side = (pair_sum * MIN_PAIR_SHARE)
        .max(MIN_TILE_WEIGHT)
        .min(pair_sum * 0.45);
    let lo = min_side.max(pair_sum - MAX_TILE_WEIGHT);
    let hi = (pair_sum - min_side).min(MAX_TILE_WEIGHT);
    if lo > hi {
        return (a0, b0);
    }
    let next_first = (a0 + delta_w).clamp(lo, hi);
    let next_second = pair_sum - next_first;
    (next_first, next_second)
}

/// Group stage cells into flex rows of at most `cols` tiles, leaving no dead empty filler cells.
pub fn chunk_stage_rows<T>(items: Vec<T>, cols: usize) -> Vec<Vec<T>> {
    let cols = cols.max(1);
    let mut rows = Vec::new();
    let mut iter = items.into_iter();
    loop {
        let mut row = Vec::with_capacity(cols);
        for _ in 0..cols {
            match iter.next() {
                Some(item) => row.push(item),
                None => break,
            }
        }
        if row.is_empty() {
            break;
        }
        rows.push(row);
    }
    rows
}

/// Clicking a mode's button on a stream: turns it on for that stream, or back to the grid if it
/// already was.
pub fn toggle(focus: &Option<StreamFocus>, peer: &str, mode: StreamMode) -> Option<StreamFocus> {
    match focus {
        Some(f) if f.peer == peer && f.mode == mode => leave(focus),
        _ => Some(StreamFocus {
            peer: peer.to_string(),
            mode,
            from_big: mode == StreamMode::Fullscreen
                && focus
                    .as_ref()
                    .is_some_and(|f| f.peer == peer && f.mode == StreamMode::Big),
        }),
    }
}

/// A stream can be put big when it is someone else's (one's own preview never is) and there is
/// another stream to put under it.
pub fn can_put_big(streams: usize, own: bool) -> bool {
    streams > 1 && !own
}

/// One click on a stream (or its « Mettre en grand » / « Revenir à la grille » button): it goes big,
/// clicked again it goes back to the grid. Nothing happens on one's own preview, a lone stream, or
/// in fullscreen (it is left by Escape, a double click or its button).
pub fn click_stream(focus: &Option<StreamFocus>, peer: &str, streams: usize, own: bool) -> Option<StreamFocus> {
    if focus.as_ref().is_some_and(|f| f.mode == StreamMode::Fullscreen) {
        return focus.clone();
    }
    let is_big = focus.as_ref().is_some_and(|f| f.peer == peer && f.mode == StreamMode::Big);
    if is_big || can_put_big(streams, own) {
        toggle(focus, peer, StreamMode::Big)
    } else {
        focus.clone()
    }
}

/// One step back (Escape, « Quitter »): fullscreen returns where it came from, a big stream to the
/// grid.
pub fn leave(focus: &Option<StreamFocus>) -> Option<StreamFocus> {
    match focus {
        Some(f) if f.mode == StreamMode::Fullscreen && f.from_big => Some(StreamFocus {
            peer: f.peer.clone(),
            mode: StreamMode::Big,
            from_big: false,
        }),
        _ => None,
    }
}

/// A stream stops (unwatched, ended): drop the focus if it was on it.
pub fn forget_peer(focus: &mut Option<StreamFocus>, peer: &str) {
    if focus.as_ref().is_some_and(|f| f.peer == peer) {
        *focus = None;
    }
}

/// What Rooftop asked of the system's fullscreen, to keep the window in step with the stream.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OsFullscreen {
    /// Rooftop wants the window fullscreen for a stream.
    requested: bool,
    /// Rooftop toggled it on itself (the window was not fullscreen already), so it toggles it back.
    toggled: bool,
    /// The system confirmed the window is fullscreen.
    seen: bool,
}

/// What to do with the window after [`OsFullscreen::sync`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OsFullscreenStep {
    Nothing,
    /// The stream's fullscreen starts on a window already fullscreen: nothing to toggle.
    Entered,
    /// Call the window's fullscreen toggle.
    Toggle,
    /// The system left fullscreen on its own (window manager, shortcut): leave the stream's
    /// fullscreen too.
    SystemLeft,
}

impl OsFullscreen {
    /// Called on each frame with whether a stream wants fullscreen and whether the window is.
    pub fn sync(&mut self, want: bool, window_fullscreen: bool) -> OsFullscreenStep {
        match (want, self.requested) {
            (true, false) => {
                *self = OsFullscreen {
                    requested: true,
                    toggled: !window_fullscreen,
                    seen: window_fullscreen,
                };
                if window_fullscreen {
                    OsFullscreenStep::Entered
                } else {
                    OsFullscreenStep::Toggle
                }
            }
            (true, true) => {
                if window_fullscreen {
                    self.seen = true;
                    OsFullscreenStep::Nothing
                } else if self.seen {
                    *self = OsFullscreen::default();
                    OsFullscreenStep::SystemLeft
                } else {
                    // Asked, the system has not answered yet.
                    OsFullscreenStep::Nothing
                }
            }
            (false, true) => {
                if self.toggled && !self.seen && !window_fullscreen {
                    // Our toggle is still on its way (macOS animation, Wayland configure): wait for
                    // the window to be fullscreen, then toggle it back.
                    return OsFullscreenStep::Nothing;
                }
                let toggle_back = self.toggled && window_fullscreen;
                *self = OsFullscreen::default();
                if toggle_back {
                    OsFullscreenStep::Toggle
                } else {
                    OsFullscreenStep::Nothing
                }
            }
            (false, false) => OsFullscreenStep::Nothing,
        }
    }
}

/// Pure state for the Auto In-App Floating PiP preview.
/// Tracks which active stream/camera key was dismissed so dismissing one stream
/// hides the PiP for that stream only, and automatically resets when returning
/// to the voice stage or when a new stream starts.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct InAppPipState {
    dismissed_key: Option<String>,
    /// Fraction of the available travel on each axis, preserved across resizes.
    pub position: Option<(f32, f32)>,
    drag: Option<PipDrag>,
    pub moved: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct PipDrag {
    down: (f32, f32),
    origin: (f32, f32),
    travel: (f32, f32),
}

impl InAppPipState {
    pub fn begin_drag(&mut self, down: (f32, f32), travel: (f32, f32), bottom: f32) {
        self.moved = false;
        let origin = self.position.map(|(x, y)| (x * travel.0, y * travel.1))
            .unwrap_or(((travel.0 - 16.).max(0.), (travel.1 - bottom).max(0.)));
        self.drag = Some(PipDrag { down, origin, travel });
    }

    pub fn move_drag(&mut self, x: f32, y: f32) -> bool {
        let Some(d) = &self.drag else { return false };
        let (dx, dy) = (x - d.down.0, y - d.down.1);
        if !self.moved && dx.abs().max(dy.abs()) < 4. { return false }
        self.moved = true;
        self.position = Some((
            ((d.origin.0 + dx) / d.travel.0.max(1.)).clamp(0., 1.),
            ((d.origin.1 + dy) / d.travel.1.max(1.)).clamp(0., 1.),
        ));
        true
    }

    pub fn end_drag(&mut self) {
        self.drag = None;
    }

    /// Keep dismissal state in sync with stage visibility and the current active stream key.
    pub fn sync(&mut self, viewing_voice_stage: bool, active_key: Option<&str>) {
        if viewing_voice_stage || active_key.is_none() {
            self.end_drag();
            self.dismissed_key = None;
        } else if self.dismissed_key.as_deref().is_some()
            && self.dismissed_key.as_deref() != active_key
        {
            self.dismissed_key = None;
        }
    }

    /// Whether the floating in-app PiP should be visible right now.
    pub fn should_show(&self, viewing_voice_stage: bool, active_key: Option<&str>) -> bool {
        if viewing_voice_stage {
            return false;
        }
        match active_key {
            Some(k) => self.dismissed_key.as_deref() != Some(k),
            None => false,
        }
    }

    /// Dismiss the floating PiP for the current stream key.
    pub fn dismiss(&mut self, active_key: impl Into<String>) {
        self.end_drag();
        self.dismissed_key = Some(active_key.into());
    }

    /// Explicitly reset dismissal (e.g. on call leave or return to stage).
    pub fn reset(&mut self) {
        self.end_drag();
        self.dismissed_key = None;
    }
}

/// Hide-non-video-participants only takes effect when at least one camera or screen share
/// is active in the room, so an audio-only room is never blank.
pub fn effective_hide_non_video(hide_pref: bool, has_any_video: bool) -> bool {
    hide_pref && has_any_video
}

#[cfg(test)]
mod tests {
    use super::*;

    fn focus(peer: &str, mode: StreamMode, from_big: bool) -> Option<StreamFocus> {
        Some(StreamFocus {
            peer: peer.into(),
            mode,
            from_big,
        })
    }

    #[test]
    fn a_stream_stays_a_live_card_until_clicked() {
        // A picture already decoded does not show while the stream is not watched.
        assert_eq!(stream_cell(false, true), StreamCell::LiveCard);
        assert_eq!(stream_cell(false, false), StreamCell::LiveCard);
        assert_eq!(stream_cell(true, false), StreamCell::Connecting);
        assert_eq!(stream_cell(true, true), StreamCell::Picture);
    }

    #[test]
    fn grid_has_two_columns_then_three_beyond_four() {
        assert_eq!(grid_columns(1, false), 1);
        assert_eq!(grid_columns(2, false), 2);
        assert_eq!(grid_columns(3, false), 2);
        assert_eq!(grid_columns(4, false), 2);
        assert_eq!(grid_columns(5, false), 3);
        assert_eq!(grid_columns(8, false), 3);
        assert_eq!(grid_columns(3, true), 1);
    }

    #[test]
    fn a_click_puts_a_stream_big_and_a_new_click_back_to_the_grid() {
        let f = click_stream(&None, "liam", 2, false);
        assert_eq!(f, focus("liam", StreamMode::Big, false));
        assert_eq!(click_stream(&f, "liam", 2, false), None);
        // A click on another stream puts that one big instead.
        assert_eq!(
            click_stream(&f, "kael", 2, false),
            focus("kael", StreamMode::Big, false)
        );
    }

    #[test]
    fn nothing_to_put_big_on_ones_own_preview_or_a_lone_stream() {
        assert!(!can_put_big(1, false));
        assert!(!can_put_big(3, true));
        assert!(can_put_big(2, false));
        assert_eq!(click_stream(&None, "self", 2, true), None);
        assert_eq!(click_stream(&None, "liam", 1, false), None);
        // A click on one's own preview leaves the big stream as it is.
        let f = focus("liam", StreamMode::Big, false);
        assert_eq!(click_stream(&f, "self", 2, true), f);
        // The stream left alone, the big one can still go back to the grid.
        assert_eq!(click_stream(&f, "liam", 1, false), None);
        // In fullscreen, one click does nothing.
        let fs = focus("liam", StreamMode::Fullscreen, false);
        assert_eq!(click_stream(&fs, "liam", 2, false), fs);
        assert_eq!(click_stream(&fs, "kael", 2, false), fs);
    }

    #[test]
    fn fullscreen_returns_where_it_came_from() {
        let big = toggle(&None, "liam", StreamMode::Big);
        let fs = toggle(&big, "liam", StreamMode::Fullscreen);
        assert_eq!(fs, focus("liam", StreamMode::Fullscreen, true));
        assert_eq!(leave(&fs), big);
        assert_eq!(toggle(&fs, "liam", StreamMode::Fullscreen), big);

        let fs_from_grid = toggle(&None, "liam", StreamMode::Fullscreen);
        assert_eq!(fs_from_grid, focus("liam", StreamMode::Fullscreen, false));
        assert_eq!(leave(&fs_from_grid), None);
        // One stream big, fullscreen on another: back to the grid.
        let other = toggle(&big, "kael", StreamMode::Fullscreen);
        assert_eq!(leave(&other), None);
    }

    #[test]
    fn escape_on_a_big_stream_goes_back_to_the_grid() {
        assert_eq!(leave(&focus("liam", StreamMode::Big, false)), None);
        assert_eq!(leave(&None), None);
    }

    #[test]
    fn a_stopped_stream_drops_its_focus_only() {
        let mut f = focus("liam", StreamMode::Fullscreen, true);
        forget_peer(&mut f, "kael");
        assert!(f.is_some());
        forget_peer(&mut f, "liam");
        assert_eq!(f, None);
    }

    #[test]
    fn window_fullscreen_follows_the_stream() {
        let mut os = OsFullscreen::default();
        assert_eq!(os.sync(false, false), OsFullscreenStep::Nothing);
        assert_eq!(os.sync(true, false), OsFullscreenStep::Toggle);
        // The system has not answered yet: no second toggle.
        assert_eq!(os.sync(true, false), OsFullscreenStep::Nothing);
        assert_eq!(os.sync(true, true), OsFullscreenStep::Nothing);
        assert_eq!(os.sync(false, true), OsFullscreenStep::Toggle);
        assert_eq!(os.sync(false, false), OsFullscreenStep::Nothing);
    }

    #[test]
    fn leaving_through_the_system_ends_the_stream_fullscreen() {
        let mut os = OsFullscreen::default();
        os.sync(true, false);
        os.sync(true, true);
        assert_eq!(os.sync(true, false), OsFullscreenStep::SystemLeft);
        // Already out: nothing to toggle back.
        assert_eq!(os.sync(false, false), OsFullscreenStep::Nothing);
    }

    #[test]
    fn a_window_already_fullscreen_stays_so_after_the_stream() {
        let mut os = OsFullscreen::default();
        assert_eq!(os.sync(true, true), OsFullscreenStep::Entered);
        assert_eq!(os.sync(false, true), OsFullscreenStep::Nothing);
    }

    #[test]
    fn a_stream_ended_before_the_system_answered_still_leaves_fullscreen() {
        let mut os = OsFullscreen::default();
        assert_eq!(os.sync(true, false), OsFullscreenStep::Toggle);
        // The stream ends while the system is still entering fullscreen.
        assert_eq!(os.sync(false, false), OsFullscreenStep::Nothing);
        // The window gets there: toggle it back.
        assert_eq!(os.sync(false, true), OsFullscreenStep::Toggle);
        assert_eq!(os.sync(false, false), OsFullscreenStep::Nothing);
    }

    #[test]
    fn monitor_map_normalizes_negative_left_display() {
        let (aspect, boxes) = normalize_monitor_map(&[
            (1, -1920, 0, 1920, 1080),
            (2, 0, 0, 1920, 1080),
        ]);
        assert!((aspect - (3840.0 / 1080.0)).abs() < 0.01);
        assert_eq!(boxes.len(), 2);
        assert!((boxes[0].left - 0.0).abs() < 0.001);
        assert!((boxes[0].width - 0.5).abs() < 0.001);
        assert!((boxes[1].left - 0.5).abs() < 0.001);
        assert!((boxes[1].width - 0.5).abs() < 0.001);
    }

    #[test]
    fn popout_prefers_secondary_display_and_supports_9_streams() {
        assert_eq!(MAX_WATCHED_STREAMS, 9);
        assert_eq!(grid_columns(MAX_WATCHED_STREAMS, false), 3);
        assert_eq!(pick_popout_display_idx(1, Some(0)), 0);
        assert_eq!(pick_popout_display_idx(2, Some(0)), 1);
        assert_eq!(pick_popout_display_idx(2, Some(1)), 0);
        assert_eq!(pick_popout_display_idx(3, None), 1);
    }

    #[test]
    fn watch_together_tile_participates_in_big_and_fullscreen_focus() {
        let w = crate::watch::WATCH_STREAM_KEY;
        let f_big = click_stream(&None, w, 2, false);
        assert_eq!(f_big.as_ref().map(|f| (f.peer.as_str(), f.mode)), Some((w, StreamMode::Big)));
        let f_fs = toggle(&f_big, w, StreamMode::Fullscreen);
        assert_eq!(f_fs.as_ref().map(|f| (f.peer.as_str(), f.mode, f.from_big)), Some((w, StreamMode::Fullscreen, true)));
        let back_big = leave(&f_fs);
        assert_eq!(back_big.as_ref().map(|f| (f.peer.as_str(), f.mode)), Some((w, StreamMode::Big)));
        let mut focus = back_big;
        forget_peer(&mut focus, w);
        assert!(focus.is_none());
    }

    #[test]
    fn pip_drag_preserves_clicks_and_stays_inside_the_available_area() {
        let mut pip = InAppPipState::default();
        pip.begin_drag((500., 200.), (600., 300.), 78.);
        assert!(!pip.move_drag(501., 201.));
        assert!(!pip.moved);
        assert!(pip.move_drag(216., 128.));
        assert_eq!(pip.position, Some((0.5, 0.5)));
        pip.move_drag(-1000., 1200.);
        assert_eq!(pip.position, Some((0., 1.)));
        pip.end_drag();
        assert!(!pip.move_drag(500., 200.));
        pip.begin_drag((0., 80.), (200., 80.), 16.);
        assert!(!pip.moved);
        pip.move_drag(100., 40.);
        assert_eq!(pip.position, Some((0.5, 0.5)));
    }

    #[test]
    fn in_app_pip_shows_away_from_stage_and_resets_on_return_or_new_stream() {
        let mut pip = InAppPipState::default();
        // Viewing stage -> never show PiP.
        assert!(!pip.should_show(true, Some("screen:alice")));
        // Navigated away with active stream -> show PiP.
        assert!(pip.should_show(false, Some("screen:alice")));
        // Dismiss for alice's stream -> hidden while same stream stays active.
        pip.dismiss("screen:alice");
        assert!(!pip.should_show(false, Some("screen:alice")));
        pip.sync(false, Some("screen:alice"));
        assert!(!pip.should_show(false, Some("screen:alice")));
        // A new stream starts -> dismissal resets automatically and PiP reappears.
        pip.sync(false, Some("screen:bob"));
        assert!(pip.should_show(false, Some("screen:bob")));
        // Dismiss bob, then return to voice stage -> dismissal resets for future navigation.
        pip.dismiss("screen:bob");
        assert!(!pip.should_show(false, Some("screen:bob")));
        pip.sync(true, Some("screen:bob"));
        assert!(pip.should_show(false, Some("screen:bob")));
        // No active stream -> never show.
        pip.sync(false, None);
        assert!(!pip.should_show(false, None));
    }

    #[test]
    fn hide_non_video_never_blanks_audio_only_room() {
        assert!(!effective_hide_non_video(false, false));
        assert!(!effective_hide_non_video(false, true));
        assert!(!effective_hide_non_video(true, false));
        assert!(effective_hide_non_video(true, true));
    }

    #[test]
    fn stage_pair_resize_conserves_budget_and_clamps_extremes() {
        // Two equal tiles in a 1000px row dragged +250px right -> 75% / 25% (1.5 / 0.5).
        let (a, b) = resize_pair_weights(1.0, 1.0, 250.0, 2.0, 1000.0);
        assert!((a - 1.5).abs() < 0.001 && (b - 0.5).abs() < 0.001, "got ({a}, {b})");
        assert!(((a + b) - 2.0).abs() < 0.0001, "pair sum must be conserved");

        // Extreme drag cannot collapse the smaller tile below 18% of the pair.
        let (hi_a, lo_b) = resize_pair_weights(1.0, 1.0, 10_000.0, 2.0, 1000.0);
        assert!((hi_a + lo_b - 2.0).abs() < 0.0001);
        assert!(lo_b / (hi_a + lo_b) >= MIN_PAIR_SHARE - 0.0001);
        assert!(hi_a <= MAX_TILE_WEIGHT);

        // Extreme negative drag clamps the first tile symmetrically.
        let (lo_a, hi_b) = resize_pair_weights(1.0, 1.0, -10_000.0, 2.0, 1000.0);
        assert!((lo_a + hi_b - 2.0).abs() < 0.0001);
        assert!(lo_a / (lo_a + hi_b) >= MIN_PAIR_SHARE - 0.0001);

        // Zero/invalid container width or NaN delta is a safe no-op.
        assert_eq!(resize_pair_weights(1.2, 0.8, 100.0, 2.0, 0.0), (1.2, 0.8));
        assert_eq!(resize_pair_weights(1.2, 0.8, f32::NAN, 2.0, 800.0), (1.2, 0.8));

        // 3-column row: dragging divider between tile 0 and 1 preserves their sum (leaving tile 2 untouched).
        let (c0, c1) = resize_pair_weights(1.0, 1.0, 150.0, 3.0, 900.0);
        assert!((c0 - 1.5).abs() < 0.001 && (c1 - 0.5).abs() < 0.001);
    }

    #[test]
    fn stage_rows_chunk_without_dead_filler_cells() {
        assert_eq!(chunk_stage_rows(vec![1, 2], 2), vec![vec![1, 2]]);
        assert_eq!(chunk_stage_rows(vec![1, 2, 3], 2), vec![vec![1, 2], vec![3]]);
        assert_eq!(chunk_stage_rows(vec![1, 2, 3, 4], 2), vec![vec![1, 2], vec![3, 4]]);
        assert_eq!(
            chunk_stage_rows(vec![1, 2, 3, 4, 5], 3),
            vec![vec![1, 2, 3], vec![4, 5]]
        );
        assert_eq!(chunk_stage_rows(vec![1, 2, 3], 1), vec![vec![1], vec![2], vec![3]]);
        assert!(chunk_stage_rows(Vec::<i32>::new(), 2).is_empty());
    }

    #[test]
    fn tile_and_row_weight_helpers_sanitize_invalid_values() {
        let mut map = std::collections::HashMap::new();
        map.insert("ok".to_string(), 1.8);
        map.insert("nan".to_string(), f32::NAN);
        map.insert("neg".to_string(), -2.0);
        map.insert("huge".to_string(), 99.0);
        assert!((tile_weight(&map, "ok") - 1.8).abs() < 0.001);
        assert_eq!(tile_weight(&map, "missing"), 1.0);
        assert_eq!(tile_weight(&map, "nan"), 1.0);
        assert_eq!(tile_weight(&map, "neg"), 1.0);
        assert_eq!(tile_weight(&map, "huge"), MAX_TILE_WEIGHT);

        let rows = vec![1.6, f32::INFINITY, 0.01];
        assert!((row_weight(&rows, 0) - 1.6).abs() < 0.001);
        assert_eq!(row_weight(&rows, 1), 1.0);
        assert_eq!(row_weight(&rows, 2), MIN_TILE_WEIGHT);
        assert_eq!(row_weight(&rows, 5), 1.0);
    }
}
