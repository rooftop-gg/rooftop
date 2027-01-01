import XCTest
@testable import RooftopApp

@MainActor
final class PlaceDepartureScreenTests: XCTestCase {
    private let suite = "rooftop.departure.\(UUID().uuidString)"
    private let hub = RooftopConfig.spaceBaseURL(slug: "hub")
    private let guild = RooftopConfig.spaceBaseURL(slug: "guild")

    override func tearDown() async throws { UserDefaults.standard.removePersistentDomain(forName: suite) }

    /// On the page of the servers, `slug` on screen.
    private func phone(on slug: String, _ spaces: [SpaceEntry], hubLeft: Bool = false) -> AppModel {
        let app = AppModel(store: SessionStore(defaults: UserDefaults(suiteName: suite)!, useKeychain: false), identity: .generateEphemeral())
        app.spaces = spaces
        app.hubLeft = hubLeft
        app.selectedTab = .servers
        app.selectedSpaceSlug = slug
        app.switchDisplayedServerForTesting(serverURL: RooftopConfig.spaceBaseURL(slug: slug), slug: slug)
        return app
    }

    func testTheHubLeftGivesWayToTheNextServerAndStaysLeft() {
        let app = phone(on: "hub", [SpaceEntry(slug: "guild", name: "Guild")])
        app.handlePlaceEvent(.refused(serverURL: hub, reason: "left"))
        XCTAssertTrue(app.hubLeft)
        XCTAssertEqual(app.selectedSpaceSlug, "guild")
        XCTAssertEqual(app.activeServerURL, guild)
        XCTAssertEqual(app.selectedTab, .servers)
        XCTAssertNotNil(app.toastMessage)
        // The same answer again, late: nothing moves.
        app.handlePlaceEvent(.refused(serverURL: hub, reason: "left"))
        XCTAssertEqual(app.selectedSpaceSlug, "guild")
    }

    func testTheHubLeftLeavesTheListAndDiscoverOffersToJoinIt() {
        let app = phone(on: "guild", [SpaceEntry(slug: "hub", name: "Rooftop"), SpaceEntry(slug: "guild", name: "Guild")])
        app.handlePlaceEvent(.refused(serverURL: hub, reason: "left"))
        XCTAssertEqual(app.orderedSpaces.map(\.slug), ["guild"])
        XCTAssertEqual(AddServer.mine(app.spaces, leftOfficial: app.hubLeft), ["guild"])
        XCTAssertNil(app.leaveAsk("hub"))
        XCTAssertEqual(app.selectedSpaceSlug, "guild")
    }

    func testEveryServerOfTheListCanBeLeftButOnesOwn() throws {
        // The home does not always list the hub: it shows all the same, and is left all the same.
        let app = phone(on: "hub", [SpaceEntry(slug: "guild", name: "Guild", access: "private"), SpaceEntry(slug: "own", name: "Own", owner: true)])
        XCTAssertEqual(app.leaveAsk("hub")?.name, "Rooftop")
        XCTAssertEqual(app.leaveAsk("guild")?.isPublic, false)
        XCTAssertNil(app.leaveAsk("own"))
        XCTAssertNil(app.leaveAsk("elsewhere"))
        // Only the hub itself says who owns it.
        app.myMemberID = "me"
        app.members = [try JSONDecoder().decode(Member.self, from: Data(#"{"id":"me","name":"Mia","platformOwner":true}"#.utf8))]
        XCTAssertNil(app.leaveAsk("hub"))
        XCTAssertNotNil(app.leaveAsk("guild"))
    }

    func testTheLastServerLeftShowsTheHomePageThenTheFirstOneJoined() {
        let app = phone(on: "hub", [])
        app.handlePlaceEvent(.refused(serverURL: hub, reason: "left"))
        XCTAssertEqual(app.selectedSpaceSlug, "")
        XCTAssertEqual(app.activeServerURL, "")
        XCTAssertEqual(app.selectedTab, .home)
        app.handleHomeEvent(.spaces(list: [SpaceEntry(slug: "guild", name: "Guild")], order: [], hubLeft: true))
        XCTAssertEqual(app.selectedSpaceSlug, "guild")
    }

    func testAServerLeftElsewhereLeavesTheScreenAndItsRoom() {
        let both = [SpaceEntry(slug: "guild", name: "Guild"), SpaceEntry(slug: "raid", name: "Raid")]
        let app = phone(on: "guild", both, hubLeft: true)
        app.activeChat = .channel(serverURL: guild, channelID: "general", title: "#general")
        app.handleHomeEvent(.spaces(list: [both[1]], order: [], hubLeft: true))
        XCTAssertEqual(app.selectedSpaceSlug, "raid")
        XCTAssertEqual(app.leftServerURL, guild)
        XCTAssertNil(app.activeChat)
    }

    func testAServerNeverListedStaysOnScreen() {
        let app = phone(on: "guild", [])
        app.handleHomeEvent(.spaces(list: [SpaceEntry(slug: "raid", name: "Raid")], order: [], hubLeft: false))
        XCTAssertEqual(app.selectedSpaceSlug, "guild")
        XCTAssertNil(app.leftServerURL)
    }

    func testNoServerOnScreenOpensNoConnectionOnTheWayBack() {
        let app = phone(on: "guild", [])
        defer { app.placeSocket.disconnectAll() }
        app.placeSocket.connect(serverURL: "https://a.rooftop.test", displayName: "Tester", useAccountPass: false)
        app.placeSocket.closeView()
        XCTAssertEqual(app.placeSocket.openConnectionCount, 0)
        app.placeSocket.resumeFromBackground()
        XCTAssertEqual(app.placeSocket.openConnectionCount, 0)
    }

    // MARK: - Back to a public server

    private func welcome(_ spaces: [SpaceEntry], hubLeft: Bool = false) -> HomeSocketEvent {
        .welcome(HomeWelcomePayload(
            me: "mia", friends: [], asks: [], asked: [], blocked: [], dmPrivacy: nil, roomPrefs: [], groups: [], spaces: spaces,
            hubLeft: hubLeft, uploadToken: nil, status: nil, mood: nil, moodEmoji: nil, avatar: nil, devices: [], dmRequests: [],
            inventory: InventorySnapshot(), profiles: [], dmE2ee: [], session: 1, spaceLayout: nil, spaceOrder: []
        ))
    }

    /// Its connection closed in the background. Without a session, coming back to it asks nothing of the network.
    private func parkedPhone() -> AppModel {
        let list = [SpaceEntry(slug: "guild", name: "Guild")]
        let app = phone(on: "guild", list)
        app.handleHomeEvent(welcome(list))
        app.placeSocket.connect(serverURL: guild, displayName: "Mia")
        app.handleScenePhase(.background)
        app.placeSocket.parkViewForBackground()
        return app
    }

    func testAPublicServerComesBackAsSoonAsTheHomeAnswers() {
        let app = parkedPhone()
        defer { app.placeSocket.disconnectAll() }
        app.handleScenePhase(.active)
        XCTAssertTrue(app.placeSocket.isBackgroundParked)
        app.handleHomeEvent(.alive)
        XCTAssertFalse(app.placeSocket.isBackgroundParked)
    }

    func testAPublicServerComesBackWithoutAnAnswerToo() async throws {
        let app = parkedPhone()
        defer { app.placeSocket.disconnectAll() }
        app.handleScenePhase(.active)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertTrue(app.placeSocket.isBackgroundParked)
        try await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertFalse(app.placeSocket.isBackgroundParked)
    }

    func testLeavingTheAppMeanwhileWaitsAnewOnTheWayBack() async throws {
        let app = parkedPhone()
        defer { app.placeSocket.disconnectAll() }
        app.handleScenePhase(.active)
        app.handleScenePhase(.background)
        app.handleHomeEvent(.alive)
        try await Task.sleep(nanoseconds: 2_500_000_000)
        XCTAssertTrue(app.placeSocket.isBackgroundParked)
        app.handleScenePhase(.active)
        XCTAssertTrue(app.placeSocket.isBackgroundParked)
        app.handleHomeEvent(.alive)
        XCTAssertFalse(app.placeSocket.isBackgroundParked)
    }

    func testAPongIsHeard() async {
        let socket = HomeSocket(api: RooftopAPI(store: SessionStore(defaults: UserDefaults(suiteName: suite)!, useKeychain: false)))
        _ = socket.handleFrame(Data(#"{"t":"pong"}"#.utf8))
        var events = socket.events.makeAsyncIterator()
        guard case .alive = await events.next() else { return XCTFail("a pong says that the home lives") }
    }
}
