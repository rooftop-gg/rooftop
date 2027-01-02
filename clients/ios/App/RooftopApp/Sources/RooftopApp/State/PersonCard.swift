import Foundation

/// Who is blocked, and how a block is asked. The server keeps it by account; someone met on a server is named by the handle
/// that server verified, never by the name shown, which anybody can take.
enum PersonBlocks {
    /// How our nonces start: a refusal that gives one back speaks of a block, not of a friend request.
    static let nonce = "block-"

    /// Rooftop's own servers, whose word on a handle is taken. Anybody else's server can say what it wants.
    static func trusts(_ base: String, front: String = RooftopConfig.frontURL) -> Bool {
        guard let place = URL(string: base), let host = place.host?.lowercased() else { return false }
        if place.scheme == "https", host == "rooftop.gg" || host.hasSuffix(".rooftop.gg") { return true }
        guard let desk = URL(string: front), var domain = desk.host?.lowercased() else { return false }
        if domain.hasPrefix("new.") { domain.removeFirst(4) }
        return place.scheme == desk.scheme && place.port == desk.port && (host == domain || host.hasSuffix(".\(domain)"))
    }

    /// The handle a server gives, whichever server it is: enough to hide and silence who is blocked. One that lies only
    /// hides someone. A guest and a bot have none.
    static func said(of member: Member) -> String? {
        guard member.bot != true else { return nil }
        let handle = member.accountHandle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return handle.isEmpty ? nil : handle
    }

    /// The handle that is sure: what a block or a friend request may be sent to.
    static func handle(of member: Member, on base: String, front: String = RooftopConfig.frontURL) -> String? {
        trusts(base, front: front) ? said(of: member) : nil
    }

    static func target(handle: String) -> String { "name:\(handle)" }

    static func find(_ handle: String?, in people: [Person]) -> Person? {
        guard let handle else { return nil }
        return people.first { $0.name.caseInsensitiveCompare(handle) == .orderedSame }
    }

    /// The ids, in a call, of those one blocked: their account in a private call, their member on a server.
    static func silenced(_ blocked: [Person], handles: [String: [String: String]]) -> Set<String> {
        let names = Set(blocked.map { $0.name.lowercased() })
        guard !names.isEmpty else { return [] }
        return handles.values.reduce(into: Set(blocked.map(\.id))) { all, members in
            for (id, handle) in members where names.contains(handle.lowercased()) { all.insert(id) }
        }
    }
}

/// Whose card opens, and on what.
struct PersonCardTarget: Identifiable, Equatable {
    enum Step: Equatable { case none, block, remove, report, tell(ReportReason) }

    let id: String
    /// As they were when the card opened: who leaves a server or our friends stays on the card.
    let member: Member?
    let base: String?
    let person: Person?
    let step: Step

    init(_ member: Member, on base: String) {
        (id, self.member, self.base, person, step) = (member.id, member, base, nil, .none)
    }

    init(_ person: Person, step: Step = .none) {
        (id, member, base, self.person, self.step) = (person.id, nil, nil, person, step)
    }
}

/// Role assignment rules matching `shared/roles.ts` (`canAssignRoleTo`, `toggledRoleIds`).
enum MemberRoles {
    private static let manageRoles = 1 << 1
    private static let guestPerms = 1 << 4 | 1 << 8 | 1 << 9
    private static let memberPerms = guestPerms | 1 << 2 | 1 << 5
    private static let modPerms = memberPerms | 1 << 0 | 1 << 3 | 1 << 6 | 1 << 7 | 1 << 10 | 1 << 11 | 1 << 13
    private static let allServerPerms = ((1 << 12) - 1) | (1 << 13)

    private static func ownsServer(_ who: Member) -> Bool {
        who.platformOwner == true || who.admin || who.roleIds?.contains("owner") == true
    }

    private static func effectiveRoleIDs(_ who: Member, roles: [Role]) -> Set<String> {
        var ids = Set(who.roleIds ?? [])
        if who.admin { ids.insert("owner") }
        if who.mod == true, !ids.contains("admin") { ids.insert("mod") }
        if who.player != false || !ids.isEmpty {
            let def = roles.first(where: { $0.isDefault == true })?.id ?? "member"
            ids.insert(def)
        }
        return ids
    }

    private static func effectivePerms(_ who: Member, roles: [Role], roleIDsOverride: [String]? = nil) -> Int {
        var ids: Set<String>
        if let override = roleIDsOverride {
            ids = Set(override)
            if who.admin { ids.insert("owner") }
            if who.player != false || !ids.isEmpty {
                let def = roles.first(where: { $0.isDefault == true })?.id ?? "member"
                ids.insert(def)
            }
        } else {
            ids = effectiveRoleIDs(who, roles: roles)
        }
        if ownsServer(who) || ids.contains("admin") { return allServerPerms }
        if ids.isEmpty { return guestPerms }
        let held = roles.filter { ids.contains($0.id) }
        if held.isEmpty { return ids.contains("mod") ? modPerms : memberPerms }
        return held.reduce(0) { $0 | $1.perms }
    }

    private static func highestPosition(_ who: Member, roles: [Role]) -> Int {
        if who.platformOwner == true { return .max }
        if ownsServer(who) { return 100 }
        let ids = effectiveRoleIDs(who, roles: roles)
        if ids.isEmpty { return -1 }
        let top = roles.filter { ids.contains($0.id) }.map(\.position).max() ?? 0
        if top > 0 { return top }
        if ids.contains("admin") { return 80 }
        if ids.contains("mod") || who.mod == true { return 60 }
        return 0
    }

    static func toggledRoleIDs(of target: Member, toggling roleID: String) -> [String] {
        var next = (target.roleIds?.isEmpty == false)
            ? (target.roleIds ?? [])
            : (target.mod == true ? ["mod"] : [])
        if let idx = next.firstIndex(of: roleID) {
            next.remove(at: idx)
        } else {
            next.append(roleID)
        }
        return next
    }

    static func canAssign(actor: Member?, target: Member, role: Role, roles: [Role]) -> Bool {
        guard let actor else { return false }
        if role.id == "owner" || role.isDefault == true || target.bot == true { return false }
        let holds = target.roleIds?.contains(role.id) == true
            || (role.id == "mod" && target.mod == true && (target.roleIds?.isEmpty ?? true))
        if (target.left == true || target.banned == true || target.player == false) && !holds { return false }
        if ownsServer(actor) { return true }
        let actorPerms = effectivePerms(actor, roles: roles)
        guard (actorPerms & manageRoles) != 0 else { return false }
        let actorPos = highestPosition(actor, roles: roles)
        guard actorPos > role.position else { return false }
        if target.id != actor.id {
            return highestPosition(target, roles: roles) < actorPos
        }
        let next = toggledRoleIDs(of: target, toggling: role.id)
        let afterPerms = effectivePerms(actor, roles: roles, roleIDsOverride: next)
        guard (afterPerms & manageRoles) != 0 else { return false }
        return (afterPerms & ~actorPerms & allServerPerms) == 0
    }

    static func assignable(actor: Member?, target: Member, roles: [Role]) -> [Role] {
        roles
            .filter { canAssign(actor: actor, target: target, role: $0, roles: roles) }
            .sorted {
                if $0.position != $1.position { return $0.position > $1.position }
                return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
            }
    }
}

/// What a card says of someone, now.
struct PersonFacts: Equatable {
    enum Tie: Equatable { case me, friend(String), asks(String), asked(String), none }

    var name: String
    var handle: String?
    var avatar: String?
    var profileBanner: String?
    /// The server the picture comes from. Nil: their account's.
    var base: String?
    var memberID: String?
    var color: String
    var status = "offline"
    var room: String?
    var mood = ""
    var badges: [String] = []
    var team = false
    var bot = false
    var official = false
    var roles: [Role] = []
    var assignableRoles: [Role] = []
    var tie = Tie.none
    /// What a friend request is sent to. Nil: no account that is sure, so neither a friend nor a block.
    var account: String?
    /// What a block is sent to: their account, else their verified handle.
    var blockID: String?
    var blocked: Person?
    /// Their id in the call one is in. Nil: not together.
    var voiceID: String?

    var isFriend: Bool { if case .friend = tie { return true } else { return false } }
    var canBlock: Bool { tie != .me && blockID != nil && !official && !bot }
}

@MainActor
extension AppModel {
    func hushBlocked() { voice.silenced = PersonBlocks.silenced(blockedUsers, handles: memberHandles) }

    /// What a room shows: nothing of whom one blocked. In a private conversation the server sends nothing of theirs.
    func readable(_ messages: [ChatItem], in place: ChatDestination) -> [ChatItem] {
        guard case .channel = place, !voice.silenced.isEmpty else { return messages }
        return messages.filter { !voice.silenced.contains($0.authorID) }
    }

    func keepHandles(of members: [Member], on base: String, anew: Bool) {
        if anew {
            // Only the servers still in use: the one that speaks, the one on screen, the one of the call.
            let used = [base, activeServerURL, voice.session?.serverURL].compactMap { $0 }
            memberHandles = memberHandles.filter { used.contains($0.key) }
            memberHandles[base] = [:]
        }
        for member in members { memberHandles[base, default: [:]][member.id] = PersonBlocks.said(of: member) }
        hushBlocked()
    }

    /// Asks the server; the list it sends back changes the card, never this. The nonce of what was sent, nil when offline.
    func setBlocked(_ id: String, _ on: Bool) -> String? {
        guard homeConnected else { return nil }
        let nonce = PersonBlocks.nonce + UUID().uuidString
        homeSocket.blockUser(id: id, on: on, nonce: nonce)
        return nonce
    }

    /// Someone known by their account: a friend, or who is in a group with us.
    func person(for id: String) -> Person? {
        if let friend = friends.first(where: { $0.id == id }) { return friend }
        if let blocked = blockedUsers.first(where: { $0.id == id }) { return blocked }
        return groups.lazy.flatMap(\.people).first { $0.id == id }.map { Person(id: $0.id, name: $0.name, avatar: $0.avatar) }
    }

    func facts(of target: PersonCardTarget) -> PersonFacts { facts(of: target, during: voice.session) }

    func facts(of target: PersonCardTarget, during call: ActiveVoiceSession?) -> PersonFacts {
        if let member = target.member, let base = target.base { return facts(of: member, on: base, during: call) }
        let known = target.person ?? Person(id: target.id, name: "")
        let friend = friends.first { $0.id == known.id }
        let blocked = blockedUsers.first { $0.id == known.id }
        let who = friend ?? blocked ?? known
        var facts = facts(of: who)
        facts.official = who.official == true || who.id == RooftopConfig.supportBotID
        facts.tie = tie(id: who.id, handle: who.name)
        facts.blocked = blocked
        facts.account = who.name
        facts.blockID = who.id
        if let call, call.isHome, who.id != myAccountID, isIn(call, who.id) { facts.voiceID = who.id }
        return facts
    }

    private func facts(of who: Person) -> PersonFacts {
        let shown = who.displayName.flatMap { $0.isEmpty ? nil : $0 } ?? who.name
        var facts = PersonFacts(name: shown, avatar: who.avatar, color: who.color ?? Self.bannerColor(for: shown))
        facts.profileBanner = who.profileBanner
        facts.handle = who.name.isEmpty ? nil : who.name
        facts.status = who.effectiveStatus
        facts.room = who.online ? who.whereInfo?.room : nil
        facts.mood = Self.mood(who.mood, who.moodEmoji)
        facts.badges = Self.badges(early26: who.early26, o4b: who.o4b, werewolf: who.werewolf)
        facts.team = who.rooftopTeam == true
        return facts
    }

    private func facts(of opened: Member, on base: String, during call: ActiveVoiceSession?) -> PersonFacts {
        let here = base == activeServerURL
        let member = (here ? self.member(for: opened.id) : nil) ?? opened
        let trusted = PersonBlocks.trusts(base, front: api.frontURL)
        let handle = PersonBlocks.handle(of: member, on: base, front: api.frontURL)
        let friend = PersonBlocks.find(handle, in: friends)
        var facts = PersonFacts(name: member.name, avatar: member.avatar, base: base, color: member.color ?? Self.bannerColor(for: member.name))
        facts.profileBanner = friend?.profileBanner ?? member.profileBanner
            ?? handle.flatMap { dmMutuals[PersonBlocks.target(handle: $0)]?.profileBanner }
        let said = member.accountHandle ?? member.handle ?? ""
        facts.handle = said.isEmpty ? nil : said
        // A friend's state is the one of their account.
        facts.status = member.online ? member.status ?? "online" : "offline"
        if let friend, friend.online { facts.status = friend.effectiveStatus }
        facts.room = member.voice.flatMap { seat in channels.first { $0.id == seat.channel }?.name } ?? (friend?.online == true ? friend?.whereInfo?.room : nil)
        facts.mood = member.mood ?? ""
        facts.badges = Self.badges(early26: member.early26, o4b: member.o4b, werewolf: member.werewolf)
        facts.team = trusted && member.rooftopTeam == true
        facts.bot = member.bot == true
        if here {
            facts.memberID = member.id
            let worn = Set(member.roleIds ?? [])
            facts.roles = roles
                .filter { $0.isDefault != true && (worn.contains($0.id) || ($0.id == "owner" && member.admin) || ($0.id == "mod" && member.mod == true && worn.isEmpty)) }
                .sorted { $0.position > $1.position }
            if serverConnected, !roles.isEmpty {
                facts.assignableRoles = MemberRoles.assignable(actor: self.member(for: myMemberID), target: member, roles: roles)
            }
        }
        facts.blocked = PersonBlocks.find(PersonBlocks.said(of: member), in: blockedUsers)
        facts.tie = here && member.id == myMemberID ? .me : handle.map { tie(id: nil, handle: $0) } ?? .none
        facts.account = handle
        facts.blockID = facts.blocked?.id ?? friend?.id ?? handle.map(PersonBlocks.target(handle:))
        if let call, facts.tie != .me {
            if !call.isHome, call.serverURL == base, member.voice?.channel == call.targetID { facts.voiceID = member.id }
            if call.isHome, let friend, isIn(call, friend.id) { facts.voiceID = friend.id }
        }
        return facts
    }

    /// Toggles one server role on a member from their profile card, matching `shared/roles.ts`.
    func toggleMemberRole(memberID: String, roleID: String) {
        guard serverConnected,
              let actor = member(for: myMemberID),
              let target = member(for: memberID),
              let role = roles.first(where: { $0.id == roleID }),
              MemberRoles.canAssign(actor: actor, target: target, role: role, roles: roles) else { return }
        let next = MemberRoles.toggledRoleIDs(of: target, toggling: roleID)
        placeSocket.sendRoleAssign(memberID: memberID, roleIDs: next)
    }

    private func isIn(_ call: ActiveVoiceSession, _ account: String) -> Bool {
        activeDMCalls[call.targetID]?.contains { $0.id == account } == true || voice.connectedParticipantIDs.contains(account)
    }

    private func tie(id: String?, handle: String) -> PersonFacts.Tie {
        if id == myAccountID && id != nil || handle.caseInsensitiveCompare(account.name ?? "") == .orderedSame { return .me }
        let same: (Person) -> Bool = { $0.id == id || $0.name.caseInsensitiveCompare(handle) == .orderedSame }
        if let one = friends.first(where: same) { return .friend(one.id) }
        if let one = incomingAsks.first(where: same) { return .asks(one.id) }
        if let one = outgoingAsked.first(where: same) { return .asked(one.id) }
        return .none
    }

    private static func mood(_ words: String?, _ emoji: String?) -> String {
        [emoji, words].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
    }

    private static func badges(early26: Bool?, o4b: Bool?, werewolf: Bool?) -> [String] {
        [("early26", early26), ("o4b", o4b), ("werewolf", werewolf)].compactMap { $0.1 == true ? $0.0 : nil }
    }

    /// The colour of who chose none: the same one as on the web, from their name (`fallbackBannerHex`).
    nonisolated static func bannerColor(for name: String) -> String {
        let palette = ["#6C5BFF", "#2563EB", "#0891B2", "#059669", "#D97706", "#DC2626", "#9333EA", "#DB2777"]
        let sum = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().unicodeScalars.reduce(UInt32(0)) { $0 &* 37 &+ $1.value }
        return palette[Int(sum % UInt32(palette.count))]
    }
}
