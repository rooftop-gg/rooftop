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
}
