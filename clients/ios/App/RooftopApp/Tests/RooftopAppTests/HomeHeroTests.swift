import XCTest
@testable import RooftopApp

/// The big card of the home, the choices of `splitHeroAndDiscover` in `shared/home-sections.ts`.
final class HomeHeroTests: XCTestCase {
    private func read<T: Decodable>(_ json: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

    private func room(_ id: String, _ count: Int, friends: Int = 0, stream: Bool = false, mine: Bool = false) -> HomeRoom {
        HomeRoom(slug: "den", server: "Den", id: id, textID: id, name: id, count: count, friends: friends, stream: stream, mine: mine)
    }

    private func base(_ slug: String) -> String { "https://\(slug).rooftop.gg" }

    func testOwnRoomThenFriendsNeverStrangers() {
        XCTAssertNil(HomeRoom.hero([room("a", 9, stream: true)]))
        XCTAssertEqual(HomeRoom.hero([room("a", 9, stream: true), room("b", 2, friends: 1)])?.id, "b")
        XCTAssertEqual(HomeRoom.hero([room("b", 5, friends: 3, stream: true), room("c", 1, mine: true)])?.id, "c")
        XCTAssertEqual(HomeRoom.hero([room("b", 2, friends: 1), room("c", 2, friends: 1)])?.id, "b")
    }

    func testTheServerOnScreenTellsItsOwnRooms() throws {
        let den = ServerInfo(name: "Den")
        let channels = [Channel(id: "v1", name: "Lobby", kind: "voice", textId: "t1", topic: "Cats"), Channel(id: "v2", name: "AFK", kind: "voice"), Channel(id: "v3", name: "Empty", kind: "voice")]
        let members: [Member] = try read(#"[{"id":"1","name":"Nana","accountHandle":"Anna","online":true,"voice":{"channel":"v1","muted":false,"deafened":false,"screen":true}},{"id":"2","name":"Bob","online":true,"voice":{"channel":"v2","muted":false,"deafened":false}}]"#)
        let items: [CatchupChannelItem] = try read(#"[{"serverSlug":"den","channelId":"v1","mentions":2,"liveCount":7},{"serverSlug":"pub","channelId":"p1","channelName":"Bar","liveCount":5,"liveMembers":[{"name":"Zoe"}]}]"#)
        let friends: [Person] = try read(#"[{"id":"anna","name":"anna"},{"id":"mia","name":"mia","where":{"base":"https://pub.rooftop.gg","server":"Pub","room":"Bar","roomId":"p1"}}]"#)
        let rooms = HomeRoom.live(slug: "den", server: den, channels: channels, members: members, items: items, friends: friends, base: base, handle: \.accountHandle) { $0 == "pub" && $1 == "p1" }
        XCTAssertEqual(rooms.map(\.id), ["v1", "p1"])
        XCTAssertEqual(rooms.map(\.friends), [1, 1])
        XCTAssertEqual(rooms.map(\.mine), [false, true])
        XCTAssertEqual([rooms[0].topic, rooms[0].textID], ["Cats", "t1"])
        XCTAssertEqual([rooms[0].count, rooms[0].mentions], [1, 2])
        XCTAssertTrue(rooms[0].stream)
        // Before it answers, the catch-up speaks for it.
        XCTAssertEqual(HomeRoom.live(slug: "den", server: nil, channels: channels, members: members, items: items, friends: [], base: base, handle: \.accountHandle) { _, _ in false }[0].count, 7)
        XCTAssertNil(HomeRoom.reuse("Gaming", channels, den))
        XCTAssertEqual(HomeRoom.reuse("lobby", channels, den)?.id, "v1")
    }

    func testAFriendIsKnownByTheirPlaceOrTheirAccountNeverByAName() throws {
        let items: [CatchupChannelItem] = try read(#"[{"serverSlug":"den","channelId":"p1","liveCount":5,"liveMembers":[{"name":"Anna"}]}]"#)
        func friends(_ place: String) throws -> Int {
            let anna: [Person] = try read(#"[{"id":"anna","name":"anna"\#(place)}]"#)
            return HomeRoom.live(slug: "", server: nil, channels: [], members: [], items: items, friends: anna, base: base, handle: { _ in nil }) { _, _ in false }[0].friends
        }
        XCTAssertEqual(try friends(#","where":{"base":"https://den.rooftop.gg/","server":"Den","room":"Bar","roomId":"p1"}"#), 1)
        XCTAssertEqual(try friends(""), 0, "Someone of that name is not that friend")
        XCTAssertEqual(try friends(#","where":{"base":"https://pub.rooftop.gg","server":"Pub","room":"Bar","roomId":"p1"}"#), 0, "A room of the same number on another server")

        let anna: [Person] = try read(#"[{"id":"anna","name":"anna"}]"#)
        func here(_ handle: String) throws -> Int {
            let members: [Member] = try read(#"[{"id":"1","name":"Anna","online":true\#(handle),"voice":{"channel":"v1","muted":false,"deafened":false}}]"#)
            return HomeRoom.live(slug: "den", server: ServerInfo(name: "Den"), channels: [Channel(id: "v1", name: "Lobby", kind: "voice")], members: members, items: [], friends: anna, base: base, handle: \.accountHandle) { _, _ in false }[0].friends
        }
        XCTAssertEqual(try here(""), 0, "A nickname is not an account")
        XCTAssertEqual(try here(#","accountHandle":"ANNA""#), 1)
    }

    func testAVoiceHeardDoesNotWorkTheHomeOutAgain() {
        let kept = HomeKept()
        var made = 0
        func read(_ sources: HomeSources) -> HomeShown {
            kept.read(sources) { made += 1; return HomeShown($0, base: base, handle: { _ in nil }) }
        }
        var sources = HomeSources(slug: "den", friends: [], voiceURL: base("den"), voiceRoom: "v1")
        for _ in 0..<3 { _ = read(sources) }
        XCTAssertEqual(made, 1)
        sources.voiceRoom = "v2"
        _ = read(sources)
        sources.slug = "hub"
        _ = read(sources)
        XCTAssertEqual(made, 3)
    }

    func testACameraOrAVideoWatchedTogetherIsLive() throws {
        func live(_ voice: String, watched: Set<String> = []) throws -> Bool {
            let members: [Member] = try read(#"[{"id":"1","name":"Anna","online":true,"voice":{"channel":"v1","muted":false,"deafened":false\#(voice)}}]"#)
            return HomeRoom.live(slug: "den", server: ServerInfo(name: "Den"), channels: [Channel(id: "v1", name: "Lobby", kind: "voice")], members: members, items: [], friends: [], watched: watched, base: base, handle: { _ in nil }) { _, _ in false }[0].stream
        }
        XCTAssertFalse(try live(""))
        XCTAssertTrue(try live(#","cam":true"#))
        XCTAssertTrue(try live(#","screen":true"#))
        XCTAssertTrue(try live("", watched: ["v1"]))
        XCTAssertFalse(try live("", watched: ["v2"]))
    }

    func testNamesReadAsASentence() {
        XCTAssertEqual(HomeRoom.list([], "and"), "")
        XCTAssertEqual(HomeRoom.list(["Anna"], "and"), "Anna")
        XCTAssertEqual(HomeRoom.list(["Anna", "Theo", "Zoe"], "and"), "Anna, Theo and Zoe")
    }
}
