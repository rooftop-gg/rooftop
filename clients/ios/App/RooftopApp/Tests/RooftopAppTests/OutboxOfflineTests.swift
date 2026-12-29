import CryptoKit
import XCTest
@testable import RooftopApp
@testable import RooftopWidgetShared

@MainActor
final class OutboxOfflineTests: XCTestCase {
    private func makeTempStorageURL() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("rooftop-outbox-tests-\(UUID().uuidString)", isDirectory: true)
            .appendingPathComponent("outbox.json", isDirectory: false)
    }

    private func cleanupTempStorage(_ url: URL) {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }

    private func withStore(_ body: (SessionStore) throws -> Void) rethrows {
        let suiteName = "gg.rooftop.outbox.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        try body(SessionStore(defaults: defaults, useKeychain: false))
    }

    private func decodeChannelMessage(_ json: String) throws -> ChannelMessage {
        try JSONDecoder().decode(ChannelMessage.self, from: Data(json.utf8))
    }

    private func decodeDirectNote(_ json: String) throws -> DirectNote {
        try JSONDecoder().decode(DirectNote.self, from: Data(json.utf8))
    }

    nonisolated private func decodeStepOutcome(readySendsJSON: String) throws -> E2eeStepOutcome {
        let json = """
        {
            "outbound_ops": [],
            "ready_sends": \(readySendsJSON),
            "blocked_errors": [],
            "kt_alerts": [],
            "kt_codes": [],
            "state_changed": false
        }
        """
        return try JSONDecoder().decode(E2eeStepOutcome.self, from: Data(json.utf8))
    }

    private func makeHomeWelcome(me: String = "acc-1", dmE2ee: [String] = [], session: Int = 1) -> HomeWelcomePayload {
        HomeWelcomePayload(
            me: me,
            friends: [],
            asks: [],
            asked: [],
            blocked: [],
            dmPrivacy: nil,
            roomPrefs: [],
            groups: [],
            spaces: [],
            hubLeft: false,
            uploadToken: nil,
            status: nil,
            mood: nil,
            moodEmoji: nil,
            avatar: nil,
            devices: [],
            dmRequests: [],
            inventory: InventorySnapshot(),
            profiles: [],
            dmE2ee: dmE2ee,
            session: session,
            spaceLayout: nil,
            spaceOrder: []
        )
    }

    // MARK: - AES-GCM Encryption at Rest & Pre-First-Unlock Safety

    func testOutboxFileIsEncryptedAtRestWithZeroPlaintext() throws {
        let fileURL = makeTempStorageURL()
        defer { cleanupTempStorage(fileURL) }

        let key = SymmetricKey(size: .bits256)
        let secretText = "top-secret-offline-phrase-9942"
        let nowMs: Int64 = 1_700_000_000_000

        do {
            let outbox = MessageOutbox(useKeychain: false, storageURL: fileURL, sealingKey: key, now: { nowMs })
            outbox.add(HeldSend(
                nonce: "n-secret",
                serverURL: nil,
                target: "mat",
                text: secretText,
                account: "acc-1",
                state: .queued,
                createdAt: nowMs,
                replyAuthor: "SecretAuthor",
                replyPreview: "SecretPreview"
            ))
        }

        let rawOnDisk = try Data(contentsOf: fileURL)
        XCTAssertFalse(rawOnDisk.isEmpty)
        // Zero plaintext leakage on disk: neither message body, nonce, nor reply preview appears in raw bytes.
        XCTAssertNil(rawOnDisk.range(of: Data(secretText.utf8)))
        XCTAssertNil(rawOnDisk.range(of: Data("n-secret".utf8)))
        XCTAssertNil(rawOnDisk.range(of: Data("SecretAuthor".utf8)))
        XCTAssertNil(rawOnDisk.range(of: Data("SecretPreview".utf8)))
        XCTAssertNil(try? JSONDecoder().decode([HeldSend].self, from: rawOnDisk))

        // Reloading with the same sealing key decrypts cleanly.
        let reloaded = MessageOutbox(useKeychain: false, storageURL: fileURL, sealingKey: key, now: { nowMs + 1_000 })
        XCTAssertEqual(reloaded.items.count, 1)
        XCTAssertEqual(reloaded.items.first?.text, secretText)
        XCTAssertEqual(reloaded.items.first?.replyAuthor, "SecretAuthor")
    }

    func testPreFirstUnlockLockedStorageNeverOverwritesDiskAndReloadsOnUnlock() throws {
        let fileURL = makeTempStorageURL()
        defer { cleanupTempStorage(fileURL) }

        let nowMs: Int64 = 1_700_000_000_000
        do {
            let initial = MessageOutbox(useKeychain: false, storageURL: fileURL, now: { nowMs })
            initial.add(HeldSend(nonce: "disk-1", serverURL: nil, target: "mat", text: "persisted before reboot", account: "acc-1", state: .queued, createdAt: nowMs))
        }
        let diskBytesBefore = try Data(contentsOf: fileURL)

        var locked = true
        let booted = MessageOutbox(
            useKeychain: false,
            storageURL: fileURL,
            isKeychainLocked: { locked },
            now: { nowMs + 5_000 }
        )
        XCTAssertTrue(booted.storageLocked)
        XCTAssertTrue(booted.items.isEmpty)

        // Mutations while locked must NOT overwrite the real encrypted file on disk.
        booted.add(HeldSend(nonce: "mem-1", serverURL: nil, target: "mat", text: "written while locked", account: "acc-1", state: .queued, createdAt: nowMs + 5_000))
        XCTAssertEqual(try Data(contentsOf: fileURL), diskBytesBefore)
        XCTAssertFalse(booted.reloadIfUnlocked())

        // Once device unlocks, reload merges disk items + in-memory items without losing either.
        locked = false
        XCTAssertTrue(booted.reloadIfUnlocked())
        XCTAssertFalse(booted.storageLocked)
        XCTAssertEqual(booted.items.map(\.nonce), ["disk-1", "mem-1"])
    }

    // MARK: - Persistence & Cold Relaunch

    func testPersistenceRoundTripResetsSendingToQueuedAndPreservesFailed() throws {
        let fileURL = makeTempStorageURL()
        defer { cleanupTempStorage(fileURL) }

        let nowMs: Int64 = 1_700_000_000_000
        let key = SymmetricKey(size: .bits256)

        do {
            let store = MessageOutbox(useKeychain: false, storageURL: fileURL, sealingKey: key, now: { nowMs })
            var queued = HeldSend(
                nonce: "n-queued",
                serverURL: nil,
                target: "mat",
                text: "salut hors ligne",
                replyTo: 12,
                account: "acc-1",
                state: .queued,
                createdAt: nowMs - 1_000,
                replyAuthor: "Mat",
                replyPreview: "tu es là ?"
            )
            queued.encrypted = true
            store.add(queued)

            let sending = HeldSend(
                nonce: "n-sending",
                serverURL: "https://hub.rooftop.gg",
                target: "general",
                text: "en cours d'envoi",
                encrypted: true,
                account: "acc-1",
                state: .sending,
                createdAt: nowMs - 500
            )
            store.add(sending)

            let failed = HeldSend(
                nonce: "n-failed",
                serverURL: "https://hub.rooftop.gg",
                target: "readonly-ch",
                text: "refusé",
                account: "acc-1",
                notSent: true,
                state: .failed,
                createdAt: nowMs - 200,
                errorCode: "readonly"
            )
            store.add(failed)
        }

        // Verify file is persisted and excluded from backups.
        XCTAssertTrue(FileManager.default.fileExists(atPath: fileURL.path))
        let values = try fileURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)

        // Cold relaunch reloads from disk: `.sending` resets to `.queued`, `.failed` stays `.failed`.
        let reloaded = MessageOutbox(useKeychain: false, storageURL: fileURL, sealingKey: key, now: { nowMs + 10_000 })
        XCTAssertEqual(reloaded.items.map(\.nonce), ["n-queued", "n-sending", "n-failed"])

        let q = try XCTUnwrap(reloaded.items.first(where: { $0.nonce == "n-queued" }))
        XCTAssertEqual(q.effectiveState, .queued)
        XCTAssertEqual(q.replyAuthor, "Mat")
        XCTAssertEqual(q.replyPreview, "tu es là ?")

        let s = try XCTUnwrap(reloaded.items.first(where: { $0.nonce == "n-sending" }))
        XCTAssertEqual(s.effectiveState, .queued)

        let f = try XCTUnwrap(reloaded.items.first(where: { $0.nonce == "n-failed" }))
        XCTAssertEqual(f.effectiveState, .failed)
        XCTAssertEqual(f.notSent, true)
        XCTAssertEqual(f.errorCode, "readonly")
    }

    // MARK: - Bounds & TTL

    func testCapEvictsOldestFailedBeforeQueued() {
        let baseMs: Int64 = 1_700_000_000_000
        let outbox = MessageOutbox(useKeychain: false, now: { baseMs + 10_000 })

        // Add 2 failed items at the front + 198 queued items (= 200 total).
        outbox.add(HeldSend(nonce: "fail-1", serverURL: nil, target: "mat", text: "f1", account: "a", notSent: true, state: .failed, createdAt: baseMs + 1, errorCode: "readonly"))
        outbox.add(HeldSend(nonce: "fail-2", serverURL: nil, target: "mat", text: "f2", account: "a", notSent: true, state: .failed, createdAt: baseMs + 2, errorCode: "readonly"))
        for i in 0..<198 {
            outbox.add(HeldSend(nonce: "q-\(i)", serverURL: nil, target: "mat", text: "m\(i)", account: "a", state: .queued, createdAt: baseMs + Int64(10 + i)))
        }
        XCTAssertEqual(outbox.items.count, MessageOutbox.maxItems)

        // Adding a 201st item evicts the oldest `.failed` (`fail-1`), NOT `q-0`.
        outbox.add(HeldSend(nonce: "q-new-1", serverURL: nil, target: "mat", text: "new1", account: "a", state: .queued, createdAt: baseMs + 500))
        XCTAssertEqual(outbox.items.count, MessageOutbox.maxItems)
        XCTAssertFalse(outbox.items.contains(where: { $0.nonce == "fail-1" }))
        XCTAssertTrue(outbox.items.contains(where: { $0.nonce == "fail-2" }))
        XCTAssertTrue(outbox.items.contains(where: { $0.nonce == "q-0" }))

        // Adding a 202nd item evicts `fail-2`.
        outbox.add(HeldSend(nonce: "q-new-2", serverURL: nil, target: "mat", text: "new2", account: "a", state: .queued, createdAt: baseMs + 501))
        XCTAssertFalse(outbox.items.contains(where: { $0.nonce == "fail-2" }))
        XCTAssertTrue(outbox.items.contains(where: { $0.nonce == "q-0" }))

        // Adding a 203rd item (no failed left) evicts oldest overall (`q-0`).
        outbox.add(HeldSend(nonce: "q-new-3", serverURL: nil, target: "mat", text: "new3", account: "a", state: .queued, createdAt: baseMs + 502))
        XCTAssertEqual(outbox.items.count, MessageOutbox.maxItems)
        XCTAssertFalse(outbox.items.contains(where: { $0.nonce == "q-0" }))
        XCTAssertTrue(outbox.items.contains(where: { $0.nonce == "q-1" }))
        XCTAssertTrue(outbox.items.contains(where: { $0.nonce == "q-new-3" }))
    }

    func testSevenDayTTLPrunesExpiredItemsOnLoadAndAdd() {
        let fileURL = makeTempStorageURL()
        defer { cleanupTempStorage(fileURL) }

        let nowMs: Int64 = 1_700_000_000_000
        let eightDaysAgo = nowMs - (8 * 24 * 3_600_000)
        let twoDaysAgo = nowMs - (2 * 24 * 3_600_000)

        do {
            let writer = MessageOutbox(useKeychain: false, storageURL: fileURL, now: { eightDaysAgo })
            writer.add(HeldSend(nonce: "expired", serverURL: nil, target: "mat", text: "old", account: "a", state: .queued, createdAt: eightDaysAgo))
            writer.add(HeldSend(nonce: "fresh", serverURL: nil, target: "mat", text: "recent", account: "a", state: .queued, createdAt: twoDaysAgo))
        }

        let reloaded = MessageOutbox(useKeychain: false, storageURL: fileURL, now: { nowMs })
        XCTAssertEqual(reloaded.items.map(\.nonce), ["fresh"])
    }

    func testAccountIsolationAndClearWipesDiskFile() {
        let fileURL = makeTempStorageURL()
        defer { cleanupTempStorage(fileURL) }

        let outbox = MessageOutbox(useKeychain: false, storageURL: fileURL)
        outbox.add(HeldSend(nonce: "zoe-1", serverURL: nil, target: "mat", text: "hi", account: "zoe", state: .queued))
        outbox.add(HeldSend(nonce: "max-1", serverURL: nil, target: "mat", text: "yo", account: "max", state: .queued))
        outbox.add(HeldSend(nonce: "zoe-failed", serverURL: nil, target: "mat", text: "err", account: "zoe", notSent: true, state: .failed, errorCode: "friends"))

        XCTAssertEqual(outbox.pendingToFlush(serverURL: nil, isHome: true, account: "zoe").map(\.nonce), ["zoe-1"])
        XCTAssertEqual(outbox.pendingToFlush(serverURL: nil, isHome: true, account: "max").map(\.nonce), ["max-1"])
        XCTAssertTrue(outbox.pendingToFlush(serverURL: nil, isHome: true, account: "").isEmpty)

        outbox.clear()
        XCTAssertTrue(outbox.items.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: fileURL.path))
    }

    // MARK: - Typed SendAnswer & Nonce Decoding

    func testSendAnswerPreservesCodeTakenAndLater() throws {
        let refused = try XCTUnwrap(SendAnswer(frame: ["t": "error", "code": "readonly", "nonce": "n1"]))
        XCTAssertEqual(refused.nonce, "n1")
        XCTAssertFalse(refused.taken)
        XCTAssertFalse(refused.later)
        XCTAssertEqual(refused.code, "readonly")

        let slow = try XCTUnwrap(SendAnswer(frame: ["t": "error", "code": "slow_down", "nonce": "n2"]))
        XCTAssertFalse(slow.taken)
        XCTAssertTrue(slow.later)
        XCTAssertEqual(slow.code, "slow_down")

        let taken = try XCTUnwrap(SendAnswer(frame: ["t": "taken", "nonce": "n3"]))
        XCTAssertTrue(taken.taken)
        XCTAssertFalse(taken.later)
        XCTAssertNil(taken.code)
    }

    func testChannelMessageAndDirectNoteDecodeNonce() throws {
        let chMsg = try decodeChannelMessage(
            #"{"id":101,"channel":"c1","author":"m1","name":"Alex","text":"hello","at":1700000000000,"nonce":"n-ch-1"}"#
        )
        XCTAssertEqual(chMsg.nonce, "n-ch-1")
        XCTAssertEqual(chMsg.toChatItem().nonce, "n-ch-1")

        let note = try decodeDirectNote(
            #"{"id":202,"from":"u1","text":"hi","at":1700000000000,"nonce":"n-dm-1"}"#
        )
        XCTAssertEqual(note.nonce, "n-dm-1")
        XCTAssertEqual(note.toChatItem(authorName: "Alex").nonce, "n-dm-1")
    }

    func testEncryptedSendNeverBuffersInVolatileSocketQueueWhenOffline() {
        withStore { store in
            let api = RooftopAPI(store: store)
            let home = HomeSocket(api: api)
            let place = PlaceSocketManager(api: api, identity: .generateEphemeral())
            let env: [String: Any] = ["v": 1, "suite": "mls", "epoch": 1, "sender_device": "d1", "iv_b64": "aQ==", "ct_b64": "Yw==", "sig_b64": "cw=="]
            XCTAssertFalse(home.sendEncryptedNote(to: "mat", envelope: env, nonce: "n-dm"))
            XCTAssertFalse(place.sendEncryptedSay(serverURL: "https://hub.rooftop.gg", channel: "c1", envelope: env, nonce: "n-ch"))
        }
    }

    // MARK: - E2EE Security & Correctness Regression Tests

    func testCancelledEncryptedMessageNeverTransmitsOnLateReadySend() throws {
        try withStore { store in
            store.accountID = "acc-1"
            let app = AppModel(store: store, identity: .generateEphemeral())
            app.myAccountID = "acc-1"
            app.dmE2eeTargets = ["mat"]

            var dispatchedNonces: [String] = []
            app.encryptedDispatchObserverForTesting = { _, _, nonce, _ in
                dispatchedNonces.append(nonce)
            }

            // Enqueue two encrypted messages while awaiting keys (DM + Channel).
            let cancelledItem = HeldSend(nonce: "n-cancel-dm", serverURL: nil, target: "mat", text: "don't send", encrypted: true, account: "acc-1", state: .sending)
            let activeItem = HeldSend(nonce: "n-active-dm", serverURL: nil, target: "mat", text: "do send", encrypted: true, account: "acc-1", state: .sending)
            app.outbox.add(cancelledItem)
            app.outbox.add(activeItem)

            let cancelledCh = HeldSend(nonce: "n-cancel-ch", serverURL: "https://hub.rooftop.gg", target: "c1", text: "don't send ch", encrypted: true, account: "acc-1", state: .sending)
            let activeCh = HeldSend(nonce: "n-active-ch", serverURL: "https://hub.rooftop.gg", target: "c1", text: "do send ch", encrypted: true, account: "acc-1", state: .sending)
            app.outbox.add(cancelledCh)
            app.outbox.add(activeCh)

            // User cancels both `n-cancel-dm` and `n-cancel-ch` while E2EE engine is still fetching keys.
            app.forgetHeld(cancelledItem)
            app.forgetHeld(cancelledCh)

            let dmOutcome = try decodeStepOutcome(readySendsJSON: """
            [
                {"target":"mat","nonce":"n-cancel-dm","file_ids":[],"envelope":{"v":1,"suite":"mls","epoch":2,"sender_device":"d1","iv_b64":"aQ==","ct_b64":"Yw==","sig_b64":"cw=="}},
                {"target":"mat","nonce":"n-active-dm","file_ids":[],"envelope":{"v":1,"suite":"mls","epoch":2,"sender_device":"d1","iv_b64":"aQ==","ct_b64":"Yw==","sig_b64":"cw=="}}
            ]
            """)
            app.applyHomeE2eeOutcome(dmOutcome)

            let chOutcome = try decodeStepOutcome(readySendsJSON: """
            [
                {"target":"c1","nonce":"n-cancel-ch","file_ids":[],"envelope":{"v":1,"suite":"mls","epoch":2,"sender_device":"d1","iv_b64":"aQ==","ct_b64":"Yw==","sig_b64":"cw=="}},
                {"target":"c1","nonce":"n-active-ch","file_ids":[],"envelope":{"v":1,"suite":"mls","epoch":2,"sender_device":"d1","iv_b64":"aQ==","ct_b64":"Yw==","sig_b64":"cw=="}}
            ]
            """)
            app.applyPlaceE2eeOutcome(chOutcome)

            XCTAssertEqual(dispatchedNonces, ["n-active-dm", "n-active-ch"])
            XCTAssertFalse(dispatchedNonces.contains("n-cancel-dm"))
            XCTAssertFalse(dispatchedNonces.contains("n-cancel-ch"))
        }
    }

    func testRetryReencryptsAtCurrentEpochWithSameNonce() throws {
        try withStore { store in
            store.accountID = "acc-1"
            let app = AppModel(store: store, identity: .generateEphemeral())
            app.myAccountID = "acc-1"

            var currentEpoch: UInt64 = 2
            var encryptedCalls: [(nonce: String, epoch: UInt64)] = []
            app.encryptedSendOverrideForTesting = { [weak self] _, target, _, nonce, _, _ in
                let epoch = currentEpoch
                encryptedCalls.append((nonce: nonce, epoch: epoch))
                return try? self?.decodeStepOutcome(readySendsJSON: """
                [{"target":"\(target)","nonce":"\(nonce)","file_ids":[],"envelope":{"v":1,"suite":"mls","epoch":\(epoch),"sender_device":"d1","iv_b64":"aQ==","ct_b64":"Yw==","sig_b64":"cw=="}}]
                """)
            }

            // Seed an outbox item with a stale legacy cached envelope at epoch 1.
            let staleEnvelope = E2eeEnvelope(v: 1, suite: "mls", epoch: 1, senderDevice: "d1", ivB64: "b2xk", ctB64: "b2xk", sigB64: "b2xk")
            app.outbox.add(HeldSend(
                nonce: "n-epoch-retry",
                serverURL: nil,
                target: "mat",
                text: "secret",
                encrypted: true,
                account: "acc-1",
                state: .queued,
                sealedEnvelope: staleEnvelope
            ))

            // 1. Reconnect welcome at epoch 2 MUST re-encrypt at epoch 2 with exact same nonce (never reuse stale epoch 1!).
            app.handleHomeEvent(.welcome(makeHomeWelcome(me: "acc-1", dmE2ee: ["mat"], session: 1)))
            XCTAssertEqual(encryptedCalls.count, 1)
            XCTAssertEqual(encryptedCalls[0].nonce, "n-epoch-retry")
            XCTAssertEqual(encryptedCalls[0].epoch, 2)

            // 2. Refusal clears any stale envelope and manual retry at epoch 3 re-encrypts at epoch 3 with the exact same nonce.
            app.handleHomeEvent(.sendAnswered(SendAnswer(nonce: "n-epoch-retry", taken: false, code: "readonly")))
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .failed)
            XCTAssertNil(app.outbox.items.first?.sealedEnvelope)

            currentEpoch = 3
            let failedItem = try XCTUnwrap(app.outbox.items.first)
            app.sendAgain(failedItem)
            XCTAssertEqual(encryptedCalls.count, 2)
            XCTAssertEqual(encryptedCalls[1].nonce, "n-epoch-retry")
            XCTAssertEqual(encryptedCalls[1].epoch, 3)
        }
    }

    func testE2eeRequiredWithClearFilesFailsInsteadOfSendingWithoutAttachments() throws {
        try withStore { store in
            store.accountID = "acc-1"
            let app = AppModel(store: store, identity: .generateEphemeral())
            app.myAccountID = "acc-1"

            var encryptCalls = 0
            app.encryptedSendOverrideForTesting = { _, _, _, _, _, _ in
                encryptCalls += 1
                return nil
            }

            // Send a clear DM with an unencrypted uploaded file ID (no E2EE attachment descriptor).
            app.handleHomeEvent(.welcome(makeHomeWelcome(me: "acc-1", dmE2ee: [], session: 1)))
            let dm = ChatDestination.direct(targetID: "mat", title: "Mat", isGroup: false)
            app.sendMessage(to: dm, text: "", files: ["clear-file-id-1"], nonce: "n-clear-file")

            // Server responds `e2ee_required`: must fail explicitly instead of re-sending an empty encrypted DM.
            app.handleHomeEvent(.sendAnswered(SendAnswer(nonce: "n-clear-file", taken: false, code: "e2ee_required")))
            XCTAssertEqual(encryptCalls, 0)
            XCTAssertTrue(app.isDmE2eeEnabled("mat"))
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .failed)
            XCTAssertEqual(app.outbox.items.first?.errorCode, "e2ee_required")

            // Direct retry of the same clear-file message under E2EE also fails immediately without calling enqueueSend.
            let failed = try XCTUnwrap(app.outbox.items.first)
            app.sendAgain(failed)
            XCTAssertEqual(encryptCalls, 0)
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .failed)
            XCTAssertEqual(app.outbox.items.first?.errorCode, "e2ee_required")
        }
    }

    // MARK: - AppModel End-to-End Outbox State Machine

    func testOfflineSendServerSwitchRefusalRetryAndAtomicSettlement() throws {
        try withStore { store in
            store.accountID = "acc-1"
            let app = AppModel(store: store, identity: .generateEphemeral())
            app.myAccountID = "acc-1"

            let serverA = "https://alpha.rooftop.gg"
            let serverB = "https://beta.rooftop.gg"
            let destA = ChatDestination.channel(serverURL: serverA, channelID: "ch-a", title: "#general")

            // 1. Send offline on Server A -> persisted immediately as `.queued` with reply metadata & zero offline toast.
            app.sendMessage(
                to: destA,
                text: "message hors ligne sur A",
                replyTo: 42,
                replyAuthor: "Heri",
                replyPreview: "ping",
                nonce: "nonce-a1"
            )
            XCTAssertEqual(app.outbox.items.count, 1)
            XCTAssertEqual(app.outbox.items.first?.nonce, "nonce-a1")
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .queued)
            XCTAssertEqual(app.outbox.items.first?.replyAuthor, "Heri")
            XCTAssertEqual(app.outbox.items.first?.replyPreview, "ping")
            XCTAssertNil(app.toastMessage)

            // 2. Switching displayed server to Server B MUST NOT wipe Server A's outbox.
            app.switchDisplayedServerForTesting(serverURL: serverB, slug: "beta")
            XCTAssertEqual(app.outbox.items.count, 1)
            XCTAssertEqual(app.outbox.items.first?.nonce, "nonce-a1")
            XCTAssertEqual(app.outbox.items.first?.serverURL, serverA)

            // 3. Server refusal marks `.failed` with `errorCode` WITHOUT deleting user text.
            app.handlePlaceEvent(.sendAnswered(
                serverURL: serverA,
                answer: SendAnswer(nonce: "nonce-a1", taken: false, later: false, code: "readonly")
            ))
            XCTAssertEqual(app.outbox.items.count, 1)
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .failed)
            XCTAssertEqual(app.outbox.items.first?.errorCode, "readonly")
            XCTAssertEqual(app.outbox.items.first?.text, "message hors ligne sur A")

            // 4. `sendAgain` reuses the exact same `nonce` and clears `.failed` back to `.queued` (still offline).
            let failedItem = try XCTUnwrap(app.outbox.items.first)
            app.sendAgain(failedItem)
            XCTAssertEqual(app.outbox.items.count, 1)
            XCTAssertEqual(app.outbox.items.first?.nonce, "nonce-a1")
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .queued)
            XCTAssertNil(app.outbox.items.first?.errorCode)

            // 5. Switch back to Server A and receive matching `ChannelMessage` with `nonce` -> settles atomically.
            app.switchDisplayedServerForTesting(serverURL: serverA, slug: "alpha")
            let echoed = try decodeChannelMessage(
                #"{"id":777,"channel":"ch-a","author":"m1","name":"Alex","text":"message hors ligne sur A","at":1700000001000,"nonce":"nonce-a1"}"#
            )
            app.handlePlaceEvent(.message(serverURL: serverA, message: echoed))
            XCTAssertTrue(app.outbox.items.isEmpty)
            XCTAssertEqual(app.channelMessages["ch-a"]?.map(\.id), [777])

            // 6. DirectNote with matching `nonce` settles DM outbox atomically in the same MainActor turn.
            let dmDest = ChatDestination.direct(targetID: "mat", title: "Mat", isGroup: false)
            app.sendMessage(to: dmDest, text: "coucou dm", nonce: "nonce-dm-1")
            XCTAssertEqual(app.outbox.items.map(\.nonce), ["nonce-dm-1"])

            let echoedNote = try decodeDirectNote(
                #"{"id":888,"from":"acc-1","text":"coucou dm","at":1700000002000,"nonce":"nonce-dm-1"}"#
            )
            app.handleHomeEvent(.note(with: "mat", note: echoedNote))
            XCTAssertTrue(app.outbox.items.isEmpty)
            XCTAssertEqual(app.dmMessages["mat"]?.map(\.id), [888])
        }
    }

    func testChannelEncryptionCheckUsesTargetServerURLNotOnlyActiveServer() {
        withStore { store in
            let serverA = "https://alpha.rooftop.gg"
            let serverB = "https://beta.rooftop.gg"
            store.pinEncryptedChannels(["secret-room"], for: serverA)

            let app = AppModel(store: store, identity: .generateEphemeral())
            app.switchDisplayedServerForTesting(serverURL: serverB, slug: "beta")

            XCTAssertTrue(app.isChannelEncrypted("secret-room", serverURL: serverA))
            XCTAssertFalse(app.isChannelEncrypted("secret-room", serverURL: serverB))
            XCTAssertTrue(app.isDestinationEncrypted(.channel(serverURL: serverA, channelID: "secret-room", title: "#secret")))
        }
    }

    func testDisconnectFlipsSendingToQueuedAndSignOutClearsOutbox() {
        withStore { store in
            store.accountID = "acc-1"
            let app = AppModel(store: store, identity: .generateEphemeral())
            app.myAccountID = "acc-1"

            let dm = ChatDestination.direct(targetID: "mat", title: "Mat", isGroup: false)
            app.sendMessage(to: dm, text: "in flight", nonce: "n-inflight")
            app.outbox.markSending(nonce: "n-inflight")
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .sending)

            // Home socket disconnects -> `.sending` flips back to `.queued` immediately.
            app.handleHomeEvent(.disconnected)
            XCTAssertEqual(app.outbox.items.first?.effectiveState, .queued)

            // Sign-out clears the entire outbox.
            app.resetInMemoryAccountState(leaving: "acc-1")
            XCTAssertTrue(app.outbox.items.isEmpty)
        }
    }

    // MARK: - L10n Coverage

    func testOutboxLocalizationStringsExistInFrenchEnglishAndAllLanguages() {
        let fr = L10n(.fr)
        let en = L10n(.en)

        XCTAssertEqual(fr.sendingStatus, "Envoi…")
        XCTAssertEqual(en.sendingStatus, "Sending…")
        XCTAssertEqual(fr.waitingToSend, "En attente")
        XCTAssertEqual(en.waitingToSend, "Waiting")
        XCTAssertEqual(fr.notSentStatus, "Pas envoyé")
        XCTAssertEqual(en.notSentStatus, "Not sent")
        XCTAssertEqual(fr.retrySend, "Réessayer")
        XCTAssertEqual(en.retrySend, "Retry")
        XCTAssertEqual(fr.removeUnsent, "Retirer")
        XCTAssertEqual(en.removeUnsent, "Remove")

        XCTAssertEqual(fr.outboxErrorReason("readonly"), fr.errReadonly)
        XCTAssertEqual(fr.outboxErrorReason("paused"), fr.errPaused)
        XCTAssertEqual(fr.outboxErrorReason("forbidden"), fr.errForbidden)
        XCTAssertEqual(fr.outboxErrorReason("slow_down"), fr.errSlowDown)
        XCTAssertEqual(fr.outboxErrorReason("friends"), fr.errFriends)
        XCTAssertEqual(fr.outboxErrorReason("timeout"), fr.errTimeout)
        XCTAssertEqual(fr.outboxErrorReason("e2ee_required"), fr.errE2eeRequired)
        XCTAssertNil(fr.outboxErrorReason("unknown_code"))

        for lang in RooftopLang.allCases {
            let l = L10n(lang)
            let values = [
                l.sendingStatus, l.waitingToSend, l.notSentStatus,
                l.retrySend, l.removeUnsent, l.errReadonly,
                l.errPaused, l.errForbidden, l.errSlowDown,
                l.errFriends, l.errTimeout, l.errE2eeRequired,
            ]
            for value in values {
                XCTAssertFalse(value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "Empty L10n for \(lang)")
            }
        }
    }
}
