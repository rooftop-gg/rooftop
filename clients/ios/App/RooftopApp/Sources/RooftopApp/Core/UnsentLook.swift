import Foundation

/// The theme, text size, message styles and ambiance chosen on this phone that the server has not confirmed yet. Kept
/// until it does: a choice made without network, or before the server's first answer, is neither lost nor undone.
struct UnsentLook: Equatable {
    private(set) var chosen: AccountPrefs
    /// Those chosen since the app opened: nothing the server says then can be more recent.
    private var now = AccountPrefs()

    private static var words: [WritableKeyPath<AccountPrefs, String?>] { [\.theme, \.chatStyleView, \.ambiance] }

    init(kept: AccountPrefs = AccountPrefs()) { chosen = kept }

    mutating func choose(_ choice: AccountPrefs) {
        chosen = chosen.changed(by: choice)
        now = now.changed(by: choice)
    }

    mutating func sent(_ patch: AccountPrefs) {
        for field in Self.words where patch[keyPath: field] != nil && chosen[keyPath: field] == patch[keyPath: field] { drop(field) }
        if patch.fontSize != nil, chosen.fontSize == patch.fontSize { drop(\.fontSize) }
    }

    /// The look to show when the account opens, as this phone kept it: the server has not spoken yet.
    func shown(over kept: AccountPrefs?) -> AccountPrefs {
        (kept ?? AccountPrefs()).changed(by: chosen)
    }

    /// The look to show once the server said its own. `before` is what it had said the last time, `phone` what this phone
    /// shows, without what is still the app's first look. What remains in `chosen` is to be sent.
    mutating func heard(_ server: AccountPrefs?, before: AccountPrefs?, phone: AccountPrefs) -> AccountPrefs {
        let server = server ?? AccountPrefs(), before = before ?? AccountPrefs()
        for field in Self.words { settle(field, server, before, phone) }
        settle(\.fontSize, server, before, phone)
        return server.changed(by: chosen)
    }

    private mutating func settle<Value: Equatable>(_ field: WritableKeyPath<AccountPrefs, Value?>, _ server: AccountPrefs, _ before: AccountPrefs, _ phone: AccountPrefs) {
        let said = server[keyPath: field], mine = chosen[keyPath: field]
        if let mine {
            // A choice of an earlier opening gives way to the one another device made meanwhile.
            if said == mine || (now[keyPath: field] == nil && said != nil && said != before[keyPath: field]) { drop(field) }
        } else if said == nil {
            // Only an account that says nothing takes the phone's: a value this app does not know yet stays.
            chosen[keyPath: field] = phone[keyPath: field]
        }
    }

    private mutating func drop<Value>(_ field: WritableKeyPath<AccountPrefs, Value?>) {
        chosen[keyPath: field] = nil
        now[keyPath: field] = nil
    }
}
