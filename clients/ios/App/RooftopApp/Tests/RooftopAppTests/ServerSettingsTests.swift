import XCTest
@testable import RooftopApp

final class ServerSettingsTests: XCTestCase {
    private func sent(_ change: ServerChange) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: change.message, options: .sortedKeys), as: UTF8.self)
    }
    private func info(_ json: String) throws -> ServerInfo { try JSONDecoder().decode(ServerInfo.self, from: Data(json.utf8)) }
    private func caps(_ json: String) throws -> PlaceCapabilities { try JSONDecoder().decode(PlaceCapabilities.self, from: Data(json.utf8)) }
    private func members(_ json: String) throws -> [Member] { try JSONDecoder().decode([Member].self, from: Data(json.utf8)) }

    func testEachChangeIsTheMessageTheServerReads() throws {
        XCTAssertEqual(try sent(.name("Guilde")), #"{"name":"Guilde","t":"server"}"#)
        XCTAssertEqual(try sent(.about("")), #"{"about":"","t":"server"}"#)
        XCTAssertEqual(try sent(.rules(["Un", "Deux"])), #"{"rules":["Un","Deux"],"t":"server"}"#)
        XCTAssertEqual(try sent(.access(isPrivate: true)), #"{"access":"private","t":"server"}"#)
        XCTAssertEqual(try sent(.access(isPrivate: false)), #"{"access":"public","t":"server"}"#)
        XCTAssertEqual(try sent(.logo("f1")), #"{"icon":"f1","t":"server"}"#)
        XCTAssertEqual(try sent(.logo(nil)), #"{"icon":null,"t":"server"}"#)
        XCTAssertEqual(try sent(.newLink(before: "a")), #"{"newInvite":true,"t":"server"}"#)
        XCTAssertEqual(try sent(.delete), #"{"remove":true,"t":"server"}"#)
        XCTAssertEqual(try sent(.newCategory("Raid", before: [])), #"{"name":"Raid","op":"create","t":"category"}"#)
        XCTAssertEqual(try sent(.renameCategory(id: "c", name: "Raid")), #"{"id":"c","name":"Raid","op":"rename","t":"category"}"#)
        XCTAssertEqual(try sent(.unban("z")), #"{"member":"z","op":"unban","t":"moderate"}"#)
    }

    func testEachPartShowsWithItsRightAlone() throws {
        let hosted = try info(#"{"name":"Guilde","invitation":true,"removable":true,"access":"private"}"#)
        XCTAssertFalse(ServerRights(caps: nil, info: hosted).any)
        XCTAssertFalse(ServerRights(caps: try caps("{}"), info: hosted).any)
        // Roles alone are set on the web: no empty page for them.
        let roles = ServerRights(caps: try caps(#"{"manageRoles":true}"#), info: hosted)
        XCTAssertTrue(roles.elsewhere)
        XCTAssertFalse(roles.any)
        let server = ServerRights(caps: try caps(#"{"manageServer":true}"#), info: hosted)
        XCTAssertTrue(server.general && server.access && server.resetLink)
        XCTAssertFalse(server.categories || server.bans || server.delete || server.elsewhere)
        let rooms = ServerRights(caps: try caps(#"{"manageChannels":true}"#), info: hosted)
        XCTAssertTrue(rooms.categories)
        XCTAssertFalse(rooms.general || rooms.bans)
        let bans = ServerRights(caps: try caps(#"{"banMembers":true}"#), info: hosted)
        XCTAssertTrue(bans.bans)
        XCTAssertFalse(bans.general || bans.categories)
        // The shared server: neither private nor deleted, and its link has no key.
        let hub = ServerRights(caps: try caps(#"{"manageServer":true,"deleteServer":true}"#), info: try info(#"{"name":"Rooftop","open":true}"#))
        XCTAssertTrue(hub.general)
        XCTAssertFalse(hub.access || hub.resetLink || hub.delete)
        let owner = try caps(#"{"deleteServer":true}"#)
        XCTAssertTrue(ServerRights(caps: owner, info: hosted).delete)
        XCTAssertTrue(ServerRights(caps: owner, info: try info(#"{"name":"a","invitation":true}"#)).delete, "before `removable`, an invitation says it")
        XCTAssertFalse(ServerRights(caps: owner, info: try info(#"{"name":"a","invitation":true,"removable":false}"#)).delete)
        // Self-hosted VPS section shows strictly on standalone servers for the owner.
        let standalone = try info(#"{"name":"MyVPS","standalone":true}"#)
        XCTAssertTrue(ServerRights(caps: nil, info: standalone, isOwner: true).hosting)
        XCTAssertTrue(ServerRights(caps: nil, info: standalone, isOwner: true).any)
        XCTAssertFalse(ServerRights(caps: owner, info: standalone, isOwner: false).hosting)
        XCTAssertFalse(ServerRights(caps: owner, info: hosted, isOwner: true).hosting)
    }

    func testHostingSnapshotDecodesServerPayload() throws {
        // Exact canonical wire shape returned by `server/host/hosting.ts` (`shared/protocol/rooms.ts`).
        let raw = #"{"version":"3514","url":"https://chat.example.com","upgradeCommand":"cd ~/rooftop && docker compose pull && docker compose up -d","authMethods":{"emailCode":true,"emailPassword":true,"passkey":true,"source":"admin"},"smtp":{"configured":true,"source":"admin","host":"smtp.example.com","port":587,"secure":false,"user":"u","hasPass":true,"from":"Rooftop <noreply@example.com>"},"health":{"online":2,"voice":1,"streaming":0,"accounts":4,"voiceReady":true,"voiceNodes":[{"id":"local","label":"Local","up":true,"latencyMs":12,"rooms":1,"participants":1}]},"accounts":[{"id":"r-owner-1","name":"Alex","email":"alex@example.com","createdAt":1700000000000,"role":"owner","banned":false,"online":true}]}"#
        let snap = try JSONDecoder().decode(HostingSnapshot.self, from: Data(raw.utf8))
        XCTAssertEqual(snap.version, "3514")
        XCTAssertEqual(snap.url, "https://chat.example.com")
        XCTAssertTrue(snap.authMethods.emailPassword)
        XCTAssertTrue(snap.authMethods.emailCode)
        XCTAssertEqual(snap.smtp.port, 587)
        XCTAssertFalse(snap.smtp.secure)
        XCTAssertTrue(snap.smtp.hasPass)
        XCTAssertTrue(snap.health.voiceReady)
        XCTAssertEqual(snap.accounts.first?.role, "owner")
    }

    func testPrivateIsReadAsTheWebReadsIt() throws {
        XCTAssertTrue(try info(#"{"name":"a","access":"private"}"#).isPrivate)
        XCTAssertFalse(try info(#"{"name":"a","access":"public","invitation":true}"#).isPrivate)
        XCTAssertTrue(try info(#"{"name":"a","invitation":true}"#).isPrivate)
        XCTAssertFalse(try info(#"{"name":"a"}"#).isPrivate)
    }

    func testWhatIsWrittenIsCutAsTheServerKeepsIt() {
        XCTAssertEqual(ServerText.oneLine("  La \n Guilde ", ServerText.nameMax), "La Guilde")
        // Never through an emoji: the server would keep another text, and the change would never show as made.
        let long = String(repeating: "a", count: 31)
        XCTAssertEqual(ServerText.oneLine(long + "😀", ServerText.nameMax), long)
        XCTAssertEqual(ServerText.rules("Un\n\n  Deux   trois \n"), ["Un", "Deux trois"])
        XCTAssertEqual(ServerText.rules((1...14).map(String.init).joined(separator: "\n")).count, 10)
    }

    func testAChangeIsMadeOnceTheServerShowsItNotBefore() {
        var answers: [ServerAnswer] = []
        var wait = ServerChangeWait()
        XCTAssertTrue(wait.ask("a", .name("Neuf")) { answers.append($0) })
        XCTAssertFalse(wait.ask("a", .about("x")) { answers.append($0) }, "one at a time")
        wait.shown("a", ServerShown(info: ServerInfo(name: "Vieux")))
        wait.shown("b", ServerShown(info: ServerInfo(name: "Neuf")))
        XCTAssertEqual(answers, [])
        wait.shown("a", ServerShown(info: ServerInfo(name: "Neuf")))
        XCTAssertEqual(answers, [.made])
        XCTAssertNil(wait.asked)
    }

    func testARefusalIsThisChangesUnlessItNamesARoomOrAMessage() {
        var answers: [ServerAnswer] = []
        var wait = ServerChangeWait()
        XCTAssertFalse(wait.refused("a", "forbidden", named: false))
        _ = wait.ask("a", .access(isPrivate: false)) { answers.append($0) }
        XCTAssertFalse(wait.refused("a", "too_long", named: true))
        XCTAssertFalse(wait.refused("b", "forbidden", named: false))
        XCTAssertTrue(wait.refused("a", "forbidden", named: false))
        XCTAssertEqual(answers, [.refused("forbidden")])
    }

    func testCategoriesBansAndTheLinkAreMadeWhenTheyShow() throws {
        let raid = try JSONDecoder().decode([RooftopApp.Category].self, from: Data(#"[{"id":"c1","name":"Raid","position":0}]"#.utf8))
        var now = ServerShown(info: ServerInfo(), categories: raid, members: try members(#"[{"id":"z","name":"Zed","banned":true}]"#), invite: "k1")
        XCTAssertFalse(ServerChange.newCategory("Raid", before: ["c1"]).made(in: now), "one of that name was there")
        XCTAssertTrue(ServerChange.newCategory("Raid", before: []).made(in: now))
        XCTAssertFalse(ServerChange.renameCategory(id: "c1", name: "PvP").made(in: now))
        XCTAssertFalse(ServerChange.newLink(before: "k1").made(in: now))
        XCTAssertTrue(ServerChange.newLink(before: "k0").made(in: now))
        XCTAssertFalse(ServerChange.unban("z").made(in: now))
        now.members = try members(#"[{"id":"z","name":"Zed"}]"#)
        XCTAssertTrue(ServerChange.unban("z").made(in: now))
    }

    func testAServerIsDeletedOnceItLeftTheListALostConnectionIsNotEnough() {
        var answers: [ServerAnswer] = []
        var wait = ServerChangeWait()
        _ = wait.ask("a", .delete) { answers.append($0) }
        wait.shown("a", ServerShown(info: ServerInfo()))
        wait.servers(at: ["a", "b"])
        XCTAssertEqual(answers, [])
        wait.servers(at: ["b"])
        XCTAssertEqual(answers, [.made])
        // Another change does not end because a list came without that server.
        _ = wait.ask("a", .name("x")) { answers.append($0) }
        wait.servers(at: [])
        XCTAssertEqual(answers, [.made])
        wait.silent()
        XCTAssertEqual(answers, [.made, .silent])
    }

    func testALogoIsASquareOf512() throws {
        let wide = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 100)).pngData { UIColor.red.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 300, height: 100)) }
        let logo = try XCTUnwrap(UIImage(data: try XCTUnwrap(ServerLogo.square(wide)))?.cgImage)
        XCTAssertEqual([logo.width, logo.height], [512, 512])
        XCTAssertNil(ServerLogo.square(Data("no picture".utf8)))
    }

    func testThePageIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in ["Server settings", "Private server", "Banned members", "Reset link", "Delete this server?", "Change rejected by the server.", "Roles, emojis and the audit log are set on the web or a computer."] {
                XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)")
            }
        }
    }
}
