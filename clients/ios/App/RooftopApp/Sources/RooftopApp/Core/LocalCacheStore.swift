import CryptoKit
import Foundation

// MARK: - Persisted Cache Payloads

struct CachedHomeSnapshot: Codable, Equatable, Sendable {
    var spaces: [SpaceEntry]
    var hubLeft: Bool
    var friends: [Person]
    var groups: [GroupChat]
    var dmRequests: [DmRequest]
    var roomPrefs: [String: RoomPref]
    var dmPrefs: [String: DmPref]
    var catchup: HomeCatchupResponse
    var selectedSpaceSlug: String
    var myDisplayName: String
    var myAvatar: String?
    var myColor: String
    var myProfileColor: String?
    var myStyle: ChatStyle?
    var myProfiles: [UserProfile]
    var savedAt: Int64

    init(
        spaces: [SpaceEntry] = [],
        hubLeft: Bool = false,
        friends: [Person] = [],
        groups: [GroupChat] = [],
        dmRequests: [DmRequest] = [],
        roomPrefs: [String: RoomPref] = [:],
        dmPrefs: [String: DmPref] = [:],
        catchup: HomeCatchupResponse = HomeCatchupResponse(),
        selectedSpaceSlug: String = "hub",
        myDisplayName: String = "",
        myAvatar: String? = nil,
        myColor: String = "#6554FA",
        myProfileColor: String? = nil,
        myStyle: ChatStyle? = nil,
        myProfiles: [UserProfile] = [],
        savedAt: Int64 = HeldSend.nowMs()
    ) {
        self.spaces = spaces
        self.hubLeft = hubLeft
        self.friends = friends.map { $0.strippedForDisk() }
        self.groups = groups.map { $0.strippedForDisk() }
        self.dmRequests = dmRequests
        self.roomPrefs = roomPrefs
        self.dmPrefs = dmPrefs
        self.catchup = catchup
        self.selectedSpaceSlug = selectedSpaceSlug
        self.myDisplayName = myDisplayName
        self.myAvatar = myAvatar
        self.myColor = myColor
        self.myProfileColor = myProfileColor
        self.myStyle = myStyle
        self.myProfiles = myProfiles
        self.savedAt = savedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        spaces = (try? c.decode([SpaceEntry].self, forKey: .spaces)) ?? []
        hubLeft = (try? c.decode(Bool.self, forKey: .hubLeft)) ?? false
        friends = (try? c.decode([Person].self, forKey: .friends)) ?? []
        groups = (try? c.decode([GroupChat].self, forKey: .groups)) ?? []
        dmRequests = (try? c.decode([DmRequest].self, forKey: .dmRequests)) ?? []
        roomPrefs = (try? c.decode([String: RoomPref].self, forKey: .roomPrefs)) ?? [:]
        dmPrefs = (try? c.decode([String: DmPref].self, forKey: .dmPrefs)) ?? [:]
        catchup = (try? c.decode(HomeCatchupResponse.self, forKey: .catchup)) ?? HomeCatchupResponse()
        selectedSpaceSlug = (try? c.decode(String.self, forKey: .selectedSpaceSlug)) ?? "hub"
        myDisplayName = (try? c.decode(String.self, forKey: .myDisplayName)) ?? ""
        myAvatar = try? c.decodeIfPresent(String.self, forKey: .myAvatar)
        myColor = (try? c.decode(String.self, forKey: .myColor)) ?? "#6554FA"
        myProfileColor = try? c.decodeIfPresent(String.self, forKey: .myProfileColor)
        myStyle = try? c.decodeIfPresent(ChatStyle.self, forKey: .myStyle)
        myProfiles = (try? c.decode([UserProfile].self, forKey: .myProfiles)) ?? []
        savedAt = (try? c.decode(Int64.self, forKey: .savedAt)) ?? 0
    }
}

struct CachedSpaceRecord: Codable, Equatable, Sendable {
    var serverURL: String
    var snapshot: SpaceSnapshot
    var savedAt: Int64
}

struct CachedMessageSlice: Codable, Equatable, Sendable {
    var messages: [ChatItem]
    var hasMore: Bool
    var lastSyncedAt: Int64
    var lastSyncedID: Int64?
    var savedAt: Int64

    init(messages: [ChatItem], hasMore: Bool, lastSyncedAt: Int64, lastSyncedID: Int64? = nil, savedAt: Int64) {
        self.messages = messages
        self.hasMore = hasMore
        self.lastSyncedAt = lastSyncedAt
        self.lastSyncedID = lastSyncedID
        self.savedAt = savedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messages = (try? c.decode([ChatItem].self, forKey: .messages)) ?? []
        hasMore = (try? c.decode(Bool.self, forKey: .hasMore)) ?? true
        lastSyncedAt = (try? c.decode(Int64.self, forKey: .lastSyncedAt)) ?? 0
        lastSyncedID = try? c.decodeIfPresent(Int64.self, forKey: .lastSyncedID)
        savedAt = (try? c.decode(Int64.self, forKey: .savedAt)) ?? 0
    }
}

struct CachedDraftEntry: Codable, Equatable, Sendable {
    var text: String
    var updatedAt: Int64
}

struct CachedDrafts: Codable, Equatable, Sendable {
    var entries: [String: CachedDraftEntry]
    var savedAt: Int64
}

private struct CacheManifest: Codable, Equatable, Sendable {
    var spaces: [String: Int64] = [:]
    var channels: [String: Int64] = [:]
    var dms: [String: Int64] = [:]
}

// MARK: - Encrypted Bounded Local Cache Store

/// Encrypted, bounded, per-account local disk cache for instant cold launch, zero-reload server switching,
/// offline reading, and persistent server-scoped drafts.
///
/// Mirrors `MessageOutbox`'s hardened storage pattern:
/// - AES-256-GCM with Keychain-stored 256-bit key (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`)
/// - Magic header `"RTC1"` — fail-closed (never writes plaintext on Keychain or encryption failure)
/// - `FileProtectionType.completeUntilFirstUserAuthentication` + `isExcludedFromBackup = true`
/// - `storageLocked` pre-first-unlock guard that refuses disk overwrites until `reloadIfUnlocked()` succeeds
/// - E2EE defense-in-depth: strips decrypted `text`, `files`, and `persona` before encoding `isEncrypted == true` items
@MainActor
final class LocalCacheStore {
    nonisolated static let sealedMagic = Data([0x52, 0x54, 0x43, 0x31]) // "RTC1"
    nonisolated static let keyService = "gg.rooftop.Rooftop.cache.key"

    nonisolated static let maxSpaces = 12
    nonisolated static let maxChannelSlices = 60
    nonisolated static let maxDMSlices = 40
    nonisolated static let maxMessagesPerSlice = 50
    nonisolated static let maxMembersPerSpace = SpaceSnapshot.maxCachedMembers
    nonisolated static let maxDrafts = 100
    nonisolated static let maxDraftChars = RooftopConfig.messageMaxChars
    nonisolated static let messageTTLMs: Int64 = 14 * 24 * 3_600_000
    nonisolated static let defaultDebounceNanoseconds: UInt64 = 350_000_000

    let accountID: String
    /// True when the device booted before first unlock (or Keychain/file access failed with EPERM).
    /// While true, all writes and evictions refuse to touch disk until `reloadIfUnlocked()` succeeds.
    private(set) var storageLocked = false

    private let ioQueue = DispatchQueue(label: "gg.rooftop.local-cache.io", qos: .utility)
    private let backend: DiskBackend
    private let debounceNanoseconds: UInt64
    private let now: @Sendable () -> Int64

    private enum WriteKey: Hashable {
        case home
        case space(String)
        case channel(String, String)
        case dm(String)
        case drafts
    }

    private enum PendingPayload: Sendable {
        case home(CachedHomeSnapshot)
        case space(serverURL: String, snapshot: SpaceSnapshot, prioritizedMemberIDs: Set<String>)
        case channel(serverURL: String, channelID: String, slice: CachedMessageSlice)
        case dm(targetID: String, slice: CachedMessageSlice)
        case drafts([String: CachedDraftEntry])
    }

    private var pendingWrites: [WriteKey: PendingPayload] = [:]
    private var debounceTasks: [WriteKey: Task<Void, Never>] = [:]
    private var draftEntriesInMemory: [String: CachedDraftEntry] = [:]
    private var lastDraftTick: Int64 = 0

    private func nextDraftTick() -> Int64 {
        let wall = now()
        let next = wall > lastDraftTick ? wall : (lastDraftTick + 1)
        lastDraftTick = next
        return next
    }

    var accountDirectoryURL: URL { backend.accountDir }

    nonisolated static func defaultRootDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("RooftopCache", isDirectory: true)
    }

    nonisolated static func accountDirectory(for accountID: String, baseDirectory: URL? = nil) -> URL {
        let root = baseDirectory ?? defaultRootDirectory()
        return root.appendingPathComponent(hashKey(accountID), isDirectory: true)
    }

    nonisolated static func hashKey(_ input: String) -> String {
        let digest = SHA256.hash(data: Data(input.utf8))
        return digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    nonisolated static func normalizeServerURL(_ url: String) -> String {
        url.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
    }

    nonisolated static func keyAccount(for accountID: String) -> String {
        "aes256-\(accountID)"
    }

    /// Defense-in-depth sanitizer: strips all decrypted E2EE content before encoding to disk while keeping the sealed envelope.
    nonisolated static func sanitizeForDisk(_ item: ChatItem) -> ChatItem {
        guard item.isEncrypted else { return item }
        var copy = item
        copy.text = ""
        copy.files = []
        copy.persona = nil
        copy.e2eeUnreadableReason = nil
        return copy
    }

    /// Strips E2EE plaintext and bounds a message list to the latest `maxMessagesPerSlice` items.
    nonisolated static func boundedSanitizedMessages(_ messages: [ChatItem], limit: Int = maxMessagesPerSlice) -> [ChatItem] {
        let tail = messages.count > limit ? Array(messages.suffix(limit)) : messages
        return tail.map(sanitizeForDisk)
    }

    /// Wipes a specific account's cache directory and Keychain key without instantiating a store.
    nonisolated static func wipeAccount(_ accountID: String, useKeychain: Bool = true, baseDirectory: URL? = nil) {
        guard !accountID.isEmpty else { return }
        let dir = accountDirectory(for: accountID, baseDirectory: baseDirectory)
        try? FileManager.default.removeItem(at: dir)
        if useKeychain {
            DeviceIdentity.deleteKeychainData(service: keyService, account: keyAccount(for: accountID))
        }
    }

    init(
        accountID: String,
        useKeychain: Bool = true,
        baseDirectory: URL? = nil,
        sealingKey: SymmetricKey? = nil,
        isKeychainLocked: @escaping @Sendable () -> Bool = { false },
        now: @escaping @Sendable () -> Int64 = { HeldSend.nowMs() },
        debounceNanoseconds: UInt64 = LocalCacheStore.defaultDebounceNanoseconds
    ) {
        self.accountID = accountID
        self.now = now
        self.debounceNanoseconds = debounceNanoseconds
        self.backend = DiskBackend(
            accountID: accountID,
            baseDirectory: baseDirectory,
            useKeychain: useKeychain,
            sealingKey: sealingKey,
            isKeychainLocked: isKeychainLocked,
            now: now
        )
        let locked = ioQueue.sync {
            backend.probeAndLoadManifest()
            return backend.storageLocked
        }
        self.storageLocked = locked
    }

    /// Re-attempts unlocking Keychain and reading storage after first unlock (e.g. `.active` scene phase).
    /// Returns `true` when storage transitioned from locked to unlocked.
    @discardableResult
    func reloadIfUnlocked() -> Bool {
        guard storageLocked else { return false }
        let locked = ioQueue.sync {
            backend.probeAndLoadManifest()
            return backend.storageLocked
        }
        storageLocked = locked
        return !locked
    }

    /// Prunes expired message slices (>14 days) and enforces LRU caps on bootstrap.
    func pruneOnBootstrap() {
        guard !storageLocked else { return }
        let locked = ioQueue.sync {
            backend.pruneExpiredAndEnforceCaps()
            return backend.storageLocked
        }
        storageLocked = locked
    }

    // MARK: - Synchronous Loads (Cold Launch / Instant Server Switch / Open Chat)

    func loadHome() -> CachedHomeSnapshot? {
        if case .home(let pending) = pendingWrites[.home] {
            return pending
        }
        let result: (CachedHomeSnapshot?, Bool) = ioQueue.sync {
            let snap = backend.loadHome()
            return (snap, backend.storageLocked)
        }
        storageLocked = result.1
        return result.0
    }

    func loadSpace(serverURL: String) -> SpaceSnapshot? {
        let norm = Self.normalizeServerURL(serverURL)
        if case .space(_, let snapshot, _) = pendingWrites[.space(norm)] {
            return snapshot
        }
        let result: (SpaceSnapshot?, Bool) = ioQueue.sync {
            let snap = backend.loadSpace(serverURL: serverURL)
            return (snap, backend.storageLocked)
        }
        storageLocked = result.1
        return result.0
    }

    func loadChannelMessages(serverURL: String, channelID: String) -> CachedMessageSlice? {
        let norm = Self.normalizeServerURL(serverURL)
        if case .channel(_, _, let slice) = pendingWrites[.channel(norm, channelID)] {
            return slice
        }
        let result: (CachedMessageSlice?, Bool) = ioQueue.sync {
            let slice = backend.loadChannelMessages(serverURL: serverURL, channelID: channelID)
            return (slice, backend.storageLocked)
        }
        storageLocked = result.1
        return result.0
    }

    func loadDMMessages(targetID: String) -> CachedMessageSlice? {
        if case .dm(_, let slice) = pendingWrites[.dm(targetID)] {
            return slice
        }
        let result: (CachedMessageSlice?, Bool) = ioQueue.sync {
            let slice = backend.loadDMMessages(targetID: targetID)
            return (slice, backend.storageLocked)
        }
        storageLocked = result.1
        return result.0
    }

    // MARK: - Non-Blocking Async Loads (Off MainActor for 0ms Screen & Chat Switches)

    func loadSpaceAsync(serverURL: String) async -> SpaceSnapshot? {
        let norm = Self.normalizeServerURL(serverURL)
        if case .space(_, let snapshot, _) = pendingWrites[.space(norm)] {
            return snapshot
        }
        let backend = self.backend
        let queue = self.ioQueue
        let result: (SpaceSnapshot?, Bool) = await withCheckedContinuation { continuation in
            let work = DispatchWorkItem(qos: .userInitiated) {
                let snap = backend.loadSpace(serverURL: serverURL)
                continuation.resume(returning: (snap, backend.storageLocked))
            }
            queue.async(execute: work)
        }
        storageLocked = result.1
        return result.0
    }

    func loadChannelMessagesAsync(serverURL: String, channelID: String) async -> CachedMessageSlice? {
        let norm = Self.normalizeServerURL(serverURL)
        if case .channel(_, _, let slice) = pendingWrites[.channel(norm, channelID)] {
            return slice
        }
        let backend = self.backend
        let queue = self.ioQueue
        let result: (CachedMessageSlice?, Bool) = await withCheckedContinuation { continuation in
            let work = DispatchWorkItem(qos: .userInitiated) {
                let slice = backend.loadChannelMessages(serverURL: serverURL, channelID: channelID)
                continuation.resume(returning: (slice, backend.storageLocked))
            }
            queue.async(execute: work)
        }
        storageLocked = result.1
        return result.0
    }

    func loadDMMessagesAsync(targetID: String) async -> CachedMessageSlice? {
        if case .dm(_, let slice) = pendingWrites[.dm(targetID)] {
            return slice
        }
        let backend = self.backend
        let queue = self.ioQueue
        let result: (CachedMessageSlice?, Bool) = await withCheckedContinuation { continuation in
            let work = DispatchWorkItem(qos: .userInitiated) {
                let slice = backend.loadDMMessages(targetID: targetID)
                continuation.resume(returning: (slice, backend.storageLocked))
            }
            queue.async(execute: work)
        }
        storageLocked = result.1
        return result.0
    }

    func loadDrafts() -> [String: String]? {
        if case .drafts(let pendingEntries) = pendingWrites[.drafts] {
            return pendingEntries.mapValues(\.text)
        }
        let result: (CachedDrafts?, Bool) = ioQueue.sync {
            let loaded = backend.loadDrafts()
            return (loaded, backend.storageLocked)
        }
        storageLocked = result.1
        guard let loaded = result.0 else { return nil }
        draftEntriesInMemory = loaded.entries
        return loaded.entries.mapValues(\.text)
    }

    // MARK: - Debounced Async Writes (Off MainActor)

    func scheduleSaveHome(_ snapshot: CachedHomeSnapshot) {
        guard !storageLocked else { return }
        var copy = snapshot
        copy.savedAt = now()
        enqueueWrite(.home, payload: .home(copy))
    }

    func scheduleSaveSpace(_ snapshot: SpaceSnapshot, for serverURL: String, prioritizedMemberIDs: Set<String> = []) {
        guard !storageLocked else { return }
        let norm = Self.normalizeServerURL(serverURL)
        let bounded = snapshot.boundedForDisk(prioritizedMemberIDs: prioritizedMemberIDs, limit: Self.maxMembersPerSpace)
        enqueueWrite(.space(norm), payload: .space(serverURL: serverURL, snapshot: bounded, prioritizedMemberIDs: prioritizedMemberIDs))
    }

    func scheduleSaveChannelMessages(_ messages: [ChatItem], hasMore: Bool, lastSyncedAt: Int64, lastSyncedID: Int64? = nil, serverURL: String, channelID: String) {
        guard !storageLocked else { return }
        let norm = Self.normalizeServerURL(serverURL)
        let slice = CachedMessageSlice(
            messages: Self.boundedSanitizedMessages(messages),
            hasMore: hasMore,
            lastSyncedAt: lastSyncedAt,
            lastSyncedID: lastSyncedID,
            savedAt: now()
        )
        enqueueWrite(.channel(norm, channelID), payload: .channel(serverURL: serverURL, channelID: channelID, slice: slice))
    }

    func scheduleSaveDMMessages(_ messages: [ChatItem], hasMore: Bool, lastSyncedAt: Int64, lastSyncedID: Int64? = nil, targetID: String) {
        guard !storageLocked else { return }
        let slice = CachedMessageSlice(
            messages: Self.boundedSanitizedMessages(messages),
            hasMore: hasMore,
            lastSyncedAt: lastSyncedAt,
            lastSyncedID: lastSyncedID,
            savedAt: now()
        )
        enqueueWrite(.dm(targetID), payload: .dm(targetID: targetID, slice: slice))
    }

    func scheduleSaveDrafts(_ drafts: [String: String]) {
        guard !storageLocked else { return }
        var nextEntries: [String: CachedDraftEntry] = [:]
        for key in drafts.keys.sorted() {
            guard let rawText = drafts[key] else { continue }
            let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let bounded = String(rawText.prefix(Self.maxDraftChars))
            if let existing = draftEntriesInMemory[key], existing.text == bounded {
                nextEntries[key] = existing
            } else {
                nextEntries[key] = CachedDraftEntry(text: bounded, updatedAt: nextDraftTick())
            }
        }
        if nextEntries.count > Self.maxDrafts {
            let sorted = nextEntries.sorted { lhs, rhs in
                if lhs.value.updatedAt != rhs.value.updatedAt {
                    return lhs.value.updatedAt > rhs.value.updatedAt
                }
                return lhs.key < rhs.key
            }
            nextEntries = Dictionary(uniqueKeysWithValues: sorted.prefix(Self.maxDrafts).map { ($0.key, $0.value) })
        }
        draftEntriesInMemory = nextEntries
        enqueueWrite(.drafts, payload: .drafts(nextEntries))
    }

    func forgetSpace(serverURL: String) {
        guard !storageLocked else { return }
        let norm = Self.normalizeServerURL(serverURL)
        debounceTasks.removeValue(forKey: .space(norm))?.cancel()
        pendingWrites.removeValue(forKey: .space(norm))
        // Also cancel any pending channel writes for that server.
        let matchingKeys = pendingWrites.keys.filter {
            if case .channel(let srv, _) = $0 { return srv == norm }
            return false
        }
        for key in matchingKeys {
            debounceTasks.removeValue(forKey: key)?.cancel()
            pendingWrites.removeValue(forKey: key)
        }
        ioQueue.async { [backend] in
            backend.forgetSpace(serverURL: serverURL)
        }
    }

    /// Immediately persists all pending debounced writes synchronously (e.g. on `.background` scene phase).
    func flush() {
        for (_, task) in debounceTasks {
            task.cancel()
        }
        debounceTasks.removeAll()
        let toFlush = pendingWrites
        pendingWrites.removeAll()
        guard !storageLocked else { return }
        let locked = ioQueue.sync {
            for (_, payload) in toFlush {
                backend.commit(payload)
            }
            return backend.storageLocked
        }
        storageLocked = locked
    }

    /// Cancels pending writes, deletes the entire per-account cache directory, and removes its Keychain sealing key.
    func clear() {
        for (_, task) in debounceTasks {
            task.cancel()
        }
        debounceTasks.removeAll()
        pendingWrites.removeAll()
        draftEntriesInMemory.removeAll()
        storageLocked = false
        ioQueue.sync {
            backend.clear()
        }
    }

    // MARK: - File Path Helpers (Internal for Tests)

    func homeFileURL() -> URL { backend.homeFileURL }
    func draftsFileURL() -> URL { backend.draftsFileURL }
    func spaceFileURL(serverURL: String) -> URL { backend.spaceFileURL(serverURL: serverURL) }
    func channelFileURL(serverURL: String, channelID: String) -> URL { backend.channelFileURL(serverURL: serverURL, channelID: channelID) }
    func dmFileURL(targetID: String) -> URL { backend.dmFileURL(targetID: targetID) }

    // MARK: - Debounce Queue

    private func enqueueWrite(_ key: WriteKey, payload: PendingPayload) {
        pendingWrites[key] = payload
        debounceTasks[key]?.cancel()
        let delay = debounceNanoseconds
        debounceTasks[key] = Task { [weak self] in
            if delay > 0 {
                try? await Task.sleep(nanoseconds: delay)
            }
            guard !Task.isCancelled else { return }
            self?.drainPendingKey(key)
        }
    }

    private func drainPendingKey(_ key: WriteKey) {
        debounceTasks.removeValue(forKey: key)
        guard let payload = pendingWrites.removeValue(forKey: key) else { return }
        guard !storageLocked else { return }
        ioQueue.async { [weak self, backend] in
            backend.commit(payload)
            let isLocked = backend.storageLocked
            if isLocked {
                Task { @MainActor [weak self] in
                    self?.storageLocked = true
                }
            }
        }
    }

    // MARK: - Serial Disk & Crypto Backend

    private final class DiskBackend: @unchecked Sendable {
        let accountID: String
        let rootDir: URL
        let accountDir: URL
        let spacesDir: URL
        let messagesDir: URL
        let homeFileURL: URL
        let draftsFileURL: URL
        let manifestFileURL: URL

        private let useKeychain: Bool
        private let injectedKey: SymmetricKey?
        private let isKeychainLockedOverride: @Sendable () -> Bool
        private let now: @Sendable () -> Int64
        private var cachedKey: SymmetricKey?
        private var manifest = CacheManifest()
        private var lastOrderTick: Int64 = 0
        var storageLocked = false

        private func nextOrderTick() -> Int64 {
            let wall = now()
            let next = wall > lastOrderTick ? wall : (lastOrderTick + 1)
            lastOrderTick = next
            return next
        }

        init(
            accountID: String,
            baseDirectory: URL?,
            useKeychain: Bool,
            sealingKey: SymmetricKey?,
            isKeychainLocked: @escaping @Sendable () -> Bool,
            now: @escaping @Sendable () -> Int64
        ) {
            self.accountID = accountID
            let root = baseDirectory ?? LocalCacheStore.defaultRootDirectory()
            self.rootDir = root
            self.accountDir = root.appendingPathComponent(LocalCacheStore.hashKey(accountID), isDirectory: true)
            self.spacesDir = accountDir.appendingPathComponent("spaces", isDirectory: true)
            self.messagesDir = accountDir.appendingPathComponent("messages", isDirectory: true)
            self.homeFileURL = accountDir.appendingPathComponent("home.bin", isDirectory: false)
            self.draftsFileURL = accountDir.appendingPathComponent("drafts.bin", isDirectory: false)
            self.manifestFileURL = accountDir.appendingPathComponent("meta.bin", isDirectory: false)
            self.useKeychain = useKeychain
            self.injectedKey = sealingKey
            self.isKeychainLockedOverride = isKeychainLocked
            self.now = now
        }

        func spaceFileName(serverURL: String) -> String {
            "\(LocalCacheStore.hashKey(LocalCacheStore.normalizeServerURL(serverURL))).bin"
        }

        func channelFileName(serverURL: String, channelID: String) -> String {
            "ch_\(LocalCacheStore.hashKey(LocalCacheStore.normalizeServerURL(serverURL)))_\(LocalCacheStore.hashKey(channelID)).bin"
        }

        func dmFileName(targetID: String) -> String {
            "dm_\(LocalCacheStore.hashKey(targetID)).bin"
        }

        func spaceFileURL(serverURL: String) -> URL {
            spacesDir.appendingPathComponent(spaceFileName(serverURL: serverURL), isDirectory: false)
        }

        func channelFileURL(serverURL: String, channelID: String) -> URL {
            messagesDir.appendingPathComponent(channelFileName(serverURL: serverURL, channelID: channelID), isDirectory: false)
        }

        func dmFileURL(targetID: String) -> URL {
            messagesDir.appendingPathComponent(dmFileName(targetID: targetID), isDirectory: false)
        }

        // MARK: - Keychain Sealing Key Resolution (Fail-Closed)

        private func resolveSealingKey(createIfMissing: Bool) -> (key: SymmetricKey?, locked: Bool) {
            if isKeychainLockedOverride() {
                return (nil, true)
            }
            if let injectedKey {
                return (injectedKey, false)
            }
            if let cachedKey {
                return (cachedKey, false)
            }
            if useKeychain {
                let acct = LocalCacheStore.keyAccount(for: accountID)
                let lookup = DeviceIdentity.lookUpKeychain(service: LocalCacheStore.keyService, account: acct)
                if lookup.locked {
                    return (nil, true)
                }
                if let raw = lookup.data, raw.count == 32 {
                    let key = SymmetricKey(data: raw)
                    cachedKey = key
                    return (key, false)
                }
                guard createIfMissing else {
                    return (nil, false)
                }
                let fresh = SymmetricKey(size: .bits256)
                let rawBytes = fresh.withUnsafeBytes { Data($0) }
                guard DeviceIdentity.writeKeychainData(rawBytes, service: LocalCacheStore.keyService, account: acct) else {
                    // Fail-closed: never fall back to plaintext on Keychain write failure.
                    return (nil, true)
                }
                cachedKey = fresh
                return (fresh, false)
            }
            // Isolated non-Keychain test store without an injected key: still AES-256-GCM encrypted at rest.
            let digest = SHA256.hash(data: Data(accountDir.path.utf8))
            let key = SymmetricKey(data: Data(digest))
            cachedKey = key
            return (key, false)
        }

        private static func isPermissionLockError(_ error: Error) -> Bool {
            let nsErr = error as NSError
            if nsErr.domain == NSCocoaErrorDomain && (
                nsErr.code == NSFileReadNoPermissionError ||
                nsErr.code == NSFileReadUnknownError
            ) {
                return true
            }
            if nsErr.domain == NSPOSIXErrorDomain && (
                nsErr.code == Int(EPERM) || nsErr.code == Int(EACCES)
            ) {
                return true
            }
            return false
        }

        func probeAndLoadManifest() {
            let keyRes = resolveSealingKey(createIfMissing: false)
            if keyRes.locked {
                storageLocked = true
                return
            }
            let fm = FileManager.default
            // Probe readability of an existing file if present to catch pre-first-unlock FileProtection errors.
            let probeFiles = [manifestFileURL, homeFileURL, draftsFileURL]
            for file in probeFiles where fm.fileExists(atPath: file.path) {
                do {
                    _ = try Data(contentsOf: file)
                } catch {
                    if Self.isPermissionLockError(error) {
                        storageLocked = true
                        return
                    }
                }
            }
            storageLocked = false
            if let loaded = readSealed(CacheManifest.self, from: manifestFileURL) {
                manifest = loaded
                let maxSpace = loaded.spaces.values.max() ?? 0
                let maxCh = loaded.channels.values.max() ?? 0
                let maxDm = loaded.dms.values.max() ?? 0
                lastOrderTick = max(lastOrderTick, max(maxSpace, max(maxCh, maxDm)))
            } else if !storageLocked {
                manifest = CacheManifest()
            }
        }

        // MARK: - Sealed Read / Write

        private func ensureProtectedDirectory(_ dir: URL) throws {
            let fm = FileManager.default
            try fm.createDirectory(
                at: dir,
                withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
            var mutableDir = dir
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? mutableDir.setResourceValues(values)
        }

        @discardableResult
        private func writeSealed<T: Encodable>(_ value: T, to url: URL) -> Bool {
            guard !storageLocked else { return false }
            let keyRes = resolveSealingKey(createIfMissing: true)
            guard !keyRes.locked, let key = keyRes.key else {
                storageLocked = true
                return false
            }
            do {
                try ensureProtectedDirectory(rootDir)
                try ensureProtectedDirectory(accountDir)
                let parent = url.deletingLastPathComponent()
                if parent != accountDir {
                    try ensureProtectedDirectory(parent)
                }
                let plaintext = try JSONEncoder().encode(value)
                let sealed = try AES.GCM.seal(plaintext, using: key)
                guard let combined = sealed.combined else { return false }
                var payload = Data(capacity: LocalCacheStore.sealedMagic.count + combined.count)
                payload.append(LocalCacheStore.sealedMagic)
                payload.append(combined)
                try payload.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                var mutableURL = url
                var fileValues = URLResourceValues()
                fileValues.isExcludedFromBackup = true
                try? mutableURL.setResourceValues(fileValues)
                return true
            } catch {
                if Self.isPermissionLockError(error) {
                    storageLocked = true
                }
                return false
            }
        }

        private func readSealed<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
            guard !storageLocked else { return nil }
            guard FileManager.default.fileExists(atPath: url.path) else { return nil }
            let keyRes = resolveSealingKey(createIfMissing: false)
            if keyRes.locked {
                storageLocked = true
                return nil
            }
            guard let key = keyRes.key else { return nil }
            do {
                let raw = try Data(contentsOf: url)
                guard raw.starts(with: LocalCacheStore.sealedMagic) else { return nil }
                let combined = Data(raw.dropFirst(LocalCacheStore.sealedMagic.count))
                let box = try AES.GCM.SealedBox(combined: combined)
                let plaintext = try AES.GCM.open(box, using: key)
                return try JSONDecoder().decode(T.self, from: plaintext)
            } catch {
                if Self.isPermissionLockError(error) {
                    storageLocked = true
                }
                return nil
            }
        }

        private func saveManifest() {
            guard !storageLocked else { return }
            _ = writeSealed(manifest, to: manifestFileURL)
        }

        // MARK: - Domain Operations

        func loadHome() -> CachedHomeSnapshot? {
            readSealed(CachedHomeSnapshot.self, from: homeFileURL)
        }

        func loadSpace(serverURL: String) -> SpaceSnapshot? {
            let name = spaceFileName(serverURL: serverURL)
            let url = spacesDir.appendingPathComponent(name, isDirectory: false)
            guard let record = readSealed(CachedSpaceRecord.self, from: url) else { return nil }
            manifest.spaces[name] = nextOrderTick()
            return record.snapshot
        }

        func loadChannelMessages(serverURL: String, channelID: String) -> CachedMessageSlice? {
            let name = channelFileName(serverURL: serverURL, channelID: channelID)
            let url = messagesDir.appendingPathComponent(name, isDirectory: false)
            guard let slice = readSealed(CachedMessageSlice.self, from: url) else { return nil }
            let currentNow = now()
            if slice.savedAt > 0 && currentNow - slice.savedAt > LocalCacheStore.messageTTLMs {
                if !storageLocked {
                    try? FileManager.default.removeItem(at: url)
                    manifest.channels.removeValue(forKey: name)
                    saveManifest()
                }
                return nil
            }
            manifest.channels[name] = nextOrderTick()
            return slice
        }

        func loadDMMessages(targetID: String) -> CachedMessageSlice? {
            let name = dmFileName(targetID: targetID)
            let url = messagesDir.appendingPathComponent(name, isDirectory: false)
            guard let slice = readSealed(CachedMessageSlice.self, from: url) else { return nil }
            let currentNow = now()
            if slice.savedAt > 0 && currentNow - slice.savedAt > LocalCacheStore.messageTTLMs {
                if !storageLocked {
                    try? FileManager.default.removeItem(at: url)
                    manifest.dms.removeValue(forKey: name)
                    saveManifest()
                }
                return nil
            }
            manifest.dms[name] = nextOrderTick()
            return slice
        }

        func loadDrafts() -> CachedDrafts? {
            readSealed(CachedDrafts.self, from: draftsFileURL)
        }

        func commit(_ payload: PendingPayload) {
            guard !storageLocked else { return }
            let currentNow = now()
            switch payload {
            case .home(let snapshot):
                _ = writeSealed(snapshot, to: homeFileURL)
            case .space(let serverURL, let snapshot, let prioritized):
                let name = spaceFileName(serverURL: serverURL)
                let url = spacesDir.appendingPathComponent(name, isDirectory: false)
                let bounded = snapshot.boundedForDisk(prioritizedMemberIDs: prioritized, limit: LocalCacheStore.maxMembersPerSpace)
                let record = CachedSpaceRecord(serverURL: serverURL, snapshot: bounded, savedAt: currentNow)
                if writeSealed(record, to: url) {
                    manifest.spaces[name] = nextOrderTick()
                    enforceLRU(on: &manifest.spaces, limit: LocalCacheStore.maxSpaces, in: spacesDir)
                    saveManifest()
                }
            case .channel(let serverURL, let channelID, let slice):
                let name = channelFileName(serverURL: serverURL, channelID: channelID)
                let url = messagesDir.appendingPathComponent(name, isDirectory: false)
                if writeSealed(slice, to: url) {
                    manifest.channels[name] = nextOrderTick()
                    enforceLRU(on: &manifest.channels, limit: LocalCacheStore.maxChannelSlices, in: messagesDir)
                    saveManifest()
                }
            case .dm(let targetID, let slice):
                let name = dmFileName(targetID: targetID)
                let url = messagesDir.appendingPathComponent(name, isDirectory: false)
                if writeSealed(slice, to: url) {
                    manifest.dms[name] = nextOrderTick()
                    enforceLRU(on: &manifest.dms, limit: LocalCacheStore.maxDMSlices, in: messagesDir)
                    saveManifest()
                }
            case .drafts(let entries):
                if entries.isEmpty {
                    try? FileManager.default.removeItem(at: draftsFileURL)
                } else {
                    let wrapped = CachedDrafts(entries: entries, savedAt: currentNow)
                    _ = writeSealed(wrapped, to: draftsFileURL)
                }
            }
        }

        func forgetSpace(serverURL: String) {
            guard !storageLocked else { return }
            let fm = FileManager.default
            let spaceName = spaceFileName(serverURL: serverURL)
            try? fm.removeItem(at: spacesDir.appendingPathComponent(spaceName, isDirectory: false))
            var changed = manifest.spaces.removeValue(forKey: spaceName) != nil
            let channelPrefix = "ch_\(LocalCacheStore.hashKey(LocalCacheStore.normalizeServerURL(serverURL)))_"
            let matchingChannels = manifest.channels.keys.filter { $0.hasPrefix(channelPrefix) }
            for chFile in matchingChannels {
                try? fm.removeItem(at: messagesDir.appendingPathComponent(chFile, isDirectory: false))
                manifest.channels.removeValue(forKey: chFile)
                changed = true
            }
            if changed {
                saveManifest()
            }
        }

        func pruneExpiredAndEnforceCaps() {
            guard !storageLocked else { return }
            let currentNow = now()
            let fm = FileManager.default
            var changed = false

            for (file, ts) in manifest.channels where currentNow - ts > LocalCacheStore.messageTTLMs {
                try? fm.removeItem(at: messagesDir.appendingPathComponent(file, isDirectory: false))
                manifest.channels.removeValue(forKey: file)
                changed = true
            }
            for (file, ts) in manifest.dms where currentNow - ts > LocalCacheStore.messageTTLMs {
                try? fm.removeItem(at: messagesDir.appendingPathComponent(file, isDirectory: false))
                manifest.dms.removeValue(forKey: file)
                changed = true
            }

            if enforceLRU(on: &manifest.spaces, limit: LocalCacheStore.maxSpaces, in: spacesDir) {
                changed = true
            }
            if enforceLRU(on: &manifest.channels, limit: LocalCacheStore.maxChannelSlices, in: messagesDir) {
                changed = true
            }
            if enforceLRU(on: &manifest.dms, limit: LocalCacheStore.maxDMSlices, in: messagesDir) {
                changed = true
            }

            if changed {
                saveManifest()
            }
        }

        @discardableResult
        private func enforceLRU(on table: inout [String: Int64], limit: Int, in dir: URL) -> Bool {
            guard table.count > limit else { return false }
            let fm = FileManager.default
            let sorted = table.sorted { lhs, rhs in
                if lhs.value != rhs.value { return lhs.value < rhs.value }
                return lhs.key < rhs.key
            }
            let dropCount = table.count - limit
            for (file, _) in sorted.prefix(dropCount) {
                table.removeValue(forKey: file)
                try? fm.removeItem(at: dir.appendingPathComponent(file, isDirectory: false))
            }
            return true
        }

        func clear() {
            manifest = CacheManifest()
            cachedKey = nil
            storageLocked = false
            try? FileManager.default.removeItem(at: accountDir)
            if useKeychain {
                DeviceIdentity.deleteKeychainData(
                    service: LocalCacheStore.keyService,
                    account: LocalCacheStore.keyAccount(for: accountID)
                )
            }
        }
    }
}
