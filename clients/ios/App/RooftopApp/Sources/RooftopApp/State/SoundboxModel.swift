import Combine
import Foundation

/// The soundbox of a call: what one plays to everyone there, what the others play, one's own sounds and choices.
/// Its rules are in `Soundbox`, what is heard in `SoundboxPlayer`.
@MainActor
final class SoundboxModel: ObservableObject {
    /// One's own sounds, as the server last said them.
    @Published private(set) var own: [OwnSound] = []
    @Published private(set) var favorites: [String] {
        didSet { store.soundboxFavorites = favorites }
    }
    /// The sound played when one comes into a voice room, by its key.
    @Published private(set) var entrance: String? {
        didSet { store.soundboxEntrance = entrance }
    }
    /// From 0 to 1, on this phone alone.
    @Published var volume: Double {
        didSet { store.soundboxVolume = volume }
    }
    /// Who just played a sound, by their id in the call.
    @Published private(set) var glowing: Set<String> = []
    /// What was refused or played, for a moment.
    @Published private(set) var note: String?
    @Published private(set) var adding = false

    private weak var app: AppModel?
    private let store: SessionStore
    private let player: SoundboxPlayer
    private var watching: Set<AnyCancellable> = []
    private var glows: [String: Task<Void, Never>] = [:]
    private var noteTask: Task<Void, Never>?
    private var last: Date?
    private var lastEntrance: Date?
    /// When the call one is already in was joined: coming back after a cut is not coming in.
    private var entered: Date?
    private var room = Soundbox.LastRoom()
    /// The sound just uploaded, until the server keeps it.
    private var pending: (file: String, at: Date)?

    private static let glowLasts: UInt64 = 2_400_000_000
    /// How long an answer of the server may be about the sound just played, or just added.
    private static let answerLasts: TimeInterval = 3
    private static let pendingLasts: TimeInterval = 10

    init(app: AppModel) {
        self.app = app
        store = app.store
        favorites = Soundbox.favorites(app.store.soundboxFavorites)
        entrance = Soundbox.key(app.store.soundboxEntrance)
        volume = app.store.soundboxVolume
        let api = app.api
        player = SoundboxPlayer(fetch: { try await api.downloadSound(url: $0) }, failed: { api.reportError(whereTag: "ios_soundbox", error: $0, context: "play") })
        app.voice.$session.sink { [weak self] in self?.followed($0) }.store(in: &watching)
        // A phone call took the sound: what is going on is not played over it.
        app.callKit.$isHeld.sink { [weak self] held in if held { self?.player.stopAll() } }.store(in: &watching)
        // Blocked or cut while their sound loads or plays: it stops there.
        app.voice.$hearing.combineLatest(app.voice.$silenced).sink { [weak self] hearing, silenced in
            guard let self else { return }
            for sender in self.player.senders.union(self.glowing) {
                let mine = hearing[sender] ?? Hearing()
                if !Soundbox.hears(volume: mine.volume, muted: mine.muted, blocked: silenced.contains(sender)) { self.hush(sender) }
            }
        }.store(in: &watching)
    }

    private var l10n: L10n { app?.l10n ?? L10n(store.effectiveLang) }

    // MARK: What is said of a sound

    func name(_ sound: PlayedSound) -> String {
        switch sound {
        case .box(let id): return Soundbox.starter(id).map { l10n.lang == .fr ? $0.fr : $0.en } ?? ""
        case .file(_, let name): return name
        }
    }

    func emoji(_ sound: PlayedSound) -> String {
        switch sound {
        case .box(let id): return Soundbox.starter(id)?.emoji ?? "🔊"
        case .file(let file, _): return own.first { $0.file == file }?.emoji ?? "🔊"
        }
    }

    func say(_ words: String) {
        // The app's own notice stays under the call's window: it is for whoever closed it.
        app?.showToast(words)
        note = words
        noteTask?.cancel()
        noteTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if !Task.isCancelled { self?.note = nil }
        }
    }

    // MARK: Playing

    private var listenOnly: String { l10n.t("Tu es en écoute uniquement dans ce salon.", "You are listening-only in this room.") }
    private var notFound: String { l10n.t("Son introuvable sur le serveur.", "Sound not found on server.") }

    /// Whether one's sounds are heard by the others, as far as this phone knows: the server has the last word.
    var mayPlay: Bool {
        guard let call = app?.voice.session else { return false }
        return Soundbox.mayPlay(rules(of: call), held: call.serverMuted || call.serverDeafened, now: Date())
    }

    func play(_ sound: PlayedSound) {
        guard Soundbox.mayAgain(last: last, now: Date()) else { return }
        send(sound)
    }

    private func send(_ sound: PlayedSound) {
        // Not let in yet, or cut off: a refusal would read as the call's.
        guard let app, let call = app.voice.session, call.connected, app.voice.joinAccepted else { return }
        guard mayPlay else { return say(listenOnly) }
        let sent = call.isHome
            ? app.homeSocket.sendCallSound(to: call.targetID, sound: sound)
            : app.placeSocket.sendSound(channel: call.targetID, sound: sound, serverURL: call.serverURL)
        guard sent else { return }
        last = Date()
        glow(app.voice.localIdentity)
        hear(sound, from: app.voice.localIdentity)
    }

    /// On this phone alone.
    func preview(_ sound: PlayedSound) { hear(sound, from: "") }

    private func hear(_ sound: PlayedSound, from sender: String) {
        guard !isDeaf else { return }
        let mine = sender.isEmpty || sender == app?.voice.localIdentity
        player.play(sound, volume: volume, from: sender, mine: mine) { [weak self] in
            guard let self, let app = self.app else { return false }
            return app.voice.session != nil && !self.isDeaf && app.callKit.isAudioReady && !app.callKit.isHeld
        }
    }

    private var isDeaf: Bool { app?.voice.session.map { $0.deafened || $0.serverDeafened } ?? true }

    /// Someone of the call played a sound. `streamed`: it is already heard in their voice.
    func received(_ sound: PlayedSound, from sender: String, isHome: Bool, server: String?, target: String, streamed: Bool) {
        guard let app, let call = app.voice.session, call.isHome == isHome, call.targetID == target,
              server == nil || server == call.serverURL, sender != app.voice.localIdentity else { return }
        // Whom one blocked or cut for oneself is not heard here either.
        let mine = app.voice.hears(sender)
        guard Soundbox.hears(volume: mine.volume, muted: mine.muted, blocked: app.voice.silenced.contains(sender)) else { return }
        glow(sender)
        if !streamed { hear(sound, from: sender) }
        // In a room the sound and the glow say enough; a private call names it.
        if isHome { say("\(app.memberName(for: sender)) : \(emoji(sound)) \(name(sound))") }
    }

    /// Sanctioned: what they played stops with them.
    func cut(_ sender: String, server: String) {
        guard let call = app?.voice.session, !call.isHome, call.serverURL == server else { return }
        hush(sender)
    }

    private func hush(_ sender: String) {
        player.stop(from: sender)
        glows.removeValue(forKey: sender)?.cancel()
        glowing.remove(sender)
    }

    private func glow(_ id: String) {
        glowing.insert(id)
        glows[id]?.cancel()
        glows[id] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.glowLasts)
            if !Task.isCancelled { self?.glowing.remove(id) }
        }
    }

    // MARK: The call

    private func followed(_ call: ActiveVoiceSession?) {
        guard let call else {
            player.stopAll()
            glows.values.forEach { $0.cancel() }
            (glows, glowing, entered, room, last) = ([:], [], nil, Soundbox.LastRoom(), nil)
            return
        }
        if call.deafened || call.serverDeafened { player.stopAll() }
        // Seen from the first moment: another server may be on screen once connected.
        _ = rules(of: call)
        guard call.connected, entered != call.startedAt else { return }
        entered = call.startedAt
        // `session` is told just before it changes.
        Task { self.comeIn(call) }
    }

    private func comeIn(_ call: ActiveVoiceSession) {
        guard !call.isHome, app?.voice.session?.startedAt == call.startedAt else { return }
        guard let sound = Soundbox.sound(entrance, own: own),
              Soundbox.mayEnter(rules(of: call), held: call.serverMuted || call.serverDeafened, now: Date()),
              Soundbox.mayAgain(last: lastEntrance, now: Date(), every: Soundbox.entranceEvery) else { return }
        lastEntrance = Date()
        send(sound)
    }

    private func rules(of call: ActiveVoiceSession) -> Soundbox.Room? {
        guard let app, !call.isHome else { return nil }
        var now: Soundbox.Room?
        if call.serverURL == app.activeServerURL, let seen = app.channels.first(where: { $0.id == call.targetID }) {
            let locked = seen.micLocked == true
            let paused = seen.pauses?[app.myMemberID].map { Date(timeIntervalSince1970: Double($0) / 1000) }
            now = Soundbox.Room(talk: !locked && !seen.isAway(app.serverInfo), mutedOnJoin: locked || seen.muteOnJoin == true, pausedUntil: paused)
        }
        return room.seen(server: call.serverURL, id: call.targetID, now: now)
    }

    // MARK: Refusals

    private var justPlayed: Bool { last.map { Date().timeIntervalSince($0) < Self.answerLasts } ?? false }

    /// The words for a refusal that is about the sound just played, nil when it is about something else.
    func refusedInRoom(_ code: String, server: String) -> String? {
        guard justPlayed, let call = app?.voice.session, !call.isHome, call.serverURL == server else { return nil }
        switch code {
        case "forbidden": return listenOnly
        case "paused": return l10n.t("Tu es en pause ici : tu lis, mais tu n'écris pas et tu ne parles pas.", "You are paused here: you read, but neither write nor talk.")
        case "bad": return notFound
        default: return nil
        }
    }

    /// The same for one's account: a sound of a private call, or one being added. True when it was said.
    func refusedAtHome(_ code: String) -> Bool {
        if let waiting = pending, Date().timeIntervalSince(waiting.at) > Self.pendingLasts { pending = nil }
        if code == "sound_limit" || (code == "bad" && pending != nil) {
            pending = nil
            say(code == "sound_limit" ? tooMany : notUploaded)
            return true
        }
        guard code == "bad", justPlayed, app?.voice.session?.isHome == true else { return false }
        say(notFound)
        return true
    }

    // MARK: One's choices

    func toggleFavorite(_ sound: PlayedSound) { favorites = Soundbox.toggled(favorites, sound.key) }
    func setEntrance(_ key: String?) { entrance = Soundbox.key(key) }
    var entranceSound: PlayedSound? { Soundbox.sound(entrance, own: own) }

    // MARK: One's own sounds

    func told(_ sounds: [OwnSound]) {
        own = sounds
        guard let waiting = pending, sounds.contains(where: { $0.file == waiting.file }) else { return }
        pending = nil
        say(l10n.t("Son ajouté à ta Soundbox.", "Sound added to your Soundbox."))
    }

    func rename(_ sound: OwnSound, name: String, emoji: String) {
        let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Soundbox.nameMax))
        guard !name.isEmpty else { return }
        app?.homeSocket.keepSound(file: sound.file, name: name, emoji: Soundbox.emoji(emoji))
    }

    func remove(_ sound: OwnSound) { app?.homeSocket.dropSound(file: sound.file) }

    private var tooMany: String {
        l10n.t("Limite atteinte ({0} sons perso max) : retire un son pour en ajouter un autre.", "Limit reached ({0} custom sounds max): remove one to add another.")
            .replacingOccurrences(of: "{0}", with: String(Soundbox.ownMax))
    }
    private var notUploaded: String { l10n.t("Impossible d'envoyer ce son, réessaie.", "Could not upload this sound, try again.") }

    /// A file of the phone becomes a sound of one's own, kept by the server for every device.
    func add(_ url: URL) {
        guard let app, !adding else { return }
        guard own.count < Soundbox.ownMax else { return say(tooMany) }
        adding = true
        let account = app.myAccountID
        Task {
            defer { adding = false }
            let open = url.startAccessingSecurityScopedResource()
            defer { if open { url.stopAccessingSecurityScopedResource() } }
            do {
                if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > RooftopConfig.uploadMaxBytes {
                    return say(tooBig)
                }
                let wav = try await Task.detached(priority: .userInitiated) { try SoundboxPlayer.make(from: url) }.value
                guard let token = app.homeUploadToken else { return say(notUploaded) }
                let stored = try await app.api.uploadSound(wav, uploadToken: token)
                guard account == app.myAccountID else { return }
                let name = Soundbox.name(ofFile: url.lastPathComponent)
                pending = (stored.id, Date())
                app.homeSocket.keepSound(file: stored.id, name: name.isEmpty ? "Soundbox" : name, emoji: "")
            } catch {
                say(why(error))
            }
        }
    }

    private var tooBig: String { l10n.t("Fichier trop volumineux pour la Soundbox.", "Audio file is too large for the Soundbox.") }

    private func why(_ error: Error) -> String {
        switch error {
        case SoundboxPlayer.Trouble.silent:
            return l10n.t("Ce fichier est trop court ou silencieux.", "This audio file is too short or silent.")
        case SoundboxPlayer.Trouble.unreadable, RooftopAPIError.upload(_, .badType?, _):
            return l10n.t("Format audio non pris en charge (MP3, WAV, M4A…).", "Unsupported audio format (MP3, WAV, M4A…).")
        case RooftopAPIError.upload(_, .unchecked?, _):
            return UploadRefusal.unchecked.text(l10n)
        case RooftopAPIError.upload(_, .tooLarge?, _):
            return tooBig
        case RooftopAPIError.upload(_, .some, _):
            return l10n.t("Son bloqué par le filtre de sécurité.", "Sound blocked by security scan.")
        case RooftopAPIError.upload(_, _, 409):
            return tooMany
        case RooftopAPIError.upload(_, _, 429):
            return l10n.t("Trop d'envois, patiente quelques secondes.", "Too many uploads, wait a few seconds.")
        default:
            return notUploaded
        }
    }
}
