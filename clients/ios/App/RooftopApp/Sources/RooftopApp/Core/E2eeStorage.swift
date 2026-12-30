import CryptoKit
import Foundation

/// What a leaving account takes with it from the phone. The states of every account are in one folder, one file for each
/// server and person, sealed with the key of the account. The front desk knows someone by their account, the other servers
/// by a name of their own: nothing says whose account sealed those.
enum E2eeStorage {
    struct StateFile: Equatable {
        let name: String
        /// The account it belongs to, nil when it cannot be told.
        let account: String?
    }

    /// Forgotten later rather than lost: a file that may be another account's stays, and so does the key that may open it.
    /// `keyAccounts` are those with a key on this phone, nil when the Keychain did not say.
    static func leaving(_ account: String, keyAccounts: Set<String>?, files: [StateFile]) -> (files: [String], key: Bool) {
        guard !account.isEmpty, let keyAccounts else { return ([], false) }
        if keyAccounts.subtracting([account]).isEmpty { return (files.map(\.name), true) }
        // What was set aside was never sealed: it holds back no key, and one nobody can tell the owner of stays.
        let hers = files.filter { $0.account == account || (isAside($0.name) && $0.name.hasSuffix(asideEnd(account))) }
        return (hers.map(\.name), files.allSatisfy { $0.account != nil || isAside($0.name) })
    }

    private static let asideMark = ".unsealed-"

    static func isAside(_ name: String) -> Bool { name.contains(asideMark) }

    /// The end of the name of what is set aside for `account`, the same on both phones.
    static func asideEnd(_ account: String) -> String {
        "." + SHA256.hash(data: Data(account.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined() + ".json"
    }

    /// Versions 2842 to 2998 wrote their state unsealed. The engine no longer takes one, since anybody able to write the
    /// file could have made it, and would stay closed at every start. It is set aside whole, and nothing in it is used. The
    /// engine then starts as on a new phone; once it has, `eraseUnsealedState` takes the file away. Any other state that does not open stays where it is, and
    /// so does this one when a step fails. A rename keeps the file's own protection, and keeps it out of the backups.
    /// A server's state names a member: its new name says which `account` it goes with, empty when not known.
    @discardableResult
    static func setUnsealedStateAside(in dir: URL, origin: String, ownerID: String, account: String) -> Bool {
        let name = stateFileName(origin: origin, ownerID: ownerID)
        var file = dir.appendingPathComponent(name)
        guard let data = try? Data(contentsOf: file), isUnsealed(data, origin: origin, ownerID: ownerID) else { return false }
        let files = FileManager.default
        guard let names = try? files.contentsOfDirectory(atPath: dir.path) else { return false }
        let stem = file.deletingPathExtension().lastPathComponent + asideMark
        var turn = 1
        while names.contains(where: { $0.hasPrefix("\(stem)\(turn).") }) { turn += 1 }
        let aside = "\(stem)\(turn)" + (account.isEmpty ? ".json" : asideEnd(account))
        do {
            // Its keys are in clear: said on the file itself, before it moves, and not on its folder alone.
            var kept = URLResourceValues()
            kept.isExcludedFromBackup = true
            try file.setResourceValues(kept)
            // Never over another file: the move fails when there is one.
            try files.moveItem(at: file, to: dir.appendingPathComponent(aside))
            return true
        } catch {
            return false
        }
    }

    /// Its keys are in clear and nothing reads them: what was set aside goes once the sealed engine of the same person opened.
    static func eraseUnsealedState(in dir: URL, origin: String, ownerID: String) {
        let aside = dir.appendingPathComponent(stateFileName(origin: origin, ownerID: ownerID)).deletingPathExtension().lastPathComponent + asideMark
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        for name in names where name.hasPrefix(aside) {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(name))
        }
    }

    /// The first form exactly, of this server and this person.
    static func isUnsealed(_ data: Data, origin: String, ownerID: String) -> Bool {
        struct FirstForm: Decodable {
            let v: Int
            let origin: String
            let owner_id: String
            let device_id: String
            let vault_version: UInt64
        }
        guard let state = try? JSONDecoder().decode(FirstForm.self, from: data),
              let frame = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return state.v == 1 && frame["sealed"] == nil && state.origin == plainOrigin(origin) && state.owner_id == ownerID
    }

    /// The name the engine gives a state (`partition_hash` in `mobile_engine.rs`).
    static func stateFileName(origin: String, ownerID: String) -> String {
        let clean = plainOrigin(origin)
        let told = "rooftop-mobile-e2ee-v1:\(clean.utf8.count):\(clean):\(ownerID.utf8.count):\(ownerID)"
        let hex = SHA256.hash(data: Data(told.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        return "e2ee-\(hex).json"
    }

    /// An address as the engine writes it (`normalize_kt_origin` in `kt.rs`). One written otherwise finds no file.
    private static func plainOrigin(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let whole = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
        guard let mark = whole.range(of: "://") else { return "" }
        let scheme = whole[..<mark.lowerBound].lowercased()
        let authority = whole[mark.upperBound...].prefix { !"/?#".contains($0) }
        var host = (authority.split(separator: "@", omittingEmptySubsequences: false).last.map(String.init) ?? "").lowercased()
        guard !host.isEmpty else { return "" }
        let usual = scheme == "https" ? ":443" : (scheme == "http" ? ":80" : "")
        if !usual.isEmpty, host.hasSuffix(usual) { host.removeLast(usual.count) }
        return "\(scheme)://\(host)"
    }

    /// How many states are in each form: sealed with the phone's key, kept open as the first versions did, not readable as
    /// anything (cut or damaged), or not given by the system.
    static func forms(of files: [Data?]) -> String {
        var sealed = 0, clear = 0, damaged = 0, unread = 0
        for file in files {
            guard let file else { unread += 1; continue }
            guard let frame = (try? JSONSerialization.jsonObject(with: file)) as? [String: Any] else { damaged += 1; continue }
            if frame["sealed"] != nil { sealed += 1 } else { clear += 1 }
        }
        return "sealed=\(sealed) open=\(clear) damaged=\(damaged) unread=\(unread)"
    }

    /// The server and the person are written in clear around what is sealed.
    static func stateFile(name: String, data: Data?, frontURL: String) -> StateFile {
        let frame = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        guard let origin = frame?["origin"] as? String, let owner = frame?["owner_id"] as? String, !owner.isEmpty else {
            return StateFile(name: name, account: nil)
        }
        let slash = CharacterSet(charactersIn: "/")
        let isFront = origin.trimmingCharacters(in: slash) == frontURL.trimmingCharacters(in: slash)
        return StateFile(name: name, account: isFront ? owner : nil)
    }
}
