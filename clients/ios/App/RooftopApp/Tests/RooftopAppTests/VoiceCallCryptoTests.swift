import LiveKit
import XCTest
@testable import RooftopApp

/// The encryption of a call as the app runs it: the library's logic, the keys in LiveKit, the messages and the waits.
@MainActor
final class VoiceCallCryptoTests: XCTestCase {
    private final class Side {
        var sent: [[String: Any]] = []
        var statuses: [VoiceCallStatus] = []
        var encrypted: Bool?
        var online = true
        let keys = BaseKeyProvider(options: KeyProviderOptions(sharedKey: false, keyRingSize: 16))
        var crypto: VoiceCallCrypto!

        @MainActor init(_ id: String, required: Bool = true) throws {
            crypto = try VoiceCallCrypto(
                identity: id,
                scope: RooftopConfig.voiceMlsScope(serverOrigin: "https://hub.rooftop.gg/", roomName: "voice-lobby"),
                required: required,
                keys: keys,
                host: .init(
                    send: { [weak self] op in
                        guard let self, self.online else { return false }
                        self.sent.append(op)
                        return true
                    },
                    encrypt: { [weak self] in self?.encrypted = $0 },
                    changed: { [weak self] in self?.statuses.append($0) },
                    report: { XCTFail($0) }
                )
            )
        }

        @MainActor func hear(_ op: [String: Any]) { crypto.server(op.mapValues(AnyCodable.init)) }
    }

    private func key(_ side: Side, of id: String) -> Data? {
        side.keys.exportKey(participantId: id, index: side.keys.getCurrentKeyIndex())
    }

    func testTwoPeopleEndUpWithTheSameKeys() throws {
        let alice = try Side("alice"), bob = try Side("bob")
        alice.crypto.start()
        bob.crypto.start()
        XCTAssertNotEqual(bob.crypto.status?.locked, true)
        let asked = try XCTUnwrap(bob.sent.last?["keyPackage"] as? String)
        alice.hear(["op": "state", "epoch": 0, "committer": "alice", "inGroup": ["alice"]])
        alice.hear(["op": "pending", "id": "bob", "keyPackage": asked])
        let commit = try XCTUnwrap(alice.sent.last)
        XCTAssertEqual(commit["op"] as? String, "commit")
        bob.hear(["op": "welcome", "epoch": 1, "welcome": try XCTUnwrap(commit["welcome"] as? String), "from": "alice"])
        alice.hear(["op": "commit_ack", "epoch": 1])
        for side in [alice, bob] {
            XCTAssertEqual(side.crypto.status?.locked, true)
            XCTAssertEqual(side.crypto.status?.state.status, "active")
            XCTAssertEqual(side.crypto.status?.state.epoch, 1)
            XCTAssertEqual(side.encrypted, true)
        }
        XCTAssertEqual(alice.crypto.status?.state.privacyCode, bob.crypto.status?.state.privacyCode)
        for id in ["alice", "bob"] {
            XCTAssertNotNil(key(alice, of: id))
            XCTAssertEqual(key(alice, of: id), key(bob, of: id))
        }
        XCTAssertNotEqual(key(alice, of: "alice"), key(alice, of: "bob"))
    }

    func testARequestTheCutLostIsMadeAgainOnceBack() throws {
        let bob = try Side("bob")
        bob.online = false
        bob.crypto.start()
        XCTAssertTrue(bob.sent.isEmpty)
        bob.online = true
        bob.crypto.signallingBack()
        XCTAssertNotNil(bob.sent.last?["keyPackage"])
    }

    func testAnOldServerIsHeardInClearAndOneThatAsksForKeysNeverIs() throws {
        let old = try Side("bob", required: false), new = try Side("bob")
        for side in [old, new] {
            side.crypto.start()
            side.crypto.noAnswer()
        }
        XCTAssertEqual(old.crypto.status?.clear, true)
        XCTAssertEqual(old.encrypted, false)
        XCTAssertNotEqual(new.crypto.status?.clear, true)
        XCTAssertNotEqual(new.encrypted, false)
    }

    func testAClosedCallNoLongerSpeaks() throws {
        let bob = try Side("bob")
        bob.crypto.start()
        let said = bob.statuses.count, sent = bob.sent.count
        bob.crypto.close()
        bob.crypto.signallingBack()
        bob.hear(["op": "state", "epoch": 0, "committer": "bob", "inGroup": ["bob"]])
        XCTAssertEqual(bob.statuses.count, said)
        XCTAssertEqual(bob.sent.count, sent)
    }
}
