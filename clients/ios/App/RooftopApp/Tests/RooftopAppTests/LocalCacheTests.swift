import CryptoKit
import SwiftUI
import XCTest
@testable import RooftopApp

@MainActor
final class LocalCacheTests: XCTestCase {
    private func makeTempCacheBase() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("rooftop-local-cache-tests-\(UUID().uuidString)", isDirectory: true)
    }

    private func cleanup(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    private func makeStore() -> (SessionStore, String) {
        let suite = "gg.rooftop.localcache.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        return (SessionStore(defaults: defaults, useKeychain: false), suite)
    }

    private func decodeChannelMessage(_ json: String) throws -> ChannelMessage {
        try JSONDecoder().decode(ChannelMessage.self, from: Data(json.utf8))
    }

    private func decodeDirectNote(_ json: String) throws -> DirectNote {
        try JSONDecoder().decode(DirectNote.self, from: Data(json.utf8))
    }

    private func decodeMember(id: String, name: String, online: Bool = false) throws -> Member {
        let json = #"{"id":"\#(id)","name":"\#(name)","admin":false,"online":\#(online ? "true" : "false")}"#
        return try JSONDecoder().decode(Member.self, from: Data(json.utf8))
    }

    private func makeChatItem(
        id: Int64,
        authorID: String = "u1",
        authorName: String = "Alice",
        text: String = "hello",
        at: Int64 = 1_700_000_000_000,
        files: [FileRef] = [],
        persona: MessagePersona? = nil,
        isEncrypted: Bool = false,
        e2eeEnvelope: [String: AnyCodable]? = nil,
        e2eeUnreadableReason: String? = nil
    ) -> ChatItem {
        ChatItem(
            id: id,
            authorID: authorID,
            authorName: authorName,
            text: text,
            at: at + id,
            files: files,
            reactions: [],
            reply: nil,
            edited: nil,
            isSystem: false,
            isCall: false,
            callDurationSec: nil,
            callMissed: false,
            isWizz: false,
            pinned: false,
            persona: persona,
            isEncrypted: isEncrypted,
            e2eeEnvelope: e2eeEnvelope,
            e2eeUnreadableReason: e2eeUnreadableReason
        )
    }

    private func makeSpaceSnapshot(
        me: String = "m1",
        name: String = "Guild",
        channels: [Channel] = [Channel(id: "ch-1", name: "general", kind: "text")],
        members: [Member] = []
    ) -> SpaceSnapshot {
        SpaceSnapshot(
            me: me,
            info: ServerInfo(name: name),
            invite: "inv-\(name)",
            channels: channels,
            categories: [],
            members: members,
            roles: [],
            reads: [:],
            pins: [:]
        )
    }

    // MARK: - 1. AES-256-GCM Encryption at Rest, Zero Plaintext & Backup Exclusion

    func testEncryptedAtRestZeroPlaintextAndExcludedFromBackup() throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)
        let nowMs: Int64 = 1_700_000_000_000

        let cache = LocalCacheStore(
            accountID: "raw-account-secret-42",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            now: { nowMs },
            debounceNanoseconds: 0
        )

        // Account directory uses hashed prefix, never raw accountID.
        XCTAssertFalse(cache.accountDirectoryURL.path.contains("raw-account-secret-42"))
        XCTAssertEqual(cache.accountDirectoryURL.lastPathComponent.count, 16)

        cache.scheduleSaveHome(CachedHomeSnapshot(
            spaces: [SpaceEntry(slug: "guild", name: "SecretGuildName")],
            friends: [Person(id: "f1", name: "SecretFriendName")],
            selectedSpaceSlug: "guild",
            myDisplayName: "SecretUserDisplay",
            savedAt: nowMs
        ))
        cache.scheduleSaveSpace(makeSpaceSnapshot(name: "SecretSpaceTitle"), for: "https://guild.rooftop.gg")
        cache.scheduleSaveChannelMessages(
            [makeChatItem(id: 1, text: "SUPER_SECRET_CHANNEL_MSG")],
            hasMore: false,
            lastSyncedAt: nowMs,
            serverURL: "https://guild.rooftop.gg",
            channelID: "ch-1"
        )
        cache.scheduleSaveDMMessages(
            [makeChatItem(id: 2, text: "SUPER_SECRET_DM_MSG")],
            hasMore: false,
            lastSyncedAt: nowMs,
            targetID: "f1"
        )
        cache.scheduleSaveDrafts(["ch:https://guild.rooftop.gg:ch-1": "SUPER_SECRET_DRAFT"])
        cache.flush()

        let files = [
            cache.homeFileURL(),
            cache.draftsFileURL(),
            cache.spaceFileURL(serverURL: "https://guild.rooftop.gg"),
            cache.channelFileURL(serverURL: "https://guild.rooftop.gg", channelID: "ch-1"),
            cache.dmFileURL(targetID: "f1"),
        ]
        let forbidden = [
            "SecretGuildName",
            "SecretFriendName",
            "SecretUserDisplay",
            "SecretSpaceTitle",
            "SUPER_SECRET_CHANNEL_MSG",
            "SUPER_SECRET_DM_MSG",
            "SUPER_SECRET_DRAFT",
        ]

        let dirValues = try cache.accountDirectoryURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(dirValues.isExcludedFromBackup, true)

        for file in files {
            let raw = try Data(contentsOf: file)
            XCTAssertTrue(raw.starts(with: LocalCacheStore.sealedMagic), "Missing RTC1 header on \(file.lastPathComponent)")
            for secret in forbidden {
                XCTAssertNil(raw.range(of: Data(secret.utf8)), "Plaintext leak of \(secret) in \(file.lastPathComponent)")
            }
            let rv = try file.resourceValues(forKeys: [.isExcludedFromBackupKey])
            XCTAssertEqual(rv.isExcludedFromBackup, true)
        }

        // Wrong key cannot decrypt any file.
        let wrongKeyStore = LocalCacheStore(
            accountID: "raw-account-secret-42",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: SymmetricKey(size: .bits256),
            now: { nowMs }
        )
        XCTAssertNil(wrongKeyStore.loadHome())
        XCTAssertNil(wrongKeyStore.loadDrafts())
        XCTAssertNil(wrongKeyStore.loadChannelMessages(serverURL: "https://guild.rooftop.gg", channelID: "ch-1"))

        // Tampering with ciphertext fails AES-GCM verification cleanly.
        var tampered = try Data(contentsOf: cache.homeFileURL())
        tampered[tampered.count - 1] ^= 0xFF
        try tampered.write(to: cache.homeFileURL())
        let reloaded = LocalCacheStore(
            accountID: "raw-account-secret-42",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            now: { nowMs }
        )
        XCTAssertNil(reloaded.loadHome())
        XCTAssertEqual(reloaded.loadDrafts()?["ch:https://guild.rooftop.gg:ch-1"], "SUPER_SECRET_DRAFT")
    }

    // MARK: - 2. Zero Plaintext E2EE on Disk (Defense-in-Depth Stripping)

    func testE2EEFieldsAreStrippedBeforeEncodingToDiskWhileEnvelopeStaysIntact() throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)
        let nowMs: Int64 = 1_700_000_000_000

        let cache = LocalCacheStore(
            accountID: "acc-e2ee",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            now: { nowMs },
            debounceNanoseconds: 0
        )

        let encryptedItem = makeChatItem(
            id: 10,
            text: "DECRYPTED_E2EE_SECRET_TEXT",
            files: [FileRef(id: "att-1", type: "image/png", name: "secret-attachment-name.png", encrypted: true)],
            persona: MessagePersona(id: "p1", name: "SecretPersonaAlias"),
            isEncrypted: true,
            e2eeEnvelope: ["v": AnyCodable(Int64(1)), "epoch": AnyCodable(Int64(3)), "ct": AnyCodable("SEALED_CIPHERTEXT_XYZ")],
            e2eeUnreadableReason: "stale"
        )
        let clearItem = makeChatItem(
            id: 11,
            text: "NORMAL_CLEAR_TEXT",
            files: [FileRef(id: "att-2", type: "image/jpeg", name: "normal.jpg")],
            persona: MessagePersona(id: "p2", name: "PublicAlias"),
            isEncrypted: false
        )

        cache.scheduleSaveChannelMessages(
            [encryptedItem, clearItem],
            hasMore: true,
            lastSyncedAt: nowMs,
            serverURL: "https://hub.rooftop.gg",
            channelID: "ch-priv"
        )
        cache.flush()

        // Even after opening the outer AES-GCM layer, zero E2EE decrypted plaintext exists in the JSON.
        let raw = try Data(contentsOf: cache.channelFileURL(serverURL: "https://hub.rooftop.gg", channelID: "ch-priv"))
        let box = try AES.GCM.SealedBox(combined: Data(raw.dropFirst(LocalCacheStore.sealedMagic.count)))
        let innerJSON = try AES.GCM.open(box, using: key)
        XCTAssertNil(innerJSON.range(of: Data("DECRYPTED_E2EE_SECRET_TEXT".utf8)))
        XCTAssertNil(innerJSON.range(of: Data("secret-attachment-name.png".utf8)))
        XCTAssertNil(innerJSON.range(of: Data("SecretPersonaAlias".utf8)))
        XCTAssertNotNil(innerJSON.range(of: Data("SEALED_CIPHERTEXT_XYZ".utf8)))
        XCTAssertNotNil(innerJSON.range(of: Data("NORMAL_CLEAR_TEXT".utf8)))

        let reloaded = LocalCacheStore(
            accountID: "acc-e2ee",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            now: { nowMs }
        )
        let slice = try XCTUnwrap(reloaded.loadChannelMessages(serverURL: "https://hub.rooftop.gg", channelID: "ch-priv"))
        XCTAssertEqual(slice.messages.count, 2)
        let loadedEnc = slice.messages[0]
        XCTAssertTrue(loadedEnc.isEncrypted)
        XCTAssertEqual(loadedEnc.text, "")
        XCTAssertTrue(loadedEnc.files.isEmpty)
        XCTAssertNil(loadedEnc.persona)
        XCTAssertNil(loadedEnc.e2eeUnreadableReason)
        XCTAssertEqual(loadedEnc.e2eeEnvelope?["ct"]?.value as? String, "SEALED_CIPHERTEXT_XYZ")
        XCTAssertEqual(loadedEnc.e2eeEnvelope?["epoch"]?.value as? Int64, 3)

        let loadedClear = slice.messages[1]
        XCTAssertFalse(loadedClear.isEncrypted)
        XCTAssertEqual(loadedClear.text, "NORMAL_CLEAR_TEXT")
        XCTAssertEqual(loadedClear.files.first?.name, "normal.jpg")
        XCTAssertEqual(loadedClear.persona?.name, "PublicAlias")
    }

    // MARK: - 3. Pre-First-Unlock storageLocked Guard & reloadIfUnlocked()

    func testStorageLockedRefusesOverwriteAndRecoversOnUnlock() throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)
        let nowMs: Int64 = 1_700_000_000_000

        let writer = LocalCacheStore(
            accountID: "acc-lock",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            now: { nowMs },
            debounceNanoseconds: 0
        )
        writer.scheduleSaveHome(CachedHomeSnapshot(selectedSpaceSlug: "alpha", myDisplayName: "OriginalName", savedAt: nowMs))
        writer.scheduleSaveDrafts(["dm:bob": "Important unsent draft"])
        writer.flush()

        let originalHomeBytes = try Data(contentsOf: writer.homeFileURL())
        let originalDraftsBytes = try Data(contentsOf: writer.draftsFileURL())

        final class LockFlag: @unchecked Sendable {
            var isLocked = true
        }
        let flag = LockFlag()

        let lockedStore = LocalCacheStore(
            accountID: "acc-lock",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            isKeychainLocked: { flag.isLocked },
            now: { nowMs },
            debounceNanoseconds: 0
        )
        XCTAssertTrue(lockedStore.storageLocked)
        XCTAssertNil(lockedStore.loadHome())
        XCTAssertNil(lockedStore.loadDrafts())

        // Attempt writes & prune while locked — must NOT overwrite or delete anything on disk.
        lockedStore.scheduleSaveHome(CachedHomeSnapshot(selectedSpaceSlug: "clobbered", myDisplayName: "Clobbered", savedAt: nowMs))
        lockedStore.scheduleSaveDrafts([:])
        lockedStore.pruneOnBootstrap()
        lockedStore.flush()

        XCTAssertEqual(try Data(contentsOf: writer.homeFileURL()), originalHomeBytes)
        XCTAssertEqual(try Data(contentsOf: writer.draftsFileURL()), originalDraftsBytes)

        // Unlock after first user authentication.
        flag.isLocked = false
        XCTAssertTrue(lockedStore.reloadIfUnlocked())
        XCTAssertFalse(lockedStore.storageLocked)
        XCTAssertEqual(lockedStore.loadHome()?.myDisplayName, "OriginalName")
        XCTAssertEqual(lockedStore.loadHome()?.selectedSpaceSlug, "alpha")
        XCTAssertEqual(lockedStore.loadDrafts()?["dm:bob"], "Important unsent draft")
    }

    // MARK: - 4. LRU Caps, Member Cap, Message Cap, Draft Cap & 14-Day TTL

    func testLRUBoundsMemberCapDraftCapAndMessageTTL() throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)

        final class Clock: @unchecked Sendable {
            var ms: Int64 = 1_700_000_000_000
        }
        let clock = Clock()

        let cache = LocalCacheStore(
            accountID: "acc-bounds",
            useKeychain: false,
            baseDirectory: base,
            sealingKey: key,
            now: { clock.ms },
            debounceNanoseconds: 0
        )

        // 1) Max 12 servers LRU
        for i in 0..<15 {
            clock.ms += 100
            cache.scheduleSaveSpace(makeSpaceSnapshot(name: "S\(i)"), for: "https://s\(i).rooftop.gg")
            cache.flush()
        }
        for i in 0..<3 {
            XCTAssertNil(cache.loadSpace(serverURL: "https://s\(i).rooftop.gg"))
            XCTAssertFalse(FileManager.default.fileExists(atPath: cache.spaceFileURL(serverURL: "https://s\(i).rooftop.gg").path))
        }
        for i in 3..<15 {
            XCTAssertEqual(cache.loadSpace(serverURL: "https://s\(i).rooftop.gg")?.info.name, "S\(i)")
        }

        // 2) Members capped at 500 prioritizing self and recent authors
        var manyMembers: [Member] = []
        for i in 0..<600 {
            manyMembers.append(try decodeMember(id: "m-\(i)", name: "User\(i)", online: i < 20))
        }
        let bigShot = makeSpaceSnapshot(me: "m-599", name: "Big", members: manyMembers)
        cache.scheduleSaveSpace(bigShot, for: "https://s14.rooftop.gg", prioritizedMemberIDs: ["m-550", "m-551"])
        cache.flush()
        let loadedBig = try XCTUnwrap(cache.loadSpace(serverURL: "https://s14.rooftop.gg"))
        XCTAssertEqual(loadedBig.members.count, 500)
        let keptIDs = Set(loadedBig.members.map(\.id))
        XCTAssertTrue(keptIDs.contains("m-599"))
        XCTAssertTrue(keptIDs.contains("m-550"))
        XCTAssertTrue(keptIDs.contains("m-551"))

        // 3) Max 50 messages per conversation
        let msgs75 = (1...75).map { makeChatItem(id: Int64($0), text: "msg-\($0)") }
        cache.scheduleSaveChannelMessages(msgs75, hasMore: true, lastSyncedAt: clock.ms, serverURL: "https://s14.rooftop.gg", channelID: "ch-big")
        cache.flush()
        let loadedSlice = try XCTUnwrap(cache.loadChannelMessages(serverURL: "https://s14.rooftop.gg", channelID: "ch-big"))
        XCTAssertEqual(loadedSlice.messages.count, 50)
        XCTAssertEqual(loadedSlice.messages.first?.id, 26)
        XCTAssertEqual(loadedSlice.messages.last?.id, 75)

        // 4) Max 60 channels + 40 DMs LRU
        for i in 0..<65 {
            clock.ms += 10
            cache.scheduleSaveChannelMessages([makeChatItem(id: Int64(i + 1))], hasMore: false, lastSyncedAt: clock.ms, serverURL: "https://s14.rooftop.gg", channelID: "ch-\(i)")
            cache.flush()
        }
        let survivingChannels = (0..<65).filter { cache.loadChannelMessages(serverURL: "https://s14.rooftop.gg", channelID: "ch-\($0)") != nil }
        XCTAssertEqual(survivingChannels.count, 60)
        XCTAssertNil(cache.loadChannelMessages(serverURL: "https://s14.rooftop.gg", channelID: "ch-0"))
        XCTAssertNotNil(cache.loadChannelMessages(serverURL: "https://s14.rooftop.gg", channelID: "ch-64"))

        for i in 0..<45 {
            clock.ms += 10
            cache.scheduleSaveDMMessages([makeChatItem(id: Int64(i + 1))], hasMore: false, lastSyncedAt: clock.ms, targetID: "dm-\(i)")
            cache.flush()
        }
        let survivingDMs = (0..<45).filter { cache.loadDMMessages(targetID: "dm-\($0)") != nil }
        XCTAssertEqual(survivingDMs.count, 40)
        XCTAssertNil(cache.loadDMMessages(targetID: "dm-0"))
        XCTAssertNotNil(cache.loadDMMessages(targetID: "dm-44"))

        // 5) Drafts capped at 100 entries and 4000 chars
        var manyDrafts: [String: String] = [:]
        for i in 0..<110 {
            manyDrafts[String(format: "dm:user-%03d", i)] = i == 109 ? String(repeating: "a", count: 5000) : "draft-\(i)"
        }
        cache.scheduleSaveDrafts(manyDrafts)
        cache.flush()
        let loadedDrafts = try XCTUnwrap(cache.loadDrafts())
        XCTAssertEqual(loadedDrafts.count, 100)
        XCTAssertEqual(loadedDrafts["dm:user-109"]?.count, 4000)

        // 6) 14-day TTL prunes expired message slices
        clock.ms += LocalCacheStore.messageTTLMs + 1
        cache.pruneOnBootstrap()
        XCTAssertNil(cache.loadChannelMessages(serverURL: "https://s14.rooftop.gg", channelID: "ch-64"))
        XCTAssertNil(cache.loadDMMessages(targetID: "dm-44"))
    }

    // MARK: - 5. Cold Relaunch Hydration, Server Switch, Scoped Drafts & Sign-Out Wipe

    func testColdRelaunchHydrationServerSwitchScopedDraftsAndSignOutWipe() async throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)
        let nowMs: Int64 = 1_700_000_000_000

        let (store1, suite1) = makeStore()
        defer { UserDefaults(suiteName: suite1)?.removePersistentDomain(forName: suite1) }
        let app1 = AppModel(store: store1, identity: .generateEphemeral())
        app1.cacheNow = { nowMs }
        app1.cacheFactory = { acct in
            LocalCacheStore(accountID: acct, useKeychain: false, baseDirectory: base, sealingKey: key, now: { nowMs }, debounceNanoseconds: 0)
        }
        app1.account = AccountInfo(signedIn: true, name: "Alex")
        app1.myAccountID = "acc-alex"
        app1.store.accountID = "acc-alex"

        // Populate Home & two servers with identical channel ID "general"
        let hubURL = "https://hub.rooftop.gg"
        let guildURL = "https://guild.rooftop.gg"
        app1.spaces = [
            SpaceEntry(slug: "hub", name: "Hub"),
            SpaceEntry(slug: "guild", name: "Guild"),
        ]
        app1.friends = [Person(id: "mat", name: "Mat", online: true)]

        app1.activeServerURL = hubURL
        app1.selectedSpaceSlug = "hub"
        app1.handlePlaceEvent(.welcome(PlaceWelcomePayload(
            serverURL: hubURL,
            me: "m-hub",
            info: ServerInfo(name: "Hub"),
            channels: [Channel(id: "general", name: "general", kind: "text")],
            categories: [],
            roles: [],
            members: [],
            uploadToken: nil,
            invite: nil,
            staff: false,
            caps: nil
        )))
        let hubMsg = try decodeChannelMessage(#"{"id":100,"channel":"general","author":"u1","name":"Alice","text":"from-hub","at":1700000000100}"#)
        app1.handlePlaceEvent(.history(serverURL: hubURL, channel: "general", messages: [hubMsg], more: false, before: nil))

        // Switch to Guild
        app1.selectedSpaceSlug = "guild"
        app1.switchDisplayedServerForTesting(serverURL: guildURL, slug: "guild")
        app1.handlePlaceEvent(.welcome(PlaceWelcomePayload(
            serverURL: guildURL,
            me: "m-guild",
            info: ServerInfo(name: "Guild"),
            channels: [Channel(id: "general", name: "general", kind: "text")],
            categories: [],
            roles: [],
            members: [],
            uploadToken: nil,
            invite: nil,
            staff: false,
            caps: nil
        )))
        let guildMsg = try decodeChannelMessage(#"{"id":200,"channel":"general","author":"u2","name":"Bob","text":"from-guild","at":1700000000200}"#)
        app1.handlePlaceEvent(.history(serverURL: guildURL, channel: "general", messages: [guildMsg], more: true, before: nil))

        // Server-scoped drafts for identical channel ID "general" on two servers
        let hubDest = ChatDestination.channel(serverURL: hubURL, channelID: "general", title: "#general")
        let guildDest = ChatDestination.channel(serverURL: guildURL, channelID: "general", title: "#general")
        app1.setDraft("draft for hub", for: hubDest)
        app1.setDraft("draft for guild", for: guildDest)

        // Flush on background
        app1.handleScenePhase(.background)

        // Cold relaunch in Airplane Mode (fresh AppModel, zero network)
        let (store2, suite2) = makeStore()
        defer { UserDefaults(suiteName: suite2)?.removePersistentDomain(forName: suite2) }
        store2.accountID = "acc-alex"
        let app2 = AppModel(store: store2, identity: .generateEphemeral())
        app2.cacheNow = { nowMs }
        app2.cacheFactory = { acct in
            LocalCacheStore(accountID: acct, useKeychain: false, baseDirectory: base, sealingKey: key, now: { nowMs }, debounceNanoseconds: 0)
        }

        app2.hydrateFromLocalCache(accountID: "acc-alex")

        // Instant shell & active server without spinner
        XCTAssertEqual(app2.selectedSpaceSlug, "guild")
        XCTAssertEqual(app2.spaces.map(\.slug), ["hub", "guild"])
        XCTAssertEqual(app2.friends.map(\.id), ["mat"])
        XCTAssertEqual(app2.serverInfo.name, "Guild")
        XCTAssertEqual(app2.channels.map(\.id), ["general"])
        XCTAssertEqual(app2.draft(for: hubDest), "draft for hub")
        XCTAssertEqual(app2.draft(for: guildDest), "draft for guild")

        // Open guild/#general offline -> hydrates asynchronously off MainActor without blocking UI thread
        app2.openChat(guildDest)
        await app2.waitForPendingHydrationForTesting()
        XCTAssertFalse(app2.isLoadingHistory(for: guildDest))
        XCTAssertEqual(app2.messages(for: guildDest).map(\.text), ["from-guild"])

        // Switch to hub offline -> hydrates asynchronously off MainActor, zero collision with guild/#general
        app2.switchDisplayedServerForTesting(serverURL: hubURL, slug: "hub")
        await app2.waitForPendingHydrationForTesting()
        XCTAssertEqual(app2.serverInfo.name, "Hub")
        XCTAssertEqual(app2.channels.map(\.id), ["general"])
        app2.openChat(hubDest)
        await app2.waitForPendingHydrationForTesting()
        XCTAssertFalse(app2.isLoadingHistory(for: hubDest))
        XCTAssertEqual(app2.messages(for: hubDest).map(\.text), ["from-hub"])

        // Switch back to guild -> RAM-scoped messages & loadedChannels preserved immediately (0ms RAM hit)
        app2.switchDisplayedServerForTesting(serverURL: guildURL, slug: "guild")
        XCTAssertFalse(app2.isLoadingHistory(for: guildDest))
        XCTAssertEqual(app2.messages(for: guildDest).map(\.text), ["from-guild"])

        // Clearing one draft does not affect the other server's draft
        app2.clearDraft(for: guildDest)
        XCTAssertEqual(app2.draft(for: guildDest), "")
        XCTAssertEqual(app2.draft(for: hubDest), "draft for hub")

        // Sign-out wipes disk directory and in-memory state
        let cacheDir = try XCTUnwrap(app2.localCache?.accountDirectoryURL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: cacheDir.path))
        app2.resetInMemoryAccountState(leaving: "acc-alex")
        XCTAssertFalse(FileManager.default.fileExists(atPath: cacheDir.path))
        XCTAssertNil(app2.localCache)
        XCTAssertTrue(app2.draftByTarget.isEmpty)
        XCTAssertTrue(app2.channelMessages.isEmpty)
        XCTAssertTrue(app2.dmMessages.isEmpty)
    }

    // MARK: - 6. Delta Sync (after, newer == true fallback, hasMore preservation, staleness, welcome dedup)

    func testChannelAndDMDeltaSyncNewerFallbackAndWelcomeDedup() throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)

        final class Clock: @unchecked Sendable {
            var ms: Int64 = 1_700_000_000_000
        }
        let clock = Clock()

        let (store, suite) = makeStore()
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
        let app = AppModel(store: store, identity: .generateEphemeral())
        app.cacheNow = { clock.ms }
        app.cacheFactory = { acct in
            LocalCacheStore(accountID: acct, useKeychain: false, baseDirectory: base, sealingKey: key, now: { clock.ms }, debounceNanoseconds: 0)
        }
        app.myAccountID = "acc-delta"
        app.store.accountID = "acc-delta"

        var historyRequests: [(url: String, ch: String, before: Int64?, after: Int64?)] = []
        app.onHistoryRequestForTesting = { url, ch, before, after in
            historyRequests.append((url, ch, before, after))
        }
        var dmRequests: [(target: String, after: Int64?)] = []
        app.onDMOpenRequestForTesting = { target, after in
            dmRequests.append((target, after))
        }

        let hubURL = "https://hub.rooftop.gg"
        app.activeServerURL = hubURL
        let chDest = ChatDestination.channel(serverURL: hubURL, channelID: "ch-1", title: "#general")

        // Initial load: server says more == false
        let m10 = try decodeChannelMessage(#"{"id":10,"channel":"ch-1","author":"u1","name":"A","text":"ten","at":1000}"#)
        let m11 = try decodeChannelMessage(#"{"id":11,"channel":"ch-1","author":"u1","name":"A","text":"eleven","at":1100}"#)
        app.handlePlaceEvent(.history(serverURL: hubURL, channel: "ch-1", messages: [m10, m11], more: false, before: nil))
        XCTAssertEqual(app.channelHasMore["ch-1"], false)

        // Disconnect clears roomsUpToDate; re-opening within 10 min sends delta after: 11
        app.handlePlaceEvent(.status(serverURL: hubURL, connected: false, detail: "Reconnecting"))
        historyRequests.removeAll()
        clock.ms += 60_000 // +1 min (fresh)
        app.openChat(chDest)
        XCTAssertEqual(historyRequests.count, 1)
        XCTAssertEqual(historyRequests.first?.after, 11)
        XCTAssertNil(historyRequests.first?.before)

        // Server delta reply with hardcoded more == true must NOT overwrite channelHasMore == false
        let m11Dup = try decodeChannelMessage(#"{"id":11,"channel":"ch-1","author":"u1","name":"A","text":"eleven","at":1100}"#)
        let m12 = try decodeChannelMessage(#"{"id":12,"channel":"ch-1","author":"u2","name":"B","text":"twelve","at":1200}"#)
        app.handlePlaceEvent(.history(serverURL: hubURL, channel: "ch-1", messages: [m11Dup, m12], more: true, before: nil, after: 11, newer: false))
        XCTAssertEqual(app.channelMessages["ch-1"]?.map(\.id), [10, 11, 12])
        XCTAssertEqual(app.channelHasMore["ch-1"], false)

        // Delta reply with newer == true keeps cached screen intact and triggers one latest-page fallback (after == nil)
        historyRequests.removeAll()
        let m13 = try decodeChannelMessage(#"{"id":13,"channel":"ch-1","author":"u2","name":"B","text":"thirteen","at":1300}"#)
        app.handlePlaceEvent(.history(serverURL: hubURL, channel: "ch-1", messages: [m13], more: true, before: nil, after: 12, newer: true))
        XCTAssertEqual(app.channelMessages["ch-1"]?.map(\.id), [10, 11, 12])
        XCTAssertEqual(historyRequests.count, 1)
        XCTAssertNil(historyRequests.first?.after)
        XCTAssertNil(historyRequests.first?.before)

        // Stale cache (>10 min) sends latest-page (after == nil) without clearing messages
        app.handlePlaceEvent(.status(serverURL: hubURL, connected: false, detail: "Reconnecting"))
        historyRequests.removeAll()
        clock.ms += AppModel.deltaSyncMaxAgeMs + 1000
        app.openChat(chDest)
        XCTAssertEqual(historyRequests.count, 1)
        XCTAssertNil(historyRequests.first?.after)
        XCTAssertEqual(app.channelMessages["ch-1"]?.map(\.id), [10, 11, 12])

        // Welcome deduplication: opening channel on another server should trigger ONLY 1 history request on welcome
        let guildURL = "https://guild.rooftop.gg"
        let guildCh = ChatDestination.channel(serverURL: guildURL, channelID: "ch-g", title: "#guild")
        historyRequests.removeAll()
        app.openChat(guildCh)
        XCTAssertTrue(historyRequests.isEmpty) // waiting for welcome on guild
        app.handlePlaceEvent(.welcome(PlaceWelcomePayload(
            serverURL: guildURL,
            me: "m-g",
            info: ServerInfo(name: "Guild"),
            channels: [Channel(id: "ch-g", name: "guild", kind: "text")],
            categories: [],
            roles: [],
            members: [],
            uploadToken: nil,
            invite: nil,
            staff: false,
            caps: nil
        )))
        XCTAssertEqual(historyRequests.count, 1)
        XCTAssertEqual(historyRequests.first?.ch, "ch-g")

        // Home DM delta sync: fresh cache sends after, preserves dmHasMore == false, newer == true triggers fallback
        let dmDest = ChatDestination.direct(targetID: "alice", title: "Alice", isGroup: false)
        let n1 = try decodeDirectNote(#"{"id":50,"from":"alice","text":"hi","at":2000}"#)
        app.handleHomeEvent(.notes(with: "alice", notes: [n1], more: false, before: nil))
        XCTAssertEqual(app.dmHasMore["alice"], false)

        dmRequests.removeAll()
        clock.ms += 30_000
        app.openChat(dmDest)
        XCTAssertEqual(dmRequests.count, 1)
        XCTAssertEqual(dmRequests.first?.after, 50)

        let n2 = try decodeDirectNote(#"{"id":51,"from":"alice","text":"delta","at":2100}"#)
        app.handleHomeEvent(.notes(with: "alice", notes: [n2], more: true, before: nil, after: 50, newer: false))
        XCTAssertEqual(app.dmMessages["alice"]?.map(\.id), [50, 51])
        XCTAssertEqual(app.dmHasMore["alice"], false)

        dmRequests.removeAll()
        app.handleHomeEvent(.notes(with: "alice", notes: [], more: true, before: nil, after: 51, newer: true))
        XCTAssertEqual(app.dmMessages["alice"]?.map(\.id), [50, 51])
        XCTAssertEqual(dmRequests.count, 1)
        XCTAssertNil(dmRequests.first?.after)
    }


    func testUnsyncedLivePushDoesNotSkipOfflineMessagesForChannelAndDM() throws {
        let base = makeTempCacheBase()
        defer { cleanup(base) }
        let key = SymmetricKey(size: .bits256)

        final class Clock: @unchecked Sendable {
            var ms: Int64 = 1_700_000_000_000
        }
        let clock = Clock()

        let (store, suite) = makeStore()
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
        let app = AppModel(store: store, identity: .generateEphemeral())
        app.cacheNow = { clock.ms }
        app.cacheFactory = { acct in
            LocalCacheStore(accountID: acct, useKeychain: false, baseDirectory: base, sealingKey: key, now: { clock.ms }, debounceNanoseconds: 0)
        }
        app.account = AccountInfo(signedIn: true, name: "Ayk")
        app.myAccountID = "acc-sync"

        var historyRequests: [(server: String, ch: String, before: Int64?, after: Int64?)] = []
        var dmRequests: [(target: String, after: Int64?)] = []
        app.onHistoryRequestForTesting = { s, c, b, a in historyRequests.append((s, c, b, a)) }
        app.onDMOpenRequestForTesting = { t, a in dmRequests.append((t, a)) }

        let serverURL = "https://guild.rooftop.gg"
        app.activeServerURL = serverURL
        app.handlePlaceEvent(.welcome(PlaceWelcomePayload(
            serverURL: serverURL,
            me: "m1",
            info: ServerInfo(name: "Guild"),
            channels: [Channel(id: "upd", name: "updates", kind: "text")],
            categories: [],
            roles: [],
            members: [],
            uploadToken: nil,
            invite: nil,
            staff: false,
            caps: nil
        )))
        let m1 = try decodeChannelMessage(#"{"id":6539,"channel":"upd","author":"u1","name":"Ludus","text":"check V2?","at":1000}"#)
        let m2 = try decodeChannelMessage(#"{"id":6540,"channel":"upd","author":"u1","name":"Ludus","text":"ou lundi","at":1010}"#)
        app.handlePlaceEvent(.history(serverURL: serverURL, channel: "upd", messages: [m1, m2], more: true, before: nil))

        // Disconnect, 2 minutes pass, reconnect -> room is NOT yet synced on the new connection.
        app.handlePlaceEvent(.status(serverURL: serverURL, connected: false, detail: "Reconnecting"))
        clock.ms += 120_000
        app.handlePlaceEvent(.status(serverURL: serverURL, connected: true, detail: "Online"))

        // Live push #6625 arrives while #6588..#6589 were sent from another device during disconnect.
        let mPush = try decodeChannelMessage(#"{"id":6625,"channel":"upd","author":"u1","name":"Ludus","text":"vasi lundi","at":1050}"#)
        app.handlePlaceEvent(.message(serverURL: serverURL, message: mPush))

        // Opening #upd must ask after: 6540 (contiguous watermark), NEVER after: 6625!
        historyRequests.removeAll()
        app.openChat(.channel(serverURL: serverURL, channelID: "upd", title: "#updates"))
        XCTAssertEqual(historyRequests.count, 1)
        XCTAssertEqual(historyRequests.first?.after, 6540)

        let gap1 = try decodeChannelMessage(#"{"id":6588,"channel":"upd","author":"m1","name":"Ayk","text":"lundi","at":1020}"#)
        let gap2 = try decodeChannelMessage(#"{"id":6589,"channel":"upd","author":"m1","name":"Ayk","text":"deep","at":1030}"#)
        app.handlePlaceEvent(.history(serverURL: serverURL, channel: "upd", messages: [gap1, gap2, mPush], more: true, before: nil, after: 6540, newer: false))
        XCTAssertEqual(app.channelMessages["upd"]?.map(\.id), [6539, 6540, 6588, 6589, 6625])

        // Stale cache (>10 min) + live push #6700 must NOT falsely become fresh -> must fetch full page (after == nil).
        app.handlePlaceEvent(.status(serverURL: serverURL, connected: false, detail: "Reconnecting"))
        clock.ms += AppModel.deltaSyncMaxAgeMs + 60_000
        app.handlePlaceEvent(.status(serverURL: serverURL, connected: true, detail: "Online"))
        let mStalePush = try decodeChannelMessage(#"{"id":6700,"channel":"upd","author":"u1","name":"Ludus","text":"later","at":2000}"#)
        app.handlePlaceEvent(.message(serverURL: serverURL, message: mStalePush))
        historyRequests.removeAll()
        app.openChat(.channel(serverURL: serverURL, channelID: "upd", title: "#updates"))
        XCTAssertEqual(historyRequests.count, 1)
        XCTAssertNil(historyRequests.first?.after)

        // Exact same guarantee for Home DMs: unsynced live DM push must not advance watermark or freshness.
        let n1 = try decodeDirectNote(#"{"id":80,"from":"alice","text":"hi","at":3000}"#)
        app.handleHomeEvent(.notes(with: "alice", notes: [n1], more: false, before: nil))
        app.handleHomeEvent(.disconnected)
        clock.ms += 60_000
        app.handleHomeEvent(.connected)
        let nPush = try decodeDirectNote(#"{"id":90,"from":"alice","text":"live","at":3050}"#)
        app.handleHomeEvent(.note(with: "alice", note: nPush))
        dmRequests.removeAll()
        app.openChat(.direct(targetID: "alice", title: "Alice", isGroup: false))
        XCTAssertEqual(dmRequests.count, 1)
        XCTAssertEqual(dmRequests.first?.after, 80)
    }

    func testMergeLatestPageDropsDisjointCacheWhenMoreThan50MessagesMissed() throws {
        func mk(_ id: Int64) throws -> ChatItem {
            try decodeChannelMessage(#"{"id":\#(id),"channel":"wow","author":"u1","name":"Ludus","text":"m\#(id)","at":\#(1000 + id)}"#).toChatItem()
        }
        let cached = try (1...50).map { try mk(Int64($0)) }
        let latest = try (200...249).map { try mk(Int64($0)) }

        // Disjoint window (>50 messages missed): MUST replace with latest instead of keeping a permanent 51..199 hole.
        let disjoint = AppModel.mergeLatestPageMessages(existing: cached, incoming: latest, more: true, syncedID: 50)
        XCTAssertEqual(disjoint.map(\.id), Array(200...249))

        // Legacy cache (nil watermark): MUST also replace rather than splicing a hole.
        let legacy = AppModel.mergeLatestPageMessages(existing: cached, incoming: latest, more: true, syncedID: nil)
        XCTAssertEqual(legacy.map(\.id), Array(200...249))

        // Contiguous overlapping history (paginated earlier): preserves 1..199 + 200..249 without gap.
        let overlappingExisting = try (1...220).map { try mk(Int64($0)) }
        let contiguous = AppModel.mergeLatestPageMessages(existing: overlappingExisting, incoming: latest, more: true, syncedID: 220)
        XCTAssertEqual(contiguous.map(\.id), Array(1...249))

        // Stale older (`before`) page after latest replaced the window MUST be dropped.
        let staleOlder = try (1...20).map { try mk(Int64($0)) }
        XCTAssertNil(AppModel.mergeOlderPageMessages(existing: latest, incoming: staleOlder, before: 50))
        let validOlder = try (180...199).map { try mk(Int64($0)) }
        XCTAssertEqual(AppModel.mergeOlderPageMessages(existing: latest, incoming: validOlder, before: 200)?.map(\.id), Array(180...249))
    }
}
