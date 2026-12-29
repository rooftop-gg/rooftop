import XCTest
@testable import RooftopApp

/// The same cases as `shared/server-card.test.ts`.
final class ServerCardTests: XCTestCase {
    private let rules = ["Respecte les gens", "Pas de pub"]

    func testASiteReadsAsItsHostWholeThenTheRest() {
        XCTAssertEqual(ServerCard.site("https://rooftop.gg/"), .init(href: "https://rooftop.gg/", host: "rooftop.gg", rest: ""))
        XCTAssertEqual(ServerCard.site("https://www.Rooftop.gg/guilde/"), .init(href: "https://www.Rooftop.gg/guilde/", host: "rooftop.gg", rest: "/guilde"))
        XCTAssertEqual(ServerCard.site("https://rooftop.gg:8443/x")?.host, "rooftop.gg:8443")
        XCTAssertEqual(ServerCard.site("https://xn--pple-43d.com/")?.host, "xn--pple-43d.com")
        for bad in [nil, "", "http://rooftop.gg", "javascript:alert(1)", "https://paypal.com@evil.example", "https://paypal.com:1@evil.example", "https://localhost", "https://a..gg", "https://rooftop.gg/a b", "https://rooftop.gg/a\n", "https://аpple.com/", "https://rooftop.gg/" + String(repeating: "a", count: 200)] {
            XCTAssertNil(ServerCard.site(bad), bad ?? "nil")
        }
    }

    func testRulesAreToldApartAsOnTheWeb() {
        XCTAssertEqual(ServerCard.stamp(rules), "8e3082cf")
        XCTAssertNotEqual(ServerCard.stamp(["a b", "c"]), ServerCard.stamp(["a", "b c"]))
        XCTAssertEqual(ServerCard.readKey("https://Squad.rooftop.gg/", "m-lea"), "https://squad.rooftop.gg|m-lea")
    }

    func testTheRulesOpenOnceAgainWhenTheyChangeNeverForWhoeverWritesThem() {
        func at(_ open: String?, _ rules: [String], read: String = "", runsIt: Bool = false) -> String? {
            ServerCard.rulesOpen(open, at: "a", rules, read: read, runsIt: runsIt)
        }
        XCTAssertEqual(at(nil, rules), "a")
        XCTAssertNil(at(nil, []))
        XCTAssertNil(at(nil, rules, read: ServerCard.stamp(rules)))
        XCTAssertEqual(at(nil, rules + ["Le vocal"], read: ServerCard.stamp(rules)), "a")
        XCTAssertNil(at(nil, rules, runsIt: true))
        // Read again from the card, they stay. None left, or another server: they close.
        XCTAssertEqual(at("a", rules, read: ServerCard.stamp(rules), runsIt: true), "a")
        XCTAssertNil(at("a", []))
        XCTAssertNil(at("b", rules, read: ServerCard.stamp(rules)))
    }

    func testTheWindowWaitsForTheEndOfACallAndNeverHidesOneThatRings() {
        func shows(open: Bool = true, asked: Bool = false, onServer: Bool = true, ringing: Bool = false, inCall: Bool = false) -> Bool {
            ServerCard.showsRules(open: open, asked: asked, onServer: onServer, ringing: ringing, inCall: inCall)
        }
        XCTAssertTrue(shows())
        XCTAssertFalse(shows(open: false) || shows(onServer: false))
        XCTAssertFalse(shows(ringing: true) || shows(asked: true, ringing: true))
        XCTAssertFalse(shows(inCall: true))
        XCTAssertTrue(shows(asked: true, inCall: true))
    }

    func testTheVoiceRoomLookedAtWaitsForTheRulesAndForACallThatRings() {
        XCTAssertTrue(ServerCard.showsLookedRoom(ringing: false, rules: false))
        XCTAssertFalse(ServerCard.showsLookedRoom(ringing: true, rules: false) || ServerCard.showsLookedRoom(ringing: false, rules: true))
    }

    func testAServerFromBeforeItsNumbersIsCountedLive() throws {
        let list = try JSONDecoder().decode([Member].self, from: Data(#"[{"id":"a","name":"Léa","online":true,"voice":{"channel":"v"}},{"id":"b","name":"Ben"}]"#.utf8))
        XCTAssertEqual(ServerCard.numbers(online: 9, members: 9, voice: nil, from: list), .init(online: 1, members: 2, voice: 1))
        XCTAssertNil(ServerCard.numbers(online: 9, members: 9, voice: nil, from: []))
        XCTAssertEqual(ServerCard.numbers(online: 5, members: 8, voice: 0, from: list), .init(online: 5, members: 8, voice: 0))
    }

    func testOwnersAndAdminsRunTheServerModsDoNot() throws {
        func runs(_ more: String) throws -> Bool { try JSONDecoder().decode(Member.self, from: Data(#"{"id":"m","name":"Léa"\#(more)}"#.utf8)).runsServer }
        for lead in [#","admin":true"#, #","platformOwner":true"#, #","roleIds":["owner"]"#, #","roleIds":["admin"]"#] { XCTAssertTrue(try runs(lead), lead) }
        for other in ["", #","mod":true,"roleIds":["mod"]"#] { XCTAssertFalse(try runs(other), other) }
    }

    @MainActor
    func testReadRulesDoNotOpenAgainForThatAccount() throws {
        let name = "ServerCardTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = SessionStore(defaults: defaults, useKeychain: false)
        store.keepRulesRead("a|lea", "1")
        XCTAssertEqual(store.rulesRead("a|lea"), "1")
        XCTAssertEqual(store.rulesRead("a|ben"), "")
    }
}
