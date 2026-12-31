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

/// Canonical scroll cause shared across all 4 Rooftop clients (`shared/scroll-contract.json`).
public enum ScrollCause: String, Equatable, Sendable {
    case user
    case initialMount = "initial_mount"
    case restore
    case programmatic
    case layoutClamp = "layout_clamp"
}

/// Which scroll-driven side effects are allowed for a given scroll cause.
public struct ScrollCauseGates: Equatable, Sendable {
    public let allowScrollbarReveal: Bool
    public let allowLoadOlder: Bool
    public let allowBannerCollapse: Bool

    public init(allowScrollbarReveal: Bool, allowLoadOlder: Bool, allowBannerCollapse: Bool) {
        self.allowScrollbarReveal = allowScrollbarReveal
        self.allowLoadOlder = allowLoadOlder
        self.allowBannerCollapse = allowBannerCollapse
    }
}

public enum ChatScrollMode: String, Equatable, Sendable {
    case pinnedBottom = "pinned_bottom"
    case anchored
}

public enum IncomingScrollAction: String, Equatable, Sendable {
    case followTail = "follow_tail"
    case none
}

public struct SavedChatScrollState: Equatable, Sendable {
    public let mode: ChatScrollMode
    public let anchorID: Int64?
    public let offsetInItem: CGFloat
    public let scrollTop: CGFloat

    public init(mode: ChatScrollMode, anchorID: Int64? = nil, offsetInItem: CGFloat = 0, scrollTop: CGFloat = 0) {
        self.mode = mode
        self.anchorID = anchorID
        self.offsetInItem = offsetInItem
        self.scrollTop = scrollTop
    }
}

public struct ChatEnterPlan: Equatable, Sendable {
    public let mode: ChatScrollMode
    public let anchorID: Int64?
    public let offsetInItem: CGFloat
    public let scrollTop: CGFloat
    public let animated: Bool
    public let generation: UInt64
    public let shouldFollowOnInit: Bool
}

public struct ResolvedAnchorTarget: Equatable, Sendable {
    public let id: Int64
    public let offsetInItem: CGFloat
}

/// Canonical single-writer viewport scroll session implementing `shared/scroll-contract.json`.
public struct ViewportScrollSession: Sendable {
    public private(set) var activeChatScope: String?
    public private(set) var activeChatGeneration: UInt64 = 0
    public private(set) var activeChatMode: ChatScrollMode = .pinnedBottom
    public private(set) var activeChatAnchorID: Int64?
    public private(set) var activeChatOffsetInItem: CGFloat = 0
    public private(set) var activeChatLastNewestID: Int64 = 0
    public private(set) var activeChatKnownNonces: Set<String> = []
    public private(set) var activeJumpGeneration: UInt64?

    private let maxEntries: Int
    private var chatMemory: [String: SavedChatScrollState] = [:]
    private var chatOrder: [String] = []
    private var surfaceMemory: [String: [String: CGFloat]] = [:]
    private var surfaceOrder: [String: [String]] = [:]
    private var activeSurfaceScope: [String: String] = [:]

    public init(maxEntries: Int = 256) {
        self.maxEntries = max(1, maxEntries)
    }

    @discardableResult
    public mutating func enterChat(
        scope: String,
        newestID: Int64,
        pendingNonces: [String] = []
    ) -> ChatEnterPlan {
        activeChatGeneration &+= 1
        activeChatScope = scope
        activeChatLastNewestID = max(0, newestID)
        activeChatKnownNonces = Set(pendingNonces)
        activeJumpGeneration = nil

        if let saved = chatMemory[scope], saved.mode == .anchored, let anchor = saved.anchorID {
            touchChatOrder(scope)
            activeChatMode = .anchored
            activeChatAnchorID = anchor
            activeChatOffsetInItem = saved.offsetInItem
            return ChatEnterPlan(
                mode: .anchored,
                anchorID: anchor,
                offsetInItem: saved.offsetInItem,
                scrollTop: saved.scrollTop,
                animated: false,
                generation: activeChatGeneration,
                shouldFollowOnInit: false
            )
        }

        activeChatMode = .pinnedBottom
        activeChatAnchorID = nil
        activeChatOffsetInItem = 0
        return ChatEnterPlan(
            mode: .pinnedBottom,
            anchorID: nil,
            offsetInItem: 0,
            scrollTop: 0,
            animated: false,
            generation: activeChatGeneration,
            shouldFollowOnInit: false
        )
    }

    public mutating func recordUserChatScroll(
        scope: String,
        pinnedBottom: Bool,
        anchorID: Int64? = nil,
        offsetInItem: CGFloat = 0,
        scrollTop: CGFloat = 0
    ) {
        let state: SavedChatScrollState = pinnedBottom
            ? SavedChatScrollState(mode: .pinnedBottom)
            : SavedChatScrollState(mode: .anchored, anchorID: anchorID, offsetInItem: offsetInItem, scrollTop: max(0, scrollTop))
        saveChatState(scope: scope, state: state)
        if activeChatScope == scope {
            activeChatMode = state.mode
            activeChatAnchorID = state.anchorID
            activeChatOffsetInItem = state.offsetInItem
        }
    }

    public mutating func onIncomingMessage(
        scope: String,
        newestID: Int64,
        hasNewer: Bool,
        isJumping: Bool,
        isDragging: Bool
    ) -> IncomingScrollAction {
        guard activeChatScope == scope else { return .none }
        let prev = activeChatLastNewestID
        if newestID > activeChatLastNewestID {
            activeChatLastNewestID = newestID
        }
        guard newestID > prev else { return .none }
        guard activeChatMode == .pinnedBottom, !hasNewer, !isJumping, !isDragging else {
            return .none
        }
        return .followTail
    }

    public mutating func onOutboxUpdate(scope: String, pendingNonces: [String]) -> Bool {
        guard activeChatScope == scope else { return false }
        let prev = activeChatKnownNonces
        activeChatKnownNonces = Set(pendingNonces)
        let hasBrandNew = pendingNonces.contains { !prev.contains($0) }
        if hasBrandNew {
            activeChatMode = .pinnedBottom
            activeChatAnchorID = nil
            activeChatOffsetInItem = 0
            saveChatState(scope: scope, state: SavedChatScrollState(mode: .pinnedBottom))
        }
        return hasBrandNew
    }

    @discardableResult
    public mutating func armJump(scope: String) -> UInt64 {
        guard activeChatScope == scope else { return 0 }
        activeJumpGeneration = activeChatGeneration
        return activeChatGeneration
    }

    public func isJumpCurrent(scope: String, generation: UInt64) -> Bool {
        activeChatScope == scope && activeChatGeneration == generation && activeJumpGeneration == generation
    }

    @discardableResult
    public mutating func enterSurface(surface: String, scope: String) -> CGFloat {
        activeSurfaceScope[surface] = scope
        if let saved = surfaceMemory[surface]?[scope] {
            touchSurfaceOrder(surface: surface, scope: scope)
            return saved
        }
        return 0
    }

    public mutating func recordUserSurfaceScroll(surface: String, scope: String, offset: CGFloat) {
        let clamped = max(0, offset.isFinite ? offset : 0)
        var map = surfaceMemory[surface] ?? [:]
        map[scope] = clamped
        surfaceMemory[surface] = map
        touchSurfaceOrder(surface: surface, scope: scope)
        if var order = surfaceOrder[surface], order.count > maxEntries {
            while order.count > maxEntries {
                let evicted = order.removeFirst()
                surfaceMemory[surface]?.removeValue(forKey: evicted)
            }
            surfaceOrder[surface] = order
        }
    }

    public func currentSurfaceOffset(surface: String) -> CGFloat {
        guard let scope = activeSurfaceScope[surface] else { return 0 }
        return surfaceMemory[surface]?[scope] ?? 0
    }

    private mutating func saveChatState(scope: String, state: SavedChatScrollState) {
        chatMemory[scope] = state
        touchChatOrder(scope)
        while chatOrder.count > maxEntries {
            let evicted = chatOrder.removeFirst()
            chatMemory.removeValue(forKey: evicted)
        }
    }

    private mutating func touchChatOrder(_ scope: String) {
        if let idx = chatOrder.firstIndex(of: scope) {
            chatOrder.remove(at: idx)
        }
        chatOrder.append(scope)
    }

    private mutating func touchSurfaceOrder(surface: String, scope: String) {
        var order = surfaceOrder[surface] ?? []
        if let idx = order.firstIndex(of: scope) {
            order.remove(at: idx)
        }
        order.append(scope)
        surfaceOrder[surface] = order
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

    static func scrollCauseGates(cause: ScrollCause) -> ScrollCauseGates {
        let isUser = cause == .user
        return ScrollCauseGates(
            allowScrollbarReveal: isUser,
            allowLoadOlder: isUser,
            allowBannerCollapse: isUser
        )
    }

    /// Resolves a saved message anchor ID against currently visible IDs, falling back to the nearest
    /// surviving neighbor (never jumping to top or bottom when the anchor message was deleted).
    static func resolveAnchorTarget(
        savedID: Int64,
        visibleIDs: [Int64],
        offsetInItem: CGFloat = 0
    ) -> ResolvedAnchorTarget? {
        guard !visibleIDs.isEmpty else { return nil }
        if visibleIDs.contains(savedID) {
            return ResolvedAnchorTarget(id: savedID, offsetInItem: offsetInItem)
        }
        if let next = visibleIDs.first(where: { $0 > savedID }) {
            return ResolvedAnchorTarget(id: next, offsetInItem: 0)
        }
        if let prev = visibleIDs.last(where: { $0 < savedID }) {
            return ResolvedAnchorTarget(id: prev, offsetInItem: 0)
        }
        return nil
    }

    static func shouldScrollOnSubmit(isEditing: Bool) -> Bool {
        !isEditing
    }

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
    /// Before initial scroll settles (`hasSettledInitialScroll == false`), never collapse the banner.
    static func nextBannerCollapsed(
        current: Bool,
        distanceFromBottom: CGFloat?,
        contentHeight: CGFloat,
        visibleHeight: CGFloat,
        bannerHeight: CGFloat = 56,
        hasSettledInitialScroll: Bool = true
    ) -> Bool {
        guard hasSettledInitialScroll else { return false }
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
