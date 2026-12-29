import XCTest
@testable import RooftopApp

/// The cases of both phones (shared/home-feed.cases.json), of which this app keeps a copy beside this file.
final class HomeFeedTests: XCTestCase {
    private struct Case: Decodable {
        let what: String
        let friends: [Person], groups: [GroupChat], items: [CatchupChannelItem]
        let voice: [String], online: [String], offline: [String], live: [String], chats: [String], rooms: [String], missed: Int
    }

    func testTheHomeShowsWhatAndroidShows() throws {
        let copy = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("home-feed.cases.json")
        let all = try XCTUnwrap(try JSONDecoder().decode([String: [Case]].self, from: Data(contentsOf: copy))["cases"])
        XCTAssertFalse(all.isEmpty)
        for one in all {
            let feed = HomeFeed(friends: one.friends, groups: one.groups, items: one.items)
            XCTAssertEqual(feed.voice.map(\.id), one.voice, one.what)
            XCTAssertEqual(feed.offline.map(\.id), one.offline, one.what)
            XCTAssertEqual(feed.online.map(\.id), one.online, one.what)
            XCTAssertEqual(feed.live.map(\.channelId), one.live, one.what)
            XCTAssertEqual(feed.chats.map(\.id), one.chats, one.what)
            XCTAssertEqual(feed.rooms.map(\.channelId), one.rooms, one.what)
            XCTAssertEqual(feed.missed, one.missed, one.what)
        }
    }

    func testFilteredRoomsByServerAndUnreadMatchesDesktop() throws {
        let json = """
        [
          {"serverSlug":"squad","serverName":"Squad","channelId":"a","channelName":"general","unread":2,"mentions":1,"lastAt":20,"lastSnippet":"hi"},
          {"serverSlug":"squad","serverName":"Squad","channelId":"b","channelName":"rooftop","unread":0,"mentions":0,"lastAt":15,"lastSnippet":"read"},
          {"serverSlug":"hub","serverName":"Rooftop","channelId":"c","channelName":"lobby","unread":1,"mentions":0,"lastAt":10,"lastMediaKind":"image","lastMediaUrl":"img1"}
        ]
        """
        let items = try JSONDecoder().decode([CatchupChannelItem].self, from: Data(json.utf8))
        let feed = HomeFeed(friends: [], groups: [], items: items)
        XCTAssertEqual(feed.rooms.map(\.channelId), ["a", "b", "c"])
        XCTAssertEqual(feed.filteredRooms(serverSlug: "squad", unreadOnly: false).map(\.channelId), ["a", "b"])
        XCTAssertEqual(feed.filteredRooms(serverSlug: nil, unreadOnly: true).map(\.channelId), ["a", "c"])
        XCTAssertEqual(feed.filteredRooms(serverSlug: "squad", unreadOnly: true).map(\.channelId), ["a"])
        let servers = HomeFeed.serverFilters(servers: [], items: items)
        XCTAssertEqual(servers.map(\.slug), ["squad", "hub"])
        XCTAssertEqual(feed.missedCount(serverSlug: nil), 2)
        XCTAssertEqual(feed.missedCount(serverSlug: "squad"), 1)
        XCTAssertEqual(feed.missedCount(serverSlug: "hub"), 1)

        // Filtering by server MUST happen BEFORE capping to 20 rooms so lower-ranked servers are never hidden.
        var manyJSON: [String] = []
        for i in 1...25 {
            manyJSON.append("{\"serverSlug\":\"alpha\",\"serverName\":\"Alpha\",\"channelId\":\"a\(i)\",\"channelName\":\"ch\(i)\",\"unread\":1,\"mentions\":0,\"lastAt\":\(100 - i),\"lastSnippet\":\"msg\"}")
        }
        manyJSON.append("{\"serverSlug\":\"beta\",\"serverName\":\"Beta\",\"channelId\":\"b1\",\"channelName\":\"updates\",\"unread\":3,\"mentions\":0,\"lastAt\":10,\"lastSnippet\":\"hello\"}")
        let many = try JSONDecoder().decode([CatchupChannelItem].self, from: Data("[\(manyJSON.joined(separator: ","))]".utf8))
        let bigFeed = HomeFeed(friends: [], groups: [], items: many)
        XCTAssertEqual(bigFeed.rooms.count, 20)
        XCTAssertEqual(bigFeed.filteredRooms(serverSlug: "beta", unreadOnly: false).map(\.channelId), ["b1"])
        XCTAssertEqual(bigFeed.missedCount(serverSlug: "beta"), 1)

        // Excluding a server hides it from "All" BEFORE the 20-room cap, while direct server selection still shows it.
        XCTAssertEqual(
            bigFeed.filteredRooms(serverSlug: nil, unreadOnly: false, hiddenServers: ["ALPHA"]).map(\.channelId),
            ["b1"]
        )
        XCTAssertEqual(
            bigFeed.filteredRooms(serverSlug: "alpha", unreadOnly: false, hiddenServers: ["alpha"]).count,
            20
        )
        XCTAssertEqual(bigFeed.missedCount(serverSlug: nil, hiddenServers: ["alpha"]), 1)
        XCTAssertEqual(bigFeed.missedCount(serverSlug: "alpha", hiddenServers: ["alpha"]), 25)

        let bigServers = HomeFeed.serverFilters(servers: [], items: many)
        XCTAssertEqual(HomeFeed.activeHiddenCount(servers: bigServers, hiddenServers: ["alpha", "left-server"]), 1)
    }

    @MainActor
    func testHiddenCatchupServersPersistNormalizeAndBound() {
        let suite = "gg.rooftop.tests.catchup.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        let store = SessionStore(defaults: defaults, useKeychain: false)
        store.homeCatchupHiddenServers = [" Squad ", "squad", "", "Hub"]
        XCTAssertEqual(store.homeCatchupHiddenServers, ["squad", "hub"])

        let overflow = (1...200).map { "srv-\($0)" }
        XCTAssertEqual(SessionStore.normalizeHiddenCatchupServers(overflow).count, SessionStore.maxHiddenCatchupServers)

        let app = AppModel(store: store, identity: .generateEphemeral())
        XCTAssertEqual(app.homeCatchupHiddenServers, Set(["squad", "hub"]))
        app.toggleHomeCatchupServerHidden("HUB")
        XCTAssertEqual(app.homeCatchupHiddenServers, Set(["squad"]))
        XCTAssertEqual(store.homeCatchupHiddenServers, ["squad"])
        app.resetHomeCatchupHiddenServers()
        XCTAssertTrue(app.homeCatchupHiddenServers.isEmpty)
        XCTAssertTrue(store.homeCatchupHiddenServers.isEmpty)
    }

    func testAFriendIsJoinedOnAServerThisAppKnows() {
        let front = "https://new.rooftop.gg"
        let kept = [SavedCustomServer(url: "https://chat.example.org", name: "Home")]
        func slug(_ base: String) -> String? { HomeFeed.slug(at: base, frontURL: front, spaces: [], kept: kept) }
        XCTAssertEqual(slug("https://den.rooftop.gg/"), "den")
        XCTAssertEqual(slug("https://chat.example.org"), kept[0].slug)
        XCTAssertNil(slug("https://den.example.org"))
        XCTAssertNil(slug(""))
    }

    func testAPictureNeverComesFromAnotherSite() throws {
        func at(_ url: String) throws -> String? {
            let item = try JSONDecoder().decode(CatchupChannelItem.self, from: JSONEncoder().encode(["lastMediaUrl": url]))
            return item.picture(base: "https://den.rooftop.gg")?.absoluteString
        }
        XCTAssertEqual(try at("aZ_9-x"), "https://den.rooftop.gg/files/aZ_9-x")
        XCTAssertEqual(try at("https://den.rooftop.gg/files/aZ_9-x"), "https://den.rooftop.gg/files/aZ_9-x")
        XCTAssertEqual(try at("https://new.rooftop.gg/home/files/a1"), "https://new.rooftop.gg/home/files/a1")
        XCTAssertEqual(try at("https://static2.klipy.com/ii/a.gif#320x240"), "https://static2.klipy.com/ii/a.gif")
        for url in [
            "", "http://a.org/a.png", "../secret", "javascript:x", "https://a.org/a.png", "https://media.tenor.com/a.gif",
            "https://static.evil.org/x.klipy.com/a.gif", "https://static.klipy.com.evil.org/a.gif", "https://rooftop.gg.evil.org/files/a",
            "https://evilrooftop.gg/files/a", "https://den.rooftop.gg/files/../x", "https://den.rooftop.gg@evil.org/files/a"
        ] { XCTAssertNil(try at(url)) }
    }
}
