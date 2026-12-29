import Foundation

/// The badges one can collect, in the order they are shown, each from its own crate (`shared/badges.ts`).
enum LootBadge: String, CaseIterable, Identifiable {
    case early26, o4b, werewolf
    var id: String { rawValue }

    var name: String {
        switch self {
        case .early26: return "Early Adopter '26"
        case .o4b: return "Out 4 Blood"
        case .werewolf: return "Werewolf"
        }
    }

    /// What was in a crate, or what will be. A crate of after this version says neither: never its code on screen.
    static func of(_ crate: LootCrate) -> LootBadge? {
        LootBadge(rawValue: crate.rewardId) ?? allCases.first { crate.kind == "\($0.rawValue)_crate" }
    }

    static func name(_ id: String) -> String { LootBadge(rawValue: id)?.name ?? "Badge" }

    var isRetired: Bool { self != .early26 }

    func how(_ l10n: L10n) -> String {
        switch self {
        case .early26: return l10n.t("10 min cumulées en vocal à deux avant le 1er janv. 2027", "10+ cumulative min in voice together before Jan 1, 2027")
        case .o4b, .werewolf: return l10n.t("Badge collector archivé", "Archived collector badge")
        }
    }

    func crate(_ l10n: L10n) -> String {
        switch self {
        case .early26: return l10n.t("Coffre Early Adopter '26", "Early Adopter '26 Crate")
        case .o4b: return l10n.t("Coffre Out 4 Blood", "Out 4 Blood Crate")
        case .werewolf: return l10n.t("Coffre Werewolf", "Werewolf Crate")
        }
    }
}

extension InventorySnapshot {
    static let early26Goal: Int64 = 10 * 60_000

    var toOpen: [LootCrate] { crates.filter { !$0.isOpened } }
    var collected: Int { LootBadge.allCases.filter { badge($0) != nil }.count }

    func badge(_ one: LootBadge) -> OwnedBadge? { badges.first { $0.id == one.rawValue } }

    /// The minutes in voice, until its crate is won: after, there is nothing left to do.
    var early26Minutes: Int? {
        guard badge(.early26) == nil, !crates.contains(where: { LootBadge.of($0) == .early26 }) else { return nil }
        return Int(min(max(early26VoiceMs, 0), Self.early26Goal) / 60_000)
    }
}

/// A crate on its page: closed, opening, then what was in it.
enum CrateStep: Equatable {
    case closed, opening(LootCrate), won(LootCrate)

    /// The server's word about a crate. Another one's, or one no longer waited for, still shows: it is open for good.
    mutating func opened(_ crate: LootCrate?) {
        if let crate { self = .won(crate) }
    }

    /// True when it was still waited for.
    mutating func gaveUp(on id: String) -> Bool {
        guard case .opening(let crate) = self, crate.id == id else { return false }
        self = .closed
        return true
    }
}
