import CryptoKit
import Foundation

/// The files of the messages that have not left, on this phone alone: one sealed file each, whose key is in the Keychain
/// beside the one of the encrypted conversations. Never in a backup.
@MainActor
final class OutboxFiles {
    private static let service = "gg.rooftop.Rooftop.outbox"
    private static let account = "files-key"

    private let folder: URL?
    private var key: SymmetricKey?
    /// Those the disk did not take: they still leave, unless the app closes first.
    private var memory: [String: Data] = [:]

    /// The app was just installed: the Keychain outlives it, the files do not.
    let isNew: Bool

    /// `folder` nil keeps everything in memory.
    init(folder: URL?, key: SymmetricKey?) {
        self.folder = folder
        self.key = key
        isNew = folder.map { !FileManager.default.fileExists(atPath: $0.path) } ?? false
        guard var folder else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
    }

    static func onThisPhone() -> OutboxFiles {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        return OutboxFiles(folder: base?.appendingPathComponent("rooftop-outbox", isDirectory: true), key: nil)
    }

    /// Made at the first file, read again after. Nil while the phone was not unlocked once since it started.
    private func sealingKey() -> SymmetricKey? {
        if let key { return key }
        let known = DeviceIdentity.lookUpKeychain(service: Self.service, account: Self.account)
        guard !known.locked else { return nil }
        if let data = known.data, data.count == 32 {
            key = SymmetricKey(data: data)
        } else {
            let made = SymmetricKey(size: .bits256)
            guard DeviceIdentity.writeKeychainData(made.withUnsafeBytes { Data($0) }, service: Self.service, account: Self.account) else { return nil }
            key = made
        }
        return key
    }

    private static let rawPrefix = "raw-"

    func keep(_ data: Data, as id: String) {
        guard let folder, let key = sealingKey(), let sealed = try? AES.GCM.seal(data, using: key, authenticating: Data(id.utf8)).combined,
              (try? sealed.write(to: folder.appendingPathComponent(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else {
            memory[id] = data
            return
        }
    }

    /// Keeps a large public file (>= 16 MiB, up to 1100 MiB) on disk without loading it into RAM.
    /// Uses atomic `moveItem` first (zero double disk copy), falling back to `copyItem`.
    func keepFile(from sourceURL: URL, as id: String) -> Bool {
        guard let folder else { return false }
        let dest = folder.appendingPathComponent(Self.rawPrefix + id)
        try? FileManager.default.removeItem(at: dest)
        do {
            do {
                try FileManager.default.moveItem(at: sourceURL, to: dest)
            } catch {
                try FileManager.default.copyItem(at: sourceURL, to: dest)
            }
            try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: dest.path)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            var mutableDest = dest
            try? mutableDest.setResourceValues(values)
            return true
        } catch {
            return false
        }
    }

    /// Disk URL for a large public file stored with `keepFile(from:as:)`, streamed in 8 MiB slices.
    func rawFileURL(_ id: String) -> URL? {
        guard let folder else { return nil }
        let dest = folder.appendingPathComponent(Self.rawPrefix + id)
        return FileManager.default.fileExists(atPath: dest.path) ? dest : nil
    }

    func read(_ id: String) -> Data? {
        if let data = memory[id] { return data }
        guard let folder, let key = sealingKey(), let sealed = try? Data(contentsOf: folder.appendingPathComponent(id)),
              let box = try? AES.GCM.SealedBox(combined: sealed) else { return nil }
        return try? AES.GCM.open(box, using: key, authenticating: Data(id.utf8))
    }

    func forget(_ id: String) {
        memory[id] = nil
        guard let folder else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(id))
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(Self.rawPrefix + id))
    }

    /// Whatever no message carries any more: the app closed between the two.
    func forgetAll(but kept: Set<String>) {
        memory = memory.filter { kept.contains($0.key) }
        guard let folder else { return }
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] {
            let baseID = name.hasPrefix(Self.rawPrefix) ? String(name.dropFirst(Self.rawPrefix.count)) : name
            if !kept.contains(baseID) {
                try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
            }
        }
    }

    /// Signing out takes the key too: a copy of the disk made before opens nothing.
    func erase() {
        forgetAll(but: [])
        guard folder != nil, key != nil || !DeviceIdentity.lookUpKeychain(service: Self.service, account: Self.account).locked else { return }
        key = nil
        DeviceIdentity.deleteKeychainData(service: Self.service, account: Self.account)
    }
}
