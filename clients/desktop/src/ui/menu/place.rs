//! Where a menu opens: beside what was clicked, inside the window, as tall as there is room for.

use gpui::{
    AnyElement, App, Bounds, Display, Element, ElementId, GlobalElementId, InspectorElementId,
    IntoElement, LayoutId, Pixels, Point, Position, Size, Style, Window, canvas, point, prelude::*, px,
};
use std::{cell::{Cell, RefCell}, rc::Rc};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MenuAnchor {
    /// Pointer / right-click coordinates in window space.
    Point(Point<Pixels>),
    /// Trigger element bounding rectangle in window space.
    Rect(Bounds<Pixels>),
}

impl MenuAnchor {
    #[inline]
    fn left(self) -> f32 {
        match self {
            Self::Point(p) => p.x.into(),
            Self::Rect(r) => r.left().into(),
        }
    }
    #[inline]
    fn right(self) -> f32 {
        match self {
            Self::Point(p) => p.x.into(),
            Self::Rect(r) => r.right().into(),
        }
    }
    #[inline]
    fn top(self) -> f32 {
        match self {
            Self::Point(p) => p.y.into(),
            Self::Rect(r) => r.top().into(),
        }
    }
    #[inline]
    fn bottom(self) -> f32 {
        match self {
            Self::Point(p) => p.y.into(),
            Self::Rect(r) => r.bottom().into(),
        }
    }
    #[inline]
    fn gap(self) -> f32 {
        match self {
            Self::Point(_) => 4.0,
            Self::Rect(_) => 6.0,
        }
    }
}

pub type AnchorBoundsSlot = Rc<Cell<Option<Bounds<Pixels>>>>;

#[inline]
pub fn new_anchor_slot() -> AnchorBoundsSlot {
    Rc::new(Cell::new(None))
}

/// Zero-hitbox invisible overlay that captures a button's exact window-space bounds during prepaint
/// so button-triggered menus anchor cleanly outside the trigger without covering it.
pub fn track_anchor_bounds(slot: AnchorBoundsSlot) -> AnyElement {
    canvas(
        move |bounds, _, _| slot.set(Some(bounds)),
        |_, _, _, _| {},
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OverlayCutoutEntry {
    pub bounds: Bounds<Pixels>,
    pub radius: f32,
}

pub type OverlayCutoutCollector = Rc<RefCell<Vec<OverlayCutoutEntry>>>;

#[inline]
pub fn new_overlay_cutout_collector() -> OverlayCutoutCollector {
    Rc::new(RefCell::new(Vec::new()))
}

/// Zero-hitbox invisible child that records a floating GPUI card/popover's exact window-space
/// bounds during prepaint so Windows WebView2 punches a matching `SetWindowRgn` cutout around it.
pub fn track_overlay_cutout(collector: OverlayCutoutCollector, radius: f32) -> AnyElement {
    canvas(
        move |bounds, _, _| {
            collector
                .borrow_mut()
                .push(OverlayCutoutEntry { bounds, radius });
        },
        |_, _, _, _| {},
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

/// Converts window-space floating overlay bounds into stage-local `WebViewCutout` rectangles,
/// skipping any overlay that does not intersect `stage`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn compute_stage_cutouts(
    stage: Bounds<Pixels>,
    entries: &[OverlayCutoutEntry],
) -> Vec<crate::watch::WebViewCutout> {
    let sx = f32::from(stage.origin.x) as f64;
    let sy = f32::from(stage.origin.y) as f64;
    let sw = f32::from(stage.size.width) as f64;
    let sh = f32::from(stage.size.height) as f64;
    if sw <= 0.0 || sh <= 0.0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for entry in entries {
        let ex = f32::from(entry.bounds.origin.x) as f64;
        let ey = f32::from(entry.bounds.origin.y) as f64;
        let ew = f32::from(entry.bounds.size.width) as f64;
        let eh = f32::from(entry.bounds.size.height) as f64;
        if ew <= 0.0 || eh <= 0.0 {
            continue;
        }
        let rx = ex - sx;
        let ry = ey - sy;
        if rx + ew <= 0.0 || ry + eh <= 0.0 || rx >= sw || ry >= sh {
            continue;
        }
        out.push(crate::watch::WebViewCutout {
            x: rx,
            y: ry,
            w: ew,
            h: eh,
            radius: (entry.radius as f64).max(0.0),
        });
    }
    out
}

pub(super) const MENU_MARGIN: f32 = 10.0;
pub(super) const SUBMENU_GAP: f32 = 4.0;
const SUBMENU_CARD_PAD: f32 = 6.0;

/// Compute the maximum scrollable card height before layout.
///
/// Bottom-anchored popovers (`prefer_above` near the bottom edge, such as the voice dock or
/// profile footer) are capped to the room strictly above the trigger so even long audio device
/// lists scroll cleanly instead of spilling downward over the dock or status bar.
pub(super) fn compute_menu_max_height(anchor: MenuAnchor, prefer_above: bool, vp_h: f32) -> f32 {
    let max_vp_h = (vp_h - 2.0 * MENU_MARGIN).max(120.0);
    let gap = anchor.gap();
    let space_above = (anchor.top() - gap - MENU_MARGIN).max(0.0);
    let space_below = (vp_h - (anchor.bottom() + gap) - MENU_MARGIN).max(0.0);

    if prefer_above && space_below < 160.0 && space_above >= 180.0 {
        space_above.min(max_vp_h)
    } else {
        max_vp_h
    }
}

/// Exact post-layout placement matching Electron `src/menu.ts` (`reposition()`):
/// measures the real laid-out card size, flips horizontally/vertically when overflowing,
/// and clamps cleanly inside the viewport with `MENU_MARGIN`.
fn compute_menu_placement(
    anchor: MenuAnchor,
    card_size: Size<Pixels>,
    viewport: Size<Pixels>,
    prefer_above: bool,
) -> (Point<Pixels>, bool) {
    let vp_w: f32 = viewport.width.into();
    let vp_h: f32 = viewport.height.into();
    let w: f32 = card_size.width.into();
    let h: f32 = card_size.height.into();
    let margin = MENU_MARGIN;
    let gap = anchor.gap();

    let mut x = anchor.left();
    if x + w > vp_w - margin {
        x = anchor.right() - w;
    }
    let max_x = (vp_w - w - margin).max(margin);
    x = x.clamp(margin, max_x);

    let above_y = anchor.top() - h - gap;
    let below_y = anchor.bottom() + gap;
    let fits_above = above_y >= margin;
    let fits_below = below_y + h <= vp_h - margin;

    let (raw_y, placed_above) = if prefer_above {
        if fits_above {
            (above_y, true)
        } else if fits_below {
            (below_y, false)
        } else {
            let space_above = anchor.top() - gap - margin;
            let space_below = vp_h - (anchor.bottom() + gap) - margin;
            if space_above >= space_below {
                (above_y, true)
            } else {
                (below_y, false)
            }
        }
    } else if fits_below {
        (below_y, false)
    } else if fits_above {
        (above_y, true)
    } else {
        let space_above = anchor.top() - gap - margin;
        let space_below = vp_h - (anchor.bottom() + gap) - margin;
        if space_above > space_below {
            (above_y, true)
        } else {
            (below_y, false)
        }
    };

    let max_y = (vp_h - h - margin).max(margin);
    let y = raw_y.clamp(margin, max_y);

    (point(px(x.round()), px(y.round())), placed_above)
}

/// Place a desktop cascading submenu card right beside its parent menu card, aligned with the
/// active trigger row. Opens to the right when room allows, flips cleanly to the left near the
/// right viewport edge (e.g. member list), and clamps inside viewport margins.
pub(super) fn compute_submenu_placement(
    parent_bounds: Bounds<Pixels>,
    row_bounds: Bounds<Pixels>,
    sub_size: Size<Pixels>,
    viewport: Size<Pixels>,
) -> (Point<Pixels>, bool) {
    let vp_w: f32 = viewport.width.into();
    let vp_h: f32 = viewport.height.into();
    let sub_w: f32 = sub_size.width.into();
    let sub_h: f32 = sub_size.height.into();
    let p_left: f32 = parent_bounds.left().into();
    let p_right: f32 = parent_bounds.right().into();
    let p_top: f32 = parent_bounds.top().into();
    let p_bottom: f32 = parent_bounds.bottom().into();
    let r_top: f32 = row_bounds.top().into();
    let margin = MENU_MARGIN;

    let right_x = p_right + SUBMENU_GAP;
    let left_x = p_left - SUBMENU_GAP - sub_w;
    let fits_right = right_x + sub_w <= vp_w - margin;
    let fits_left = left_x >= margin;
    let (raw_x, placed_right) = if fits_right {
        (right_x, true)
    } else if fits_left {
        (left_x, false)
    } else {
        let space_right = vp_w - margin - right_x;
        let space_left = p_left - SUBMENU_GAP - margin;
        if space_right >= space_left {
            (right_x, true)
        } else {
            (left_x, false)
        }
    };
    let max_x = (vp_w - sub_w - margin).max(margin);
    let x = raw_x.clamp(margin, max_x);

    // Keep the flyout anchored along the parent card even if a tall parent menu scrolls.
    let clamped_row_top = r_top.clamp(p_top, (p_bottom - 32.0).max(p_top));
    let raw_y = clamped_row_top - SUBMENU_CARD_PAD;
    let max_y = (vp_h - sub_h - margin).max(margin);
    let y = raw_y.clamp(margin, max_y);

    (point(px(x.round()), px(y.round())), placed_right)
}

/// Safe-triangle geometry test: returns true when `pt` lies inside the travel corridor from
/// `origin` (where the pointer left the trigger row) toward the near edge of `flyout`.
/// Keeps diagonal mouse movement across sibling rows from accidentally closing the open flyout.
pub(in crate::ui) fn point_in_submenu_triangle(
    pt: Point<Pixels>,
    origin: Point<Pixels>,
    flyout: Bounds<Pixels>,
) -> bool {
    let px_f: f32 = pt.x.into();
    let py_f: f32 = pt.y.into();
    let ox: f32 = origin.x.into();
    let oy: f32 = origin.y.into();
    let f_left: f32 = flyout.left().into();
    let f_right: f32 = flyout.right().into();
    let f_top: f32 = f32::from(flyout.top()) - 18.0;
    let f_bottom: f32 = f32::from(flyout.bottom()) + 18.0;

    let near_x = if f_left >= ox {
        f_left + 4.0
    } else if f_right <= ox {
        f_right - 4.0
    } else {
        return false;
    };
    if (near_x - ox).abs() < 1.0 {
        return false;
    }
    // Check point-in-triangle (A=origin, B=(near_x, f_top), C=(near_x, f_bottom)).
    let sign = |ax: f32, ay: f32, bx: f32, by: f32, cx: f32, cy: f32| -> f32 {
        (ax - cx) * (by - cy) - (bx - cx) * (ay - cy)
    };
    let d1 = sign(px_f, py_f, ox, oy, near_x, f_top);
    let d2 = sign(px_f, py_f, near_x, f_top, near_x, f_bottom);
    let d3 = sign(px_f, py_f, near_x, f_bottom, ox, oy);
    let has_neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
    let has_pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
    !(has_neg && has_pos)
}

/// Custom GPUI layout element that places a menu card using its exact laid-out bounds
/// (never hardcoded height estimates), then applies `with_element_offset` during prepaint.
pub(super) struct AnchoredMenu {
    pub(super) child: AnyElement,
    pub(super) anchor: MenuAnchor,
    pub(super) prefer_above: bool,
}

impl IntoElement for AnchoredMenu {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for AnchoredMenu {
    type RequestLayoutState = LayoutId;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let child_layout_id = self.child.request_layout(window, cx);
        let style = Style {
            position: Position::Absolute,
            display: Display::Flex,
            ..Style::default()
        };
        let layout_id = window.request_layout(style, [child_layout_id], cx);
        (layout_id, child_layout_id)
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        child_layout_id: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let child_bounds = window.layout_bounds(*child_layout_id);
        let (desired_origin, _placed_above) = compute_menu_placement(
            self.anchor,
            child_bounds.size,
            window.viewport_size(),
            self.prefer_above,
        );
        let offset = desired_origin - bounds.origin;
        let offset = point(offset.x.round(), offset.y.round());
        window.with_element_offset(offset, |window| {
            self.child.prepaint(window, cx);
        });
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        _prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.child.paint(window, cx);
    }
}

/// Custom GPUI layout element that positions a cascading submenu flyout beside the parent card
/// using live same-frame bounds captured by `AnchoredMenu` and the active trigger row.
pub(super) struct AnchoredSubmenu {
    pub(super) child: AnyElement,
    pub(super) parent_bounds: AnchorBoundsSlot,
    pub(super) row_bounds: AnchorBoundsSlot,
    pub(super) fallback_anchor: MenuAnchor,
}

impl IntoElement for AnchoredSubmenu {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for AnchoredSubmenu {
    type RequestLayoutState = LayoutId;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let child_layout_id = self.child.request_layout(window, cx);
        let style = Style {
            position: Position::Absolute,
            display: Display::Flex,
            ..Style::default()
        };
        let layout_id = window.request_layout(style, [child_layout_id], cx);
        (layout_id, child_layout_id)
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        child_layout_id: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let child_bounds = window.layout_bounds(*child_layout_id);
        let viewport = window.viewport_size();
        let desired_origin = if let Some(parent) = self.parent_bounds.get() {
            let row = self.row_bounds.get().unwrap_or(parent);
            compute_submenu_placement(parent, row, child_bounds.size, viewport).0
        } else {
            compute_menu_placement(self.fallback_anchor, child_bounds.size, viewport, false).0
        };
        let offset = desired_origin - bounds.origin;
        let offset = point(offset.x.round(), offset.y.round());
        window.with_element_offset(offset, |window| {
            self.child.prepaint(window, cx);
        });
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        _prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.child.paint(window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;

    fn rect(x: f32, y: f32, w: f32, h: f32) -> MenuAnchor {
        MenuAnchor::Rect(Bounds {
            origin: point(px(x), px(y)),
            size: size(px(w), px(h)),
        })
    }

    #[test]
    fn dock_mic_tall_menu_sits_cleanly_above_dock_without_overlap() {
        let vp = size(px(1200.), px(780.));
        let dock_pill = rect(410., 670., 51., 34.);
        let max_h = compute_menu_max_height(dock_pill, true, 780.);
        assert!((max_h - 654.).abs() < 0.5, "space above dock should be 654px, got {max_h}");

        // Tall 515px DockMic menu fits completely above dock with 6px gap
        let (pos, above) = compute_menu_placement(dock_pill, size(px(256.), px(515.)), vp, true);
        assert!(above);
        assert_eq!(pos.x, px(410.));
        assert_eq!(pos.y, px(149.));
        assert_eq!(f32::from(pos.y) + 515., 664.); // 6px above dock top (670)
    }

    #[test]
    fn dock_mic_extreme_device_list_caps_above_dock_and_never_covers_status_bar() {
        let vp = size(px(1200.), px(780.));
        let dock_pill = rect(410., 670., 51., 34.);
        let max_h = compute_menu_max_height(dock_pill, true, 780.);
        let (pos, above) = compute_menu_placement(dock_pill, size(px(256.), px(max_h)), vp, true);
        assert!(above);
        assert_eq!(pos.y, px(MENU_MARGIN));
        assert!(f32::from(pos.y) + max_h <= 670. - 6. + 0.5);
    }

    #[test]
    fn message_more_button_right_aligns_and_opens_below_when_space_allows() {
        let vp = size(px(1200.), px(780.));
        let more_btn = rect(1129., 482., 22., 22.);
        let (pos, above) = compute_menu_placement(more_btn, size(px(256.), px(180.)), vp, false);
        assert!(!above);
        // Right edge aligns with button right edge (1129 + 22 = 1151 -> left = 895)
        assert_eq!(pos.x, px(895.));
        // Top sits 6px below button bottom (504 + 6 = 510)
        assert_eq!(pos.y, px(510.));
    }

    #[test]
    fn message_more_button_near_bottom_flips_directly_above_with_zero_air_gap() {
        let vp = size(px(1200.), px(780.));
        let more_btn = rect(1129., 640., 22., 22.);
        let (pos, above) = compute_menu_placement(more_btn, size(px(256.), px(180.)), vp, false);
        assert!(above);
        assert_eq!(pos.x, px(895.));
        // Bottom edge sits 6px directly above button top (640 - 6 - 180 = 454)
        assert_eq!(pos.y, px(454.));
    }

    #[test]
    fn right_click_point_flips_left_and_above_near_bottom_right() {
        let vp = size(px(1200.), px(780.));
        let pt = MenuAnchor::Point(point(px(1100.), px(640.)));
        let (pos, above) = compute_menu_placement(pt, size(px(256.), px(180.)), vp, false);
        assert!(above);
        assert_eq!(pos.x, px(1100. - 256.));
        assert_eq!(pos.y, px(640. - 180. - 4.));
    }

    #[test]
    fn prefer_above_near_top_flips_below() {
        let vp = size(px(1200.), px(780.));
        let top_btn = rect(300., 80., 60., 30.);
        let (pos, above) = compute_menu_placement(top_btn, size(px(256.), px(260.)), vp, true);
        assert!(!above);
        assert_eq!(pos.x, px(300.));
        assert_eq!(pos.y, px(116.)); // 80 + 30 + 6
    }

    #[test]
    fn small_window_clamps_inside_margins() {
        let vp = size(px(400.), px(680.));
        let footer = rect(12., 608., 220., 40.);
        let (pos, above) = compute_menu_placement(footer, size(px(272.), px(315.)), vp, true);
        assert!(above);
        assert_eq!(pos.x, px(12.));
        assert_eq!(pos.y, px(287.)); // 608 - 315 - 6
    }

    fn bounds_xywh(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
        Bounds {
            origin: point(px(x), px(y)),
            size: size(px(w), px(h)),
        }
    }

    #[test]
    fn submenu_cascades_right_aligned_with_trigger_row() {
        let vp = size(px(1280.), px(800.));
        let parent = bounds_xywh(240., 160., 272., 340.);
        let row = bounds_xywh(246., 280., 260., 33.);
        let (pos, right) = compute_submenu_placement(parent, row, size(px(248.), px(140.)), vp);
        assert!(right);
        assert_eq!(pos.x, px(240. + 272. + SUBMENU_GAP));
        assert_eq!(pos.y, px(280. - SUBMENU_CARD_PAD));
    }

    #[test]
    fn submenu_near_right_edge_flips_cleanly_to_left_of_parent() {
        let vp = size(px(1280.), px(800.));
        // Member menu opened on right sidebar near x=980
        let parent = bounds_xywh(980., 180., 272., 380.);
        let row = bounds_xywh(986., 340., 260., 33.);
        let (pos, right) = compute_submenu_placement(parent, row, size(px(248.), px(140.)), vp);
        assert!(!right);
        assert_eq!(pos.x, px(980. - SUBMENU_GAP - 248.));
        assert_eq!(pos.y, px(340. - SUBMENU_CARD_PAD));
    }

    #[test]
    fn submenu_near_bottom_edge_clamps_upward_inside_viewport() {
        let vp = size(px(1280.), px(720.));
        let parent = bounds_xywh(300., 340., 272., 360.);
        let row = bounds_xywh(306., 640., 260., 33.);
        let (pos, right) = compute_submenu_placement(parent, row, size(px(248.), px(200.)), vp);
        assert!(right);
        assert_eq!(pos.y, px(720. - 200. - MENU_MARGIN));
    }

    #[test]
    fn safe_triangle_protects_diagonal_travel_both_left_and_right() {
        let origin = point(px(500.), px(300.));
        let flyout_right = bounds_xywh(520., 260., 240., 160.);
        // Moving diagonally down-right toward bottom of right flyout: inside triangle
        assert!(point_in_submenu_triangle(point(px(512.), px(340.)), origin, flyout_right));
        // Moving straight down on parent menu far below flyout: outside triangle
        assert!(!point_in_submenu_triangle(point(px(500.), px(380.)), origin, flyout_right));

        let flyout_left = bounds_xywh(240., 260., 240., 160.);
        // Moving diagonally down-left toward bottom of left flyout: inside triangle
        assert!(point_in_submenu_triangle(point(px(488.), px(340.)), origin, flyout_left));
        // Moving back right away from left flyout: outside triangle
        assert!(!point_in_submenu_triangle(point(px(515.), px(310.)), origin, flyout_left));
    }
}
