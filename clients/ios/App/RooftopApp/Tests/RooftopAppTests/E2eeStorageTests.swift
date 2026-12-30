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

    private let origin = "https://hub.rooftop.gg"

    private func firstForm(_ key: String, v: String = "1", origin: String = "https://hub.rooftop.gg", owner: String = "zoe", more: String = "") -> Data {
        Data("{\"v\":\(v),\"origin\":\"\(origin)\",\"owner_id\":\"\(owner)\",\"device_id\":\"ios-1\",\"amk_b64\":null,\"recovery_key\":\"\(key)\",\"vault_version\":1,\"sealed_client\":null\(more)}".utf8)
    }

    private func folder() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        return dir
    }

    func testAStateHasTheNameTheEngineGivesIt() {
        XCTAssertEqual(E2eeStorage.stateFileName(origin: "https://HUB.rooftop.gg:443/room", ownerID: "acc-42"), "e2ee-528e8add11bc35830afc6107353d382c.json")
    }

    func testAStateFromBeforeTheSealsIsSetAsideWhole() throws {
        let dir = try folder()
        let file = dir.appendingPathComponent(E2eeStorage.stateFileName(origin: origin, ownerID: "zoe"))
        let stem = file.deletingPathExtension().lastPathComponent
        // One already set aside is never written over.
        for (turn, key) in ["KEY-1", "KEY-2"].enumerated() {
            try firstForm(key).write(to: file)
            XCTAssertTrue(E2eeStorage.setUnsealedStateAside(in: dir, origin: origin + "/", ownerID: "zoe", account: "zoe"))
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
            XCTAssertFalse(E2eeStorage.setUnsealedStateAside(in: dir, origin: origin, ownerID: "zoe", account: "zoe"))
            let aside = dir.appendingPathComponent("\(stem).unsealed-\(turn + 1)\(E2eeStorage.asideEnd("zoe"))")
            XCTAssertEqual(try Data(contentsOf: aside), firstForm(key))
            XCTAssertEqual(try aside.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        }
        XCTAssertEqual(try Data(contentsOf: dir.appendingPathComponent("\(stem).unsealed-1\(E2eeStorage.asideEnd("zoe"))")), firstForm("KEY-1"))
    }

    /// Its keys are in clear: once the new engine opened, only what is this person's on this server goes.
    func testWhatWasSetAsideGoesOnceTheEngineOpened() throws {
        let dir = try folder()
        for owner in ["zoe", "zoe", "max"] {
            try firstForm("K", owner: owner).write(to: dir.appendingPathComponent(E2eeStorage.stateFileName(origin: origin, ownerID: owner)))
            XCTAssertTrue(E2eeStorage.setUnsealedStateAside(in: dir, origin: origin, ownerID: owner, account: owner))
        }
        let sealed = E2eeStorage.stateFileName(origin: origin, ownerID: "zoe")
        try Data("{}".utf8).write(to: dir.appendingPathComponent(sealed))
        E2eeStorage.eraseUnsealedState(in: dir, origin: origin + "/", ownerID: "zoe")
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0 != sealed }
        XCTAssertEqual(left.count, 1)
        XCTAssertTrue(left.allSatisfy { $0.hasSuffix(E2eeStorage.asideEnd("max")) })
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent(sealed).path))
    }

    func testAnyOtherStateStaysWhereItIs() throws {
        let dir = try folder()
        let file = dir.appendingPathComponent(E2eeStorage.stateFileName(origin: origin, ownerID: "zoe"))
        let others = [
            firstForm("K", v: "2"), firstForm("K", v: "true"), firstForm("K", origin: "https://other.test"), firstForm("K", owner: "max"),
            firstForm("K", more: ",\"sealed\":{}"), firstForm("K", more: ",\"sealed\":null"), Data(firstForm("K").dropLast(9)), Data(),
            Data(#"{"v":1,"origin":"https://hub.rooftop.gg","owner_id":"zoe"}"#.utf8),
        ]
        for data in others {
            try data.write(to: file)
            XCTAssertFalse(E2eeStorage.setUnsealedStateAside(in: dir, origin: origin, ownerID: "zoe", account: "zoe"))
            XCTAssertEqual(try Data(contentsOf: file), data)
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).count, 1)
        }
    }

    func testAStateSetAsideLeavesWithTheAccountItNames() {
        let hers = E2eeStorage.stateFile(name: "e2ee-a.unsealed-1.json", data: firstForm("K"), frontURL: origin)
        XCTAssertEqual(hers.account, "zoe")
        XCTAssertEqual(E2eeStorage.leaving("zoe", keyAccounts: ["zoe", "max"], files: [hers]).files, [hers.name])
    }

    /// On a server one is a member, under another name than the account's.
    func testAServerStateSetAsideGoesWithItsAccountOnly() throws {
        XCTAssertEqual(E2eeStorage.asideEnd("acc-42"), ".4542113c75c9333b.json")
        let dir = try folder()
        let server = "https://place.test"
        for (member, account) in [("m-1", "zoe"), ("m-1", "zoe"), ("m-2", "max"), ("m-3", "")] {
            try firstForm("K", origin: server, owner: member).write(to: dir.appendingPathComponent(E2eeStorage.stateFileName(origin: server, ownerID: member)))
            XCTAssertTrue(E2eeStorage.setUnsealedStateAside(in: dir, origin: server, ownerID: member, account: account))
        }
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).map {
            E2eeStorage.stateFile(name: $0, data: try Data(contentsOf: dir.appendingPathComponent($0)), frontURL: origin)
        }
        XCTAssertEqual(files.count, 4)
        let gone = E2eeStorage.leaving("zoe", keyAccounts: ["zoe", "max"], files: files)
        XCTAssertEqual(gone.files.count, 2)
        XCTAssertTrue(gone.files.allSatisfy { $0.hasSuffix(E2eeStorage.asideEnd("zoe")) })
        XCTAssertTrue(gone.key, "Never sealed: it needs no key")
        XCTAssertEqual(E2eeStorage.leaving("max", keyAccounts: ["max"], files: files).files.count, 4, "Nobody else is left")
    }
}
