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
}
