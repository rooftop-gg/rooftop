//! The bar at the top: its layout at every width, its search field.
use super::*;

/// Height of the frameless top bar across every signed-in screen (compact header density).
pub const TOPBAR_H: f32 = 40.0;

pub(super) const BRAND_ANCHOR_W: f32 = 96.0;
/// The place of the button that hides the column, kept on the screens without a column so the bar never moves.
pub(super) const COLUMN_FOLD_W: f32 = 28.0;
/// Below this (a screen smaller than our smallest window), the brand leaves its place to the buttons.
const BRAND_MIN_VP_W: f32 = 520.0;

/// Visual presentation of the universal command search trigger in the 40px top bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TopSearchStyle {
    /// Full search bar with placeholder text and `Ctrl K` / `⌘ K` shortcut chip.
    FullBar { width_px: u16 },
    /// Compact search pill with short placeholder text (shortcut chip hidden to keep text legible).
    CompactBar { width_px: u16 },
    /// 32px magnifying glass button grouped with the right-side controls so it is never stranded
    /// alone in empty space when the window is very narrow.
    IconInRight,
    /// Hidden (e.g. fullscreen stream view).
    Hidden,
}

/// Inputs used to plan the responsive 52px top bar without guessing or hard-coding one OS.
#[derive(Debug, Clone, Copy)]
pub struct TopBarInput {
    pub vp_w: f32,
    pub pad_left: f32,
    pub pad_right: f32,
    pub left_win_w: f32,
    pub right_win_w: f32,
    /// The « Rooftop » mark at the left (Windows and Linux: on a Mac the system's buttons stand there).
    pub has_brand: bool,
    pub has_search: bool,
    pub has_rec: bool,
    pub has_update: bool,
}

impl TopBarInput {
    fn shows_brand(&self) -> bool {
        self.has_brand && self.vp_w >= BRAND_MIN_VP_W
    }
}

/// Deterministic, non-overlapping layout plan for the 52px top bar across Windows, macOS, and Linux.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TopBarLayout {
    pub search: TopSearchStyle,
    pub tight_gaps: bool,
}

impl TopBarLayout {
    pub(super) const FULL_SEARCH_MIN: f32 = 200.0;
    pub(super) const COMPACT_SEARCH_MIN: f32 = 132.0;
    pub(super) const COMPACT_SEARCH_MAX: f32 = 198.0;
    pub(super) const REC_PILL_W: f32 = 84.0;

    /// Returns the exact left offset (from `x = 0`) that centers the search cluster across the
    /// full window width when both left and right footprints leave enough clearance, or `None`
    /// to fall back to flex centering between the two groups on cramped widths.
    pub fn true_center_left(
        vp_w: f32,
        left_footprint: f32,
        right_footprint: f32,
        center_w: f32,
        outer_gap: f32,
    ) -> Option<f32> {
        if center_w <= 0.0 {
            return None;
        }
        let max_wing = left_footprint.max(right_footprint) + outer_gap;
        if 2.0 * max_wing + center_w <= vp_w {
            Some(((vp_w - center_w) * 0.5).round())
        } else {
            None
        }
    }

    pub(super) fn left_width(input: &TopBarInput, gap: f32) -> f32 {
        let brand_w = if input.shows_brand() { BRAND_ANCHOR_W + gap } else { 0.0 } + COLUMN_FOLD_W;
        let gap = if input.left_win_w > 0.0 { gap } else { 0.0 };
        input.left_win_w + gap + brand_w
    }

    pub(super) fn right_width(
        input: &TopBarInput,
        search_in_right: bool,
        gap: f32,
    ) -> f32 {
        let mut items = 0usize;
        let mut total = 0.0_f32;
        let mut push = |w: f32| {
            if items > 0 {
                total += gap;
            }
            total += w;
            items += 1;
        };
        if search_in_right {
            push(32.0);
        }
        if input.has_update {
            push(32.0);
        }
        // Inbox bell button
        push(32.0);
        if input.right_win_w > 0.0 {
            push(input.right_win_w);
        }
        total
    }

    /// Conservative total horizontal footprint (including outer paddings and minimum inter-group gaps)
    /// used both by the planner and by regression tests to guarantee zero collision at any width.
    #[cfg(test)]
    pub fn estimated_total_width(&self, input: &TopBarInput) -> f32 {
        let (inner_gap, outer_gap) = if self.tight_gaps { (6.0, 8.0) } else { (8.0, 12.0) };
        let search_in_right = matches!(self.search, TopSearchStyle::IconInRight);
        let left_w = Self::left_width(input, inner_gap);
        let right_w = Self::right_width(input, search_in_right, inner_gap);
        let search_center_w = match self.search {
            TopSearchStyle::FullBar { width_px } | TopSearchStyle::CompactBar { width_px } => {
                width_px as f32
            }
            TopSearchStyle::IconInRight | TopSearchStyle::Hidden => 0.0,
        };
        let rec_w = if input.has_rec { Self::REC_PILL_W } else { 0.0 };
        let center_w = match (search_center_w > 0.0, rec_w > 0.0) {
            (true, true) => search_center_w + inner_gap + rec_w,
            (true, false) => search_center_w,
            (false, true) => rec_w,
            (false, false) => 0.0,
        };
        let spacers = if center_w > 0.0 { 2.0 * outer_gap } else { outer_gap };
        input.pad_left + input.pad_right + left_w + center_w + right_w + spacers
    }

    /// Compute a smooth, collision-free layout by shrinking the search bar, then tucking its icon
    /// into the right cluster if a bar no longer fits.
    pub fn compute(input: TopBarInput) -> Self {
        let inner_w = (input.vp_w - input.pad_left - input.pad_right).max(0.0);
        // Scale search width gracefully on wide/ultrawide displays (e.g. 1920-2560px) so the bar
        // stays anchored instead of looking stranded in empty space.
        let ideal_full = (input.vp_w * 0.30).clamp(210.0, 480.0);

        let try_bar = |tight: bool, full: bool| -> Option<Self> {
            let (inner_gap, outer_gap) = if tight { (6.0, 8.0) } else { (8.0, 12.0) };
            let left_w = Self::left_width(&input, inner_gap);
            let right_w = Self::right_width(&input, false, inner_gap);
            let plan = |search| Self { search, tight_gaps: tight };
            if !input.has_search {
                let center_w = if input.has_rec { Self::REC_PILL_W + 2.0 * outer_gap } else { outer_gap };
                return (left_w + right_w + center_w <= inner_w).then(|| plan(TopSearchStyle::Hidden));
            }
            let rec_w = if input.has_rec { Self::REC_PILL_W + inner_gap } else { 0.0 };
            let free_mid = inner_w - left_w - right_w - 2.0 * outer_gap - rec_w;
            if full {
                (free_mid >= Self::FULL_SEARCH_MIN).then(|| {
                    let width_px = free_mid.min(ideal_full).floor().max(Self::FULL_SEARCH_MIN) as u16;
                    plan(TopSearchStyle::FullBar { width_px })
                })
            } else {
                (free_mid >= Self::COMPACT_SEARCH_MIN).then(|| {
                    let width_px = free_mid.min(Self::COMPACT_SEARCH_MAX).floor().max(Self::COMPACT_SEARCH_MIN) as u16;
                    plan(TopSearchStyle::CompactBar { width_px })
                })
            }
        };

        // 1. The full search bar. 2. The compact search pill (« Rechercher… », no Ctrl K chip). 3. The search as an icon
        // among the buttons at the right.
        try_bar(false, true).or_else(|| try_bar(true, false)).unwrap_or(Self {
            search: if input.has_search { TopSearchStyle::IconInRight } else { TopSearchStyle::Hidden },
            tight_gaps: true,
        })
    }
}

/// Slim 40px frameless App Shell top bar (0px layout jitter across every screen):
/// Left: brand mark · Center: true-centered search (Ctrl K) · Right: bell + window buttons.
pub fn render_top_bar(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let left_btn_count = window_buttons_on(BarSide::Left, window, cx).len();
    let right_btn_count = window_buttons_on(BarSide::Right, window, cx).len();
    let left_buttons = render_window_buttons(BarSide::Left, true, w, t, window, cx);
    let right_buttons = render_window_buttons(BarSide::Right, true, w, t, window, cx);
    let rec_pill = render_rec_pill(app, t, cx);
    let vp_w: f32 = window.viewport_size().width.into();
    let has_search = app.active_stream_mode() != Some(crate::ui::stream_view::StreamMode::Fullscreen);
    let has_update = matches!(
        app.update_status,
        UpdateStatus::Ready { .. }
            | UpdateStatus::Downloading { .. }
            | UpdateStatus::Deferred { .. }
            | UpdateStatus::Installing { .. }
            | UpdateStatus::Failed(_)
    );
    // Keep the top bar quiet: Admin lives inside the bottom-left profile menu, and room
    // creation lives on Home (hero launch / live button), server sidebars, and the Ctrl K switcher.
    let pad_left = if MAC { 76.0 } else { 12.0 };
    let pad_right = if WINDOWS { 0.0 } else { 12.0 };
    let left_win_w = window_buttons_width(left_btn_count, WINDOWS);
    let right_win_w = window_buttons_width(right_btn_count, WINDOWS);
    let input = TopBarInput {
        vp_w,
        pad_left,
        pad_right,
        left_win_w,
        right_win_w,
        has_brand: !MAC,
        has_search,
        has_rec: rec_pill.is_some(),
        has_update,
    };
    let layout = TopBarLayout::compute(input);
    let inner_gap_px = if layout.tight_gaps { 6.0 } else { 8.0 };
    let outer_gap_px = if layout.tight_gaps { 8.0 } else { 12.0 };
    let inner_gap = px(inner_gap_px);
    let outer_gap = px(outer_gap_px);

    let brand_anchor = input.shows_brand().then(|| {
        div()
            .id("top-brand-anchor")
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(px(7.))
            .child(brand_svg("rooftop-r-glyph", 15., 15.).text_color(t.c(t.t2)))
            .child(
                div()
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t3))
                    .child("Rooftop"),
            )
    });
    let column_fold = render_column_fold(app, w, t, cx);
    let search_el = render_top_search(app, t, layout.search, cx);
    let (center_search, right_search) = match layout.search {
        TopSearchStyle::IconInRight => (None, search_el),
        _ => (search_el, None),
    };
    let has_center = center_search.is_some() || rec_pill.is_some();
    let update_btn = render_top_update_button(app, w, t, cx);
    let (inbox_unread, inbox_mentions) = app.inbox_unread_counts();
    let badge_unread = if app.store.notify_badges { inbox_unread } else { 0 };
    let badge_mentions = if app.store.notify_badges { inbox_mentions } else { 0 };
    let inbox_total = if badge_mentions > 0 { badge_mentions } else { badge_unread };
    let inbox_open = app.inbox_open;
    let inbox_tip = w.t("Boîte de réception", "Inbox");
    let inbox_btn = div()
        .id("top-inbox")
        .relative()
        .flex_shrink_0()
        .w(px(28.))
        .h(px(28.))
        .rounded(px(8.))
        .when(inbox_open, |el| el.bg(t.c(t.s2)))
        .hover(|s| s.bg(t.c(t.s2)))
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_center()
        .tooltip(super::super::tooltip_pill(inbox_tip.to_string(), t))
        .role(gpui::Role::Button)
        .aria_label(inbox_tip)
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(cx.listener(|this, _, _, cx| {
            this.inbox_open = !this.inbox_open;
            if this.inbox_open {
                let (u, m) = this.inbox_unread_counts();
                this.inbox_tab = super::super::preferred_inbox_tab(this.inbox_tab, u, m);
                this.refresh_inbox_mentions();
                this.clear_hovered_msg();
                this.close_msg_search();
                this.switcher_open = false;
                this.close_menu();
            }
            cx.notify();
        }))
        .child(icon(
            "bell",
            14.5,
            if inbox_open || inbox_total > 0 {
                t.c(t.t1)
            } else {
                t.c(t.t2)
            },
        ))
        .when(inbox_total > 0, |el| {
            let badge_txt = if inbox_total > 99 {
                "99+".to_string()
            } else {
                inbox_total.to_string()
            };
            el.child(
                div()
                    .absolute()
                    .top(px(1.))
                    .right(px(1.))
                    .min_w(px(14.))
                    .h(px(14.))
                    .px(px(3.5))
                    .rounded_full()
                    .bg(if badge_mentions > 0 { t.c(t.red) } else { t.c(t.accent) })
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(9.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(rgb(0xFFFFFF))
                    .child(badge_txt),
            )
        });

    let search_w = match layout.search {
        TopSearchStyle::FullBar { width_px } | TopSearchStyle::CompactBar { width_px } => {
            width_px as f32
        }
        TopSearchStyle::IconInRight | TopSearchStyle::Hidden => 0.0,
    };
    let center_w = match (search_w > 0.0, rec_pill.is_some()) {
        (true, true) => search_w + inner_gap_px + TopBarLayout::REC_PILL_W,
        (true, false) => search_w,
        (false, true) => TopBarLayout::REC_PILL_W,
        (false, false) => 0.0,
    };
    let left_footprint = pad_left + TopBarLayout::left_width(&input, inner_gap_px);
    let right_footprint = pad_right
        + TopBarLayout::right_width(
            &input,
            matches!(layout.search, TopSearchStyle::IconInRight),
            inner_gap_px,
        );
    let abs_center_left = if has_center {
        TopBarLayout::true_center_left(vp_w, left_footprint, right_footprint, center_w, outer_gap_px)
    } else {
        None
    };

    let center_cluster = has_center.then(|| {
        div()
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(inner_gap)
            .children(center_search)
            .children(rec_pill)
    });
    let (inline_center, pinned_center) = match (abs_center_left, center_cluster) {
        (Some(left_px), Some(cluster)) => (
            None,
            Some(
                div()
                    .absolute()
                    .top_0()
                    .bottom_0()
                    .left(px(left_px))
                    .flex()
                    .items_center()
                    .child(cluster),
            ),
        ),
        (_, cluster) => (cluster, None),
    };

    // Left + Center + Right app actions live inside a `.flex_1().min_w_0().overflow_hidden()` shell so
    // OS right-side caption buttons (Windows Close/Max/Min) can never be clipped off-screen even below MIN_WINDOW_W.
    let mut inner = div()
        .flex_1()
        .min_w_0()
        .h_full()
        .overflow_hidden()
        .flex()
        .items_center()
        .child(
            div()
                .flex_shrink_0()
                .h_full()
                .flex()
                .items_center()
                .gap(inner_gap)
                .children(left_buttons)
                .children(brand_anchor)
                .child(column_fold),
        );

    if let Some(cluster) = inline_center {
        inner = inner
            .child(div().flex_1().min_w(outer_gap).h_full())
            .child(cluster)
            .child(div().flex_1().min_w(outer_gap).h_full());
    } else {
        inner = inner.child(div().flex_1().min_w(outer_gap).h_full());
    }

    inner = inner.child(
        div()
            .flex_shrink_0()
            .h_full()
            .flex()
            .items_center()
            .justify_end()
            .gap(inner_gap)
            .children(right_search)
            .children(update_btn)
            .child(inbox_btn),
    );

    let bar = div()
        .id("top-bar-drag")
        .relative()
        .flex_shrink_0()
        .h(px(TOPBAR_H))
        .w_full()
        .overflow_hidden()
        .px_3()
        // Room for the Mac's traffic lights (`html.sober.mac #win:not(.login) .bar { padding-left: 76px }`).
        .when(MAC, |bar| bar.pl(px(76.)))
        .when(WINDOWS, |bar| bar.pr(px(0.)))
        .flex()
        .items_center()
        .when(right_buttons.is_some(), |bar| bar.gap(inner_gap))
        .bg(t.shell_rail_bg())
        .window_control_area(WindowControlArea::Drag)
        .on_mouse_down(MouseButton::Left, move |ev, window, _| {
            if ev.click_count >= 2 {
                window.zoom_window();
            } else {
                window.start_window_move();
            }
        })
        .child(inner)
        .children(right_buttons)
        .children(pinned_center);

    bar
}

/// The button that hides or shows the column of rooms or friends. It never moves; where there is no column to hide,
/// its place stays empty.
fn render_column_fold(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let slot = div().id("top-column-fold").flex_shrink_0().size(px(COLUMN_FOLD_W));
    if !app.column_foldable() {
        return slot.into_any_element();
    }
    let folded = app.column_folded();
    slot.rounded(px(8.))
        .hover(|s| s.bg(t.c(t.s2)))
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_center()
        .tip_button(
            if folded {
                w.t("Afficher la colonne", "Show the sidebar")
            } else {
                w.t("Masquer la colonne", "Hide the sidebar")
            },
            t,
        )
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(cx.listener(move |this, _, _, cx| {
            this.store.column_hidden = !folded;
            this.store.save();
            cx.notify();
        }))
        .child(icon(if folded { "panel-left-open" } else { "panel-left-close" }, 15., t.c(t.t2)))
        .into_any_element()
}

/// Persistent adaptive command bar across every signed-in screen.
pub(super) fn render_top_search(
    app: &RooftopApp,
    t: ThemeTokens,
    style: TopSearchStyle,
    cx: &mut Context<RooftopApp>,
) -> Option<AnyElement> {
    if matches!(style, TopSearchStyle::Hidden) {
        return None;
    }
    let w = Words::new(app.store.lang);
    let full_said = w.t("Rechercher un ami ou un salon…", "Search friends or rooms…");
    let short_said = w.t("Rechercher…", "Search…");
    let open = app.switcher_open;
    let mut el = div()
        .id("top-search")
        .h(px(28.))
        .flex_shrink_0()
        .rounded(px(8.))
        .bg(if open { t.c(t.s2) } else { t.c(t.s1) })
        .border_1()
        .border_color(if open { t.hairline_strong() } else { t.hairline() })
        .hover(|s| s.border_color(t.hairline_strong()))
        .transitions(motion::tr_btn)
        .cursor_pointer()
        .flex()
        .items_center()
        .text_size(crate::theme::fsz(12.5))
        .text_color(t.c(t.t3))
        .tooltip(super::super::tooltip_pill(full_said.to_string(), t))
        .role(gpui::Role::Button)
        .aria_label(full_said)
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(cx.listener(move |this, _, _, cx| {
            this.toggle_switcher(cx);
            cx.notify();
        }));
    el = match style {
        TopSearchStyle::FullBar { width_px } => el
            .w(px(width_px as f32))
            .pl(px(11.))
            .pr(px(6.))
            .gap(px(8.))
            .child(icon("search", 14., t.c(t.t3)))
            .child(div().flex_1().min_w_0().truncate().child(full_said))
            .child(
                div()
                    .flex_shrink_0()
                    .px(px(5.))
                    .py(px(1.5))
                    .rounded(px(5.))
                    .bg(t.c(t.s3))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::MEDIUM)
                    .child(if MAC { "⌘ K" } else { "Ctrl K" }),
            ),
        TopSearchStyle::CompactBar { width_px } => el
            .w(px(width_px as f32))
            .pl(px(10.))
            .pr(px(8.))
            .gap(px(7.))
            .child(icon("search", 14., t.c(t.t3)))
            .child(div().flex_1().min_w_0().truncate().child(short_said)),
        TopSearchStyle::IconInRight => el
            .w(px(28.))
            .justify_center()
            .child(icon("search", 13.5, t.c(t.t3))),
        TopSearchStyle::Hidden => unreachable!(),
    };
    Some(el.into_any_element())
}
