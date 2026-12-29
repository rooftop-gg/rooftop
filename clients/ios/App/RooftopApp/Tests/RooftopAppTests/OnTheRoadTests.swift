import XCTest
@testable import RooftopApp

/// What a day outside showed: a network that comes and goes, calls that open the app, fingers that scroll.
final class OnTheRoadTests: XCTestCase {
    private func withDefaults(_ body: (UserDefaults) throws -> Void) rethrows {
        let name = "gg.rooftop.road-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        try body(defaults)
    }

    func testTheAccountIsKnownWithoutNetworkUntilOneSignsOut() {
        withDefaults { defaults in
            let store = SessionStore(defaults: defaults, useKeychain: false)
            XCTAssertNil(store.lastAccount)
            store.lastAccount = AccountInfo(signedIn: true, name: "Mia", email: "mia@example.com")
            XCTAssertEqual(SessionStore(defaults: defaults, useKeychain: false).lastAccount?.name, "Mia")
            store.clearAccountData()
            XCTAssertNil(store.lastAccount)
        }
    }

    @MainActor
    func testANewNameIsTheOneKnownAtTheNextStart() {
        withDefaults { defaults in
            let store = SessionStore(defaults: defaults, useKeychain: false)
            let app = AppModel(store: store, identity: .generateEphemeral())
            app.account = AccountInfo(signedIn: true, name: "Mia")
            app.account = AccountInfo(signedIn: true, name: "Mia2")
            XCTAssertEqual(store.lastAccount?.name, "Mia2")
        }
    }

    func testAnAnswerThatComesBeforeAnyoneListensIsKept() async {
        let name = "gg.rooftop.road-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        let socket = HomeSocket(api: RooftopAPI(store: SessionStore(defaults: defaults, useKeychain: false)))
        XCTAssertTrue(socket.handleFrame(Data(#"{"t":"welcome","me":"mia"}"#.utf8)).welcomed)
        var events = socket.events.makeAsyncIterator()
        guard case .connected? = await events.next() else { return XCTFail("lost") }
        guard case .welcome(let welcome)? = await events.next() else { return XCTFail("lost") }
        XCTAssertEqual(welcome.me, "mia")
    }

    func testAPassTurnedDownDoesNotEndTheSession() throws {
        try withDefaults { defaults in
            let store = SessionStore(defaults: defaults, useKeychain: false)
            _ = store.replaceCookieHeader("rooftop_session=abc")
            let api = RooftopAPI(store: store)
            let socket = HomeSocket(api: api)
            let audience = RooftopConfig.audience(of: api.frontURL)
            XCTAssertTrue(store.storePass("old", for: audience, expectedAuth: store.snapshot().authEpoch))
            XCTAssertFalse(socket.handleFrame(Data(#"{"t":"refused"}"#.utf8)).revoked)
            XCTAssertNil(store.cachedPass(for: audience))
            XCTAssertTrue(store.hasSessionCookie)
            XCTAssertTrue(socket.handleFrame(Data(#"{"t":"revoked"}"#.utf8)).revoked)
        }
    }

    func testWritingStaysSaidAsLongAsOneWrites() {
        let start = Date(timeIntervalSince1970: 1_000)
        var typists = Typists()
        typists.heard("Mia", in: "room", now: start)
        typists.heard("Mia", in: "room", now: start + 3)
        XCTAssertEqual(typists.names(now: start + 6), ["room": ["Mia"]])
        XCTAssertEqual(typists.names(now: start + 9), [:])
        typists.heard("Mia", in: "room", now: start + 10)
        typists.sent("Mia", in: "room")
        XCTAssertEqual(typists.names(now: start + 11), [:])
    }

    func testAFingerThatScrollsNeverMovesAMessage() {
        var scroll = MessageDrag()
        scroll.moved(dx: 4, dy: 20, start: 190, direct: false)
        scroll.moved(dx: 80, dy: 30, start: 190, direct: false)
        XCTAssertEqual(scroll.offset, 0)
        var reply = MessageDrag()
        reply.moved(dx: -20, dy: 3, start: 190, direct: false)
        XCTAssertLessThan(reply.offset, 0)
        var back = MessageDrag()
        back.moved(dx: 60, dy: 0, start: 10, direct: true)
        XCTAssertEqual(back.offset, 0)
    }

    func testAServerComesBackAsItWasLeft() {
        func shot(_ name: String) -> SpaceSnapshot {
            SpaceSnapshot(me: "me", info: ServerInfo(name: name), invite: name, channels: [], categories: [],
                          members: [], roles: [], reads: [:], pins: [:])
        }
        var kept = SpaceSnapshots()
        for n in 0...SpaceSnapshots.most { kept.keep(shot("s\(n)"), for: "s\(n)") }
        XCTAssertNil(kept["s0"])
        XCTAssertEqual(kept["s1"]?.invite, "s1")
        kept.forget("s1")
        XCTAssertNil(kept["s1"])
        kept.clear()
        XCTAssertNil(kept["s2"])
    }

    func testACrashSaysWhereItHappened() {
        func nest(_ frames: [(String, Int)]) -> String {
            guard let first = frames.first else { return "" }
            let rest = nest(Array(frames.dropFirst()))
            return #"{"binaryName":"\#(first.0)","offsetIntoBinaryTextSegment":\#(first.1)\#(rest.isEmpty ? "" : #","subFrames":[\#(rest)]"#)}"#
        }
        let crashed = nest([("libsystem_kernel.dylib", 1), ("libswiftCore.dylib", 2), ("UIKitCore", 3), ("Rooftop", 4), ("SwiftUI", 5), ("Rooftop", 6)])
        let tree = #"{"callStacks":[{"threadAttributed":false,"callStackRootFrames":[\#(nest([("Other", 9)]))]},{"threadAttributed":true,"callStackRootFrames":[\#(crashed)]}]}"#
        let said = IosDiagnosticsReporter.crashedFrames(Data(tree.utf8))
        XCTAssertEqual(said, "libsystem_kernel.dylib+1,libswiftCore.dylib+2,Rooftop+4,Rooftop+6")
        XCTAssertTrue(RooftopErrorScrubber.scrub("at=\(said)").contains("Rooftop+4"))
        XCTAssertEqual(IosDiagnosticsReporter.crashedFrames(Data()), "?")
    }
}
