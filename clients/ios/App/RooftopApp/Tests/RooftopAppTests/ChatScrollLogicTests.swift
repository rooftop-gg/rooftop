import XCTest
@testable import RooftopApp

final class ChatScrollLogicTests: XCTestCase {
    func testNilBottomAnchorNeverReExpandsCollapsedBanner() {
        // When LazyVStack lazily culls BOTTOM_ANCHOR on iOS 16-17, distance is nil (never 0).
        XCTAssertTrue(
            ChatScrollLogic.nextBannerCollapsed(
                current: true,
                distanceFromBottom: nil,
                contentHeight: 2400,
                visibleHeight: 650
            )
        )
        XCTAssertFalse(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: nil,
                contentHeight: 2400,
                visibleHeight: 650
            )
        )
    }

    func testBannerHysteresisAndShortConversationGuard() {
        // Short conversation cannot collapse banner (prevents 56pt height ping-pong).
        XCTAssertFalse(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: 150,
                contentHeight: 700,
                visibleHeight: 650
            )
        )
        // Tall conversation collapses past 96pt, stays collapsed inside [20, 96], expands below 20pt.
        XCTAssertTrue(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: 110,
                contentHeight: 2400,
                visibleHeight: 650
            )
        )
        XCTAssertTrue(
            ChatScrollLogic.nextBannerCollapsed(
                current: true,
                distanceFromBottom: 60,
                contentHeight: 2400,
                visibleHeight: 650
            )
        )
        XCTAssertFalse(
            ChatScrollLogic.nextBannerCollapsed(
                current: true,
                distanceFromBottom: 12,
                contentHeight: 2400,
                visibleHeight: 650
            )
        )
        // Tall dynamic banner (e.g. 180pt) scales the overflow floor dynamically so collapsing can never loop.
        XCTAssertFalse(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: 140,
                contentHeight: 650 + 240,
                visibleHeight: 650,
                bannerHeight: 180
            )
        )
        XCTAssertTrue(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: 140,
                contentHeight: 650 + 320,
                visibleHeight: 650,
                bannerHeight: 180
            )
        )
    }

    func testStabilizedViewportHeightIgnoresSubpixelJitter() {
        XCTAssertEqual(ChatScrollLogic.stabilizedViewportHeight(current: 0, measured: 642.66), 642)
        XCTAssertEqual(ChatScrollLogic.stabilizedViewportHeight(current: 642, measured: 643.4), 642)
        XCTAssertEqual(ChatScrollLogic.stabilizedViewportHeight(current: 642, measured: 645.1), 645)
    }

    func testMinHeightSkippedForTallConversations() {
        XCTAssertTrue(ChatScrollLogic.shouldApplyMinHeight(hasAnyMessages: true, itemCount: 4, contentHeight: 320, viewportHeight: 650))
        XCTAssertFalse(ChatScrollLogic.shouldApplyMinHeight(hasAnyMessages: false, itemCount: 0, contentHeight: 0, viewportHeight: 650))
        XCTAssertFalse(ChatScrollLogic.shouldApplyMinHeight(hasAnyMessages: true, itemCount: 25, contentHeight: 400, viewportHeight: 650))
        XCTAssertFalse(ChatScrollLogic.shouldApplyMinHeight(hasAnyMessages: true, itemCount: 12, contentHeight: 900, viewportHeight: 650))
    }

    func testCourierRevisionScrollRequiresPendingHeldMessagesAndIdleFinger() {
        XCTAssertFalse(ChatScrollLogic.shouldScrollOnCourierRevision(hasHeldForTarget: false, isNearBottom: true, suppressBottomSnap: false, isUserDragging: false))
        XCTAssertFalse(ChatScrollLogic.shouldScrollOnCourierRevision(hasHeldForTarget: true, isNearBottom: true, suppressBottomSnap: false, isUserDragging: true))
        XCTAssertFalse(ChatScrollLogic.shouldScrollOnCourierRevision(hasHeldForTarget: true, isNearBottom: false, suppressBottomSnap: false, isUserDragging: false))
        XCTAssertTrue(ChatScrollLogic.shouldScrollOnCourierRevision(hasHeldForTarget: true, isNearBottom: true, suppressBottomSnap: false, isUserDragging: false))
    }

    func testChatViewAvoidsSizeChangesScrollAnchorLoop() throws {
        let here = URL(fileURLWithPath: #filePath)
        let chatViewURL = here
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Sources/RooftopApp/Views/Chat/ChatView.swift")
        let source = try String(contentsOf: chatViewURL, encoding: .utf8)
        XCTAssertFalse(
            source.contains("for: .sizeChanges"),
            "defaultScrollAnchor(.bottom, for: .sizeChanges) fights LazyVStack height estimation and loops above the composer"
        )
        XCTAssertTrue(
            source.contains("static var defaultValue: CGFloat? = nil"),
            "BottomAnchorMaxYKey must default to nil so lazy culling never resets distance to 0"
        )
    }
}
