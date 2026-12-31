import XCTest
@testable import RooftopApp

final class PlaceDepartureTests: XCTestCase {
    private let guild = SpaceEntry(slug: "guild", name: "Guild")
    private let raid = SpaceEntry(slug: "raid", name: "Raid")

    private func mine(_ spaces: [SpaceEntry], hubLeft: Bool = false) -> PlaceDeparture.Mine {
        PlaceDeparture.Mine(spaces: spaces, hubLeft: hubLeft)
    }

    func testAServerThatWentOffTheListWasLeft() {
        let screen = PlaceDeparture.Screen(slug: "Guild")
        XCTAssertTrue(PlaceDeparture.isLeft(screen, before: mine([guild, raid]), now: mine([raid])))
        XCTAssertTrue(PlaceDeparture.isLeft(screen, before: mine([guild]), now: mine([])))
        XCTAssertFalse(PlaceDeparture.isLeft(screen, before: mine([guild, raid]), now: mine([guild])))
    }

    func testTheHubIsLeftWhenTheHomeSaysSoWhateverTheList() {
        let screen = PlaceDeparture.Screen(slug: "hub")
        XCTAssertTrue(PlaceDeparture.isLeft(screen, before: mine([]), now: mine([guild], hubLeft: true)))
        XCTAssertFalse(PlaceDeparture.isLeft(screen, before: mine([guild]), now: mine([])))
        // Coming back to it: the home still says it left until the hub answers.
        XCTAssertFalse(PlaceDeparture.isLeft(screen, before: mine([], hubLeft: true), now: mine([], hubLeft: true)))
    }

    func testAnyDoubtKeepsTheServerOnScreen() {
        let (before, now) = (mine([guild]), mine([]))
        // The list was never told, or never had it: a public server one only looks at.
        XCTAssertFalse(PlaceDeparture.isLeft(PlaceDeparture.Screen(slug: "guild"), before: mine([]), now: now))
        XCTAssertFalse(PlaceDeparture.isLeft(PlaceDeparture.Screen(slug: ""), before: before, now: now))
        XCTAssertFalse(PlaceDeparture.isLeft(PlaceDeparture.Screen(slug: "guild", isCustom: true), before: before, now: now))
        XCTAssertFalse(PlaceDeparture.isLeft(PlaceDeparture.Screen(slug: "guild", isAwaited: true), before: before, now: now))
        XCTAssertFalse(PlaceDeparture.isLeft(PlaceDeparture.Screen(slug: "guild", inCall: true), before: before, now: now))
        // Those one only talked in leave the list by themselves.
        let recent = SpaceEntry(slug: "guild", name: "Guild", kind: "recent")
        XCTAssertFalse(PlaceDeparture.isLeft(PlaceDeparture.Screen(slug: "guild"), before: mine([recent]), now: now))
    }

    func testAServerJustOpenedOutlivesAnOlderList() {
        let at = Date(timeIntervalSince1970: 1000)
        func isLeft(_ slug: String, homeHeard: Bool, after: TimeInterval) -> Bool {
            let opening = PlaceDeparture.Opening(slug: slug, at: at, homeHeard: homeHeard)
            let screen = PlaceDeparture.Screen(slug: "guild", opening: opening)
            return PlaceDeparture.isLeft(screen, before: mine([guild]), now: mine([]), at: at.addingTimeInterval(after))
        }
        XCTAssertFalse(isLeft("guild", homeHeard: true, after: 2))
        XCTAssertTrue(isLeft("guild", homeHeard: true, after: 60))
        XCTAssertFalse(isLeft("guild", homeHeard: false, after: 60))
        XCTAssertTrue(isLeft("raid", homeHeard: true, after: 2))
    }

    func testTheHubShowsFirstUnlessItWasLeft() {
        XCTAssertEqual(PlaceDeparture.next(["guild", "hub"], hubLeft: false), "hub")
        XCTAssertEqual(PlaceDeparture.next(["guild", "hub", "raid"], hubLeft: true), "guild")
        XCTAssertEqual(PlaceDeparture.next(["guild", "raid"], hubLeft: true, besides: "Guild"), "raid")
        XCTAssertNil(PlaceDeparture.next(["guild"], hubLeft: true, besides: "guild"))
        XCTAssertNil(PlaceDeparture.next([], hubLeft: true))
    }

    func testOnlyAPublicServerOneMayHaveLeftWaitsForTheList() {
        let owned = SpaceEntry(slug: "own", name: "Own", owner: true)
        let closed = SpaceEntry(slug: "closed", name: "Closed", access: "private")
        let spaces = [guild, owned, closed, SpaceEntry(slug: "hub", name: "Rooftop")]
        XCTAssertTrue(PlaceDeparture.waitsForList("guild", spaces))
        for slug in ["own", "closed", "hub", "unknown", ""] { XCTAssertFalse(PlaceDeparture.waitsForList(slug, spaces), slug) }
    }

    // MARK: - Asked before leaving

    private func member(_ more: String) throws -> Member {
        try JSONDecoder().decode(Member.self, from: Data(#"{"id":"m","name":"Mia"\#(more)}"#.utf8))
    }

    func testAnyoneButTheOwnerMayLeave() throws {
        let hub = SpaceEntry(slug: "hub", name: "Rooftop")
        XCTAssertEqual(PlaceDeparture.Ask(hub, me: nil)?.losesRole, false)
        XCTAssertEqual(PlaceDeparture.Ask(hub, me: try member(""))?.losesRole, false)
        for staff in [#","mod":true"#, #","roleIds":["admin"]"#, #","roleIds":["mod"]"#] {
            XCTAssertEqual(PlaceDeparture.Ask(hub, me: try member(staff))?.losesRole, true, staff)
        }
        for owner in [#","admin":true"#, #","platformOwner":true"#, #","roleIds":["owner"]"#] {
            XCTAssertNil(PlaceDeparture.Ask(hub, me: try member(owner)), owner)
        }
        XCTAssertNil(PlaceDeparture.Ask(SpaceEntry(slug: "own", name: "Own", owner: true), me: nil))
        XCTAssertNil(PlaceDeparture.Ask(SpaceEntry(slug: "ext:1", name: "Home"), me: nil))
    }

    func testTheQuestionSaysHowToComeBack() throws {
        let en = L10n(.en)
        let closed = SpaceEntry(slug: "closed", name: "Closed", access: "private")
        let anyone = try XCTUnwrap(PlaceDeparture.Ask(guild, me: nil))
        XCTAssertEqual(anyone.title(en), "Leave Guild?")
        XCTAssertEqual(anyone.words(en), "You'll stop getting its notifications. You can come back anytime.")
        let asked = try XCTUnwrap(PlaceDeparture.Ask(closed, me: try member(#","mod":true"#)))
        XCTAssertEqual(asked.words(en), "You'll stop getting its notifications. You'll need an invite to come back. You'll lose your role.")
        // The hub is anyone's, whatever its card says.
        XCTAssertEqual(PlaceDeparture.Ask(SpaceEntry(slug: "hub", name: "Rooftop", access: "private"), me: nil)?.isPublic, true)
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for ask in [anyone, asked] { XCTAssertNotEqual(ask.words(L10n(lang)), ask.words(en), lang.rawValue) }
        }
    }

    func testARefusalIsSaidInWords() {
        let en = L10n(.en)
        XCTAssertEqual(PlaceDeparture.refusal(RooftopAPIError.serverError("owner"), en), "You cannot leave this server.")
        XCTAssertEqual(PlaceDeparture.refusal(RooftopAPIError.http(500, "Leave failed"), en), "Could not leave this server right now.")
        XCTAssertEqual(PlaceDeparture.refusal(URLError(.timedOut), en), "Could not leave this server right now.")
    }
}
