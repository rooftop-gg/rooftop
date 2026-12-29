import XCTest
@testable import RooftopApp

final class RoomAccessTests: XCTestCase {
    private func read<T: Decodable>(_ json: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }
    private func sent(_ change: ServerChange) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: change.message, options: [.sortedKeys]), as: UTF8.self)
    }
    private func room(_ more: String = #","access":"key","inviteCode":"k1","keys":["a","me"]"#) throws -> Channel {
        try read(#"{"id":"r","name":"raid","kind":"text","overrides":[{"targetKind":"role","targetId":"vip","allow":4096,"deny":16}]\#(more)}"#)
    }
    private func roles() throws -> [Role] {
        try read(#"""
        [{"id":"owner","name":"Propriétaire","position":100,"isSystem":true},{"id":"mod","name":"Modérateur","position":60,"perms":4093,"isSystem":true},
         {"id":"vip","name":"VIP","position":20},{"id":"member","name":"Membre","perms":820,"isDefault":true,"isSystem":true}]
        """#)
    }
    private func me(_ role: String = "mod") throws -> Member { try read(#"{"id":"me","name":"Moi","player":true,"roleIds":["\#(role)"]}"#) }

    func testAPrivateRoomIsSeenByTheStaffAndTheRolesTicked() throws {
        let access = RoomAccess(room: try room(), roles: try roles(), me: try me())
        XCTAssertEqual(access.lines.map(\.id), ["mod", "vip", "member"])
        XCTAssertEqual(access.lines.filter { access.holds($0.id, .see) }.map(\.id), ["mod", "vip"])
        XCTAssertFalse(access.holds("vip", .write))
        XCTAssertTrue(access.holds(RoomAccess.guests, .write))
        XCTAssertEqual(access.boxes, [.see, .write])
    }

    func testNobodyChangesTheStaffNorALineAtTheirOwnHeight() throws {
        let roles = try roles()
        XCTAssertTrue(RoomAccess(room: try room(), roles: roles, me: try me()).mayChange("vip", .see))
        XCTAssertFalse(RoomAccess(room: try room(), roles: roles, me: try me()).mayChange("mod", .see))
        XCTAssertFalse(RoomAccess(room: try room(), roles: roles, me: try me("vip")).mayChange("vip", .see))
        XCTAssertFalse(RoomAccess(room: try room(#","owner":"a""#), roles: roles, me: try me()).mayChange("vip", .see))
        XCTAssertFalse(RoomAccess(room: try room(), roles: roles, me: nil).mayChange("vip", .see))
    }

    func testAKeyGoesToAFriendOfTheServerWhoHasNone() throws {
        let members: [Member] = try read(#"""
        [{"id":"a","name":"a","player":true,"accountHandle":"A"},{"id":"b","name":"b","player":true,"accountHandle":"B"},{"id":"c","name":"c","player":true,"accountHandle":"C"},
         {"id":"d","name":"d","player":true,"accountHandle":"D","banned":true},{"id":"me","name":"Moi","player":true,"accountHandle":"me"}]
        """#)
        let access = RoomAccess(room: try room(), roles: try roles(), me: try me())
        XCTAssertEqual(access.keyHolders(members).map(\.id), ["a", "me"])
        XCTAssertEqual(access.mayReceiveKey(members, friends: ["a", "b", "d", "me"]).map(\.id), ["b"])
    }

    func testEachChangeIsTheMessageTheServerReadsMadeOnceTheRoomShowsIt() throws {
        let roles = try roles()
        func now(_ room: Channel) -> ServerShown { ServerShown(info: ServerInfo(), channels: [room], roles: roles) }
        let tick = ServerChange.roomBox(id: "r", line: "member", .see, on: true)
        XCTAssertEqual(try sent(tick), #"{"channel":"r","on":true,"op":"cell","perm":4096,"t":"role","targetId":"member"}"#)
        XCTAssertFalse(tick.made(in: now(try room())))
        XCTAssertTrue(tick.made(in: now(try room(""))))
        let back = ServerChange.roomKey(id: "r", member: "a", given: false)
        XCTAssertEqual(try sent(back), #"{"channel":"r","revoke":"a","t":"roomcfg"}"#)
        XCTAssertEqual(try sent(.roomKey(id: "r", member: "b", given: true)), #"{"channel":"r","grant":"b","t":"roomcfg"}"#)
        XCTAssertFalse(back.made(in: now(try room())))
        XCTAssertTrue(back.made(in: now(try room(#","access":"key","keys":["me"]"#))))
        let link = ServerChange.newRoomLink(id: "r", before: "k1")
        XCTAssertEqual(try sent(link), #"{"channel":"r","rotateKey":true,"t":"roomcfg"}"#)
        XCTAssertFalse(link.made(in: now(try room())))
        XCTAssertTrue(link.made(in: now(try room(#","access":"key","inviteCode":"k2""#))))
    }
}
