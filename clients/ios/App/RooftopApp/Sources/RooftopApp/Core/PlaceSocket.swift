import Foundation

public enum PlaceSocketEvent: Sendable {
    case status(serverURL: String, connected: Bool, detail: String)
    case welcome(PlaceWelcomePayload)
    case info(serverURL: String, info: ServerInfo)
    case numbers(serverURL: String, online: Int, members: Int, voice: Int)
    case channels(serverURL: String, channels: [Channel], categories: [Category]?)
    case categories(serverURL: String, categories: [Category])
    case caps(serverURL: String, caps: PlaceCapabilities)
    case invite(serverURL: String, invite: String)
    /// A locked room opened to us: its key was right, or it was already ours.
    case roomUnlocked(serverURL: String, channel: String)
    case roles(serverURL: String, roles: [Role])
    case emojis(serverURL: String, emojis: [CustomEmoji])
    case member(serverURL: String, member: Member)
    case message(serverURL: String, message: ChannelMessage)
    case history(serverURL: String, channel: String, messages: [ChannelMessage], more: Bool, before: Int64?, after: Int64? = nil, newer: Bool = false, around: Int64? = nil)
    case edited(serverURL: String, channel: String, message: ChannelMessage)
    case unsaid(serverURL: String, channel: String, id: Int64)
    case reactions(serverURL: String, channel: String, messageID: Int64, reactions: [Reaction])
    case typing(serverURL: String, channel: String, member: String)
    case reads(serverURL: String, reads: [ChannelRead])
    case read(serverURL: String, read: ChannelRead)
    case pins(serverURL: String, channel: String, messages: [ChannelMessage])
    case found(serverURL: String, query: String, messages: [ChannelMessage], more: Bool)
    case media(serverURL: String, channel: String, url: String, token: String, e2eeSuite: String?)
    case mls(serverURL: String, channel: String, raw: [String: AnyCodable])
    case e2ee(serverURL: String, raw: [String: AnyCodable])
    case moved(serverURL: String, channel: String, afk: Bool)
    case roomMuted(serverURL: String, channel: String)
    case roomUnmuted(serverURL: String, channel: String)
    case roomDeafened(serverURL: String, channel: String)
    case roomUndeafened(serverURL: String, channel: String)
    case roomKicked(serverURL: String, channel: String, banned: Bool)
    case wizz(serverURL: String, channel: String, author: String)
    case reported(serverURL: String)
    case rateAsk(serverURL: String, ask: String, ctx: String)
    /// `streamed`: already heard in the voice of who plays it.
    case sound(serverURL: String, channel: String, from: String, sound: PlayedSound, streamed: Bool)
    /// Cut, paused, kicked or banned.
    case sanctioned(serverURL: String, member: String)
    case watch(serverURL: String, channel: String, state: WatchState?)
    /// What each room of the server watches, all at once: a room that is not in it watches nothing.
    case watches(serverURL: String, rooms: [String: WatchState])
    /// `named` when it says which message or room it is about.
    case error(serverURL: String, code: String, named: Bool)
    case sendAnswered(serverURL: String, answer: SendAnswer)
    case refused(serverURL: String, reason: String)
}

public struct PlaceWelcomePayload: Sendable {
    public let serverURL: String
    public let me: String
    public internal(set) var info: ServerInfo
    public internal(set) var channels: [Channel]
    public internal(set) var categories: [Category]
    public internal(set) var roles: [Role]
    public internal(set) var members: [Member]
    public internal(set) var emojis: [CustomEmoji] = []
    public let uploadToken: String?
    public internal(set) var invite: String?
    public let staff: Bool
    /// nil on a server that tells no rights.
    public internal(set) var caps: PlaceCapabilities?
    /// Read again from memory on coming back to this server: nothing of what follows a `welcome` comes after it.
    public var replayed = false
}

/// Resilient server WebSocket manager maintaining a bounded foreground LRU pool of recent servers
/// (active viewed server + optional parked voice server + warm recent servers, capped at `maxForegroundConnections`),
/// closing idle pooled sockets in mobile background so APNs push takes over with zero battery drain.
public final class PlaceSocketManager: @unchecked Sendable {
    /// Maximum simultaneous connected server sockets in foreground (view + voice + warm pool).
    public static let maxForegroundConnections = 4

    private let api: RooftopAPI
    private let identity: DeviceIdentity
    private let wsSession: URLSession

    private struct ViewConnectTarget {
        let serverURL: String
        let displayName: String
        var invite: String?
        let password: String?
        var admin: String?
        let useAccountPass: Bool
        var rejoin: Bool
    }

    private final class ConnectionHandle: @unchecked Sendable {
        let serverURL: String
        let normalizedKey: String
        let reconnectWaiter = ReconnectWaiter()
        var loopTask: Task<Void, Never>?
        var socket: URLSessionWebSocketTask?
        var welcomed = false
        var refused = false
        var closed = false
        var isViewing = true
        var lastInboundUptime: TimeInterval = 0
        var lastWelcome: PlaceWelcomePayload?
        var lastReads: [String: ChannelRead] = [:]
        var pendingQueue: [String] = []
        let lock = NSLock()

        init(serverURL: String) {
            self.serverURL = serverURL
            self.normalizedKey = PlaceSocketManager.normURL(serverURL)
        }

        func attachLoopTask(_ makeTask: () -> Task<Void, Never>) {
            lock.lock()
            defer { lock.unlock() }
            guard !closed else { return }
            loopTask = makeTask()
        }

        /// Tells the place server whether this socket is the user's actively viewed server so
        /// warm background pool sockets do not suppress unread badges (`viewing: false`).
        func setViewing(_ on: Bool) {
            lock.lock()
            let changed = isViewing != on
            isViewing = on
            let s = (changed && welcomed) ? socket : nil
            lock.unlock()
            guard let s else { return }
            guard let data = try? JSONSerialization.data(withJSONObject: ["t": "viewing", "on": on]),
                  let text = String(data: data, encoding: .utf8) else { return }
            s.send(.string(text)) { [weak self, weak s] error in
                guard let error, let s else { return }
                self?.handleSendFailure(task: s, error: error)
            }
        }

        private func handleSendFailure(task: URLSessionWebSocketTask, error: Error) {
            lock.lock()
            let matches = socket === task
            lock.unlock()
            guard matches else { return }
            task.cancel(with: .abnormalClosure, reason: nil)
        }

        func recordInbound(for task: URLSessionWebSocketTask) {
            lock.lock()
            if socket === task {
                lastInboundUptime = ProcessInfo.processInfo.systemUptime
            }
            lock.unlock()
        }

        func isStale(task: URLSessionWebSocketTask, since sentAt: TimeInterval) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            return socket === task && lastInboundUptime < sentAt
        }

        func nudge() {
            reconnectWaiter.wake()
            lock.lock()
            let s = welcomed ? socket : nil
            let lastInbound = lastInboundUptime
            lock.unlock()
            guard let s else { return }
            let now = ProcessInfo.processInfo.systemUptime
            guard now - lastInbound > 15 else { return }
            let sentAt = now
            sendImmediate(["t": "ping"])
            Task.detached { [weak self, weak s] in
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                guard !Task.isCancelled, let self, let s else { return }
                if self.isStale(task: s, since: sentAt) {
                    s.cancel(with: .goingAway, reason: nil)
                }
            }
        }

        func sendImmediate(_ payload: [String: Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let text = String(data: data, encoding: .utf8) else { return }
            lock.lock()
            let s = socket
            lock.unlock()
            s?.send(.string(text)) { [weak self, weak s] error in
                guard let error, let s else { return }
                self?.handleSendFailure(task: s, error: error)
            }
        }

        var isReady: Bool {
            lock.lock()
            defer { lock.unlock() }
            return welcomed && socket != nil && !refused
        }

        var isRefused: Bool {
            lock.lock()
            defer { lock.unlock() }
            return refused
        }

        func markRefused() {
            lock.lock()
            refused = true
            welcomed = false
            lock.unlock()
        }

        func replaceReads(_ reads: [ChannelRead], yieldingTo continuation: AsyncStream<PlaceSocketEvent>.Continuation) {
            lock.lock()
            lastReads = Dictionary(uniqueKeysWithValues: reads.map { ($0.channel, $0) })
            continuation.yield(.reads(serverURL: serverURL, reads: reads))
            lock.unlock()
        }

        func updateRead(_ read: ChannelRead, yieldingTo continuation: AsyncStream<PlaceSocketEvent>.Continuation) {
            lock.lock()
            lastReads[read.channel] = read
            continuation.yield(.read(serverURL: serverURL, read: read))
            lock.unlock()
        }

        func noteBackgroundMessage(_ msg: ChannelMessage) {
            lock.lock()
            defer { lock.unlock() }
            guard let welcome = lastWelcome, msg.author != welcome.me, msg.countsUnread else { return }
            let mentioned = PlaceSocketManager.messageMentionsMe(msg, welcome: welcome)
            let prev = lastReads[msg.channel] ?? ChannelRead(channel: msg.channel, upTo: 0, unread: 0, tagged: 0)
            lastReads[msg.channel] = ChannelRead(
                channel: msg.channel,
                upTo: prev.upTo,
                unread: prev.unread + 1,
                tagged: prev.tagged + (mentioned ? 1 : 0)
            )
        }

        func cachedReads() -> [ChannelRead] {
            lock.lock()
            defer { lock.unlock() }
            return Array(lastReads.values)
        }

        /// Atomically snapshots and yields cached welcome/reads under `lock` so concurrent frames cannot interleave.
        /// Returns `true` when the socket is live and welcomed; `false` when it is reconnecting and must be nudged.
        func replay(to continuation: AsyncStream<PlaceSocketEvent>.Continuation) -> Bool {
            lock.lock()
            let ready = welcomed && socket != nil && !refused
            var welcome = lastWelcome
            welcome?.replayed = true
            let reads = Array(lastReads.values)
            if ready, let welcome {
                continuation.yield(.status(serverURL: serverURL, connected: true, detail: welcome.info.name))
                continuation.yield(.welcome(welcome))
                if !reads.isEmpty {
                    continuation.yield(.reads(serverURL: serverURL, reads: reads))
                }
            } else {
                let detail = welcome != nil ? "Reconnecting…" : "Connecting…"
                continuation.yield(.status(serverURL: serverURL, connected: false, detail: detail))
            }
            lock.unlock()
            return ready
        }

        func send(_ payload: [String: Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let text = String(data: data, encoding: .utf8) else { return }
            lock.lock()
            let s = socket
            let ready = welcomed && s != nil
            if !ready {
                if pendingQueue.count >= 48 { pendingQueue.removeFirst() }
                pendingQueue.append(text)
            }
            lock.unlock()
            if ready, let s {
                s.send(.string(text)) { [weak self, weak s] error in
                    guard let error, let s else { return }
                    self?.handleSendFailure(task: s, error: error)
                }
            }
        }

        /// Sends now or not at all: never buffered in volatile RAM; triggers disconnect on send error.
        func sendClear(_ payload: [String: Any]) -> Bool {
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let text = String(data: data, encoding: .utf8) else { return false }
            lock.lock()
            let s = welcomed ? socket : nil
            lock.unlock()
            guard let s else { return false }
            s.send(.string(text)) { [weak self, weak s] error in
                guard let error, let s else { return }
                self?.handleSendFailure(task: s, error: error)
            }
            return true
        }

        func markWelcomed(_ payload: PlaceWelcomePayload, yieldingTo continuation: AsyncStream<PlaceSocketEvent>.Continuation) {
            lock.lock()
            welcomed = true
            lastWelcome = payload
            let s = socket
            let viewingNow = isViewing
            let queued = pendingQueue
            pendingQueue.removeAll()
            continuation.yield(.status(serverURL: serverURL, connected: true, detail: payload.info.name))
            continuation.yield(.welcome(payload))
            lock.unlock()
            if !viewingNow,
               let data = try? JSONSerialization.data(withJSONObject: ["t": "viewing", "on": false]),
               let text = String(data: data, encoding: .utf8) {
                s?.send(.string(text)) { [weak self, weak s] error in
                    guard let error, let s else { return }
                    self?.handleSendFailure(task: s, error: error)
                }
            }
            for text in queued {
                s?.send(.string(text)) { [weak self, weak s] error in
                    guard let error, let s else { return }
                    self?.handleSendFailure(task: s, error: error)
                }
            }
        }

        /// What the server told since, so that coming back to it reads it as it is.
        func toldAnew(_ change: (inout PlaceWelcomePayload) -> Void) {
            lock.lock()
            defer { lock.unlock() }
            guard var now = lastWelcome else { return }
            change(&now)
            lastWelcome = now
        }

        func setSocket(_ task: URLSessionWebSocketTask?) {
            lock.lock()
            socket = task
            welcomed = false
            lastInboundUptime = task != nil ? ProcessInfo.processInfo.systemUptime : 0
            lock.unlock()
        }

        func clearSocket(ifSameAs task: URLSessionWebSocketTask) {
            lock.lock()
            if socket === task {
                socket = nil
                welcomed = false
                lastInboundUptime = 0
            }
            lock.unlock()
        }

        func close() {
            reconnectWaiter.wake()
            lock.lock()
            closed = true
            let taskToCancel = loopTask
            loopTask = nil
            let s = socket
            socket = nil
            welcomed = false
            lastInboundUptime = 0
            pendingQueue.removeAll()
            lock.unlock()
            taskToCancel?.cancel()
            s?.cancel(with: .goingAway, reason: nil)
        }
    }

    private let stateLock = NSLock()
    private var viewConn: ConnectionHandle?
    private var voiceConn: ConnectionHandle?
    /// Bounded LRU warm pool of recently visited servers kept connected in foreground (oldest first).
    private var warmConns: [ConnectionHandle] = []
    private var lastViewTarget: ViewConnectTarget?
    private var backgroundParked = false
    /// Set by `parkVoiceConnection()` until the matching `connect()` installs the next view socket,
    /// preventing a concurrent `nudgeReconnect()` from reconnecting `lastViewTarget` in between.
    private var voiceParkingTransition = false
    private let pathWatcher = NetworkPathWatcher()
    private var pathWatcherStarted = false
    /// Made with the connection, not when someone first listens: what comes before that waits instead of being lost.
    public let events: AsyncStream<PlaceSocketEvent>
    private let continuation: AsyncStream<PlaceSocketEvent>.Continuation

    private static func normURL(_ raw: String) -> String {
        raw.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
    }

    /// Checks whether a channel message mentions the local member (`@name`, reply to me, or broad `@everyone`/`@here` on private servers).
    public static func messageMentionsMe(_ msg: ChannelMessage, welcome: PlaceWelcomePayload) -> Bool {
        guard !welcome.me.isEmpty, msg.author != welcome.me, msg.e2ee == nil else { return false }
        if let reply = msg.reply, reply.gone != true, reply.author == welcome.me {
            return true
        }
        guard msg.text.contains("@") else { return false }
        let foldedText = msg.text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        var needles: [String] = []
        if let myMember = welcome.members.first(where: { $0.id == welcome.me }) {
            let clean = myMember.name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                needles.append(clean.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil))
            }
        }
        if welcome.info.open != true {
            needles.append(contentsOf: ["everyone", "here", "tous", "ici"])
        }
        for needle in needles where !needle.isEmpty {
            let token = "@\(needle)"
            var searchStart = foldedText.startIndex
            while let range = foldedText.range(of: token, range: searchStart..<foldedText.endIndex) {
                let prevOK: Bool = {
                    guard range.lowerBound > foldedText.startIndex else { return true }
                    let prev = foldedText[foldedText.index(before: range.lowerBound)]
                    return !(prev.isLetter || prev.isNumber || prev == "_")
                }()
                let nextOK: Bool = {
                    guard range.upperBound < foldedText.endIndex else { return true }
                    let next = foldedText[range.upperBound]
                    return !(next.isLetter || next.isNumber || next == "_")
                }()
                if prevOK && nextOK { return true }
                searchStart = range.upperBound
            }
        }
        return false
    }

    public init(api: RooftopAPI, identity: DeviceIdentity) {
        (events, continuation) = AsyncStream.makeStream()
        self.api = api
        self.identity = identity
        let cfg = URLSessionConfiguration.default
        cfg.waitsForConnectivity = true
        self.wsSession = URLSession(configuration: cfg)
    }

    /// True when `serverURL` already holds a live welcomed connection in active, voice, or warm pool.
    public func isWarmOrActiveConnected(serverURL: String) -> Bool {
        let key = Self.normURL(serverURL)
        stateLock.lock()
        defer { stateLock.unlock() }
        if viewConn?.normalizedKey == key { return viewConn?.isReady == true }
        if voiceConn?.normalizedKey == key { return voiceConn?.isReady == true }
        return warmConns.first(where: { $0.normalizedKey == key })?.isReady == true
    }

    /// Number of currently held server connections across active view, parked voice, and warm pool (for tests/diagnostics).
    public var openConnectionCount: Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return (viewConn != nil ? 1 : 0) + (voiceConn != nil ? 1 : 0) + warmConns.count
    }

    /// Ordered warm pooled server URLs from oldest to most recently visited (for tests/diagnostics).
    public var warmServerURLs: [String] {
        stateLock.lock()
        defer { stateLock.unlock() }
        return warmConns.map(\.serverURL)
    }

    /// True while sockets are intentionally parked for mobile background (ignores background network nudges).
    public var isBackgroundParked: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return backgroundParked
    }

    /// Cached per-channel read/unread counters held by the active, voice, or warm handle for `serverURL`.
    public func cachedReads(for serverURL: String) -> [ChannelRead] {
        let key = Self.normURL(serverURL)
        stateLock.lock()
        let handle: ConnectionHandle? =
            (viewConn?.normalizedKey == key ? viewConn : nil)
            ?? (voiceConn?.normalizedKey == key ? voiceConn : nil)
            ?? warmConns.first(where: { $0.normalizedKey == key })
        stateLock.unlock()
        return handle?.cachedReads() ?? []
    }

    /// Moves an outgoing `viewConn` into `warmConns` and trims LRU overflow beyond `maxForegroundConnections`.
    /// Must be called while holding `stateLock`; returns evicted handles to `.close()` and any parked handle to mark non-viewing after unlocking.
    private func parkOutgoingAndTrimLocked(_ outgoing: ConnectionHandle?, excludingKey: String) -> (evicted: [ConnectionHandle], parked: ConnectionHandle?) {
        var toClose: [ConnectionHandle] = []
        var parked: ConnectionHandle?
        if let outgoing {
            if outgoing.normalizedKey != excludingKey && !outgoing.isRefused {
                let dups = warmConns.filter { $0.normalizedKey == outgoing.normalizedKey }
                warmConns.removeAll { $0.normalizedKey == outgoing.normalizedKey }
                toClose.append(contentsOf: dups)
                warmConns.append(outgoing)
                parked = outgoing
            } else if outgoing.normalizedKey != excludingKey {
                toClose.append(outgoing)
            }
        }
        let fixed = (viewConn != nil ? 1 : 0) + (voiceConn != nil ? 1 : 0)
        let maxWarm = max(0, Self.maxForegroundConnections - fixed)
        while warmConns.count > maxWarm {
            let drop = warmConns.removeFirst()
            if drop === parked { parked = nil }
            toClose.append(drop)
        }
        return (toClose, parked)
    }

    private func replayWarmHandle(_ handle: ConnectionHandle, serverURL: String) {
        if !handle.replay(to: continuation) {
            handle.nudge()
        }
    }

    public func connect(
        serverURL: String,
        displayName: String,
        invite: String? = nil,
        password: String? = nil,
        admin: String? = nil,
        useAccountPass: Bool = true,
        rejoin: Bool = false,
        forceReconnect: Bool = false,
        parkActiveAsVoice: Bool = false
    ) {
        let normalized = serverURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let key = Self.normURL(normalized)
        let effectiveForce = forceReconnect || rejoin
        stateLock.lock()
        backgroundParked = false
        voiceParkingTransition = false
        lastViewTarget = ViewConnectTarget(
            serverURL: normalized,
            displayName: displayName,
            invite: invite,
            password: password,
            admin: admin,
            useAccountPass: useAccountPass,
            rejoin: rejoin
        )
        let startWatcher = !pathWatcherStarted
        if startWatcher { pathWatcherStarted = true }

        // Atomically park the outgoing active view as `voiceConn` under the same lock so no nudge can race in between.
        var toClose: [ConnectionHandle] = []
        var parkedAsVoice: ConnectionHandle?
        if parkActiveAsVoice, let cur = viewConn, cur.normalizedKey != key {
            if let oldVoice = voiceConn, oldVoice !== cur {
                toClose.append(oldVoice)
            }
            voiceConn = cur
            viewConn = nil
            parkedAsVoice = cur
        }

        // 1. If this server is our parked voice connection, promote it and keep the outgoing view warm!
        if !effectiveForce, let voice = voiceConn, voice.normalizedKey == key, !voice.isRefused {
            let oldView = viewConn
            viewConn = voice
            voiceConn = nil
            let result = parkOutgoingAndTrimLocked(oldView, excludingKey: key)
            toClose.append(contentsOf: result.evicted)
            let parkedView = result.parked
            stateLock.unlock()
            if startWatcher {
                pathWatcher.start { [weak self] in self?.nudgeReconnect() }
            }
            toClose.forEach { $0.close() }
            parkedAsVoice?.setViewing(false)
            parkedView?.setViewing(false)
            voice.setViewing(true)
            replayWarmHandle(voice, serverURL: voice.serverURL)
            return
        }

        // 2. If already the active viewed connection, replay fresh cached welcome state.
        if !effectiveForce, let existing = viewConn, existing.normalizedKey == key, !existing.isRefused {
            stateLock.unlock()
            if startWatcher {
                pathWatcher.start { [weak self] in self?.nudgeReconnect() }
            }
            toClose.forEach { $0.close() }
            existing.setViewing(true)
            if existing.isReady {
                replayWarmHandle(existing, serverURL: existing.serverURL)
            } else {
                existing.nudge()
            }
            return
        }

        // 3. If already in the foreground warm pool, promote instantaneously with ZERO WebSocket reconnect!
        if !effectiveForce, let idx = warmConns.firstIndex(where: { $0.normalizedKey == key && !$0.isRefused }) {
            let warm = warmConns.remove(at: idx)
            let oldView = viewConn
            viewConn = warm
            let result = parkOutgoingAndTrimLocked(oldView, excludingKey: key)
            toClose.append(contentsOf: result.evicted)
            let parkedView = result.parked
            stateLock.unlock()
            if startWatcher {
                pathWatcher.start { [weak self] in self?.nudgeReconnect() }
            }
            toClose.forEach { $0.close() }
            parkedAsVoice?.setViewing(false)
            parkedView?.setViewing(false)
            warm.setViewing(true)
            replayWarmHandle(warm, serverURL: warm.serverURL)
            return
        }

        // 4. Cold connect (or forced reconnect with new invite/password/admin/rejoin):
        // Evict any stale warm handle for the target URL before opening a fresh socket.
        let matchingWarm = warmConns.filter { $0.normalizedKey == key }
        warmConns.removeAll { $0.normalizedKey == key }
        toClose.append(contentsOf: matchingWarm)

        let oldView = viewConn
        let handle = ConnectionHandle(serverURL: normalized)
        viewConn = handle
        var parkedView: ConnectionHandle?
        if let oldView {
            if oldView.normalizedKey == key {
                toClose.append(oldView)
                let trimmed = parkOutgoingAndTrimLocked(nil, excludingKey: key)
                toClose.append(contentsOf: trimmed.evicted)
            } else {
                let result = parkOutgoingAndTrimLocked(oldView, excludingKey: key)
                toClose.append(contentsOf: result.evicted)
                parkedView = result.parked
            }
        } else {
            let trimmed = parkOutgoingAndTrimLocked(nil, excludingKey: key)
            toClose.append(contentsOf: trimmed.evicted)
        }
        stateLock.unlock()
        if startWatcher {
            pathWatcher.start { [weak self] in self?.nudgeReconnect() }
        }

        toClose.forEach { $0.close() }
        parkedAsVoice?.setViewing(false)
        parkedView?.setViewing(false)
        handle.attachLoopTask {
            Task.detached(priority: .userInitiated) { [weak self] in
                await self?.runConnection(
                    handle: handle,
                    displayName: displayName,
                    invite: invite,
                    password: password,
                    admin: admin,
                    useAccountPass: useAccountPass,
                    rejoin: rejoin
                )
            }
        }
    }

    /// Explicitly leaves mobile background park and restores or probes the active view socket.
    public func resumeFromBackground() {
        stateLock.lock()
        backgroundParked = false
        voiceParkingTransition = false
        stateLock.unlock()
        nudgeReconnect()
    }

    /// Wakes reconnect backoff immediately, probes stale connections, or restores a view socket when in foreground.
    /// Ignored while `backgroundParked` is true so background network changes never reopen parked sockets.
    public func nudgeReconnect() {
        stateLock.lock()
        if backgroundParked {
            stateLock.unlock()
            return
        }
        let v = viewConn
        let vo = voiceConn
        let warm = warmConns
        let resumeTarget = (v == nil && !voiceParkingTransition) ? lastViewTarget : nil
        stateLock.unlock()
        if let target = resumeTarget {
            connect(
                serverURL: target.serverURL,
                displayName: target.displayName,
                invite: target.invite,
                password: target.password,
                admin: target.admin,
                useAccountPass: target.useAccountPass,
                rejoin: false,
                forceReconnect: false
            )
            vo?.nudge()
            return
        }
        v?.nudge()
        vo?.nudge()
        warm.forEach { $0.nudge() }
    }

    /// Closes all idle warm pooled server sockets immediately on entering mobile background (APNs push takes over).
    public func closeWarmConnectionsForBackground() {
        stateLock.lock()
        let idle = warmConns
        warmConns.removeAll()
        stateLock.unlock()
        idle.forEach { $0.close() }
    }

    /// Parks the active view socket (and any remaining warm sockets) when idle in mobile background without voice,
    /// retaining `lastViewTarget` so `resumeFromBackground()` reconnects seamlessly.
    public func parkViewForBackground() {
        stateLock.lock()
        backgroundParked = true
        voiceParkingTransition = false
        let idle = warmConns
        warmConns.removeAll()
        let v = (voiceConn == nil) ? viewConn : nil
        if v != nil {
            viewConn = nil
        }
        stateLock.unlock()
        idle.forEach { $0.close() }
        v?.close()
    }

    /// No server on screen any more: its connection closes, and coming back to the app opens none.
    public func closeView() {
        stateLock.lock()
        let v = viewConn
        viewConn = nil
        lastViewTarget = nil
        voiceParkingTransition = false
        stateLock.unlock()
        v?.close()
    }

    /// Evicts and closes any warm or parked voice socket for `serverURL` (server left, deleted, removed, or refused).
    public func evict(serverURL: String) {
        let key = Self.normURL(serverURL)
        stateLock.lock()
        var dropped = warmConns.filter { $0.normalizedKey == key }
        warmConns.removeAll { $0.normalizedKey == key }
        if let vo = voiceConn, vo.normalizedKey == key {
            dropped.append(vo)
            voiceConn = nil
        }
        if lastViewTarget.map({ Self.normURL($0.serverURL) }) == key && viewConn == nil {
            lastViewTarget = nil
        }
        stateLock.unlock()
        dropped.forEach { $0.close() }
    }

    /// Keep the active voice server socket alive while switching `viewConn` to another server.
    public func parkVoiceConnection() {
        stateLock.lock()
        if let v = viewConn {
            let oldVoice = voiceConn
            voiceConn = v
            viewConn = nil
            voiceParkingTransition = true
            var toClose: [ConnectionHandle] = []
            if let oldVoice { toClose.append(oldVoice) }
            toClose.append(contentsOf: parkOutgoingAndTrimLocked(nil, excludingKey: v.normalizedKey).evicted)
            stateLock.unlock()
            v.setViewing(false)
            toClose.forEach { $0.close() }
            return
        }
        stateLock.unlock()
    }

    public func dropParkedVoiceConnection() {
        stateLock.lock()
        let oldVoice = voiceConn
        voiceConn = nil
        stateLock.unlock()
        oldVoice?.close()
    }

    public func disconnectAll() {
        stateLock.lock()
        let v = viewConn
        let vo = voiceConn
        let warm = warmConns
        viewConn = nil
        voiceConn = nil
        warmConns.removeAll()
        lastViewTarget = nil
        backgroundParked = false
        voiceParkingTransition = false
        pathWatcherStarted = false
        stateLock.unlock()
        pathWatcher.stop()
        v?.close()
        vo?.close()
        warm.forEach { $0.close() }
    }

    private func targetConnection(forVoice: Bool, serverURL: String? = nil) -> ConnectionHandle? {
        stateLock.lock()
        defer { stateLock.unlock() }
        if let serverURL {
            let key = Self.normURL(serverURL)
            if viewConn?.normalizedKey == key { return viewConn }
            if voiceConn?.normalizedKey == key { return voiceConn }
            if let warm = warmConns.first(where: { $0.normalizedKey == key }) { return warm }
        }
        if forVoice, let voiceConn {
            return voiceConn
        }
        return viewConn
    }

    // MARK: - Outbound Commands

    /// In clear, to that server only. False when it is not connected: nothing left, nothing is queued.
    func sendSay(serverURL: String, channel: String, text: String, files: [String] = [], names: [String: String] = [:], notes: [String: FileNote] = [:], reply: Int64? = nil, nonce: String, persona: MessagePersona? = nil) -> Bool {
        var msg: [String: Any] = ["t": "say", "channel": channel, "text": text, "nonce": nonce]
        if !files.isEmpty { msg["files"] = files }
        if let meta = FileRef.meta(files, names: names, notes: notes) { msg["fileMeta"] = meta }
        if let reply { msg["reply"] = reply }
        if let persona { msg["persona"] = persona.toJSONDictionary() }
        return sendClear(msg, serverURL: serverURL)
    }

    /// A change asked of that server: now or not at all, and never of another one.
    func sendNow(_ msg: [String: Any], serverURL: String) -> Bool { sendClear(msg, serverURL: serverURL) }

    private func sendClear(_ msg: [String: Any], serverURL: String) -> Bool {
        guard let conn = targetConnection(forVoice: false),
              conn.serverURL == serverURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) else { return false }
        return conn.sendClear(msg)
    }

    /// Sends an encrypted channel message only when welcomed (never buffered in volatile RAM `pendingQueue`).
    @discardableResult
    public func sendEncryptedSay(serverURL: String? = nil, channel: String, envelope: [String: Any], files: [String] = [], reply: Int64? = nil, nonce: String = UUID().uuidString) -> Bool {
        var msg: [String: Any] = ["t": "say", "channel": channel, "text": "", "e2ee": envelope, "nonce": nonce]
        if !files.isEmpty { msg["files"] = files }
        if let reply { msg["reply"] = reply }
        if let serverURL {
            return sendClear(msg, serverURL: serverURL)
        }
        guard let conn = targetConnection(forVoice: false) else { return false }
        return conn.sendClear(msg)
    }

    func sendEdit(serverURL: String, messageID: Int64, text: String) -> Bool {
        sendClear(["t": "edit", "message": messageID, "text": text], serverURL: serverURL)
    }

    public func sendEncryptedEdit(messageID: Int64, envelope: [String: Any]) {
        targetConnection(forVoice: false)?.send(["t": "edit", "message": messageID, "text": "", "e2ee": envelope])
    }

    public func sendE2ee(_ op: [String: Any], serverURL: String? = nil) {
        var msg = op
        msg["t"] = "e2ee"
        targetConnection(forVoice: false, serverURL: serverURL)?.send(msg)
    }

    public func sendRate(serverURL: String, ask: String, score: Int, reasons: [CallRatingReason], text: String) {
        let msg = CallRatingProtocol.ratePayload(ask: ask, score: score, reasons: reasons, text: text)
        (targetConnection(forVoice: true, serverURL: serverURL) ?? targetConnection(forVoice: false, serverURL: serverURL))?.send(msg)
    }

    public func sendRateSkip(serverURL: String, ask: String) {
        let msg = CallRatingProtocol.skipPayload(ask: ask)
        (targetConnection(forVoice: true, serverURL: serverURL) ?? targetConnection(forVoice: false, serverURL: serverURL))?.send(msg)
    }

    public func sendUnsay(messageID: Int64) {
        targetConnection(forVoice: false)?.send(["t": "unsay", "message": messageID])
    }

    public func sendReact(messageID: Int64, emoji: String) {
        targetConnection(forVoice: false)?.send(["t": "react", "message": messageID, "emoji": emoji])
    }

    public func sendTyping(channel: String) {
        targetConnection(forVoice: false)?.send(["t": "typing", "channel": channel])
    }

    /// To the server of the call, whichever is on screen. False when nothing left: a wizz is never kept for later.
    @discardableResult
    public func sendVoiceWizz(channel: String, serverURL: String) -> Bool {
        sendToCall(["t": "wizz", "channel": channel], serverURL: serverURL)
    }

    func sendSound(channel: String, sound: PlayedSound, serverURL: String) -> Bool {
        sendToCall(["t": "sound", "channel": channel, "sound": sound.json], serverURL: serverURL)
    }

    /// To the server of the call, now or not at all, and never to the one on screen instead: what comes late is no joke.
    private func sendToCall(_ msg: [String: Any], serverURL: String) -> Bool {
        guard let conn = targetConnection(forVoice: true, serverURL: serverURL),
              conn.serverURL == serverURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) else { return false }
        return conn.sendClear(msg)
    }

    public func sendHistory(channel: String, before: Int64? = nil, after: Int64? = nil, around: Int64? = nil) {
        var msg: [String: Any] = ["t": "history", "channel": channel]
        if let before { msg["before"] = before }
        if let after { msg["after"] = after }
        if let around { msg["around"] = around }
        targetConnection(forVoice: false)?.send(msg)
    }

    public func sendRead(channel: String, upTo: Int64) {
        targetConnection(forVoice: false)?.send(["t": "read", "channel": channel, "upTo": upTo])
    }

    public func sendReadAll() {
        targetConnection(forVoice: false)?.send(["t": "readall"])
    }

    public func sendPins(channel: String) {
        targetConnection(forVoice: false)?.send(["t": "pins", "channel": channel])
    }

    public func sendPinToggle(channel: String, messageID: Int64, pin: Bool) {
        if pin {
            targetConnection(forVoice: false)?.send(["t": "roomcfg", "channel": channel, "pin": messageID])
        } else {
            targetConnection(forVoice: false)?.send(["t": "roomcfg", "channel": channel, "unpin": messageID])
        }
    }

    public func sendSearch(query: String, before: Int64? = nil) {
        var msg: [String: Any] = ["t": "search", "q": query]
        if let before { msg["before"] = before }
        targetConnection(forVoice: false)?.send(msg)
    }

    public func sendReport(why: String, channel: String? = nil, messageID: Int64? = nil, memberID: String? = nil, detail: String? = nil) {
        var msg: [String: Any] = ["t": "report", "why": why]
        if let channel { msg["channel"] = channel }
        if let messageID { msg["message"] = messageID }
        if let memberID { msg["member"] = memberID }
        if let detail, !detail.isEmpty { msg["detail"] = detail }
        targetConnection(forVoice: false)?.send(msg)
    }

    public func sendRoleAssign(memberID: String, roleIDs: [String]) {
        targetConnection(forVoice: false)?.send([
            "t": "role",
            "op": "assign",
            "member": memberID,
            "roleIds": roleIDs,
        ])
    }

    public func sendVoice(state: VoiceState?, serverURL: String? = nil, resume: Bool = false) {
        var msg: [String: Any] = ["t": "voice"]
        if let state {
            var sObj: [String: Any] = [
                "channel": state.channel,
                "muted": state.muted,
                "deafened": state.deafened,
            ]
            if let cam = state.cam { sObj["cam"] = cam }
            if let screen = state.screen { sObj["screen"] = screen }
            if state.noClips == true { sObj["noClips"] = true }
            if state.recording == true { sObj["recording"] = true }
            msg["state"] = sObj
        } else {
            msg["state"] = NSNull()
        }
        if resume { msg["resume"] = true }
        targetConnection(forVoice: true, serverURL: serverURL)?.send(msg)
    }

    /// To the server of that room, now or not at all: a pause that arrives a minute later would be another one's.
    func sendWatch(_ op: WatchOp, channel: String, serverURL: String) -> Bool {
        guard let line = targetConnection(forVoice: true, serverURL: serverURL),
              line.serverURL == serverURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) else { return false }
        return line.sendClear(op.message(channel: channel))
    }

    public func sendVoiceActivity(serverURL: String? = nil) {
        targetConnection(forVoice: true, serverURL: serverURL)?.send(["t": "voice_activity"])
    }

    public func sendRequestMedia(serverURL: String? = nil) {
        targetConnection(forVoice: true, serverURL: serverURL)?.send(["t": "media"])
    }

    /// False when the connection is down: the keys' messages never wait in line, they are made again once it is back.
    public func sendMls(channel: String, serverURL: String? = nil, payload: [String: Any]) -> Bool {
        guard let line = targetConnection(forVoice: true, serverURL: serverURL), line.isReady else { return false }
        var msg = payload
        msg["t"] = "mls"
        msg["channel"] = channel
        line.send(msg)
        return true
    }

    // MARK: - Socket Loop

    private func runConnection(
        handle: ConnectionHandle,
        displayName: String,
        invite: String?,
        password: String?,
        admin: String?,
        useAccountPass: Bool,
        rejoin: Bool
    ) async {
        var tries = 0
        var absence = Absence()
        var wantRejoin = rejoin
        var oneShotAdmin = admin
        var oneShotInvite = invite
        var newPasses = PlaceRefusal.NewPasses()
        while !Task.isCancelled {
            // A hosted server takes a pass of the rooftop.gg account. One that someone runs themselves takes a pass of its own
            // accounts, made from the session kept for it: neither ever sees the other's.
            let trusted = useAccountPass && RooftopConfig.isTrustedRooftopHost(handle.serverURL, frontURL: api.frontURL)
            let ownSession = trusted ? nil : api.selfHost.cookie(for: handle.serverURL)
            let pass: String?
            do {
                if trusted {
                    guard api.store.hasSessionCookie else { return turnAway(handle, PlaceRefusal.session) }
                    pass = try await api.getPass(for: handle.serverURL)
                } else if let ownSession {
                    pass = try await api.selfHost.pass(for: handle.serverURL, cookie: ownSession, lang: api.store.effectiveLang.rawValue)
                } else {
                    pass = nil
                }
            } catch RooftopAPIError.unauthorized {
                return turnAway(handle, PlaceRefusal.session)
            } catch let no as SelfHostRefusal where no.endsSession {
                if Task.isCancelled { return }
                // Signed in again meanwhile: that session is tried before the person is asked for anything.
                if api.selfHost.cookie(for: handle.serverURL) != ownSession { continue }
                return turnAway(handle, PlaceRefusal.identity)
            } catch {
                if Task.isCancelled { return }
                // Never a hello without the pass one should have: a network cut would read as a session that ended.
                if absence.failed(at: ProcessInfo.processInfo.systemUptime), trusted {
                    api.reportError(whereTag: "place_pass", error: error, context: "place_ws_pass")
                }
                continuation.yield(.status(serverURL: handle.serverURL, connected: false, detail: "Reconnecting…"))
                let woken = await handle.reconnectWaiter.pause(tries: tries)
                tries = woken ? 0 : tries + 1
                continue
            }
            let url = RooftopConfig.placeWebSocketURL(serverBase: handle.serverURL)
            var req = URLRequest(url: url)
            req.setValue(trusted ? api.siteURL : handle.serverURL, forHTTPHeaderField: "Origin")
            req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")

            continuation.yield(.status(serverURL: handle.serverURL, connected: false, detail: "Connecting…"))
            let task = wsSession.webSocketTask(with: req)
            handle.setSocket(task)
            task.resume()

            let pingTask = Task.detached { [weak handle, weak task] in
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 12_000_000_000)
                    guard !Task.isCancelled, let handle, let task else { break }
                    let sentAt = ProcessInfo.processInfo.systemUptime
                    handle.sendImmediate(["t": "ping"])
                    try? await Task.sleep(nanoseconds: 15_000_000_000)
                    guard !Task.isCancelled else { break }
                    if handle.isStale(task: task, since: sentAt) {
                        task.cancel(with: .goingAway, reason: nil)
                        break
                    }
                }
            }

            var welcomed = false
            var refused = false
            var newPassIn: Int?
            while !Task.isCancelled {
                do {
                    let frame = try await task.receive()
                    handle.recordInbound(for: task)
                    let data: Data?
                    switch frame {
                    case .string(let s): data = s.data(using: .utf8)
                    case .data(let d): data = d
                    @unknown default: data = nil
                    }
                    guard let data else { continue }
                    if pass != nil, !welcomed, PlaceRefusal.isIdentity(data), let pace = newPasses.next() {
                        api.store.invalidatePass(for: RooftopConfig.audience(of: handle.serverURL))
                        newPassIn = pace
                        break
                    }
                    let outcome = handleFrame(
                        data,
                        handle: handle,
                        displayName: api.selfHost.name(for: handle.serverURL) ?? displayName,
                        invite: oneShotInvite,
                        password: password,
                        admin: oneShotAdmin,
                        accountPass: pass,
                        trustedRooftop: trusted,
                        rejoin: wantRejoin
                    )
                    if outcome.welcomed {
                        welcomed = true
                        wantRejoin = false
                        oneShotAdmin = nil
                        oneShotInvite = nil
                        tries = 0
                        newPasses.over()
                        stateLock.lock()
                        if var t = lastViewTarget, Self.normURL(t.serverURL) == handle.normalizedKey {
                            t.admin = nil
                            t.invite = nil
                            t.rejoin = false
                            lastViewTarget = t
                        }
                        stateLock.unlock()
                    }
                    if outcome.refused {
                        refused = true
                        break
                    }
                } catch {
                    if !welcomed && !Task.isCancelled && absence.failed(at: ProcessInfo.processInfo.systemUptime) {
                        let host = RooftopConfig.audience(of: handle.serverURL)
                        api.reportError(whereTag: "place_ws", error: error, context: "closed before welcome host=\(host)")
                    }
                    break
                }
            }

            pingTask.cancel()
            task.cancel(with: .goingAway, reason: nil)
            handle.clearSocket(ifSameAs: task)

            if refused {
                handle.markRefused()
                stateLock.lock()
                warmConns.removeAll { $0 === handle }
                stateLock.unlock()
                return
            }
            if Task.isCancelled { return }
            continuation.yield(.status(serverURL: handle.serverURL, connected: false, detail: "Reconnecting…"))
            if welcomed {
                tries = 0
                absence.over()
            }
            let woken = await handle.reconnectWaiter.pause(tries: newPassIn ?? tries)
            tries = woken ? 0 : tries + 1
        }
    }

    /// This connection is over: what it lacks is not something a new try would bring.
    private func turnAway(_ handle: ConnectionHandle, _ reason: String) {
        handle.markRefused()
        stateLock.lock()
        warmConns.removeAll { $0 === handle }
        stateLock.unlock()
        continuation.yield(.refused(serverURL: handle.serverURL, reason: reason))
    }

    private func handleFrame(
        _ data: Data,
        handle: ConnectionHandle,
        displayName: String,
        invite: String?,
        password: String?,
        admin: String?,
        accountPass: String?,
        trustedRooftop: Bool,
        rejoin: Bool
    ) -> (welcomed: Bool, refused: Bool) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tag = obj["t"] as? String else {
            api.reportErrorAsync(whereTag: "place_ws", message: "invalid_json_frame bytes=\(data.count)")
            return (false, false)
        }
        let decoder = JSONDecoder()
        // For `message` frames with a decoded `nonce`, `handlePlaceEvent(.message)` settles the outbox atomically
        // in the same MainActor turn so there is zero 1-frame flicker.
        var messageSettledInline = false
        if tag == "message",
           let msg = decodeOne(obj["message"], as: ChannelMessage.self, decoder: decoder) {
            messageSettledInline = msg.nonce?.isEmpty == false
            handle.noteBackgroundMessage(msg)
            continuation.yield(.message(serverURL: handle.serverURL, message: msg))
        }
        if !messageSettledInline, let answer = SendAnswer(frame: obj) {
            continuation.yield(.sendAnswered(serverURL: handle.serverURL, answer: answer))
        }

        switch tag {
        case "pong":
            return (false, false)
        case "challenge":
            guard let nonce = obj["nonce"] as? String else {
                api.reportErrorAsync(whereTag: "place_ws", message: "challenge_missing_nonce")
                return (false, true)
            }
            let signature: String
            do {
                signature = try identity.signNonce(nonce)
            } catch {
                api.reportError(whereTag: "place_ws", error: error, context: "challenge_sign_failed")
                return (false, true)
            }
            var hello: [String: Any] = [
                "t": "hello",
                "protocol": RooftopConfig.protocolVersion,
                "key": [
                    "kty": identity.publicKeyJWK.kty,
                    "crv": identity.publicKeyJWK.crv,
                    "x": identity.publicKeyJWK.x,
                    "y": identity.publicKeyJWK.y,
                ],
                "signature": signature,
                "name": displayName.trimmingCharacters(in: .whitespacesAndNewlines),
                "device": [
                    "kind": "ios",
                    "os": "iOS",
                    "version": RooftopConfig.appVersionString,
                ],
            ]
            if let accountPass { hello["account"] = accountPass }
            if let invite, !invite.isEmpty { hello["invite"] = invite }
            if let password, !password.isEmpty { hello["password"] = password }
            if let admin, !admin.isEmpty { hello["admin"] = admin }
            if rejoin { hello["rejoin"] = true }
            handle.sendImmediate(hello)
            return (false, false)
        case "welcome":
            let me = obj["me"] as? String ?? ""
            let info = decodeOne(obj["info"], as: ServerInfo.self, decoder: decoder) ?? ServerInfo()
            let channels = decodeArray(obj["channels"], as: Channel.self, decoder: decoder)
            let categories = decodeArray(obj["categories"], as: Category.self, decoder: decoder)
            let roles = decodeArray(obj["roles"], as: Role.self, decoder: decoder)
            var members = decodeArray(obj["members"], as: Member.self, decoder: decoder)
            if !trustedRooftop {
                for i in members.indices {
                    members[i].rooftopTeam = nil
                    members[i].platformOwner = nil
                }
            }
            let emojis = decodeArray(obj["emojis"], as: CustomEmoji.self, decoder: decoder)
            let payload = PlaceWelcomePayload(
                serverURL: handle.serverURL,
                me: me,
                info: info,
                channels: channels,
                categories: categories,
                roles: roles,
                members: members,
                emojis: emojis,
                uploadToken: obj["upload"] as? String,
                invite: obj["invite"] as? String,
                staff: trustedRooftop && (obj["staff"] as? Bool ?? false),
                caps: decodeOne(obj["caps"], as: PlaceCapabilities.self, decoder: decoder)
            )
            handle.markWelcomed(payload, yieldingTo: continuation)
            sayWatches(obj["channels"], of: handle.serverURL, decoder: decoder)
            return (true, false)
        case "refused":
            let reason = obj["reason"] as? String ?? "refused"
            continuation.yield(.refused(serverURL: handle.serverURL, reason: reason))
            return (false, true)
        case "info":
            if let info = decodeOne(obj["info"], as: ServerInfo.self, decoder: decoder) {
                handle.toldAnew { $0.info = info }
                continuation.yield(.info(serverURL: handle.serverURL, info: info))
            }
        case "numbers":
            let onlineCount = obj["online"] as? Int ?? 0
            let memberCount = obj["members"] as? Int ?? 0
            let voiceCount = obj["voice"] as? Int ?? 0
            handle.toldAnew {
                $0.info.online = onlineCount
                $0.info.members = memberCount
                $0.info.voice = voiceCount
            }
            continuation.yield(.numbers(
                serverURL: handle.serverURL,
                online: onlineCount,
                members: memberCount,
                voice: voiceCount
            ))
        case "channels":
            let channels = decodeArray(obj["channels"], as: Channel.self, decoder: decoder)
            let categories: [Category]? = obj["categories"] != nil ? decodeArray(obj["categories"], as: Category.self, decoder: decoder) : nil
            handle.toldAnew {
                $0.channels = channels
                if let categories { $0.categories = categories }
            }
            continuation.yield(.channels(serverURL: handle.serverURL, channels: channels, categories: categories))
            sayWatches(obj["channels"], of: handle.serverURL, decoder: decoder)
        case "watch":
            if let ch = obj["channel"] as? String {
                continuation.yield(.watch(serverURL: handle.serverURL, channel: ch, state: decodeOne(obj["watch"], as: WatchState.self, decoder: decoder)))
            }
        case "categories":
            let list = decodeArray(obj["categories"], as: Category.self, decoder: decoder)
            handle.toldAnew { $0.categories = list }
            continuation.yield(.categories(serverURL: handle.serverURL, categories: list))
        case "caps":
            if let caps = decodeOne(obj["caps"], as: PlaceCapabilities.self, decoder: decoder) {
                handle.toldAnew { $0.caps = caps }
                continuation.yield(.caps(serverURL: handle.serverURL, caps: caps))
            }
        case "invite":
            if let invite = obj["invite"] as? String {
                handle.toldAnew { $0.invite = invite }
                continuation.yield(.invite(serverURL: handle.serverURL, invite: invite))
            }
        case "room_unlocked":
            if let channel = obj["channel"] as? String { continuation.yield(.roomUnlocked(serverURL: handle.serverURL, channel: channel)) }
        case "roles":
            let list = decodeArray(obj["roles"], as: Role.self, decoder: decoder)
            handle.toldAnew { $0.roles = list }
            continuation.yield(.roles(serverURL: handle.serverURL, roles: list))
        case "emojis":
            let list = decodeArray(obj["emojis"], as: CustomEmoji.self, decoder: decoder)
            handle.toldAnew { $0.emojis = list }
            continuation.yield(.emojis(serverURL: handle.serverURL, emojis: list))
        case "member":
            if var member = decodeOne(obj["member"], as: Member.self, decoder: decoder) {
                if !trustedRooftop {
                    member.rooftopTeam = nil
                    member.platformOwner = nil
                }
                handle.toldAnew {
                    if member.left == true {
                        $0.members.removeAll { $0.id == member.id }
                    } else if let idx = $0.members.firstIndex(where: { $0.id == member.id }) {
                        $0.members[idx] = member
                    } else {
                        $0.members.append(member)
                    }
                }
                continuation.yield(.member(serverURL: handle.serverURL, member: member))
            }
        case "message":
            // Already decoded and yielded above so outbox settlement and message insertion stay atomic.
            break
        case "history":
            if let ch = obj["channel"] as? String {
                let msgs = decodeArray(obj["messages"], as: ChannelMessage.self, decoder: decoder)
                let more = obj["more"] as? Bool ?? false
                let before = (obj["before"] as? NSNumber)?.int64Value
                let after = (obj["after"] as? NSNumber)?.int64Value
                let newer = obj["newer"] as? Bool ?? false
                let around = (obj["around"] as? NSNumber)?.int64Value
                continuation.yield(.history(serverURL: handle.serverURL, channel: ch, messages: msgs, more: more, before: before, after: after, newer: newer, around: around))
            }
        case "edited":
            if let ch = obj["channel"] as? String,
               let msg = decodeOne(obj["message"], as: ChannelMessage.self, decoder: decoder) {
                continuation.yield(.edited(serverURL: handle.serverURL, channel: ch, message: msg))
            }
        case "unsaid":
            if let ch = obj["channel"] as? String,
               let id = (obj["message"] as? NSNumber)?.int64Value {
                continuation.yield(.unsaid(serverURL: handle.serverURL, channel: ch, id: id))
            }
        case "reactions":
            if let ch = obj["channel"] as? String,
               let id = (obj["message"] as? NSNumber)?.int64Value {
                let rx = decodeArray(obj["reactions"], as: Reaction.self, decoder: decoder)
                continuation.yield(.reactions(serverURL: handle.serverURL, channel: ch, messageID: id, reactions: rx))
            }
        case "typing":
            if let ch = obj["channel"] as? String, let member = obj["member"] as? String {
                continuation.yield(.typing(serverURL: handle.serverURL, channel: ch, member: member))
            }
        case "reads":
            let list = decodeArray(obj["reads"], as: ChannelRead.self, decoder: decoder)
            handle.replaceReads(list, yieldingTo: continuation)
        case "read":
            if let r = decodeOne(obj, as: ChannelRead.self, decoder: decoder) {
                handle.updateRead(r, yieldingTo: continuation)
            }
        case "pins":
            if let ch = obj["channel"] as? String {
                continuation.yield(.pins(serverURL: handle.serverURL, channel: ch, messages: decodeArray(obj["messages"], as: ChannelMessage.self, decoder: decoder)))
            }
        case "found":
            let q = obj["q"] as? String ?? ""
            let msgs = decodeArray(obj["messages"], as: ChannelMessage.self, decoder: decoder)
            continuation.yield(.found(serverURL: handle.serverURL, query: q, messages: msgs, more: obj["more"] as? Bool ?? false))
        case "media":
            if let ch = obj["channel"] as? String,
               let url = obj["url"] as? String,
               let token = obj["token"] as? String {
                let resolved = RooftopConfig.resolveMediaURL(serverBase: handle.serverURL, mediaURL: url)
                continuation.yield(.media(serverURL: handle.serverURL, channel: ch, url: resolved, token: token, e2eeSuite: obj["e2eeSuite"] as? String))
            }
        case "mls":
            if let ch = obj["channel"] as? String {
                continuation.yield(.mls(serverURL: handle.serverURL, channel: ch, raw: obj.mapValues(AnyCodable.init)))
            }
        case "e2ee":
            continuation.yield(.e2ee(serverURL: handle.serverURL, raw: obj.mapValues(AnyCodable.init)))
        case "move":
            if let ch = obj["channel"] as? String {
                continuation.yield(.moved(serverURL: handle.serverURL, channel: ch, afk: obj["afk"] as? Bool ?? false))
            }
        case "room_muted":
            if let ch = obj["channel"] as? String { continuation.yield(.roomMuted(serverURL: handle.serverURL, channel: ch)) }
        case "room_unmuted":
            if let ch = obj["channel"] as? String { continuation.yield(.roomUnmuted(serverURL: handle.serverURL, channel: ch)) }
        case "room_deafened":
            if let ch = obj["channel"] as? String { continuation.yield(.roomDeafened(serverURL: handle.serverURL, channel: ch)) }
        case "room_undeafened":
            if let ch = obj["channel"] as? String { continuation.yield(.roomUndeafened(serverURL: handle.serverURL, channel: ch)) }
        case "room_kicked":
            if let ch = obj["channel"] as? String {
                continuation.yield(.roomKicked(serverURL: handle.serverURL, channel: ch, banned: obj["banned"] as? Bool ?? false))
            }
        case "wizz":
            if let ch = obj["channel"] as? String, let author = obj["author"] as? String {
                continuation.yield(.wizz(serverURL: handle.serverURL, channel: ch, author: author))
            }
        case "sound", "sound_ui":
            if let ch = obj["channel"] as? String, let from = obj["from"] as? String, let sound = PlayedSound(json: obj["sound"]) {
                continuation.yield(.sound(serverURL: handle.serverURL, channel: ch, from: from, sound: sound, streamed: tag == "sound_ui"))
            }
        case "sanction":
            if let member = obj["member"] as? String { continuation.yield(.sanctioned(serverURL: handle.serverURL, member: member)) }
        case "rate_ask":
            if let ask = obj["ask"] as? String, !ask.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                continuation.yield(.rateAsk(serverURL: handle.serverURL, ask: ask, ctx: obj["ctx"] as? String ?? "voice"))
            }
        case "reported":
            continuation.yield(.reported(serverURL: handle.serverURL))
        case "error":
            if let code = obj["code"] as? String {
                continuation.yield(.error(serverURL: handle.serverURL, code: code, named: obj["channel"] is String || obj["nonce"] is String))
            }
        default:
            break
        }
        return (false, false)
    }

    private func sayWatches(_ channels: Any?, of serverURL: String, decoder: JSONDecoder) {
        var rooms: [String: WatchState] = [:]
        for one in channels as? [[String: Any]] ?? [] {
            if let id = one["id"] as? String { rooms[id] = decodeOne(one["watch"], as: WatchState.self, decoder: decoder) }
        }
        continuation.yield(.watches(serverURL: serverURL, rooms: rooms))
    }

    private func decodeOne<T: Decodable>(_ raw: Any?, as type: T.Type, decoder: JSONDecoder) -> T? {
        guard let raw, !(raw is NSNull),
              let d = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
        return try? decoder.decode(T.self, from: d)
    }

    private func decodeArray<T: Decodable>(_ raw: Any?, as type: T.Type, decoder: JSONDecoder) -> [T] {
        guard let list = raw as? [Any] else { return [] }
        return list.compactMap { item in
            guard let d = try? JSONSerialization.data(withJSONObject: item) else { return nil }
            return try? decoder.decode(T.self, from: d)
        }
    }
}
