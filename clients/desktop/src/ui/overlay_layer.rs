//! Canonical window-wide overlay z-order hierarchy for GPUI deferred drawing.
//!
//! GPUI paints every deferred draw strictly after the normal element tree in ascending priority
//! order (and paints tooltips separately after all deferred draws). Registering every floating
//! layer in one shared hierarchy ensures inline helpers (such as message hover reaction toolbars)
//! can never paint above popovers, search, modals, menus, toasts, or startup gates.

use gpui::{AnyElement, App, Bounds, Element, GlobalElementId, InspectorElementId, IntoElement, LayoutId, Pixels, Window};

/// Strictly ascending GPUI deferred draw priorities.
pub(in crate::ui) mod z {
    /// Inline row/rail helpers anchored to scrollable content (message hover actions, rail drop labels).
    pub const INLINE_HOVER: usize = 10;
    /// Composer autocomplete popovers (`@mentions`, `#channels`, `:emoji:`) above chat rows and hover bars.
    pub const COMPOSER_POPOVER: usize = 20;
    /// Persistent non-blocking floating chrome (`in_app_pip`, `sidebar-live-preview`, `dm_dock`, `incoming_ring`).
    pub const FLOATING_CHROME: usize = 30;
    /// Dismissible window-level popovers (`msg_search`, `inbox_popover`, `switcher`).
    pub const POPOVER: usize = 40;
    /// Blocking dialogs and media viewer (`active_modal`, `PickerBoard`, `Viewer`).
    pub const MODAL: usize = 50;
    /// Post-call rating prompt (`rate_card`) above general modals and below context menus.
    pub const RATE_CARD: usize = 55;
    /// Anchored context menus, dropdowns (including inside modals), and pins panel (`open_menu`).
    pub const MENU: usize = 60;
    /// Transient feedback and update toasts (`toasts_box`) visible even while a modal is open.
    pub const TOAST: usize = 70;
    /// Full-window blocking system gates (`startup_update_overlay`).
    pub const SYSTEM_GATE: usize = 80;
}

/// Overlay wrapper that registers `child` in GPUI's priority-ordered deferred draw queue while
/// preserving AccessKit accessibility trees across cached `ViewOutput` idle frames.
pub(in crate::ui) struct OverlayLayer {
    child: Option<AnyElement>,
    priority: usize,
}

impl Element for OverlayLayer {
    type RequestLayoutState = ();
    type PrepaintState = Option<AnyElement>;

    fn id(&self) -> Option<gpui::ElementId> {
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
    ) -> (LayoutId, ()) {
        let layout_id = self.child.as_mut().unwrap().request_layout(window, cx);
        (layout_id, ())
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _request_layout: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> Option<AnyElement> {
        let mut child = self.child.take().unwrap();
        if window.is_a11y_active() {
            // Upstream gpui-ce 0.3.0's `DeferredDraw` does not record or replay `A11yRecording`
            // when its enclosing `View` reuses a cached `ViewOutput` on idle frames, which drops
            // deferred overlays from VoiceOver/NVDA/Orca. Because window-root overlays are also
            // mounted in strict ascending tier order (`FLOATING_CHROME`..=`SYSTEM_GATE`) and
            // foreground overlays suppress background hover bars, prepainting inline while a11y
            // is active preserves both visual stacking and cached-frame accessibility.
            child.prepaint(window, cx);
            Some(child)
        } else {
            let offset = window.element_offset();
            window.defer_draw(child, offset, self.priority, None);
            None
        }
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _request_layout: &mut (),
        prepaint: &mut Option<AnyElement>,
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Some(child) = prepaint.as_mut() {
            child.paint(window, cx);
        }
    }
}

impl IntoElement for OverlayLayer {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

/// Defers `element` into its canonical window-wide overlay tier.
#[inline]
pub(in crate::ui) fn defer(element: impl IntoElement, priority: usize) -> OverlayLayer {
    OverlayLayer {
        child: Some(element.into_any_element()),
        priority,
    }
}

#[cfg(test)]
mod tests {
    use super::z;

    #[test]
    fn overlay_z_order_tiers_are_strictly_ascending() {
        let tiers = [
            z::INLINE_HOVER,
            z::COMPOSER_POPOVER,
            z::FLOATING_CHROME,
            z::POPOVER,
            z::MODAL,
            z::RATE_CARD,
            z::MENU,
            z::TOAST,
            z::SYSTEM_GATE,
        ];
        for pair in tiers.windows(2) {
            assert!(
                pair[0] < pair[1],
                "overlay priority tiers must strictly increase: {} >= {}",
                pair[0],
                pair[1]
            );
        }
    }
}
