import XCTest
@testable import RooftopApp

@MainActor
final class MessageOutboxTests: XCTestCase {
    private func route(welcomed: Bool, now: Bool, written: Bool, keys: Bool) -> SendRoute {
        SendRoute.of(welcomed: welcomed, encryptedNow: now, encryptedWhenWritten: written, hasKeys: keys)
    }

    func testNothingLeavesBeforeTheWelcome() {
        for now in [false, true] {
            for written in [false, true] {
                for keys in [false, true] {
                    XCTAssertEqual(route(welcomed: false, now: now, written: written, keys: keys), .hold)
                }
            }
        }
    }

    func testAnEncryptedConversationNeverGetsWordsInClear() {
        for (now, written) in [(true, false), (false, true), (true, true)] {
            XCTAssertEqual(route(welcomed: true, now: now, written: written, keys: true), .encrypt)
            XCTAssertEqual(route(welcomed: true, now: now, written: written, keys: false), .hold)
        }
    }

    func testAConversationKnownAsNotEncryptedIsSentAsBefore() {
        XCTAssertEqual(route(welcomed: true, now: false, written: false, keys: true), .clear)
        XCTAssertEqual(route(welcomed: true, now: false, written: false, keys: false), .clear)
    }

    func testAReplyFindsItsConversation() {
        let person = HeldSend.reply(key: "dm:mat", text: "ok", nonce: "n")
        XCTAssertEqual(person?.target, "mat")
        XCTAssertNil(person?.serverURL)
        XCTAssertEqual(HeldSend.reply(key: "dm:g:42", text: "ok", nonce: "n")?.target, "g:42")
        let room = HeldSend.reply(key: "room:c1:https://hub.rooftop.gg", text: "ok", nonce: "n")
        XCTAssertEqual(room?.target, "c1")
        XCTAssertEqual(room?.serverURL, "https://hub.rooftop.gg")
        let tag = HeldSend.reply(key: "tag:c1:99:https://hub.rooftop.gg", text: "ok", nonce: "n")
        XCTAssertEqual(tag?.target, "c1")
        XCTAssertEqual(tag?.serverURL, "https://hub.rooftop.gg")
        for key in ["dm:", "ask:mat", "room:c1", "tag:c1:99"] {
            XCTAssertNil(HeldSend.reply(key: key, text: "ok", nonce: "n"), key)
        }
    }

    func testAReplyTooLongForTheServerIsRefusedWhole() {
        let fits = String(repeating: "👍", count: 2000)
        XCTAssertEqual(HeldSend.reply(key: "dm:mat", text: fits, nonce: "n")?.text, fits)
        XCTAssertNil(HeldSend.reply(key: "dm:mat", text: fits + "👍", nonce: "n"))
    }

    func testTheSameReplyHandedOverTwiceIsWrittenOnce() {
        let date = Date(timeIntervalSince1970: 1_000)
        let nonce = HeldSend.replyNonce(notificationID: "a", date: date, text: "ok")
        XCTAssertEqual(nonce, HeldSend.replyNonce(notificationID: "a", date: date, text: "ok"))
        XCTAssertNotEqual(nonce, HeldSend.replyNonce(notificationID: "a", date: date.addingTimeInterval(1), text: "ok"))
        XCTAssertLessThanOrEqual(nonce.count, 64)

        let outbox = MessageOutbox(useKeychain: false)
        outbox.add(HeldSend(nonce: nonce, serverURL: nil, target: "mat", text: "ok"))
        outbox.add(HeldSend(nonce: "other", serverURL: nil, target: "mat", text: "et ?"))
        outbox.add(HeldSend(nonce: nonce, serverURL: nil, target: "mat", text: "ok"))
        XCTAssertEqual(outbox.items.map(\.nonce), [nonce, "other"])
        XCTAssertEqual(outbox.remove(nonce: nonce)?.text, "ok")
        XCTAssertNil(outbox.remove(nonce: nonce))
    }

    func testAHeldMessageOnlyLeavesAsTheAccountThatWroteIt() {
        var item = HeldSend(nonce: "n", serverURL: nil, target: "mat", text: "ok", account: "zoe")
        XCTAssertNil(item.mayLeave(as: ""))
        XCTAssertEqual(item.mayLeave(as: "zoe"), true)
        XCTAssertEqual(item.mayLeave(as: "max"), false)
        item.account = nil
        XCTAssertEqual(item.mayLeave(as: "zoe"), false)
    }

    func testSigningOutForgetsTheAccount() {
        withStore { store in
            store.accountID = "zoe"
            XCTAssertEqual(store.accountID, "zoe")
            store.clearAccountData()
            XCTAssertNil(store.accountID)
        }
    }

    func testAHeldMessageSurvivesBeingStored() throws {
        var item = HeldSend(nonce: "n", serverURL: nil, target: "mat", text: "é")
        item.encrypted = true
        item.editID = 7
        item.notificationKey = "dm:mat"
        item.account = "zoe"
        XCTAssertEqual(try JSONDecoder().decode(HeldSend.self, from: JSONEncoder().encode(item)), item)
    }

    func testAMessageGivenBackStaysWholeUntilItLeaves() throws {
        let key = E2eeAttachmentDescriptor(id: "f", keyB64: "k", ivB64: "i", sha256Hex: "s", name: "a.jpg", mime: "image/jpeg", size: 3)
        var item = HeldSend(nonce: "n", serverURL: nil, target: "mat", text: "ok", files: ["f"], attachments: [key], replyTo: 4)
        item.encrypted = true
        XCTAssertFalse(item.waits(ready: [nil, "n"]))
        XCTAssertTrue(item.waits(ready: [nil, "other"]))

        let outbox = MessageOutbox(useKeychain: false)
        outbox.add(item)
        outbox.add(HeldSend(nonce: "after", serverURL: nil, target: "mat", text: "et ?"))
        let kept = try XCTUnwrap(item.givenBack(writerHasIt: false))
        outbox.add(kept)
        XCTAssertEqual(outbox.items.map(\.nonce), ["n", "after"])
        XCTAssertEqual(outbox.items.map(\.notSent), [true, nil])
        var again = try JSONDecoder().decode(HeldSend.self, from: JSONEncoder().encode(kept))
        XCTAssertEqual(again, kept)
        again.notSent = nil
        XCTAssertEqual(again, item)
        outbox.add(again)
        XCTAssertEqual(outbox.items.map(\.notSent), [nil, nil])
    }

    func testAMessageGivenBackIsNotKeptTwice() {
        var item = HeldSend(nonce: "n", serverURL: nil, target: "mat", text: "ok")
        XCTAssertNil(item.givenBack(writerHasIt: true))
        item.editID = 7
        XCTAssertNil(item.givenBack(writerHasIt: false))
        XCTAssertFalse(item.waits(ready: []))
    }

    func testAHeldMessageShowsInItsConversationOnly() {
        let person = HeldSend(nonce: "n", serverURL: nil, target: "mat", text: "ok")
        XCTAssertTrue(person.isMessage(serverURL: nil, target: "mat"))
        XCTAssertFalse(person.isMessage(serverURL: nil, target: "zoe"))
        XCTAssertFalse(person.isMessage(serverURL: "https://hub.rooftop.gg", target: "mat"))
        let room = HeldSend(nonce: "n", serverURL: "https://hub.rooftop.gg/", target: "c1", text: "ok")
        XCTAssertTrue(room.isMessage(serverURL: "https://hub.rooftop.gg", target: "c1"))
        XCTAssertFalse(HeldSend(nonce: "n", serverURL: nil, target: "mat", text: "ok", editID: 7).isMessage(serverURL: nil, target: "mat"))
    }

    func testWhatAnOlderVersionKeptStillReads() throws {
        let old = #"{"nonce":"n","target":"mat","text":"ok","files":[],"attachments":[],"encrypted":true,"account":"zoe"}"#
        let item = try JSONDecoder().decode(HeldSend.self, from: Data(old.utf8))
        XCTAssertEqual(item.text, "ok")
        XCTAssertNil(item.notSent)
    }

    func testWordsInClearAreNeverQueuedByTheSocket() {
        withStore { store in
            let socket = HomeSocket(api: RooftopAPI(store: store))
            XCTAssertFalse(socket.sendNote(to: "mat", text: "secret", nonce: "n", session: 0))
            XCTAssertFalse(socket.editNote(with: "mat", noteID: 1, text: "secret", session: 0))
        }
    }

    func testTheLastKnownEncryptedConversationsAreKeptUntilTheNextWelcome() {
        withStore { store in
            store.dmE2eeTargets = ["mat"]
            let app = AppModel(store: store, identity: .generateEphemeral())
            XCTAssertTrue(app.isDmE2eeEnabled("mat"))
            XCTAssertFalse(app.isDmE2eeEnabled("zoe"))
            app.dmE2eeTargets = ["zoe"]
            XCTAssertEqual(store.dmE2eeTargets, ["zoe"])
        }
    }

    private func withStore(_ body: (SessionStore) -> Void) {
        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        body(SessionStore(defaults: defaults, useKeychain: false))
    }
}
