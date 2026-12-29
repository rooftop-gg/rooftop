import XCTest
@testable import RooftopApp

/// What the person chose on this phone against what the account says: the most recent choice holds.
final class UnsentLookTests: XCTestCase {
    private let none = AccountPrefs()

    func testAnotherDevicesChoiceArrivesAtTheFirstOpening() {
        var look = UnsentLook()
        let kept = AccountPrefs(theme: "obsidian", ambiance: "nuit"), server = AccountPrefs(theme: "ruri", ambiance: "pluie")
        XCTAssertEqual(look.shown(over: kept), kept)
        XCTAssertEqual(look.heard(server, before: kept, phone: kept), server)
        XCTAssertTrue(look.chosen.isEmpty)
    }

    func testAnUnknownValueOfTheAccountIsNotOverwritten() {
        var look = UnsentLook()
        let phone = AccountPrefs(theme: "ruri", fontSize: 16, chatStyleView: "sober", ambiance: "pluie")
        _ = look.heard(AccountPrefs(theme: "aurora", fontSize: 22, chatStyleView: "wild", ambiance: "aurore"), before: nil, phone: phone)
        XCTAssertTrue(look.chosen.isEmpty)
    }

    func testAnAccountThatSaysNothingTakesThePhones() {
        var look = UnsentLook()
        let phone = AccountPrefs(fontSize: 16, ambiance: "pluie")
        XCTAssertEqual(look.heard(AccountPrefs(theme: "sumi"), before: nil, phone: phone), AccountPrefs(theme: "sumi", fontSize: 16, ambiance: "pluie"))
        XCTAssertEqual(look.chosen, phone)
    }

    func testAChoiceMadeBeforeTheAnswerHolds() {
        let old = AccountPrefs(theme: "ruri", fontSize: 14, chatStyleView: "full", ambiance: "pluie")
        let choice = AccountPrefs(theme: "paper", fontSize: 18, chatStyleView: "sober", ambiance: "matin")
        // Also over what another device chose earlier.
        for server in [old, AccountPrefs(theme: "sumi", fontSize: 12, chatStyleView: "subtle", ambiance: "nuit")] {
            var look = UnsentLook()
            look.choose(choice)
            XCTAssertEqual(look.heard(server, before: old, phone: choice), choice)
            XCTAssertEqual(look.chosen, choice)
            look.sent(choice)
            XCTAssertTrue(look.chosen.isEmpty)
        }
    }

    func testAChoiceMadeOfflineIsSentAtTheNextOpeningUnlessAnotherDeviceChoseSince() {
        let old = AccountPrefs(theme: "ruri", ambiance: "pluie"), choice = AccountPrefs(theme: "paper", ambiance: "matin")
        var look = UnsentLook(kept: choice)
        XCTAssertEqual(look.shown(over: old), choice)
        XCTAssertEqual(look.heard(AccountPrefs(theme: "ruri", ambiance: "nuit"), before: old, phone: choice), AccountPrefs(theme: "paper", ambiance: "nuit"))
        XCTAssertEqual(look.chosen, AccountPrefs(theme: "paper"))
    }

    func testAChoiceMadeWhileAnotherLeavesIsStillToSend() {
        var look = UnsentLook()
        look.choose(AccountPrefs(theme: "ruri", ambiance: "pluie"))
        let leaving = look.chosen
        look.choose(AccountPrefs(theme: "onyx"))
        look.sent(leaving)
        XCTAssertEqual(look.chosen, AccountPrefs(theme: "onyx"))
    }

    func testAChoiceTheServerAlreadyHasIsNotSentAgain() {
        var look = UnsentLook(kept: AccountPrefs(fontSize: 18))
        XCTAssertEqual(look.heard(AccountPrefs(fontSize: 18), before: none, phone: none), AccountPrefs(fontSize: 18))
        XCTAssertTrue(look.chosen.isEmpty)
    }

    func testWhatWaitsIsKeptOnThePhoneAndLeavesWithTheAccount() {
        let suite = "gg.rooftop.look-unsent.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = SessionStore(defaults: defaults, useKeychain: false)
        store.unsentLook = AccountPrefs(ambiance: "pluie")
        XCTAssertEqual(SessionStore(defaults: defaults, useKeychain: false).unsentLook, AccountPrefs(ambiance: "pluie"))
        store.clearAccountData()
        XCTAssertTrue(store.unsentLook.isEmpty)
    }
}
