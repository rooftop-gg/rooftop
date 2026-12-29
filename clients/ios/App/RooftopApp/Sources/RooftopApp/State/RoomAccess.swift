import Foundation

/// What a line of « Qui peut » opens in a room, with the bits of `shared/roles.ts` `PERM`.
enum RoomBox: Int, CaseIterable {
    case see = 4096, write = 16, speak = 256, share = 512
}

/// A room's « Accès » as `shared/roles.ts` reads it (`accessCell`, `mayChangeAccess`): what each role may do there, and
/// which boxes `me` may change. The server alone decides: this only greys what it would refuse.
struct RoomAccess {
    /// The line of those who came by a link, without an account.
    static let guests = "guest"

    private static let staff: Set<String> = ["owner", "admin", "mod"]
    private static let manageChannels = 1 << 0
    private static let guestPerms = 1 << 4 | 1 << 8 | 1 << 9
    private static let memberPerms = guestPerms | 1 << 2 | 1 << 5
    private static let modPerms = memberPerms | manageChannels | 1 << 3 | 1 << 6 | 1 << 7 | 1 << 10 | 1 << 11
    private static let allPerms = 1 << 12 - 1

    let room: Channel
    let roles: [Role]
    let me: Member?

    private var maker: String? { room.owner?.isEmpty == false ? room.owner : nil }
    private var usual: Role? { roles.first { $0.isDefault == true } ?? roles.first { $0.id == "member" } }

    var boxes: [RoomBox] { room.isVoice ? RoomBox.allCases : [.see, .write] }

    /// The roles from the highest, the server's owner aside; the guests' line comes after.
    var lines: [Role] { roles.filter { $0.id != "owner" }.sorted { $0.position > $1.position } }

    func holds(_ line: String, _ box: RoomBox) -> Bool {
        if Self.staff.contains(line) { return true }
        let shut = box == .write && room.readonly == true
        if line == Self.guests {
            let own = said([line], box)
            if box == .see { return room.who != .roles && own != false }
            return own ?? (!shut && Self.guestPerms & box.rawValue != 0)
        }
        let own = said([line], box) ?? (line == usual?.id ?? "member" ? nil : said(["member"], box))
        if box == .see { return room.who == .all ? own != false : own == true }
        let perms = (roles.first { $0.id == line }?.perms ?? 0) | (usual?.perms ?? Self.memberPerms)
        return own ?? (!shut && perms & box.rawValue != 0)
    }

    func mayChange(_ line: String, _ box: RoomBox) -> Bool {
        guard let me else { return false }
        let runs = owns(me) || (maker == nil && me.roleIds?.contains("admin") == true)
        guard runs || (maker == nil && perms(me) & Self.manageChannels != 0) else { return false }
        let rank: Int
        if line == Self.guests {
            let top = maker.map { $0 == me.id } ?? runs
            if box == .see, !top || room.who == .roles { return false }
            rank = .min
        } else {
            guard let role = roles.first(where: { $0.id == line }), !Self.staff.contains(line) else { return false }
            rank = role.isDefault == true ? 0 : role.position
        }
        return rank < self.rank(me) && can(me, box)
    }

    /// Who was given the key, its maker aside.
    func keyHolders(_ members: [Member]) -> [Member] {
        (room.keys ?? []).compactMap { id in members.first { $0.id == id && $0.id != maker } }
    }

    /// One's friends here who have no key yet. `friends`: their handles.
    func mayReceiveKey(_ members: [Member], friends: Set<String>) -> [Member] {
        members.filter { one in
            guard one.player == true, one.bot != true, one.left != true, one.banned != true, let handle = one.accountHandle else { return false }
            return friends.contains(handle.lowercased()) && room.keys?.contains(one.id) != true && room.bans?.contains(one.id) != true
                && one.id != maker && one.id != me?.id
        }
    }

    /// What the boxes of these lines say together: a no wins. nil when none says anything.
    private func said(_ lines: Set<String>, _ box: RoomBox, kind: String = "role") -> Bool? {
        let told = (room.overrides ?? []).filter { $0.targetKind == kind && lines.contains($0.targetId) }
        if told.contains(where: { $0.deny & box.rawValue != 0 }) { return false }
        return told.contains { $0.allow & box.rawValue != 0 } ? true : nil
    }

    private func ownsServer(_ one: Member) -> Bool { one.platformOwner == true || one.admin || one.roleIds?.contains("owner") == true }
    private func owns(_ one: Member) -> Bool { ownsServer(one) || maker == one.id }

    private func ids(_ one: Member) -> Set<String> {
        var ids = Set(one.roleIds ?? [])
        if one.admin { ids.insert("owner") }
        if one.mod == true, !ids.contains("admin") { ids.insert("mod") }
        if one.player != false || !ids.isEmpty { ids.insert(usual?.id ?? "member") }
        return ids
    }

    private func perms(_ one: Member) -> Int {
        let ids = ids(one)
        if ownsServer(one) || ids.contains("admin") { return Self.allPerms }
        if ids.isEmpty { return Self.guestPerms }
        let held = roles.filter { ids.contains($0.id) }
        if held.isEmpty { return ids.contains("mod") ? Self.modPerms : Self.memberPerms }
        return held.reduce(0) { $0 | $1.perms }
    }

    private func rank(_ one: Member) -> Int {
        if one.platformOwner == true || maker == one.id || (maker == nil && ownsServer(one)) { return .max }
        if ownsServer(one) { return 100 }
        let ids = ids(one)
        if ids.isEmpty { return -1 }
        let top = roles.filter { ids.contains($0.id) }.map(\.position).max() ?? 0
        return top > 0 ? top : ids.contains("admin") ? 80 : ids.contains("mod") ? 60 : 0
    }

    /// Whether they hold that right in the room (`canIn`): nobody gives what they do not have.
    private func can(_ one: Member, _ box: RoomBox) -> Bool {
        if one.platformOwner == true || maker == one.id { return true }
        let ids = ids(one)
        if ownsServer(one) || ids.contains("admin"), maker == nil || box != .see { return true }
        if (maker == nil && ids.contains("mod")) || room.mods?.contains(one.id) == true { return true }
        let own = ids.isEmpty ? [Self.guests] : ids.subtracting(["member"])
        let told = said([one.id], box, kind: "member") ?? said(own, box) ?? said(ids.intersection(["member"]), box)
        if box == .see {
            switch room.who {
            case .all: return told != false
            case .roles: return !ids.isEmpty && told == true
            case .key: return told ?? (room.keys?.contains(one.id) == true)
            }
        }
        if let told { return told }
        if box == .write, room.readonly == true, !ids.contains("mod") { return false }
        return perms(one) & box.rawValue != 0
    }
}
