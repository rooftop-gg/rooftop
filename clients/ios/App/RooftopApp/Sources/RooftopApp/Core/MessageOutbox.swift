import Combine
import CryptoKit
import Foundation

/// What may be done now with a message someone wrote.
enum SendRoute: Equatable {
    case hold, encrypt, clear

    /// Nothing leaves before the server's `welcome` said which conversations are encrypted, and never in clear when
    /// this one is, or was when the message was written: without its keys it waits.
    static func of(welcomed: Bool, encryptedNow: Bool, encryptedWhenWritten: Bool, hasKeys: Bool) -> SendRoute {
        guard welcomed else { return .hold }
        guard encryptedNow || encryptedWhenWritten else { return .clear }
        return hasKeys ? .encrypt : .hold
    }
}

/// A file of a message that has not left. Its bytes are in `OutboxFiles`, under its id.
struct HeldFile: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let mime: String
    var width = 0
    var height = 0
    var size = 0
    /// Its name on the server, once there, and whether it was encrypted before it left.
    var sent: String?
    var sealed: Bool?
    var descriptor: E2eeAttachmentDescriptor?
    /// Why the server does not want it (`UploadRefusal`).
    var refused: String?
    /// What one wrote of it, and whether it is hidden until touched.
    var alt: String?
    var spoiler: Bool?
}

/// Delivery lifecycle state for an optimistic outbox message.
enum OutboxSendState: String, Codable, Equatable, Sendable {
    case queued
    case sending
    case failed
}

/// A message, or new words for one (`editID`), as it was written.
struct HeldSend: Codable, Equatable, Sendable {
    let nonce: String
    /// Where a room's text is; nil for a private conversation or a group.
    let serverURL: String?
    let target: String
    let text: String
    var files: [String] = []
    var attachments: [E2eeAttachmentDescriptor] = []
    var replyTo: Int64?
    var editID: Int64?
    /// Whether the conversation was known as encrypted when it was written.
    var encrypted = false
    /// The notification it answers, when written from one.
    var notificationKey: String?
    /// Who wrote it: it never leaves as someone else.
    var account: String?
    /// Legacy failure marker kept synced with `state` so older persisted entries still decode cleanly.
    var notSent: Bool? {
        didSet {
            if notSent == true {
                state = .failed
            } else if notSent == nil && state == .failed && errorCode == nil {
                state = nil
            }
        }
    }
    /// Explicit delivery state; nil on legacy records (derived via `effectiveState`).
    var state: OutboxSendState?
    /// Epoch milliseconds when the user submitted the message.
    var createdAt: Int64?
    /// Server refusal or local failure code (e.g. "readonly", "paused", "forbidden", "timeout", "e2ee_required").
    var errorCode: String?
    /// Optional quoted author & preview so offline optimistic bubbles render the reply context.
    var replyAuthor: String?
    var replyPreview: String?
    /// Deprecated optional field retained only for backward JSON decoding compatibility; retries always re-encrypt at current epoch.
    var sealedEnvelope: E2eeEnvelope?
    /// Its files, on this phone until the server has written it.
    var media: [HeldFile]?
    /// When it was written, or last asked to leave by a tap (seconds): too old, it waits for another one.
    var askedAt: Double?
    /// What is said of `files`, by their name on the server.
    var fileNotes: [String: FileNote]?

    init(
        nonce: String,
        serverURL: String?,
        target: String,
        text: String,
        files: [String] = [],
        attachments: [E2eeAttachmentDescriptor] = [],
        replyTo: Int64? = nil,
        editID: Int64? = nil,
        encrypted: Bool = false,
        notificationKey: String? = nil,
        account: String? = nil,
        notSent: Bool? = nil,
        state: OutboxSendState? = nil,
        createdAt: Int64? = HeldSend.nowMs(),
        errorCode: String? = nil,
        replyAuthor: String? = nil,
        replyPreview: String? = nil,
        sealedEnvelope: E2eeEnvelope? = nil,
        media: [HeldFile]? = nil,
        askedAt: Double? = nil
    ) {
        self.nonce = nonce
        self.serverURL = serverURL
        self.target = target
        self.text = text
        self.files = files
        self.attachments = attachments
        self.replyTo = replyTo
        self.editID = editID
        self.encrypted = encrypted
        self.notificationKey = notificationKey
        self.account = account
        self.notSent = notSent
        self.state = state ?? (notSent == true ? .failed : nil)
        self.createdAt = createdAt
        self.errorCode = errorCode
        self.replyAuthor = replyAuthor
        self.replyPreview = replyPreview
        self.sealedEnvelope = sealedEnvelope
        self.media = media
        self.askedAt = askedAt
    }

    static func nowMs() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1000)
    }

    static func normalizeServerURL(_ url: String?) -> String? {
        url?.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    /// Unified delivery state across both new records and legacy `notSent` records.
    var effectiveState: OutboxSendState {
        if let state { return state }
        if notSent == true { return .failed }
        return .queued
    }

    /// Whether the encryption keeps it for now: what it handed back `ready` leaves at once.
    func waits(ready: [String?]) -> Bool {
        editID == nil && !ready.contains(nonce)
    }

    /// What stays here once the encryption gave it back: the whole message, to try again under the same nonce. Nil when
    /// the screen that sent it still has it and offers the same, or for new words of a message, which stays as it was.
    func givenBack(writerHasIt: Bool) -> HeldSend? {
        guard editID == nil, !writerHasIt else { return nil }
        var kept = self
        kept.notSent = true
        return kept
    }

    /// Whether it is a new message for this conversation.
    func isMessage(serverURL url: String?, target other: String) -> Bool {
        editID == nil && target == other
            && Self.normalizeServerURL(serverURL) == Self.normalizeServerURL(url)
    }

    /// Whether it may leave as `current`, the account the server named on this connection: nil until it is known.
    func mayLeave(as current: String) -> Bool? {
        current.isEmpty ? nil : account == current
    }

    /// An answer written in a notification, or nil when its key names no conversation or when it is too long to go whole.
    @MainActor
    static func reply(key: String, text: String, nonce: String) -> HeldSend? {
        guard !MessageLength.isOver(text) else { return nil }
        switch AppModel.parsePushRoute(key) {
        case .dm(let id):
            return HeldSend(nonce: nonce, serverURL: nil, target: id, text: text, notificationKey: key)
        case .room(let chID, let base?, _) where base.contains("://"):
            return HeldSend(nonce: nonce, serverURL: base, target: chID, text: text, notificationKey: key)
        default:
            return nil
        }
    }

    /// The same answer handed over twice by iOS keeps the same nonce, so it is written once.
    static func replyNonce(notificationID: String, date: Date, text: String) -> String {
        let source = Data("\(notificationID)\n\(date.timeIntervalSince1970)\n\(text)".utf8)
        return SHA256.hash(data: source).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

/// Messages waiting to leave, in the order they were written. Persisted encrypted at rest with AES-256-GCM
/// (Keychain-backed key, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) to a file-protected, backup-excluded
/// file under `Application Support/RooftopOutbox/outbox.json`, with safe pre-first-unlock handling and one-time
/// migration from legacy Keychain storage.
@MainActor
final class MessageOutbox: ObservableObject {
    static let shared = MessageOutbox(useKeychain: true)

    static let maxItems = 200
    static let maxAgeMs: Int64 = 7 * 24 * 3_600_000

    private static let sealedMagic = Data([0x52, 0x54, 0x4F, 0x31]) // "RTO1"
    private static let keyService = "gg.rooftop.Rooftop.outbox.key"
    private static let keyAccount = "aes256-key"
    private static let legacyService = "gg.rooftop.Rooftop.outbox"
    private static let legacyAccount = "held-messages"

    @Published private(set) var items: [HeldSend] = []
    /// True when the device booted before first unlock and either the sealing key or `outbox.json` could not be read.
    /// While true, `save()` refuses to overwrite the real file on disk until `reloadIfUnlocked()` succeeds.
    private(set) var storageLocked = false

    private let useKeychain: Bool
    private let usesDefaultLocation: Bool
    private let storageURL: URL?
    private let injectedKey: SymmetricKey?
    private let isKeychainLockedOverride: () -> Bool
    private var cachedKey: SymmetricKey?
    private let now: () -> Int64

    static func defaultStorageURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("RooftopOutbox", isDirectory: true)
            .appendingPathComponent("outbox.json", isDirectory: false)
    }

    init(
        useKeychain: Bool,
        storageURL: URL? = nil,
        sealingKey: SymmetricKey? = nil,
        isKeychainLocked: @escaping () -> Bool = { false },
        now: @escaping () -> Int64 = HeldSend.nowMs
    ) {
        self.useKeychain = useKeychain
        self.usesDefaultLocation = storageURL == nil
        self.storageURL = storageURL ?? (useKeychain ? Self.defaultStorageURL() : nil)
        self.injectedKey = sealingKey
        self.isKeychainLockedOverride = isKeychainLocked
        self.now = now
        loadFromStorage(mergeExistingInMemory: false)
    }

    /// Whether what was kept could be read: iOS gives nothing before the phone is unlocked once after it started.
    var isLoaded: Bool { !storageLocked }

    /// Re-attempts loading persisted outbox items if storage was locked before first unlock.
    func load() {
        _ = reloadIfUnlocked()
    }

    /// Re-attempts loading persisted outbox items after the device becomes unlocked (e.g. on `.active` scene phase).
    /// Returns `true` if storage transitioned from locked to unlocked.
    @discardableResult
    func reloadIfUnlocked() -> Bool {
        guard storageLocked else { return false }
        loadFromStorage(mergeExistingInMemory: true)
        return !storageLocked
    }

    private func resolveSealingKey() -> (key: SymmetricKey?, locked: Bool) {
        if let injectedKey {
            return (injectedKey, false)
        }
        if let cachedKey {
            return (cachedKey, false)
        }
        if isKeychainLockedOverride() {
            return (nil, true)
        }
        if useKeychain {
            let lookup = DeviceIdentity.lookUpKeychain(service: Self.keyService, account: Self.keyAccount)
            if lookup.locked {
                return (nil, true)
            }
            if let raw = lookup.data, raw.count == 32 {
                let key = SymmetricKey(data: raw)
                cachedKey = key
                return (key, false)
            }
            let fresh = SymmetricKey(size: .bits256)
            let rawBytes = fresh.withUnsafeBytes { Data($0) }
            guard DeviceIdentity.writeKeychainData(rawBytes, service: Self.keyService, account: Self.keyAccount) else {
                return (nil, true)
            }
            cachedKey = fresh
            return (fresh, false)
        }
        guard let url = storageURL else {
            return (nil, false)
        }
        // Isolated file-backed test store without an explicit key: derive a stable AES-256 key from its temp path
        // so disk storage is still AES-GCM encrypted with zero plaintext while supporting reload tests.
        let digest = SHA256.hash(data: Data(url.path.utf8))
        let key = SymmetricKey(data: Data(digest))
        cachedKey = key
        return (key, false)
    }

    private func loadFromStorage(mergeExistingInMemory: Bool) {
        guard let url = storageURL else {
            storageLocked = false
            return
        }

        let keyResult = resolveSealingKey()
        if keyResult.locked {
            storageLocked = true
            return
        }
        guard let key = keyResult.key else {
            storageLocked = true
            return
        }

        var loaded: [HeldSend] = []
        var needsSave = false

        if FileManager.default.fileExists(atPath: url.path) {
            do {
                let raw = try Data(contentsOf: url)
                if raw.starts(with: Self.sealedMagic) {
                    let combined = Data(raw.dropFirst(Self.sealedMagic.count))
                    let box = try AES.GCM.SealedBox(combined: combined)
                    let plaintext = try AES.GCM.open(box, using: key)
                    loaded = (try? JSONDecoder().decode([HeldSend].self, from: plaintext)) ?? []
                } else if let legacyPlain = try? JSONDecoder().decode([HeldSend].self, from: raw) {
                    // Upgrade legacy unencrypted JSON file to AES-GCM immediately.
                    loaded = legacyPlain
                    needsSave = true
                }
            } catch {
                // Pre-first-unlock file protection or transient read failure: do NOT treat as empty or overwrite!
                let nsErr = error as NSError
                if nsErr.domain == NSCocoaErrorDomain && (
                    nsErr.code == NSFileReadNoPermissionError ||
                    nsErr.code == NSFileReadUnknownError
                ) || (nsErr.domain == NSPOSIXErrorDomain && (nsErr.code == Int(EPERM) || nsErr.code == Int(EACCES))) {
                    storageLocked = true
                    return
                }
            }
        }

        // One-time migration from legacy Keychain storage only when unlocked (never wipe while locked).
        var migratedLegacyKeychain = false
        if useKeychain && usesDefaultLocation && injectedKey == nil {
            let lookup = DeviceIdentity.lookUpKeychain(service: Self.legacyService, account: Self.legacyAccount)
            if lookup.locked {
                storageLocked = true
                return
            }
            if let raw = lookup.data {
                if let legacyItems = try? JSONDecoder().decode([HeldSend].self, from: raw), !legacyItems.isEmpty {
                    let existingNonces = Set(loaded.map(\.nonce))
                    for item in legacyItems where !existingNonces.contains(item.nonce) {
                        loaded.append(item)
                    }
                    needsSave = true
                }
                migratedLegacyKeychain = true
            }
        }

        storageLocked = false

        // Preserve any messages queued in memory while storage was temporarily locked before first unlock.
        if mergeExistingInMemory && !items.isEmpty {
            let existingNonces = Set(loaded.map(\.nonce))
            for pending in items where !existingNonces.contains(pending.nonce) {
                loaded.append(pending)
                needsSave = true
            }
        }

        // On cold relaunch, reset any persisted `.sending` items back to `.queued` so they auto-resume on `welcome`.
        let currentMs = now()
        for i in loaded.indices {
            if loaded[i].createdAt == nil {
                loaded[i].createdAt = currentMs
                needsSave = true
            }
            if loaded[i].sealedEnvelope != nil {
                loaded[i].sealedEnvelope = nil
                needsSave = true
            }
            if loaded[i].effectiveState == .sending {
                loaded[i].state = .queued
                loaded[i].notSent = nil
                needsSave = true
            } else if loaded[i].notSent == true && loaded[i].state == nil {
                loaded[i].state = .failed
                needsSave = true
            }
        }

        self.items = loaded
        if pruneAndEnforceBounds(nowMs: currentMs) {
            needsSave = true
        }

        if needsSave {
            let wrote = save()
            if migratedLegacyKeychain && (wrote || items.isEmpty) {
                DeviceIdentity.deleteKeychainData(service: Self.legacyService, account: Self.legacyAccount)
            }
        } else if migratedLegacyKeychain {
            DeviceIdentity.deleteKeychainData(service: Self.legacyService, account: Self.legacyAccount)
        }
    }

    /// The same nonce again takes the place of the first.
    func add(_ item: HeldSend) {
        let currentMs = now()
        var changed = pruneExpired(nowMs: currentMs)
        var next = item
        if next.createdAt == nil {
            if let existing = items.first(where: { $0.nonce == next.nonce })?.createdAt {
                next.createdAt = existing
            } else {
                next.createdAt = currentMs
            }
        }
        if let idx = items.firstIndex(where: { $0.nonce == next.nonce }) {
            if items[idx] != next {
                items[idx] = next
                changed = true
            }
        } else {
            items.append(next)
            changed = true
        }
        if enforceCap() { changed = true }
        if changed { _ = save() }
    }

    @discardableResult
    func remove(nonce: String) -> HeldSend? {
        guard let idx = items.firstIndex(where: { $0.nonce == nonce }) else { return nil }
        let item = items.remove(at: idx)
        _ = save()
        return item
    }

    func markSending(nonce: String) {
        guard let idx = items.firstIndex(where: { $0.nonce == nonce }) else { return }
        var copy = items[idx]
        copy.state = .sending
        copy.notSent = nil
        copy.errorCode = nil
        copy.sealedEnvelope = nil
        guard copy != items[idx] else { return }
        items[idx] = copy
        _ = save()
    }

    func markQueued(nonce: String) {
        guard let idx = items.firstIndex(where: { $0.nonce == nonce }) else { return }
        var copy = items[idx]
        copy.state = .queued
        copy.notSent = nil
        copy.errorCode = nil
        copy.sealedEnvelope = nil
        guard copy != items[idx] else { return }
        items[idx] = copy
        _ = save()
    }

    func markEncrypted(nonce: String) {
        guard let idx = items.firstIndex(where: { $0.nonce == nonce }) else { return }
        var copy = items[idx]
        copy.encrypted = true
        copy.sealedEnvelope = nil
        copy.state = .queued
        copy.notSent = nil
        copy.errorCode = nil
        guard copy != items[idx] else { return }
        items[idx] = copy
        _ = save()
    }

    /// Transitions any `.sending` items for the given connection back to `.queued` so they flush on the next `welcome`.
    /// Returns the nonces that were reset.
    @discardableResult
    func resetSendingToQueued(serverURL: String?, isHome: Bool) -> [String] {
        let targetNorm = HeldSend.normalizeServerURL(serverURL)
        var resetNonces: [String] = []
        for idx in items.indices {
            guard (items[idx].serverURL == nil) == isHome else { continue }
            if !isHome, let targetNorm, HeldSend.normalizeServerURL(items[idx].serverURL) != targetNorm {
                continue
            }
            if items[idx].effectiveState == .sending {
                items[idx].state = .queued
                items[idx].notSent = nil
                items[idx].sealedEnvelope = nil
                resetNonces.append(items[idx].nonce)
            }
        }
        if !resetNonces.isEmpty { _ = save() }
        return resetNonces
    }

    /// Returns `.queued` items ready to flush for the given connection and account (never `.failed` or `.sending`).
    func pendingToFlush(serverURL: String?, isHome: Bool, account: String?) -> [HeldSend] {
        let targetNorm = HeldSend.normalizeServerURL(serverURL)
        return items.filter { item in
            guard (item.serverURL == nil) == isHome else { return false }
            if !isHome, let targetNorm, HeldSend.normalizeServerURL(item.serverURL) != targetNorm {
                return false
            }
            guard item.effectiveState == .queued else { return false }
            if let account {
                return item.mayLeave(as: account) == true
            }
            return true
        }
    }

    func clear() {
        items = []
        storageLocked = false
        if let url = storageURL {
            try? FileManager.default.removeItem(at: url)
        }
        if useKeychain {
            DeviceIdentity.deleteKeychainData(service: Self.legacyService, account: Self.legacyAccount)
        }
    }

    private func pruneAndEnforceBounds(nowMs: Int64) -> Bool {
        let expired = pruneExpired(nowMs: nowMs)
        let capped = enforceCap()
        return expired || capped
    }

    private func pruneExpired(nowMs: Int64) -> Bool {
        let before = items.count
        items.removeAll { item in
            guard let createdAt = item.createdAt else { return false }
            return nowMs - createdAt > Self.maxAgeMs
        }
        return items.count != before
    }

    private func enforceCap() -> Bool {
        var evicted = false
        while items.count > Self.maxItems {
            let failedIndex = items.enumerated()
                .filter { $0.element.effectiveState == .failed }
                .min { ($0.element.createdAt ?? 0, $0.offset) < ($1.element.createdAt ?? 0, $1.offset) }?
                .offset
            let dropIndex = failedIndex ?? items.enumerated()
                .min { ($0.element.createdAt ?? 0, $0.offset) < ($1.element.createdAt ?? 0, $1.offset) }?
                .offset ?? 0
            items.remove(at: dropIndex)
            evicted = true
        }
        return evicted
    }

    @discardableResult
    private func save() -> Bool {
        guard var url = storageURL else { return true }
        // Never overwrite an existing encrypted file on disk while storage is still locked before first unlock.
        guard !storageLocked else { return false }
        let fm = FileManager.default
        if items.isEmpty {
            try? fm.removeItem(at: url)
            return true
        }
        let keyResult = resolveSealingKey()
        guard !keyResult.locked, let key = keyResult.key else {
            storageLocked = true
            return false
        }
        var dir = url.deletingLastPathComponent()
        do {
            try fm.createDirectory(
                at: dir,
                withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
            var dirValues = URLResourceValues()
            dirValues.isExcludedFromBackup = true
            try? dir.setResourceValues(dirValues)

            let plaintext = try JSONEncoder().encode(items)
            let sealed = try AES.GCM.seal(plaintext, using: key)
            guard let combined = sealed.combined else { return false }
            var payload = Data(capacity: Self.sealedMagic.count + combined.count)
            payload.append(Self.sealedMagic)
            payload.append(combined)

            try payload.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var fileValues = URLResourceValues()
            fileValues.isExcludedFromBackup = true
            try? url.setResourceValues(fileValues)
            return true
        } catch {
            return false
        }
    }
}
