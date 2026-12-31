import XCTest
@testable import RooftopApp

final class SendToTests: XCTestCase {
    private func samplePlaces() -> [SendPlace] {
        [
            SendPlace(
                destination: .direct(targetID: "u1", title: "Alice", isGroup: false),
                name: "Alice",
                sub: "@alice_dev",
                serverSlug: nil,
                searchTerms: ["alice_dev", "@alice_dev", "Direct message"],
                lastAt: 300
            ),
            SendPlace(
                destination: .direct(targetID: "g:team", title: "Core Squad", isGroup: true),
                name: "Core Squad",
                sub: "Bob, Cara",
                serverSlug: nil,
                searchTerms: ["Core Squad", "Group", "Bob", "Cara"],
                group: true,
                lastAt: 500
            ),
            SendPlace(
                destination: .channel(serverURL: "https://studio.rooftop.gg", channelID: "bugs", title: "#bugs"),
                name: "bugs",
                sub: "Studio",
                serverSlug: "studio",
                searchTerms: ["#bugs", "Studio", "studio"],
                lastAt: 450,
                position: 1
            ),
            SendPlace(
                destination: .channel(serverURL: "https://hub.rooftop.gg", channelID: "general", title: "#général"),
                name: "général",
                sub: "Rooftop",
                serverSlug: "hub",
                searchTerms: ["#général", "Rooftop", "hub"],
                lastAt: 100,
                position: 0
            ),
        ]
    }

    func testCrossServerMultiTokenDiacriticAndPrefixSearch() {
        let places = samplePlaces()
        // Multi-token across server name + channel name
        let studioBugs = SendPlace.filtered(places, query: "studio bug", filter: .all)
        XCTAssertEqual(studioBugs.map(\.name), ["bugs"])

        // Leading '#' stripped + diacritic-insensitive
        let general = SendPlace.filtered(places, query: "#general", filter: .all)
        XCTAssertEqual(general.map(\.name), ["général"])

        // Leading '@' matches friend handle
        let alice = SendPlace.filtered(places, query: "@alice_d", filter: .all)
        XCTAssertEqual(alice.map(\.name), ["Alice"])

        // Group member name finds the group
        let groupByMember = SendPlace.filtered(places, query: "bob", filter: .all)
        XCTAssertEqual(groupByMember.map(\.name), ["Core Squad"])

        // Search ignores active server filter so you always find channels on any server
        let globalWhileFiltered = SendPlace.filtered(places, query: "bugs", filter: .server("hub"))
        XCTAssertEqual(globalWhileFiltered.map(\.name), ["bugs"])
    }

    func testUnifiedRecentsAndFilterPillsOrdering() {
        let places = samplePlaces()
        // Unified recents ranks most recent across DMs, groups, AND channels on all servers
        let all = SendPlace.filtered(places, query: "", filter: .all)
        XCTAssertEqual(all.map(\.name), ["Core Squad", "bugs", "Alice", "général"])

        // Direct filter keeps only DMs & groups
        let direct = SendPlace.filtered(places, query: "", filter: .direct)
        XCTAssertEqual(direct.map(\.name), ["Core Squad", "Alice"])

        // Server filter keeps only that server's channels
        let studio = SendPlace.filtered(places, query: "", filter: .server("studio"))
        XCTAssertEqual(studio.map(\.name), ["bugs"])
    }

    func testExactAndPrefixMatchesRankAboveSubstringMatches() {
        let places = [
            SendPlace(destination: .channel(serverURL: "https://a", channelID: "1", title: "#all-bugs"), name: "all-bugs", sub: "A", serverSlug: "a", lastAt: 900),
            SendPlace(destination: .channel(serverURL: "https://a", channelID: "2", title: "#bugs-ios"), name: "bugs-ios", sub: "A", serverSlug: "a", lastAt: 200),
            SendPlace(destination: .channel(serverURL: "https://a", channelID: "3", title: "#bugs"), name: "bugs", sub: "A", serverSlug: "a", lastAt: 100),
        ]
        let ranked = SendPlace.filtered(places, query: "bugs", filter: .all)
        XCTAssertEqual(ranked.map(\.name), ["bugs", "bugs-ios", "all-bugs"])
    }
}
