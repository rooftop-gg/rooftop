import SwiftUI
import UIKit

/// The limits of `shared/protocol/text.ts`.
enum ServerText {
    static let nameMax = 32
    static let aboutMax = 140
    static let topicMax = 120
    static let ruleMax = 200
    static let rulesMax = 10

    /// Cut to what the server keeps, never through a character as one sees it. The server counts in UTF-16.
    static func cut(_ text: String, _ max: Int) -> String {
        guard text.utf16.count > max else { return text }
        var out = ""
        var count = 0
        for one in text {
            count += one.utf16.count
            if count > max { break }
            out.append(one)
        }
        return out
    }

    static func oneLine(_ raw: String, _ max: Int) -> String {
        cut(raw.split(whereSeparator: \.isWhitespace).joined(separator: " "), max).trimmingCharacters(in: .whitespaces)
    }

    /// What is written one rule per line, as the server keeps it.
    static func rules(_ raw: String) -> [String] {
        Array(raw.split(whereSeparator: \.isNewline).map { oneLine(String($0), ruleMax) }.filter { !$0.isEmpty }.prefix(rulesMax))
    }
}

/// What one may do in the settings of a server, as the web decides it (`src/app/spaces/space-menu.ts`).
struct ServerRights: Equatable {
    var general = false
    var access = false
    var resetLink = false
    var roles = false
    var categories = false
    var bans = false
    var hosting = false
    var delete = false
    /// Emojis, away room or log: set on the web or a computer.
    var elsewhere = false

    var any: Bool { general || roles || categories || bans || hosting || delete }

    init(caps: PlaceCapabilities?, info: ServerInfo, isOwner: Bool = false) {
        hosting = info.standalone == true && isOwner
        guard let caps else { return }
        general = caps.manageServer
        access = caps.manageServer && info.open != true
        resetLink = caps.manageServer && info.invitation == true
        roles = caps.manageRoles
        categories = caps.manageChannels
        bans = caps.banMembers || caps.removeMembers
        delete = caps.deleteServer && (info.removable ?? info.invitation ?? false)
        elsewhere = caps.manageAfk || caps.manageEmojis || caps.viewAuditLog
    }
}

/// What the server shows now: a change is made once this holds it.
struct ServerShown {
    var info: ServerInfo
    var categories: [Category] = []
    var members: [Member] = []
    var invite: String?
    var channels: [Channel] = []
    var roles: [Role] = []
}

/// One change asked of a server: the message it sends, and how one knows it was made.
enum ServerChange: Equatable {
    case name(String)
    case about(String)
    case rules([String])
    case access(isPrivate: Bool)
    /// nil takes the logo away.
    case logo(String?)
    case newLink(before: String?)
    case newCategory(String, before: Set<String>)
    /// `before`: the rooms there were, so that one of the same name does not pass for it.
    case newRoom(RoomDraft, before: Set<String>)
    case renameCategory(id: String, name: String)
    case createRole(name: String, color: String, hoist: Bool, perms: Int, before: Set<String>)
    case updateRole(id: String, name: String, color: String, hoist: Bool, perms: Int)
    case deleteRole(id: String)
    case unban(String)
    /// Made once the server is gone from one's list: its connection alone also drops with the network.
    case delete
    case renameRoom(id: String, name: String)
    case topic(id: String, String)
    case roomBanner(id: String, String?)
    case roomWho(id: String, RoomWho)
    /// One box of a role, or of the guests.
    case roomBox(id: String, line: String, RoomBox, on: Bool)
    /// The key of a private room, given to a member or taken back.
    case roomKey(id: String, member: String, given: Bool)
    /// Another key in the room's link: the old link opens nothing any more.
    case newRoomLink(id: String, before: String?)
    case unbanFromRoom(id: String, member: String)
    case deleteRoom(id: String)

    /// The room it is about, if it is not about the whole server.
    var room: String? {
        switch self {
        case .renameRoom(let id, _), .topic(let id, _), .roomBanner(let id, _), .roomWho(let id, _), .roomBox(let id, _, _, _), .roomKey(let id, _, _),
             .newRoomLink(let id, _), .unbanFromRoom(let id, _), .deleteRoom(let id): return id
        default: return nil
        }
    }

    var message: [String: Any] {
        switch self {
        case .name(let name): return ["t": "server", "name": name]
        case .about(let about): return ["t": "server", "about": about]
        case .rules(let rules): return ["t": "server", "rules": rules]
        case .access(let isPrivate): return ["t": "server", "access": isPrivate ? "private" : "public"]
        case .logo(let file): return ["t": "server", "icon": file ?? NSNull()]
        case .newLink: return ["t": "server", "newInvite": true]
        case .newCategory(let name, _): return ["t": "category", "op": "create", "name": name]
        case .newRoom(let room, _):
            var asked: [String: Any] = ["t": "channel", "op": "create", "name": room.cleanName, "kind": room.kind.rawValue, "ephemeral": false]
            if let category = room.category { asked["categoryId"] = category }
            return asked
        case .renameCategory(let id, let name): return ["t": "category", "op": "rename", "id": id, "name": name]
        case .createRole(let name, let color, let hoist, let perms, _):
            return ["t": "role", "op": "create", "name": name, "color": color, "hoist": hoist, "perms": perms, "permsV2": true]
        case .updateRole(let id, let name, let color, let hoist, let perms):
            return ["t": "role", "op": "update", "id": id, "name": name, "color": color, "hoist": hoist, "perms": perms, "permsV2": true]
        case .deleteRole(let id):
            return ["t": "role", "op": "delete", "id": id]
        case .unban(let member): return ["t": "moderate", "op": "unban", "member": member]
        case .delete: return ["t": "server", "remove": true]
        case .renameRoom(let id, let name): return ["t": "channel", "op": "rename", "id": id, "name": name]
        case .roomBanner(let id, let file): return ["t": "roomcfg", "channel": id, "banner": file ?? NSNull()]
        case .topic(let id, let topic): return ["t": "topic", "channel": id, "topic": topic]
        case .roomWho(let id, let who): return ["t": "role", "op": "access", "channel": id, "who": who.rawValue]
        case .roomBox(let id, let line, let box, let on): return ["t": "role", "op": "cell", "channel": id, "targetId": line, "perm": box.rawValue, "on": on]
        case .roomKey(let id, let member, let given): return ["t": "roomcfg", "channel": id, given ? "grant" : "revoke": member]
        case .newRoomLink(let id, _): return ["t": "roomcfg", "channel": id, "rotateKey": true]
        case .unbanFromRoom(let id, let member): return ["t": "room", "op": "unban", "channel": id, "member": member]
        case .deleteRoom(let id): return ["t": "channel", "op": "delete", "id": id]
        }
    }

    func made(in now: ServerShown) -> Bool {
        let room = self.room.flatMap { id in now.channels.first { $0.id == id } }
        switch self {
        case .name(let name): return now.info.name == name
        case .about(let about): return (now.info.about ?? "") == about
        case .rules(let rules): return (now.info.rules ?? []) == rules
        case .access(let isPrivate): return now.info.isPrivate == isPrivate
        case .logo(let file): return (now.info.icon ?? "") == (file ?? "")
        case .newLink(let before): return now.invite?.isEmpty == false && now.invite != before
        case .newCategory(let name, let before): return now.categories.contains { $0.name == name && !before.contains($0.id) }
        case .newRoom(let room, let before): return room.made(in: now.channels, before: before) != nil
        case .renameCategory(let id, let name): return now.categories.contains { $0.id == id && $0.name == name }
        case .createRole(let name, _, _, _, let before):
            return now.roles.contains { !before.contains($0.id) && $0.name.caseInsensitiveCompare(name) == .orderedSame }
        case .updateRole(let id, let name, let color, let hoist, let perms):
            return now.roles.contains { $0.id == id && $0.name == name && $0.color.caseInsensitiveCompare(color) == .orderedSame && $0.hoist == hoist && $0.perms == perms }
        case .deleteRole(let id):
            return !now.roles.contains { $0.id == id }
        case .unban(let member): return now.members.contains { $0.id == member && $0.banned != true }
        case .delete: return false
        case .renameRoom(_, let name): return room?.name == name
        case .roomBanner(_, let file): return room.map { $0.banner == file } ?? false
        case .topic(_, let topic): return room.map { ($0.topic ?? "") == topic } ?? false
        case .roomWho(_, let who): return room?.who == who
        case .roomBox(_, let line, let box, let on): return room.map { RoomAccess(room: $0, roles: now.roles, me: nil).holds(line, box) == on } ?? false
        case .roomKey(_, let member, let given): return room.map { ($0.keys?.contains(member) == true) == given } ?? false
        case .newRoomLink(_, let before): return room?.inviteCode?.isEmpty == false && room?.inviteCode != before
        case .unbanFromRoom(_, let member): return room.map { $0.bans?.contains(member) != true } ?? false
        case .deleteRoom: return room == nil
        }
    }
}

enum ServerAnswer: Equatable {
    case made
    case refused(String)
    case silent
}

/// The change sent and not answered yet. One at a time: a refusal does not say which one it is about.
struct ServerChangeWait {
    private(set) var asked: (base: String, change: ServerChange, done: (ServerAnswer) -> Void)?

    mutating func ask(_ base: String, _ change: ServerChange, done: @escaping (ServerAnswer) -> Void) -> Bool {
        guard asked == nil else { return false }
        asked = (base, change, done)
        return true
    }

    mutating func shown(_ base: String, _ now: ServerShown) {
        if let asked, asked.base == base, asked.change.made(in: now) { end(.made) }
    }

    /// The servers one is in, told again.
    mutating func servers(at bases: Set<String>) {
        if let asked, asked.change == .delete, !bases.contains(asked.base) { end(.made) }
    }

    /// True when it was about this change. One about a message or a room names it.
    mutating func refused(_ base: String, _ code: String, named: Bool) -> Bool {
        guard let asked, asked.base == base, !named else { return false }
        end(.refused(code))
        return true
    }

    /// No answer, or the server was left.
    mutating func silent() { end(.silent) }

    private mutating func end(_ answer: ServerAnswer) {
        let was = asked
        asked = nil
        was?.done(answer)
    }
}

extension ServerInfo {
    /// A server of before `access` says it through `invitation` alone.
    var isPrivate: Bool { access.map { $0.lowercased() == "private" } ?? (invitation == true) }
}

/// The middle of a picture, as a square or a banner, drawn anew: nothing of the original file goes with it.
enum ServerLogo {
    static let side: CGFloat = 512

    static func square(_ data: Data) -> Data? {
        centered(data, width: side, height: side)
    }

    static func centered(_ data: Data, width: CGFloat, height: CGFloat) -> Data? {
        guard let photo = UIImage(data: data), photo.size.width > 0, photo.size.height > 0 else { return nil }
        let scale = max(width / photo.size.width, height / photo.size.height)
        let size = CGSize(width: photo.size.width * scale, height: photo.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).pngData { _ in
            photo.draw(in: CGRect(origin: CGPoint(x: (width - size.width) / 2, y: (height - size.height) / 2), size: size))
        }
    }
}

extension AppModel {
    var serverRights: ServerRights {
        let isOwner = members.first(where: { $0.id == myMemberID })?.admin == true
        var rights = ServerRights(caps: serverCaps, info: serverInfo, isOwner: isOwner)
        // Third-party self-hosted servers cannot be deleted via Rooftop's hosted platform API.
        if isCustomSpace(slug: selectedSpaceSlug) {
            rights.delete = false
        }
        return rights
    }

    func serverRefusal(_ code: String) -> String {
        switch code {
        case "forbidden": return l10n.t("Tu n'as pas les droits pour modifier ce serveur.", "You do not have permission to edit this server.")
        case "name_taken": return l10n.t("Ce nom est déjà pris.", "This name is taken.")
        case "slow_down", "slow", "rate_limited": return l10n.t("Doucement, réessaie dans un instant.", "Too fast, please wait a moment.")
        default: return l10n.t("Modification refusée par le serveur.", "Change rejected by the server.")
        }
    }

    /// Asks the server on screen for a change. nil once it shows, or why it did not.
    func changeServer(_ change: ServerChange) async -> String? {
        let base = activeServerURL
        let noAnswer = l10n.t("Aucune réponse du serveur.", "Server did not confirm the change.")
        guard serverConnected, serverWait.asked == nil else { return noAnswer }
        let answer: ServerAnswer = await withCheckedContinuation { waiting in
            _ = serverWait.ask(base, change) { waiting.resume(returning: $0) }
            guard placeSocket.sendNow(change.message, serverURL: base) else { return serverWait.silent() }
            // As long as on the web.
            serverWaitTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                if !Task.isCancelled { self?.serverWait.silent() }
            }
            // Already so: the server has nothing new to tell.
            serverToldAnew()
        }
        serverWaitTask?.cancel()
        switch answer {
        case .silent: return noAnswer
        case .refused(let code):
            guard change.room != nil, code == "forbidden" else { return serverRefusal(code) }
            return l10n.t("Refusé : tu n'as pas le droit de faire ça.", "Refused: you are not allowed to do that.")
        case .made:
            switch change {
            case .delete:
                serverDeleted(at: base)
                showToast(l10n.t("Ce serveur a été supprimé.", "This server has been deleted."))
            case .newLink: showToast(l10n.t("Lien d'invitation réinitialisé", "Invite link reset"))
            // It shows in the list.
            case .newRoom, .newCategory: break
            case .deleteRoom: showToast(l10n.t("Salon supprimé", "Room deleted"))
            default: showToast(change.room == nil ? l10n.t("Serveur mis à jour", "Server updated") : l10n.t("Enregistré", "Saved"))
            }
            return nil
        }
    }

    /// A picture of one's own becomes the logo.
    func changeServerLogo(_ picture: Data?) async -> String? {
        let base = activeServerURL
        guard let picture, let square = await Task.detached(operation: { ServerLogo.square(picture) }).value else {
            return l10n.t("Impossible de lire cette image", "Could not read this image")
        }
        let notSent = l10n.t("Impossible d'envoyer cette image.", "Could not send this image.")
        guard let token = serverUploadToken else { return notSent }
        do {
            let file = try await api.uploadFile(
                baseURL: base, isHome: false, uploadToken: token, data: square, filename: "logo.png", mimeType: "image/png",
                width: Int(ServerLogo.side), height: Int(ServerLogo.side)
            )
            guard base == activeServerURL else { return notSent }
            return await changeServer(.logo(file.id))
        } catch RooftopAPIError.upload(let why, _, _) {
            return why
        } catch {
            api.reportError(whereTag: "server_settings", error: error, context: "logo_upload_failed")
            return notSent
        }
    }

    func changeRoomBanner(_ png: Data, roomID: String, base: String) async -> String? {
        func allowed() -> Bool {
            base == activeServerURL && channels.contains {
                $0.id == roomID && $0.caps?.edit == true && !$0.isAway(serverInfo)
            }
        }
        let failed = l10n.t("Impossible d'envoyer cette image.", "Could not send this image.")
        guard allowed(), let token = serverUploadToken else { return failed }
        do {
            let file = try await api.uploadFile(baseURL: base, isHome: false, uploadToken: token,
                data: png, filename: "banner.png", mimeType: "image/png", width: 1600, height: 200)
            guard allowed() else { return failed }
            return await changeServer(.roomBanner(id: roomID, file.id))
        } catch { return failed }
    }

    func serverToldAnew() {
        serverWait.shown(activeServerURL, ServerShown(info: serverInfo, categories: categories, members: members, invite: serverInviteCode, channels: channels, roles: roles))
    }
}
