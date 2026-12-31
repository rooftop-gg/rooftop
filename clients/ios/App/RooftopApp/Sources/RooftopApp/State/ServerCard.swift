import Foundation

/// What a server's card and its rules follow, the same as on the web and the desktop (`shared/server-card.ts`).
enum ServerCard {
    /// The address of a server's site: its host whole, then what follows it, which may be cut.
    struct Site: Equatable {
        let href: String
        let host: String
        let rest: String
    }

    /// The longest address a server links as its site (`SITE_MAX`).
    private static let siteMax = 200

    /// The server keeps a site in one form (`https://`, a host in punycode, nobody's name before it): anything else,
    /// from a server that is not ours, is no link.
    static func site(_ address: String?) -> Site? {
        guard let address, address.utf16.count <= siteMax,
              address.range(of: #"^https://[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]{1,5})?([/?#]\S*)?$"#, options: [.regularExpression, .caseInsensitive])
                == address.startIndex..<address.endIndex else { return nil }
        let after = address.dropFirst("https://".count)
        let typed = after.prefix { !"/?#".contains($0) }
        let host = typed.lowercased()
        var rest = String(after.dropFirst(typed.count))
        while rest.hasSuffix("/") { rest.removeLast() }
        return Site(href: address, host: host.hasPrefix("www.") ? String(host.dropFirst(4)) : host, rest: rest)
    }

    /// What a set of rules is told apart by (FNV-1a, 32 bits): the web and the desktop count the same.
    static func stamp(_ rules: [String]) -> String {
        var hash: UInt32 = 0x811c_9dc5
        for byte in rules.joined(separator: "\n").utf8 { hash = (hash ^ UInt32(byte)) &* 0x0100_0193 }
        let hex = String(hash, radix: 16)
        return String(repeating: "0", count: 8 - hex.count) + hex
    }

    /// Where the rules read on a server are kept: that server and whoever is signed in there.
    static func readKey(_ base: String, _ me: String) -> String {
        var server = base.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while server.hasSuffix("/") { server.removeLast() }
        return "\(server)|\(me)"
    }

    /// The server whose rules are open, once it said them (on arrival, on return, or changed): `open` is the one of before.
    /// They open for whoever has not read these ones, and stay open while there are some.
    static func rulesOpen(_ open: String?, at base: String, _ rules: [String], read: String, runsIt: Bool) -> String? {
        guard !rules.isEmpty else { return nil }
        return open == base || (!runsIt && read != stamp(rules)) ? base : nil
    }

    /// Whether the rules' window shows now: never over a call that rings. During a call it covers the microphone and
    /// « Leave »: it waits for the end, unless one asked for it (« Rules »).
    static func showsRules(open: Bool, asked: Bool, onServer: Bool, ringing: Bool, inCall: Bool) -> Bool {
        open && onServer && !ringing && (asked || !inCall)
    }

    /// Whether the voice room looked at shows now: one thing at a time, a call that rings first, then the rules.
    static func showsLookedRoom(ringing: Bool, rules: Bool) -> Bool { !ringing && !rules }

    struct Numbers: Equatable {
        let online: Int
        let members: Int
        let voice: Int
    }

    /// The card's numbers: the server's own, else counted live from its members, else none. One from before `numbers`
    /// tells no `voice`, and what it says of who is online is as old as its welcome.
    static func numbers(online: Int?, members: Int?, voice: Int?, from list: [Member]) -> Numbers? {
        if let online, let members, let voice { return Numbers(online: online, members: members, voice: voice) }
        guard !list.isEmpty else { return nil }
        return Numbers(online: list.filter(\.online).count, members: list.count, voice: list.filter { $0.voice?.channel.isEmpty == false }.count)
    }
}

extension Member {
    var ownsServer: Bool { admin || platformOwner == true || roleIds?.contains("owner") == true }

    /// Whether they lead the whole server, as `isPlaceAdmin` of `shared/roles.ts`: they are not shown the rules they write.
    var runsServer: Bool {
        ownsServer || roleIds?.contains("admin") == true
    }
}
