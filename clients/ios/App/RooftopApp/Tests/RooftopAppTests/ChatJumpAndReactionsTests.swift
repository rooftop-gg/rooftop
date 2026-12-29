import XCTest
import CoreGraphics
@testable import RooftopApp

final class ChatJumpAndReactionsTests: XCTestCase {

    private func makeChannelMessage(id: Int64, channel: String = "ch-1", text: String) throws -> ChannelMessage {
        let json = #"{"id":\#(id),"channel":"\#(channel)","author":"u1","name":"Ada","text":"\#(text)","at":\#(id * 1000)}"#
        return try JSONDecoder().decode(ChannelMessage.self, from: Data(json.utf8))
    }

    func testWrapMeasureExpandsMultiRowWithoutClippingAtPhoneWidths() {
        // 10 reaction capsules (~52x28pt each) inside an iPhone message column (290pt wide).
        let pills = Array(repeating: CGSize(width: 52, height: 28), count: 10)
        let narrow = Wrap.measure(itemSizes: pills, maxWidth: 290, spacing: 6)

        // 5 pills fit on line 1 (5*52 + 4*6 = 284 <= 290), 5 pills wrap to line 2.
        XCTAssertEqual(narrow.spots.count, 10)
        XCTAssertEqual(narrow.size.height, 28 + 6 + 28, accuracy: 0.5)
        XCTAssertLessThanOrEqual(narrow.size.width, 290.5)
        for (spot, size) in zip(narrow.spots, pills) {
            XCTAssertGreaterThanOrEqual(spot.x, 0)
            XCTAssertGreaterThanOrEqual(spot.y, 0)
            XCTAssertLessThanOrEqual(spot.x + size.width, 290.5, "reaction pill must never clip horizontally")
            XCTAssertLessThanOrEqual(spot.y + size.height, narrow.size.height + 0.5, "reaction pill must never clip vertically")
        }

        // Single-line unbounded measurement must remain strictly shorter than wrapped height.
        let singleLine = Wrap.measure(itemSizes: pills, maxWidth: .greatestFiniteMagnitude, spacing: 6)
        XCTAssertEqual(singleLine.size.height, 28, accuracy: 0.5)
        XCTAssertGreaterThan(narrow.size.height, singleLine.size.height + 20)
    }

    @MainActor
    func testPushRouteCarriesMessageIDAndSetsPendingJumpTarget() {
        let route = AppModel.parsePushRoute("tag:ch-1:4242:https://hub.rooftop.gg")
        XCTAssertEqual(route, .room(channelID: "ch-1", rawBase: "https://hub.rooftop.gg", messageID: 4242))

        let app = AppModel()
        app.homeConnected = true
        app.account.signedIn = true
        app.openPushKey("tag:ch-1:4242:https://hub.rooftop.gg")
        XCTAssertEqual(app.pendingJumpTarget, AppModel.PendingJumpTarget(key: "ch-1", messageID: 4242))
    }

    @MainActor
    func testAroundHistorySetsHasNewerRejectsStaleLatestAndSuppressesLiveAppend() throws {
        let app = AppModel()
        let base = "https://hub.rooftop.gg"
        app.activeServerURL = base
        let dest = ChatDestination.channel(serverURL: base, channelID: "ch-1", title: "#general")

        // Jump to unloaded message 500 -> arms activeChannelAround.
        app.jumpToMessage(in: dest, messageID: 500)

        // Racing latest-page reply (900..905) without 500 must NOT overwrite or clear the jump.
        let latest = try (900...905).map { id in try makeChannelMessage(id: Int64(id), text: "latest \(id)") }
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-1", messages: latest, more: true, before: nil, after: nil, newer: false, around: nil))
        XCTAssertTrue(app.channelMessages["ch-1"]?.isEmpty ?? true, "stale latest page must not overwrite in-flight around jump")

        // Deliver centered around slice (490..510, more: true, newer: true).
        let aroundSlice = try (490...510).map { id in try makeChannelMessage(id: Int64(id), text: "around \(id)") }
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-1", messages: aroundSlice, more: true, before: nil, after: nil, newer: true, around: 500))
        XCTAssertEqual(app.channelMessages["ch-1"]?.count, 21)
        XCTAssertTrue(app.hasNewerMessages(for: dest))
        XCTAssertTrue(app.channelMessages["ch-1"]?.contains(where: { $0.id == 500 }) == true)

        // Incoming live message while viewing an `around` slice must NOT append out-of-order at the end.
        let live = try makeChannelMessage(id: 999, text: "live")
        app.handlePlaceEvent(.message(serverURL: base, message: live))
        XCTAssertFalse(app.channelMessages["ch-1"]?.contains(where: { $0.id == 999 }) == true)

        // Missing around target records channelAroundMiss cleanly.
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-1", messages: [], more: false, before: nil, after: nil, newer: false, around: 777777))
        XCTAssertEqual(app.aroundMissID(for: dest), 777777)
    }

    @MainActor
    func testAroundSliceRejectsNonContiguousFarFutureDeltaAndHandlesLegacyHomeServer() throws {
        let app = AppModel()
        let base = "https://hub.rooftop.gg"
        app.activeServerURL = base
        let chDest = ChatDestination.channel(serverURL: base, channelID: "ch-gap", title: "#gap")

        // Seed initial high watermark (1000) then jump to an old around slice (490..510, newer: true).
        let latest = try (990...1000).map { id in try makeChannelMessage(id: Int64(id), channel: "ch-gap", text: "hi \(id)") }
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-gap", messages: latest, more: true, before: nil, after: nil, newer: false, around: nil))
        let aroundSlice = try (490...510).map { id in try makeChannelMessage(id: Int64(id), channel: "ch-gap", text: "old \(id)") }
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-gap", messages: aroundSlice, more: true, before: nil, after: nil, newer: true, around: 500))
        XCTAssertTrue(app.hasNewerMessages(for: chDest))

        // A stale far-future delta (`after: 1000`) MUST NOT merge onto 490..510 or clear `hasNewer` (would create a permanent 511..1000 gap).
        let farDelta = try [1001, 1002].map { id in try makeChannelMessage(id: Int64(id), channel: "ch-gap", text: "far \(id)") }
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-gap", messages: farDelta, more: true, before: nil, after: 1000, newer: false, around: nil))
        XCTAssertTrue(app.hasNewerMessages(for: chDest), "non-contiguous far-future delta must not clear hasNewer")
        XCTAssertEqual(app.channelMessages["ch-gap"]?.last?.id, 510, "non-contiguous delta must not append across a gap")

        // A contiguous forward page (`after: 510`) merges cleanly.
        let nextPage = try (511...520).map { id in try makeChannelMessage(id: Int64(id), channel: "ch-gap", text: "next \(id)") }
        app.handlePlaceEvent(.history(serverURL: base, channel: "ch-gap", messages: nextPage, more: true, before: nil, after: 510, newer: false, around: nil))
        XCTAssertFalse(app.hasNewerMessages(for: chDest))
        XCTAssertEqual(app.channelMessages["ch-gap"]?.last?.id, 520)

        // Older Home server without `around`: replies with plain `.notes` (around: nil) when no plain open is queued -> accepts latest page & clears jump lock.
        let dmDest = ChatDestination.direct(targetID: "u-legacy", title: "Legacy", isGroup: false)
        app.jumpToMessage(in: dmDest, messageID: 5)
        let dmJson = #"[{"id":90,"from":"u-legacy","text":"latest90","at":90000},{"id":91,"from":"u-legacy","text":"latest91","at":91000}]"#
        let dmNotes = try JSONDecoder().decode([DirectNote].self, from: Data(dmJson.utf8))
        app.handleHomeEvent(.notes(with: "u-legacy", notes: dmNotes, more: true, before: nil, after: nil, newer: false, around: nil))
        XCTAssertEqual(app.dmMessages["u-legacy"]?.map(\.id), [90, 91])
        XCTAssertFalse(app.hasNewerMessages(for: dmDest))

        // Mid-jump disconnect clears in-flight around state so reconnect's latest page is never discarded.
        let dmDrop = ChatDestination.direct(targetID: "u-drop", title: "Drop", isGroup: false)
        app.jumpToMessage(in: dmDrop, messageID: 42)
        app.handleHomeEvent(.disconnected)
        let dropJson = #"[{"id":200,"from":"u-drop","text":"after-drop","at":200000}]"#
        let dropNotes = try JSONDecoder().decode([DirectNote].self, from: Data(dropJson.utf8))
        app.handleHomeEvent(.notes(with: "u-drop", notes: dropNotes, more: false, before: nil, after: nil, newer: false, around: nil))
        XCTAssertEqual(app.dmMessages["u-drop"]?.map(\.id), [200], "latest page after disconnect must not be discarded")
    }
}
