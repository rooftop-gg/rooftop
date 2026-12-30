import XCTest
@testable import RooftopApp

final class E2eeStorageTests: XCTestCase {
    private let zoeHome = E2eeStorage.StateFile(name: "zoe-home", account: "zoe")
    private let maxHome = E2eeStorage.StateFile(name: "max-home", account: "max")
    private let place = E2eeStorage.StateFile(name: "place", account: nil)

    func testTheOnlyAccountOfThePhoneTakesEverything() {
        let gone = E2eeStorage.leaving("zoe", keyAccounts: ["zoe"], files: [zoeHome, place])
        XCTAssertEqual(gone.files, ["zoe-home", "place"])
        XCTAssertTrue(gone.key)
    }

    func testTheFilesOfAnotherAccountStay() {
        let gone = E2eeStorage.leaving("zoe", keyAccounts: ["zoe", "max"], files: [zoeHome, maxHome])
        XCTAssertEqual(gone.files, ["zoe-home"])
        XCTAssertTrue(gone.key)
    }

    func testAFileOfNobodyKnownStaysWithTheKeyThatMayOpenIt() {
        let gone = E2eeStorage.leaving("zoe", keyAccounts: ["zoe", "max"], files: [zoeHome, maxHome, place])
        XCTAssertEqual(gone.files, ["zoe-home"])
        XCTAssertFalse(gone.key)
    }

    func testNothingGoesWithoutKnowingWhoLeavesOrWhoElseIsThere() {
        for (account, keys) in [("", Set(["max"])), ("", []), ("zoe", nil)] as [(String, Set<String>?)] {
            let gone = E2eeStorage.leaving(account, keyAccounts: keys, files: [zoeHome, maxHome, place])
            XCTAssertEqual(gone.files, [])
            XCTAssertFalse(gone.key)
        }
    }

    func testAFileSaysItsAccountOnlyWhenItIsOfTheFrontDesk() {
        func account(_ json: String) -> String? {
            E2eeStorage.stateFile(name: "f", data: Data(json.utf8), frontURL: "https://new.rooftop.gg/").account
        }
        XCTAssertEqual(account(#"{"v":2,"origin":"https://new.rooftop.gg","owner_id":"zoe","sealed":{}}"#), "zoe")
        XCTAssertNil(account(#"{"v":2,"origin":"https://hub.rooftop.gg","owner_id":"m-1","sealed":{}}"#))
        XCTAssertNil(account("{corrupt"))
        XCTAssertNil(E2eeStorage.stateFile(name: "f", data: nil, frontURL: "https://new.rooftop.gg").account)
    }

    func testTheFormsOfTheStatesAreCountedWithoutWhatTheyHold() {
        let sealed = Data(#"{"v":2,"origin":"https://a","owner_id":"zoe","sealed":{"v":1}}"#.utf8)
        let open = Data(#"{"v":1,"origin":"https://a","owner_id":"zoe","device_id":"d"}"#.utf8)
        XCTAssertEqual(E2eeStorage.forms(of: [sealed, open, open, Data("{cut".utf8), Data(), nil]), "sealed=1 open=2 damaged=2 unread=1")
        XCTAssertEqual(E2eeStorage.forms(of: []), "sealed=0 open=0 damaged=0 unread=0")
    }
}
