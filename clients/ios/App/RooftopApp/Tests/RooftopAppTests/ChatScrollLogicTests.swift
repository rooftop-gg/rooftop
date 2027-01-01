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

    func testBannerDoesNotCollapseBeforeInitialScrollSettles() {
        XCTAssertFalse(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: 240,
                contentHeight: 2400,
                visibleHeight: 650,
                hasSettledInitialScroll: false
            )
        )
        XCTAssertTrue(
            ChatScrollLogic.nextBannerCollapsed(
                current: false,
                distanceFromBottom: 240,
                contentHeight: 2400,
                visibleHeight: 650,
                hasSettledInitialScroll: true
            )
        )
    }

    func testSubmitDraftNeverScrollsWhenEditingExistingMessage() {
        XCTAssertFalse(ChatScrollLogic.shouldScrollOnSubmit(isEditing: true))
        XCTAssertTrue(ChatScrollLogic.shouldScrollOnSubmit(isEditing: false))
    }

    func testSharedScrollContractJsonAllCasesPassOnIosSession() throws {
        let here = URL(fileURLWithPath: #filePath)
        // clients/ios/App/RooftopApp/Tests/RooftopAppTests/ChatScrollLogicTests.swift -> repo root (7 levels up)
        let repoRoot = here
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let contractURL = repoRoot.appendingPathComponent("shared/scroll-contract.json")
        let data = try Data(contentsOf: contractURL)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let cases = try XCTUnwrap(root["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 13)

        for testCase in cases {
            let id = try XCTUnwrap(testCase["id"] as? String)
            let steps = try XCTUnwrap(testCase["steps"] as? [[String: Any]])
            let expected = try XCTUnwrap(testCase["expect"] as? [String: Any])

            var session = ViewportScrollSession()
            var lastPlan: ChatEnterPlan?
            var lastResolved: ResolvedAnchorTarget?
            var lastIncoming: IncomingScrollAction?
            var lastOutboxSnap: Bool?
            var armedScope: String?
            var armedGen: UInt64 = 0
            var lastSurfaceOffset: CGFloat?
            var lastGates: ScrollCauseGates?

            for step in steps {
                let op = try XCTUnwrap(step["op"] as? String)
                switch op {
                case "enter_chat":
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    let newestID = Int64((step["newestId"] as? NSNumber)?.int64Value ?? 0)
                    let nonces = (step["pendingNonces"] as? [String]) ?? []
                    lastPlan = session.enterChat(scope: scope, newestID: newestID, pendingNonces: nonces)
                case "user_scroll_chat":
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    let pinned = (step["pinnedBottom"] as? Bool) ?? false
                    let anchorID = (step["anchorId"] as? NSNumber)?.int64Value
                    let offInItem = CGFloat((step["offsetInItem"] as? NSNumber)?.doubleValue ?? 0)
                    let scrollTop = CGFloat((step["scrollTop"] as? NSNumber)?.doubleValue ?? 0)
                    session.recordUserChatScroll(
                        scope: scope,
                        pinnedBottom: pinned,
                        anchorID: anchorID,
                        offsetInItem: offInItem,
                        scrollTop: scrollTop
                    )
                case "resolve_anchor":
                    let visible = ((step["visibleIds"] as? [NSNumber]) ?? []).map(\.int64Value)
                    let anchorID = try XCTUnwrap(lastPlan?.anchorID)
                    lastResolved = ChatScrollLogic.resolveAnchorTarget(
                        savedID: anchorID,
                        visibleIDs: visible,
                        offsetInItem: lastPlan?.offsetInItem ?? 0
                    )
                case "incoming_message":
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    let newestID = Int64((step["newestId"] as? NSNumber)?.int64Value ?? 0)
                    lastIncoming = session.onIncomingMessage(
                        scope: scope,
                        newestID: newestID,
                        hasNewer: (step["hasNewer"] as? Bool) ?? false,
                        isJumping: (step["isJumping"] as? Bool) ?? false,
                        isDragging: (step["isDragging"] as? Bool) ?? false
                    )
                case "outbox_update":
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    let nonces = (step["pendingNonces"] as? [String]) ?? []
                    lastOutboxSnap = session.onOutboxUpdate(scope: scope, pendingNonces: nonces)
                case "arm_jump":
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    armedScope = scope
                    armedGen = session.armJump(scope: scope)
                case "enter_surface":
                    let surface = try XCTUnwrap(step["surface"] as? String)
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    lastSurfaceOffset = session.enterSurface(surface: surface, scope: scope)
                case "user_scroll_surface":
                    let surface = try XCTUnwrap(step["surface"] as? String)
                    let scope = try XCTUnwrap(step["scope"] as? String)
                    let offset = CGFloat((step["offset"] as? NSNumber)?.doubleValue ?? 0)
                    session.recordUserSurfaceScroll(surface: surface, scope: scope, offset: offset)
                case "assert_surface_offset":
                    let surface = try XCTUnwrap(step["surface"] as? String)
                    let exp = CGFloat((step["expectedOffset"] as? NSNumber)?.doubleValue ?? 0)
                    XCTAssertEqual(session.currentSurfaceOffset(surface: surface), exp, "case \(id)")
                case "check_cause_gates":
                    let causeRaw = try XCTUnwrap(step["cause"] as? String)
                    let cause = try XCTUnwrap(ScrollCause(rawValue: causeRaw))
                    lastGates = ChatScrollLogic.scrollCauseGates(cause: cause)
                default:
                    XCTFail("Unknown scroll contract op \(op) in case \(id)")
                }
            }

            if let mode = expected["mode"] as? String {
                XCTAssertEqual(session.activeChatMode.rawValue, mode, "case \(id) mode")
            }
            if let animated = expected["animated"] as? Bool {
                XCTAssertEqual(lastPlan?.animated, animated, "case \(id) animated")
            }
            if let gen = (expected["generation"] as? NSNumber)?.uint64Value {
                XCTAssertEqual(session.activeChatGeneration, gen, "case \(id) generation")
            }
            if let shouldFollow = expected["shouldFollowOnInit"] as? Bool {
                XCTAssertEqual(lastPlan?.shouldFollowOnInit, shouldFollow, "case \(id) shouldFollowOnInit")
            }
            if let anchor = (expected["anchorId"] as? NSNumber)?.int64Value {
                XCTAssertEqual(lastPlan?.anchorID, anchor, "case \(id) anchorId")
            }
            if let off = (expected["offsetInItem"] as? NSNumber)?.doubleValue {
                XCTAssertEqual(Double(lastPlan?.offsetInItem ?? -1), off, accuracy: 0.01, "case \(id) offsetInItem")
            }
            if let resolvedID = (expected["resolvedId"] as? NSNumber)?.int64Value {
                XCTAssertEqual(lastResolved?.id, resolvedID, "case \(id) resolvedId")
            }
            if let resolvedOff = (expected["resolvedOffsetInItem"] as? NSNumber)?.doubleValue {
                XCTAssertEqual(Double(lastResolved?.offsetInItem ?? -1), resolvedOff, accuracy: 0.01, "case \(id) resolvedOffsetInItem")
            }
            if let action = expected["action"] as? String {
                XCTAssertEqual(lastIncoming?.rawValue, action, "case \(id) incoming action")
            }
            if let outboxSnap = expected["outboxShouldSnap"] as? Bool {
                XCTAssertEqual(lastOutboxSnap, outboxSnap, "case \(id) outboxShouldSnap")
            }
            if let staleAccepted = expected["staleJumpAccepted"] as? Bool, let scope = armedScope {
                XCTAssertEqual(session.isJumpCurrent(scope: scope, generation: armedGen), staleAccepted, "case \(id) staleJumpAccepted")
            }
            if let surfOff = (expected["surfaceOffset"] as? NSNumber)?.doubleValue {
                XCTAssertEqual(Double(lastSurfaceOffset ?? -1), surfOff, accuracy: 0.01, "case \(id) surfaceOffset")
            }
            if let reveal = expected["allowScrollbarReveal"] as? Bool {
                XCTAssertEqual(lastGates?.allowScrollbarReveal, reveal, "case \(id) allowScrollbarReveal")
            }
            if let older = expected["allowLoadOlder"] as? Bool {
                XCTAssertEqual(lastGates?.allowLoadOlder, older, "case \(id) allowLoadOlder")
            }
            if let banner = expected["allowBannerCollapse"] as? Bool {
                XCTAssertEqual(lastGates?.allowBannerCollapse, banner, "case \(id) allowBannerCollapse")
            }
        }
    }

    func testChatViewAvoidsSizeChangesScrollAnchorLoop() throws {
        let here = URL(fileURLWithPath: #filePath)
        let viewsRoot = here
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Sources/RooftopApp/Views")
        let chatViewSource = try String(contentsOf: viewsRoot.appendingPathComponent("Chat/ChatView.swift"), encoding: .utf8)
        XCTAssertFalse(
            chatViewSource.contains("for: .sizeChanges"),
            "defaultScrollAnchor(.bottom, for: .sizeChanges) fights LazyVStack height estimation and loops above the composer"
        )
        XCTAssertTrue(
            chatViewSource.contains("static var defaultValue: CGFloat? = nil"),
            "BottomAnchorMaxYKey must default to nil so lazy culling never resets distance to 0"
        )
        XCTAssertTrue(
            chatViewSource.contains("ChatScrollPhaseModifier"),
            "ChatView must track iOS 18+ scroll phase so isUserDragging never sticks true"
        )
        XCTAssertTrue(
            chatViewSource.contains("hasSettledInitialScroll"),
            "ChatView must gate banner collapse on hasSettledInitialScroll"
        )
        XCTAssertFalse(
            chatViewSource.range(of: #"DispatchQueue\.main\.asyncAfter[\s\S]{0,180}proxy\.scrollTo"#, options: .regularExpression) != nil,
            "ChatView must never use uncancellable DispatchQueue.main.asyncAfter for proxy.scrollTo"
        )

        // All three ChatView navigation hosts must scope ChatView identity with .id(dest.id).
        for rel in ["Home/HomeView.swift", "Messages/MessagesView.swift", "Servers/ServersView.swift"] {
            let src = try String(contentsOf: viewsRoot.appendingPathComponent(rel), encoding: .utf8)
            XCTAssertTrue(
                src.contains("ChatView(destination: dest)") && src.contains(".id(dest.id)"),
                "\(rel) must attach .id(dest.id) to ChatView(destination: dest)"
            )
        }
        let serversSource = try String(contentsOf: viewsRoot.appendingPathComponent("Servers/ServersView.swift"), encoding: .utf8)
        XCTAssertTrue(
            serversSource.contains(".id(app.selectedSpaceSlug)"),
            "ServersView must attach .id(app.selectedSpaceSlug) to its channel ScrollView"
        )
    }

    func testScreenSwitchesNeverBlockMainActorOnDiskIO() throws {
        let here = URL(fileURLWithPath: #filePath)
        let sourcesRoot = here
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Sources/RooftopApp")
        let cacheSrc = try String(contentsOf: sourcesRoot.appendingPathComponent("Core/LocalCacheStore.swift"), encoding: .utf8)
        XCTAssertTrue(cacheSrc.contains("func loadSpaceAsync("), "LocalCacheStore must expose non-blocking loadSpaceAsync")
        XCTAssertTrue(cacheSrc.contains("func loadChannelMessagesAsync("), "LocalCacheStore must expose non-blocking loadChannelMessagesAsync")
        XCTAssertTrue(cacheSrc.contains("func loadDMMessagesAsync("), "LocalCacheStore must expose non-blocking loadDMMessagesAsync")

        let appModelSrc = try String(contentsOf: sourcesRoot.appendingPathComponent("State/AppModel.swift"), encoding: .utf8)
        XCTAssertTrue(appModelSrc.contains("scheduleAsyncSpaceHydrate("), "AppModel.show must hydrate uncached spaces off MainActor")
        XCTAssertTrue(appModelSrc.contains("prewarmRecentCachesAsync("), "AppModel must background-prewarm recent spaces and DMs into RAM")
        XCTAssertTrue(appModelSrc.contains("loadChannelMessagesAsync("), "AppModel channel hydration must use loadChannelMessagesAsync")
        XCTAssertTrue(appModelSrc.contains("loadDMMessagesAsync("), "AppModel DM hydration must use loadDMMessagesAsync")
        XCTAssertFalse(
            appModelSrc.contains("localCache?.loadSpace(serverURL: serverURL)"),
            "AppModel.show(serverURL:) must never block MainActor on synchronous localCache?.loadSpace"
        )

        let rootSrc = try String(contentsOf: sourcesRoot.appendingPathComponent("Views/RootView.swift"), encoding: .utf8)
        XCTAssertTrue(rootSrc.contains("struct RootTopOverlays"), "RootView must isolate top overlays from TabView body")
    }
}
