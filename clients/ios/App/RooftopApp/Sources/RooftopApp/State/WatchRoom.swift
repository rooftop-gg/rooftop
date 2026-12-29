import Combine
import Foundation
import UIKit

/// Watching together in the room of the call: what it watches, whether we watch too, who may control it, and the player.
/// Leaving the call ends it here. When the player plays, stops and moves is decided by `WatchSync`.
@MainActor
final class WatchRoom: ObservableObject {
    /// What the server of the call told, whichever server is on screen.
    struct Server {
        var rooms: [String: Channel] = [:]
        var watches: [String: WatchState] = [:]
        var info = ServerInfo()
    }
    private struct Call: Equatable { let serverURL: String; let channel: String }

    var words: () -> L10n = { L10n(.en) }
    /// False when it could not leave.
    var send: (WatchOp, _ channel: String, _ serverURL: String) -> Bool = { _, _, _ in false }

    /// Nil when the room watches nothing.
    @Published private(set) var watch: WatchState?
    /// The room of the call. Nil in a private call, which has none of this.
    @Published private(set) var room: Channel?
    /// Nothing plays here before one asks for it.
    @Published private(set) var joined = false
    @Published private(set) var trouble: WatchSync.Trouble?
    @Published private(set) var muted = false
    @Published private(set) var deafened = false
    @Published private(set) var silentClip = false
    /// The system stopped the video here: the room goes on.
    @Published private(set) var stopped = false
    /// This iOS cannot mix the video with a call: the player is never opened, the rest works. The page itself is asked
    /// too, as it opens.
    @Published private(set) var cutsCall = { if #available(iOS 16.4, *) { return false } else { return true } }()
    /// The place it is given is smaller than what its provider allows.
    @Published private(set) var tooSmall = false
    @Published private(set) var chatOpen = false
    @Published private(set) var mayChat = false
    /// What went wrong: said where one is looking, under the player and the form.
    @Published var notice: String?

    private(set) var servers: [String: Server] = [:]
    private var call: Call?
    private var sync = WatchSync()
    private var player: WatchPlayer?
    private weak var box: WatchPlayerBox?
    private var beat: Task<Void, Never>?
    /// On its way from one place to another: it stays as it is.
    private var between = false
    private var leaving: Task<Void, Never>?
    private var chat: URL?
    private var following: Set<AnyCancellable> = []
    /// The one we just asked for: the server has not said it yet.
    private var launched: (video: WatchVideo, until: Date)?
    private var active = true
    private var behind = false
    private var held = false
    private var deaths = 0

    private var now: Double { Date().timeIntervalSince1970 * 1000 }
    private var server: Server? { call.flatMap { servers[$0.serverURL] } }

    var isOpen: Bool { player != nil }

    // MARK: - Rights

    /// Who made the room, and who keeps it.
    var leads: Bool { room?.caps?.moderate == true || room?.caps?.edit == true }
    var canControl: Bool { watch?.hostOnly != true || leads }
    /// From the list: who does not watch leaves it to those who do, unless they lead.
    var canManage: Bool { canControl && (joined || leads) }
    /// Not in the room of the absent, where the server refuses it.
    var isOffered: Bool { room != nil && server?.info.afkChannelId != room?.id }

    // MARK: - What is heard

    func follow(_ voice: VoiceEngine, _ callKit: CallKitManager) {
        // Each says its value before it is set: it is taken from here, never read again there.
        voice.$session.sink { [weak self] session in self?.inCall(session) }.store(in: &following)
        callKit.$isHeld.removeDuplicates().sink { [weak self] on in
            self?.held = on
            self?.placeAgain()
        }.store(in: &following)
        func told(_ name: Notification.Name, _ change: @escaping (WatchRoom) -> Void) {
            NotificationCenter.default.publisher(for: name).sink { [weak self] _ in
                guard let self else { return }
                change(self)
                placeAgain()
            }.store(in: &following)
        }
        told(UIApplication.willResignActiveNotification) { $0.active = false }
        told(UIApplication.didBecomeActiveNotification) { ($0.active, $0.behind) = (true, false) }
        told(UIApplication.didEnterBackgroundNotification) { $0.behind = true }
    }

    private func placeAgain() {
        if !behind { player?.sleep(false) }
        apply(sync.place(aside: !active || held, behind: behind, now: now))
        if behind { player?.sleep(true) }
    }

    /// The account is left: nothing of it stays.
    func forget() {
        servers = [:]
        call = nil
        launched = nil
        notice = nil
        hide()
        refresh()
    }

    func inCall(_ session: ActiveVoiceSession?) {
        let next = session.flatMap { $0.isHome ? nil : Call(serverURL: $0.serverURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")), channel: $0.targetID) }
        if next != call {
            hide()
            call = next
            notice = nil
            launched = nil
            deaths = 0
            refresh()
        }
        let deaf = session.map { $0.deafened || $0.serverDeafened } ?? false
        if deaf != deafened {
            deafened = deaf
            apply(sync.sound(silenced: sync.silenced, deafened: deaf, now: now))
        }
    }

    /// The rooms of a server that watch something now.
    func rooms(on serverURL: String) -> Set<String> { Set((servers[serverURL]?.watches ?? [:]).keys) }

    func hear(_ event: PlaceSocketEvent) {
        let from: String
        switch event {
        case .welcome(let w):
            // Said again from memory, it is older than what we know.
            guard !w.replayed else { return }
            from = w.serverURL
            servers[from] = Server(rooms: Self.byID(w.channels), watches: servers[from]?.watches ?? [:], info: w.info)
        case .info(let url, let info):
            from = url
            servers[from]?.info = info
        case .channels(let url, let list, _):
            from = url
            servers[from]?.rooms = Self.byID(list)
        case .watches(let url, let rooms):
            from = url
            servers[from]?.watches = rooms
        case .watch(let url, let channel, let state):
            from = url
            servers[from]?.watches[channel] = state
        default: return
        }
        if from == call?.serverURL { refresh() }
    }

    private static func byID(_ list: [Channel]) -> [String: Channel] { Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { $1 }) }

    private func refresh() {
        let nextRoom = call.flatMap { servers[$0.serverURL]?.rooms[$0.channel] }
        if nextRoom != room { room = nextRoom }
        let next = call.flatMap { servers[$0.serverURL]?.watches[$0.channel] }
        if next != watch {
            let asked = launched.map { $0.until > Date() } ?? false
            // One we did not ask for, after an end: it waits for « Watch » like the first one.
            if joined, !asked, next == nil || watch == nil { hide() }
            if let next, let mine = launched, mine.video == next.video {
                sync.startedHere = next.atMs == 0 && next.playing
                launched = nil
            }
            watch = next
        }
        settle()
    }

    // MARK: - The buttons

    func join() {
        guard watch != nil else { return }
        joined = true
        settle()
    }

    /// For us alone: the others go on.
    func hide() {
        joined = false
        sync.startedHere = false
        settle()
    }

    func stopForAll() {
        ask(.stop)
        hide()
    }

    func toggle() {
        if sync.stopped { return apply(sync.resume(now: now)) }
        if let op = sync.toggle(now: now) { ask(op) }
    }
    func skip() { ask(.next(ended: nil)) }
    func remove(_ item: WatchQueueItem) { ask(.queueRemove(item.id)) }
    func lock(_ on: Bool) { ask(.policy(hostOnly: on)) }
    func again() { apply(sync.again(now: now)) }
    func toggleSound() { apply(sync.sound(silenced: !sync.silenced, deafened: deafened, now: now)) }

    func toggleChat() {
        chatOpen.toggle()
        placeChat()
    }

    @discardableResult
    private func ask(_ op: WatchOp) -> Bool {
        guard let call else { return false }
        let left = send(op, call.channel, call.serverURL)
        if !left { notice = words().t("Reconnexion en cours, réessaie dans un instant.", "Reconnecting, try again in a moment.") }
        return left
    }

    private func start(_ video: WatchVideo, _ op: WatchOp) -> Bool {
        launched = (video, Date().addingTimeInterval(10))
        guard ask(op) else {
            launched = nil
            return false
        }
        joined = true
        settle()
        return true
    }

    /// A pasted link: played now, or put in the queue. True when it was taken.
    func submit(_ link: String, queued: Bool) -> Bool {
        notice = nil
        let l = words()
        guard let target = WatchLink.target(link) else {
            notice = l.t("Lien YouTube ou Twitch invalide.", "Invalid YouTube or Twitch link.")
            return false
        }
        return queued ? ask(.queueAdd(target)) : start(target.video, .start(target))
    }

    // MARK: - The player

    /// Where the player is seen. It goes from the call's page to full screen without starting again.
    func show(in box: WatchPlayerBox) {
        leaving?.cancel()
        between = false
        self.box = box
        settle()
    }

    /// No longer seen, it stops: neither provider lets its player go on out of sight. It takes the room up again after.
    func leave(_ old: WatchPlayerBox) {
        guard box === old else { return }
        box = nil
        between = true
        leaving?.cancel()
        leaving = Task { [weak self] in
            // Long enough to go to full screen and back.
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard !Task.isCancelled, let self else { return }
            between = false
            settle()
        }
    }

    private func settle() {
        sync.canControl = canControl
        guard joined, let watch else {
            box?.hold(nil)
            if tooSmall { tooSmall = false }
            return stop()
        }
        if cutsCall { return stop() }
        if between { return }
        let size = box?.bounds.size ?? .zero
        let fits = WatchEmbed.fits(watch.video.provider, width: size.width, height: size.height)
        if tooSmall != (box != nil && size.width > 0 && !fits) { tooSmall.toggle() }
        apply(sync.room(fits ? watch : nil, now: now))
        box?.hold(player?.view)
        // Beside a player that keeps the size Twitch asks for.
        let chat = watch.video.kind == .live && size.width >= 700
        if chat != mayChat { mayChat = chat }
        placeChat()
    }

    /// Closed for sure, whatever `sync` believes is there.
    private func stop() {
        apply(sync.room(nil, now: now))
        close()
    }

    private func close() {
        player?.close()
        player = nil
        beat?.cancel()
        beat = nil
    }

    private func placeChat() {
        let next = mayChat && chatOpen ? watch.map { WatchEmbed.chat($0.video.id) } : nil
        guard next != chat else { return }
        chat = next
        player?.chat(next)
    }

    private func apply(_ step: WatchSync.Step) {
        for command in step.player {
            if command == .clear {
                close()
            } else {
                if player == nil { open() }
                player?.run(command)
            }
        }
        for op in step.room { ask(op) }
        if trouble != sync.trouble { trouble = sync.trouble }
        if muted != sync.muted { muted = sync.muted }
        if stopped != sync.stopped { stopped = sync.stopped }
        if silentClip != sync.isSilentClip { silentClip = sync.isSilentClip }
    }

    private func open() {
        player = WatchPlayer(
            heard: { [weak self] event in
                guard let self else { return }
                apply(sync.heard(event, now: now))
            },
            lost: { [weak self] in
                guard let self else { return }
                deaths += 1
                // A video that closes the page each time is not opened for ever.
                if deaths > 3 { return hide() }
                chat = nil
                apply(sync.lost(now: now))
                settle()
            },
            touched: { [weak self] in
                guard let self else { return }
                sync.touched(now: now)
            },
            cutsCall: { [weak self] in
                self?.cutsCall = true
                self?.settle()
            }
        )
        player?.sleep(behind)
        chat = nil
        box?.hold(player?.view)
        beat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self else { return }
                // Its place went away without a word: never a player that is heard and not seen.
                if box == nil, !between { settle() }
                apply(sync.tick(now: now))
            }
        }
    }
}

/// The place of the player on a page. The player is one, and goes to the place in use.
final class WatchPlayerBox: UIView {
    weak var watching: WatchRoom?
    var inUse = true { didSet { if inUse != oldValue { settle() } } }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        settle()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        for one in subviews { one.frame = bounds }
        settle()
    }

    func hold(_ player: UIView?) {
        for one in subviews where one !== player { one.removeFromSuperview() }
        guard let player, player.superview !== self else { return }
        player.frame = bounds
        addSubview(player)
    }

    func settle() {
        // At once: there may be no later for this view.
        if !inUse || window == nil { watching?.leave(self); return }
        // After the page is drawn: what follows changes what it shows.
        Task { @MainActor [weak self] in
            guard let self, inUse, window != nil, !bounds.isEmpty else { return }
            watching?.show(in: self)
        }
    }
}
