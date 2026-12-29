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
        return (files.filter { $0.account == account }.map(\.name), files.allSatisfy { $0.account != nil })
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
