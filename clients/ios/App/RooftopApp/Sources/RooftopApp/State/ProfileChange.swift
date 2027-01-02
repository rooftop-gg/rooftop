import SwiftUI
import UIKit

/// One thing changed on one's own card. Only it is sent: what is not named stays as the server keeps it.
enum ProfileChange: Equatable {
    case name(String)
    case mood(String)
    case color(String)
    /// A file of one's own, a ready-made picture (« preset:3 »), or nil for the one everybody starts with.
    case avatar(String?)
    case banner(String?)

    static let nameMax = 32
    static let moodMax = 80

    var patch: [String: Any] {
        var out: [String: Any] = ["id": RooftopChatStyleEngine.defaultProfileID]
        switch self {
        case .name(let name): out["name"] = name
        case .mood(let mood): out["mood"] = mood
        case .color(let color): out["color"] = color
        case .banner(let file):
            if let file { out["profileBanner"] = file } else { out["profileBanner"] = NSNull() }
        case .avatar(let avatar):
            if let avatar { out["avatar"] = avatar } else { out["avatar"] = NSNull() }
        }
        return out
    }
}

/// The card as it shows on this phone.
struct ProfileWorn: Equatable {
    var name = ""
    var mood = ""
    var avatar: String?
    var color = ""

    mutating func wear(_ change: ProfileChange) {
        switch change {
        case .name(let name): self.name = name
        case .mood(let mood): self.mood = mood
        case .color(let color): self.color = color
        case .avatar(let avatar): self.avatar = avatar
        case .banner: break // Read only from the confirmed profile.
        }
    }

    /// Takes back what one change did, and nothing else.
    mutating func undo(_ change: ProfileChange, _ before: ProfileWorn) {
        switch change {
        case .name: name = before.name
        case .mood: mood = before.mood
        case .color: color = before.color
        case .avatar: avatar = before.avatar
        case .banner: break
        }
    }
}

/// The changes the server has not answered yet. It answers in order: the whole profile for one it took, `bad` for one it refused.
struct ProfileSaves {
    enum Answer { case made, refused, silent }
    private struct Asked { let id: Int; let change: ProfileChange; let done: (Answer) -> Void }

    private var asked: [Asked] = []
    private var last = 0

    var waiting: [ProfileChange] { asked.map(\.change) }

    mutating func ask(_ change: ProfileChange, done: @escaping (Answer) -> Void) -> Int {
        last += 1
        asked.append(Asked(id: last, change: change, done: done))
        return last
    }

    /// The answer to the oldest one. False when nothing was asked: it was about something else.
    @discardableResult
    mutating func answered(_ answer: Answer) -> Bool {
        guard !asked.isEmpty else { return false }
        asked.removeFirst().done(answer)
        return true
    }

    mutating func silent(_ id: Int) {
        guard let at = asked.firstIndex(where: { $0.id == id }) else { return }
        asked.remove(at: at).done(.silent)
    }

    /// The connection is gone, and the answers with it.
    mutating func allSilent() {
        let left = asked
        asked = []
        left.forEach { $0.done(.silent) }
    }
}

/// The @handle being written, on the account page: it stays open, with the reason under it, until the server takes it.
@MainActor
final class HandleEdit: ObservableObject {
    @Published var text = "" {
        didSet { if text != oldValue { refusal = nil } }
    }
    @Published private(set) var open = false
    @Published private(set) var busy = false
    @Published private(set) var refusal: SignInRefusal?

    func start(_ now: String) {
        text = now
        refusal = nil
        open = true
    }

    func cancel() {
        guard !busy else { return }
        open = false
        refusal = nil
    }

    func save(now: String, _ send: (String) async throws -> Void) async {
        guard open, !busy else { return }
        let wanted = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if wanted == now { return cancel() }
        guard SignIn.pseudoFits(wanted) else {
            refusal = SignInRefusal(.chars, .name)
            return
        }
        busy = true
        defer { busy = false }
        do {
            try await send(wanted)
            open = false
        } catch {
            refusal = SignInRefusal(.name, error)
        }
    }
}

extension AppModel {
    /// The name on the card, or the @handle for who has not chosen one.
    var myShownName: String { myDisplayName.isEmpty ? (myHandle ?? "Rooftop") : myDisplayName }

    var myFriendLink: String {
        let name = account.name ?? ""
        return "\(RooftopConfig.siteURL)/i/@\(name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name)"
    }

    var profileWorn: ProfileWorn {
        get { ProfileWorn(name: myDisplayName, mood: myMood, avatar: myAvatar, color: myColor) }
        set {
            if myDisplayName != newValue.name { myDisplayName = newValue.name }
            if myMood != newValue.mood { myMood = newValue.mood }
            if myAvatar != newValue.avatar { myAvatar = newValue.avatar }
            if myColor != newValue.color {
                myColor = newValue.color
                myProfileColor = newValue.color
            }
        }
    }

    /// Shows the change at once, and takes it back if the server does not keep it. nil once it is kept, or why it was not.
    func saveProfile(_ change: ProfileChange) async -> String? {
        let before = profileWorn
        let me = myAccountID
        let noAnswer = l10n.t("Aucune réponse du serveur.", "Server did not confirm the change.")
        guard homeConnected else { return noAnswer }
        profileWorn.wear(change)
        let answer: ProfileSaves.Answer = await withCheckedContinuation { waiting in
            let id = profileSaves.ask(change) { waiting.resume(returning: $0) }
            guard homeSocket.saveProfile(change) else { return profileSaves.silent(id) }
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                self?.profileSaves.silent(id)
            }
        }
        guard answer != .made else { return nil }
        // Signed out meanwhile: the card is no longer this one.
        if myAccountID == me { profileWorn.undo(change, before) }
        return answer == .refused ? l10n.t("Modification refusée par le serveur.", "Change rejected by the server.") : noAnswer
    }

    /// For what has no field to say it under.
    func saveProfileOrSay(_ change: ProfileChange) {
        Task {
            if let why = await saveProfile(change) { showToast(why) }
        }
    }

    /// The server sent the profile it keeps: what is still on its way goes back over it.
    func profileKept() {
        profileSaves.answered(.made)
        var worn = profileWorn
        profileSaves.waiting.forEach { worn.wear($0) }
        profileWorn = worn
    }

    /// A photo, framed. nil once it is on the card, or why it is not.
    func saveAvatar(_ picture: Data, banner: Bool = false) async -> String? {
        let notSent = l10n.t("Impossible d'envoyer cette image.", "Could not send this image.")
        let me = myAccountID
        guard let token = homeUploadToken else { return notSent }
        do {
            let file = try await api.uploadFile(
                baseURL: api.frontURL, isHome: true, uploadToken: token, data: picture, filename: banner ? "banner.jpg" : "avatar.jpg", mimeType: "image/jpeg",
                width: banner ? 1200 : Int(PhotoCrop.side), height: banner ? 400 : Int(PhotoCrop.side)
            )
            guard myAccountID == me else { return notSent }
            return await saveProfile(banner ? .banner(file.id) : .avatar(file.id))
        } catch RooftopAPIError.upload(let why, _, _) {
            return why
        } catch {
            api.reportError(whereTag: "ios_api_http", error: error, context: "avatar_upload")
            return notSent
        }
    }
}
