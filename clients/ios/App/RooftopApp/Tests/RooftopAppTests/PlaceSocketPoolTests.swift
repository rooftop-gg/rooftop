import XCTest
@testable import RooftopApp

final class PlaceSocketPoolTests: XCTestCase {
    private func makeStore() -> SessionStore {
        let suite = "rooftop.pool.test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        return SessionStore(defaults: defaults, useKeychain: false)
    }

    private func makeManager() -> PlaceSocketManager {
        let api = RooftopAPI(frontURL: "https://new.rooftop.test", store: makeStore())
        let identity = DeviceIdentity.generateEphemeral()
        return PlaceSocketManager(api: api, identity: identity)
    }

    private func decodeJSON<T: Decodable>(_ raw: String, as type: T.Type) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(raw.utf8))
    }

    func testForegroundPoolBoundsLruToMaxConnectionsAndPromotesWarmServers() throws {
        let mgr = makeManager()
        defer { mgr.disconnectAll() }

        let urls = (1...5).map { "https://s\($0).rooftop.test" }
        for u in urls {
            mgr.connect(serverURL: u, displayName: "Tester", useAccountPass: false)
        }

        XCTAssertEqual(mgr.openConnectionCount, PlaceSocketManager.maxForegroundConnections)
        XCTAssertEqual(
            mgr.warmServerURLs,
            ["https://s2.rooftop.test", "https://s3.rooftop.test", "https://s4.rooftop.test"],
            "Oldest server s1 must be evicted when 5th server connects"
        )

        // Switching back to warm s2 promotes s2 to active view and parks s5 at MRU tail without exceeding cap.
        mgr.connect(serverURL: "https://s2.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.openConnectionCount, PlaceSocketManager.maxForegroundConnections)
        XCTAssertEqual(
            mgr.warmServerURLs,
            ["https://s3.rooftop.test", "https://s4.rooftop.test", "https://s5.rooftop.test"]
        )
    }

    func testVoiceConnectionIsNeverEvictedByWarmPoolOverflow() throws {
        let mgr = makeManager()
        defer { mgr.disconnectAll() }

        mgr.connect(serverURL: "https://voice.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.parkVoiceConnection()

        for i in 1...5 {
            mgr.connect(serverURL: "https://browse\(i).rooftop.test", displayName: "Tester", useAccountPass: false)
        }

        // Active (browse5) + voice (voice) + 2 warm (browse3, browse4) = 4 total; voice stays pinned.
        XCTAssertEqual(mgr.openConnectionCount, PlaceSocketManager.maxForegroundConnections)
        XCTAssertEqual(mgr.warmServerURLs, ["https://browse3.rooftop.test", "https://browse4.rooftop.test"])

        // Returning to voice promotes it and moves browse5 into warm pool (now 3 warm + 1 active = 4).
        mgr.connect(serverURL: "https://voice.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.openConnectionCount, PlaceSocketManager.maxForegroundConnections)
        XCTAssertEqual(
            mgr.warmServerURLs,
            ["https://browse3.rooftop.test", "https://browse4.rooftop.test", "https://browse5.rooftop.test"]
        )
    }

    func testBackgroundTransitionClosesWarmAndIdleSocketsWhilePreservingVoice() throws {
        let mgr = makeManager()
        defer { mgr.disconnectAll() }

        mgr.connect(serverURL: "https://a.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.connect(serverURL: "https://b.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.connect(serverURL: "https://c.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.openConnectionCount, 3)

        // Entering background immediately closes all idle warm sockets while leaving active view open for short switch.
        mgr.closeWarmConnectionsForBackground()
        XCTAssertEqual(mgr.warmServerURLs, [])
        XCTAssertEqual(mgr.openConnectionCount, 1)

        // Extended background without voice closes the active view socket too so APNs takes over.
        mgr.parkViewForBackground()
        XCTAssertEqual(mgr.openConnectionCount, 0)
        XCTAssertTrue(mgr.isBackgroundParked)

        // Background network path change nudge MUST be ignored while backgroundParked (P1 #12).
        mgr.nudgeReconnect()
        XCTAssertEqual(mgr.openConnectionCount, 0, "nudgeReconnect must not reopen parked sockets in background")

        // Explicit foreground resume clears backgroundParked and restores active view socket automatically.
        mgr.resumeFromBackground()
        XCTAssertFalse(mgr.isBackgroundParked)
        XCTAssertEqual(mgr.openConnectionCount, 1)

        // With an active voice connection, background parking keeps voice alive while closing warm sockets.
        mgr.parkVoiceConnection()
        mgr.connect(serverURL: "https://d.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.connect(serverURL: "https://e.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.openConnectionCount, 3)
        mgr.parkViewForBackground()
        XCTAssertEqual(mgr.warmServerURLs, [])
        // Voice + active view stay intact when voiceConn is held.
        XCTAssertEqual(mgr.openConnectionCount, 2)
    }

    func testSavedCredentialsDoNotForceReconnectWhenForceReconnectIsFalse() throws {
        let mgr = makeManager()
        defer { mgr.disconnectAll() }

        mgr.connect(serverURL: "https://custom.example.test", displayName: "Tester", invite: "inv-1", password: "pw-1", useAccountPass: false, forceReconnect: false)
        mgr.connect(serverURL: "https://other.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.warmServerURLs, ["https://custom.example.test"])

        // Switching back with saved invite/password and forceReconnect == false promotes the warm socket instead of evicting & cold-connecting.
        mgr.connect(serverURL: "https://custom.example.test", displayName: "Tester", invite: "inv-1", password: "pw-1", useAccountPass: false, forceReconnect: false)
        XCTAssertEqual(mgr.warmServerURLs, ["https://other.rooftop.test"])
        XCTAssertEqual(mgr.openConnectionCount, 2)
    }

    func testEvictAlsoDropsMatchingParkedVoiceConnection() throws {
        let mgr = makeManager()
        defer { mgr.disconnectAll() }

        mgr.connect(serverURL: "https://voice.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.parkVoiceConnection()
        // A nudge between parkVoiceConnection() and the matching connect() must NOT reopen lastViewTarget into viewConn (P2 #27).
        mgr.nudgeReconnect()
        XCTAssertEqual(mgr.openConnectionCount, 1, "nudge during voice parking transition must keep viewConn empty")
        mgr.connect(serverURL: "https://browse.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.openConnectionCount, 2)

        mgr.evict(serverURL: "https://voice.rooftop.test/")
        XCTAssertEqual(mgr.openConnectionCount, 1, "evict must drop matching parked voice socket too")
    }

    func testWarmMessageMentionDetectionMatchesNameReplyAndBroadTags() throws {
        let info = try decodeJSON(#"{"name":"Private","open":false}"#, as: ServerInfo.self)
        let meMember = try decodeJSON(#"{"id":"m-self","name":"Élodie"}"#, as: Member.self)
        let welcome = PlaceWelcomePayload(
            serverURL: "https://s1.rooftop.test",
            me: "m-self",
            info: info,
            channels: [],
            categories: [],
            roles: [],
            members: [meMember],
            emojis: [],
            uploadToken: nil,
            invite: nil,
            staff: false,
            caps: nil
        )
        let direct = try decodeJSON(#"{"id":1,"channel":"c1","author":"m-2","name":"Bob","text":"coucou @elodie !","at":1}"#, as: ChannelMessage.self)
        let broad = try decodeJSON(#"{"id":2,"channel":"c1","author":"m-2","name":"Bob","text":"yo @everyone","at":2}"#, as: ChannelMessage.self)
        let reply = try decodeJSON(#"{"id":3,"channel":"c1","author":"m-2","name":"Bob","text":"ok","at":3,"reply":{"id":0,"author":"m-self","name":"Élodie","text":"hi"}}"#, as: ChannelMessage.self)
        let plain = try decodeJSON(#"{"id":4,"channel":"c1","author":"m-2","name":"Bob","text":"just chatting","at":4}"#, as: ChannelMessage.self)

        XCTAssertTrue(PlaceSocketManager.messageMentionsMe(direct, welcome: welcome))
        XCTAssertTrue(PlaceSocketManager.messageMentionsMe(broad, welcome: welcome))
        XCTAssertTrue(PlaceSocketManager.messageMentionsMe(reply, welcome: welcome))
        XCTAssertFalse(PlaceSocketManager.messageMentionsMe(plain, welcome: welcome))
    }

    @MainActor
    func testAppModelWarmServerSwitchClearsRoomsUpToDate() {
        let app = AppModel(store: makeStore(), identity: .generateEphemeral())
        defer { app.placeSocket.disconnectAll() }

        app.switchDisplayedServerForTesting(serverURL: "https://s1.rooftop.test", slug: "s1", targetAlreadyWarm: false)
        app.roomsUpToDateForTesting = ["ch-1"]
        XCTAssertEqual(app.roomsUpToDateForTesting, ["ch-1"])

        // Warm switch to s2 MUST clear roomsUpToDate so channels fetch missed messages on arrival/return (P0 #2).
        app.switchDisplayedServerForTesting(serverURL: "https://s2.rooftop.test", slug: "s2", targetAlreadyWarm: true)
        XCTAssertTrue(app.roomsUpToDateForTesting.isEmpty, "warm server switch must clear roomsUpToDate")
    }

    func testEvictAndDisconnectAllClearPooledConnections() throws {
        let mgr = makeManager()
        mgr.connect(serverURL: "https://a.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.connect(serverURL: "https://b.rooftop.test", displayName: "Tester", useAccountPass: false)
        mgr.connect(serverURL: "https://c.rooftop.test", displayName: "Tester", useAccountPass: false)
        XCTAssertEqual(mgr.warmServerURLs, ["https://a.rooftop.test", "https://b.rooftop.test"])

        mgr.evict(serverURL: "https://a.rooftop.test/")
        XCTAssertEqual(mgr.warmServerURLs, ["https://b.rooftop.test"])

        mgr.disconnectAll()
        XCTAssertEqual(mgr.openConnectionCount, 0)
        XCTAssertEqual(mgr.warmServerURLs, [])
    }

    func testHostedConnectionWithoutSessionSaysItIsOverInsteadOfGuestFallback() async throws {
        let mgr = makeManager()
        defer { mgr.disconnectAll() }

        let exp = expectation(description: "hosted place without session says it is over")
        let listener = Task {
            for await event in mgr.events {
                if case .refused(let url, let reason) = event,
                   url == "https://hub.rooftop.test",
                   reason == PlaceRefusal.session {
                    exp.fulfill()
                    break
                }
            }
        }
        defer { listener.cancel() }

        mgr.connect(serverURL: "https://hub.rooftop.test", displayName: "", useAccountPass: true)
        await fulfillment(of: [exp], timeout: 2.0)
    }
}
