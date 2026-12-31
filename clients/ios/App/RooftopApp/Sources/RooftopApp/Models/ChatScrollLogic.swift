import CoreGraphics
import Foundation

/// Snapshot of the chat `ScrollView` geometry used to track bottom proximity and banner collapse without
/// putting `GeometryReader` / `PreferenceKey` feedback loops inside `LazyVStack`.
struct ChatScrollMetrics: Equatable, Sendable {
    let contentHeight: CGFloat
    let visibleMaxY: CGFloat
    let visibleHeight: CGFloat

    /// Pixels remaining below the currently visible viewport edge.
    var distanceFromBottom: CGFloat {
        guard contentHeight.isFinite, visibleMaxY.isFinite else { return 0 }
        return max(0, contentHeight - visibleMaxY)
    }
}

/// Pure, oscillation-free scroll state transitions for iOS `ChatView`.
enum ChatScrollLogic {
    static let nearBottomThreshold: CGFloat = 80
    static let bannerCollapseDistance: CGFloat = 96
    static let bannerExpandDistance: CGFloat = 20
    /// Minimum overflow beyond the viewport before a room banner is allowed to collapse on scroll.
    static let bannerOverflowFloor: CGFloat = 120
    /// Upper message count bound where a conversation may still be shorter than one viewport.
    static let shortConversationMaxItems: Int = 20

    static func isNearBottom(distanceFromBottom: CGFloat, threshold: CGFloat = nearBottomThreshold) -> Bool {
        guard distanceFromBottom.isFinite else { return false }
        return distanceFromBottom <= threshold
    }

    /// Computes whether the room banner should stay collapsed with hysteresis.
    /// A missing measurement (`nil`, e.g. when a fallback bottom anchor is lazily culled off-screen)
    /// NEVER re-expands a collapsed banner, preventing the banner-height <-> scroll-offset loop.
    /// The overflow floor scales dynamically with `bannerHeight` so even tall or Dynamic Type
    /// banners can never shrink `contentHeight` enough to drop `distanceFromBottom` back below
    /// `bannerExpandDistance` and re-trigger an infinite expand/collapse cycle.
    static func nextBannerCollapsed(
        current: Bool,
        distanceFromBottom: CGFloat?,
        contentHeight: CGFloat,
        visibleHeight: CGFloat,
        bannerHeight: CGFloat = 56
    ) -> Bool {
        guard visibleHeight.isFinite, visibleHeight > 0 else { return current }
        let safeBanner = bannerHeight.isFinite ? max(0, bannerHeight) : 0
        let minOverflow = max(bannerOverflowFloor, safeBanner + bannerCollapseDistance)
        if contentHeight.isFinite, contentHeight > 0, contentHeight <= visibleHeight + minOverflow {
            return false
        }
        guard let distance = distanceFromBottom, distance.isFinite else {
            return current
        }
        if distance > bannerCollapseDistance {
            return true
        }
        if distance < bannerExpandDistance {
            return false
        }
        return current
    }

    /// Quantizes viewport height to whole points and ignores sub-threshold jitter so animations or
    /// fractional safe-area changes never ping-pong `LazyVStack` layout passes.
    static func stabilizedViewportHeight(current: CGFloat, measured: CGFloat, minimumDelta: CGFloat = 2) -> CGFloat {
        guard measured.isFinite, measured > 0 else { return current }
        let floored = floor(measured)
        if current > 0, abs(floored - current) < minimumDelta {
            return current
        }
        return floored
    }

    /// Only short conversations need `minHeight: viewportHeight` bottom alignment; tall rooms skip it
    /// so viewport height shifts never re-invalidate the entire `LazyVStack`.
    static func shouldApplyMinHeight(
        hasAnyMessages: Bool,
        itemCount: Int,
        contentHeight: CGFloat,
        viewportHeight: CGFloat
    ) -> Bool {
        guard hasAnyMessages, viewportHeight > 0, itemCount <= shortConversationMaxItems else { return false }
        if contentHeight.isFinite, contentHeight > 0, contentHeight >= viewportHeight + 40 {
            return false
        }
        return true
    }

    /// Only snap to bottom on outbox courier revisions when this conversation actually has pending
    /// outgoing messages, is already near the bottom, and is not being dragged or jumped.
    static func shouldScrollOnCourierRevision(
        hasHeldForTarget: Bool,
        isNearBottom: Bool,
        suppressBottomSnap: Bool,
        isUserDragging: Bool
    ) -> Bool {
        hasHeldForTarget && isNearBottom && !suppressBottomSnap && !isUserDragging
    }
}
