import XCTest
@testable import RooftopApp

final class RoomSettingsTests: XCTestCase {
    private func sent(_ message: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: message, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }
    private func room(_ more: String = "") throws -> Channel {
        try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"r","name":"général","kind":"text"\#(more)}"#.utf8))
    }

    func testEachChangeIsTheMessageTheServerReads() throws {
        XCTAssertEqual(try sent(ServerChange.renameRoom(id: "r", name: "Raid").message), #"{"id":"r","name":"Raid","op":"rename","t":"channel"}"#)
        XCTAssertEqual(try sent(ServerChange.topic(id: "r", "").message), #"{"channel":"r","t":"topic","topic":""}"#)
        XCTAssertEqual(try sent(ServerChange.roomWho(id: "r", .key).message), #"{"channel":"r","op":"access","t":"role","who":"key"}"#)
        XCTAssertEqual(try sent(ServerChange.unbanFromRoom(id: "r", member: "z").message), #"{"channel":"r","member":"z","op":"unban","t":"room"}"#)
        XCTAssertEqual(try sent(ServerChange.deleteRoom(id: "r").message), #"{"id":"r","op":"delete","t":"channel"}"#)
    }

    func testAChangeIsMadeOnceTheRoomShowsIt() throws {
        func now(_ rooms: Channel...) -> ServerShown { ServerShown(info: ServerInfo(), channels: rooms) }
        let set = try room(#","topic":"Raid ce soir","access":"roles","bans":["z"]"#)
        XCTAssertTrue(ServerChange.renameRoom(id: "r", name: "général").made(in: now(set)))
        XCTAssertFalse(ServerChange.renameRoom(id: "other", name: "général").made(in: now(set)))
        XCTAssertTrue(ServerChange.topic(id: "r", "Raid ce soir").made(in: now(set)))
        XCTAssertTrue(ServerChange.topic(id: "r", "").made(in: now(try room())))
        XCTAssertTrue(ServerChange.roomWho(id: "r", .roles).made(in: now(set)))
        XCTAssertFalse(ServerChange.roomWho(id: "r", .all).made(in: now(set)))
        XCTAssertFalse(ServerChange.unbanFromRoom(id: "r", member: "z").made(in: now(set)))
        XCTAssertTrue(ServerChange.unbanFromRoom(id: "r", member: "z").made(in: now(try room())))
        XCTAssertFalse(ServerChange.deleteRoom(id: "r").made(in: now(set)))
        XCTAssertTrue(ServerChange.deleteRoom(id: "r").made(in: now()))
        // A room gone meanwhile took nothing of what was asked.
        XCTAssertFalse(ServerChange.topic(id: "r", "").made(in: now()))
        XCTAssertFalse(ServerChange.unbanFromRoom(id: "r", member: "z").made(in: now()))
    }

    func testEachPartShowsWithItsRightAlone() throws {
        let info = ServerInfo()
        let member = RoomRights(room: try room(), info: info)
        XCTAssertTrue(member.link)
        XCTAssertFalse(member.rename || member.topic || member.access || member.bans || member.delete || member.elsewhere)
        let writer = RoomRights(room: try room(#","caps":{"edit":true}"#), info: info)
        XCTAssertTrue(writer.topic && writer.elsewhere)
        XCTAssertFalse(writer.rename || writer.delete)
        let reader = RoomRights(room: try room(#","caps":{"manageAccess":true}"#), info: info)
        XCTAssertTrue(reader.access)
        XCTAssertFalse(reader.changeWho || reader.lock)
        let maker = RoomRights(room: try room(#","caps":{"manageAccess":true,"changeAccessMode":true,"lockWithKey":true,"moderate":true,"delete":true,"rename":true}"#), info: info)
        XCTAssertTrue(maker.changeWho && maker.lock && maker.bans && maker.delete && maker.rename)
        // Its members may not invite: who leads it alone has the link.
        XCTAssertFalse(RoomRights(room: try room(#","noInvite":true"#), info: info).link)
        XCTAssertTrue(RoomRights(room: try room(#","noInvite":true,"caps":{"moderate":true}"#), info: info).link)
        // The away room is nobody's to invite to, nor to close.
        var away = ServerInfo()
        away.afkChannelId = "r"
        let afk = RoomRights(room: try room(#","caps":{"manageAccess":true,"moderate":true}"#), info: away)
        XCTAssertFalse(afk.link || afk.access)
    }

    func testTheLinkIsTheWebs() throws {
        XCTAssertEqual(try room().link("https://rooftop.gg/i/guilde"), "https://rooftop.gg/i/guilde#r=r")
        XCTAssertEqual(try room().link("https://rooftop.gg/i/guilde#k1"), "https://rooftop.gg/i/guilde#i=k1&r=r")
        XCTAssertEqual(try room(#","inviteCode":"a/b""#).link("https://rooftop.gg/i/guilde#k1"), "https://rooftop.gg/i/guilde#i=k1&r=r&rk=a%2Fb")
    }

    func testARoomCutForAWhileComesBackToWhatItWas() throws {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let first = RoomPref.set("r", .muted, until: RoomCut.hour.end(start), was: RoomPref(room: "r", notify: .mentions), usual: .all, at: start)
        XCTAssertEqual(first.now(start), .muted)
        XCTAssertEqual(first.cutUntil(start), start.addingTimeInterval(3600))
        XCTAssertEqual(first.now(start.addingTimeInterval(3600)), .mentions)
        XCTAssertNil(first.cutUntil(start.addingTimeInterval(3600)))
        // Cut again while cut: not back to muted.
        let again = RoomPref.set("r", .muted, until: RoomCut.night.end(start), was: first, usual: .all, at: start)
        XCTAssertEqual(again.back, .mentions)
        XCTAssertEqual(RoomPref.set("r", .muted, until: RoomCut.quarter.end(start), was: nil, usual: .mentions, at: start).back, .mentions)
        let forGood = RoomPref.set("r", .all, until: nil, was: first, usual: .all, at: start)
        XCTAssertNil(forGood.until)
        XCTAssertEqual(try sent(HomeSocket.roomPrefMessage(first)), #"{"notify":"muted","room":"r","t":"roompref","until":1003600000}"#)
        XCTAssertEqual(try sent(HomeSocket.roomPrefMessage(forGood)), #"{"notify":"all","room":"r","t":"roompref"}"#)
    }

    func testTomorrowIsTheNextMorningAtEight() throws {
        var paris = Calendar(identifier: .gregorian)
        paris.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Paris"))
        func at(_ day: Int, _ hour: Int) throws -> Date { try XCTUnwrap(paris.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour))) }
        XCTAssertEqual(RoomCut.tomorrow.end(try at(24, 22), paris), try at(25, 8))
        XCTAssertEqual(RoomCut.tomorrow.end(try at(25, 2), paris), try at(25, 8), "the night is still the evening before")
    }

    func testWhatTheAccountSaysOnAnotherDeviceIsRead() async throws {
        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let socket = HomeSocket(api: RooftopAPI(store: SessionStore(defaults: defaults, useKeychain: false)))
        var events = socket.events.makeAsyncIterator()
        _ = socket.handleFrame(Data(#"{"t":"roompref","pref":{"room":"r","pinned":true,"notify":"muted","until":5,"back":"mentions"}}"#.utf8))
        guard case .roomPref(let pref)? = await events.next() else { return XCTFail("not read") }
        XCTAssertEqual(pref, RoomPref(room: "r", notify: .muted, until: 5, back: .mentions))
    }

    func testTheBadgesCountNothingOfAMutedRoom() {
        let reads = ["a": ChannelRead(channel: "a", upTo: 1, unread: 4, tagged: 1), "b": ChannelRead(channel: "b", upTo: 1, unread: 3, tagged: 0), "c": ChannelRead(channel: "c", upTo: 1, unread: 7, tagged: 2)]
        func total(_ modes: [String: RoomNotify]) -> [Int] {
            let counted = AppModel.countedReads(reads) { modes[$0] ?? .all }.values
            return [counted.reduce(0) { $0 + $1.unread }, counted.reduce(0) { $0 + $1.tagged }]
        }
        XCTAssertEqual(total([:]), [14, 3])
        XCTAssertEqual(total(["c": .muted]), [7, 1])
        XCTAssertEqual(total(["b": .muted, "c": .mentions]), [4, 3])
        XCTAssertEqual(total(["a": .mentions, "b": .mentions, "c": .muted]), [1, 1])
    }

    func testThePageIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in ["Room settings", "Topic", "My notifications", "Notify me", "Mute for", "Until tomorrow 8 AM", "Muted until", "Room link", "The whole server", "Chosen roles", "Banned from this room", "Delete this room?", "Voice, reports and webhooks are set on the web or a computer."] {
                XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)")
            }
        }
    }
}
