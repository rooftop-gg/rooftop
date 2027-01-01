import Foundation

public enum HomeSocketEvent: Sendable {
    case connected
    /// Answered our ping: all it had to tell before came first.
    case alive
    case disconnected
    case revoked
    case welcome(HomeWelcomePayload)
    case profiles([UserProfile])
    case spaces(list: [SpaceEntry], order: [String], hubLeft: Bool)
    case spaceLayout(SpaceLayout)
    case spaceActivity(slug: String, roomId: String, unread: Int, mentions: Int)
    case person(role: String, person: Person)
    case gone(id: String)
    case group(GroupChat, open: Bool)
    case ungroup(id: String, kicked: Bool)
    case note(with: String, note: DirectNote)
    case notes(with: String, notes: [DirectNote], more: Bool, before: Int64?, after: Int64? = nil, newer: Bool = false, around: Int64? = nil)
    case edited(with: String, note: DirectNote)
    case unnoted(with: String, id: Int64, lastAt: Int64? = nil, hasPreview: Bool = false, lastPreview: LastNotePreview? = nil)
    case reactions(with: String, note: Int64, reactions: [Reaction])
    case typing(with: String, from: String)
    case read(with: String, unread: Int?)
    case call(with: String, people: [InCallPerson], startedAt: Int64?)
    case ring(with: String, from: String)
    case unring(with: String)
    case media(with: String, url: String, token: String, e2eeSuite: String?)
    case mls(with: String, raw: [String: AnyCodable])
    case e2ee(raw: [String: AnyCodable])
    case dmE2ee(with: String, enabled: Bool, by: String, deviceId: String? = nil, ts: Int64? = nil, sig: String? = nil)
    case moved(with: String)
    case inventory(InventorySnapshot)
    case lootOpened(crate: LootCrate, inventory: InventorySnapshot)
    case blocked([Person])
    case privacy(DmPrivacy)
    case mutuals(person: String, Mutuals)
    case roomPref(RoomPref)
    case dmPref(DmPref)
    case dmRequests([DmRequest])
    case devices([LiveDevice])
    case selfUpdated(status: String?, mood: String?, moodEmoji: String?, avatar: String?)
    case wizz(with: String, from: String)
    /// `streamed`: already heard in the voice of who plays it.
    case sound(with: String, from: String, sound: PlayedSound, streamed: Bool)
    /// One's own sounds, after one was kept, renamed or let go.
    case sounds([OwnSound])
    case dmPins(with: String, notes: [DirectNote])
    case dmPinned(with: String, noteID: Int64, pinned: Bool)
    case dmSearchResults(with: String, query: String, notes: [DirectNote])
    case pushTested(sent: Int, failed: Int, detail: String?)
    case reported
    case rateAsk(ask: String, ctx: String)
    case error(code: String, nonce: String? = nil)
    case sendAnswered(SendAnswer)
}

public struct HomeWelcomePayload: Sendable {
    public let me: String
    public let friends: [Person]
    public let asks: [Person]
    public let asked: [Person]
    public let blocked: [Person]
    public let dmPrivacy: DmPrivacy?
    let roomPrefs: [RoomPref]
    public var dmPrefs: [DmPref] = []
    public let groups: [GroupChat]
    public let spaces: [SpaceEntry]
    public let hubLeft: Bool
    public let uploadToken: String?
    public let status: String?
    public let mood: String?
    public let moodEmoji: String?
    public let avatar: String?
    public let devices: [LiveDevice]
    public let dmRequests: [DmRequest]
    public let inventory: InventorySnapshot
    public let profiles: [UserProfile]
    public let dmE2ee: [String]
    /// Which welcome this is: a message in clear only leaves under the one that said its conversation is not encrypted.
    public let session: Int
    public let spaceLayout: SpaceLayout?
    public let spaceOrder: [String]
    var sounds: [OwnSound] = []
}

/// Resilient `URLSessionWebSocketTask` client for Rooftop's account Home socket (`wss://new.rooftop.gg/api/home`).
public final class HomeSocket: @unchecked Sendable {
    private let api: RooftopAPI
    private let wsSession: URLSession
    private var loopTask: Task<Void, Never>?
    private var currentTask: URLSessionWebSocketTask?
    private var isWelcomed = false
    private var session = 0
    private var lastInboundUptime: TimeInterval = 0
    private var pendingQueue: [String] = []
    private let sendLock = NSLock()
    private let reconnectWaiter = ReconnectWaiter()
    private let pathWatcher = NetworkPathWatcher()
    /// Made with the connection, not when someone first listens: what comes before that waits instead of being lost.
    public let events: AsyncStream<HomeSocketEvent>
    private let continuation: AsyncStream<HomeSocketEvent>.Continuation

    public init(api: RooftopAPI) {
        (events, continuation) = AsyncStream.makeStream()
        self.api = api
        let cfg = URLSessionConfiguration.default
        cfg.waitsForConnectivity = true
        self.wsSession = URLSession(configuration: cfg)
    }

    public func connect() {
        disconnect()
        pathWatcher.start { [weak self] in
            self?.nudgeReconnect()
        }
        loopTask = Task.detached(priority: .userInitiated) { [weak self] in
            await self?.runLoop()
        }
    }

    public func disconnect() {
        pathWatcher.stop()
        loopTask?.cancel()
        loopTask = nil
        reconnectWaiter.wake()
        sendLock.lock()
        let task = currentTask
        currentTask = nil
        isWelcomed = false
        lastInboundUptime = 0
        pendingQueue.removeAll()
        sendLock.unlock()
        task?.cancel(with: .goingAway, reason: nil)
    }

    /// Wakes reconnect backoff immediately or probes a stale connection when foregrounding or regaining network.
    public func nudgeReconnect() {
        reconnectWaiter.wake()
        sendLock.lock()
        let task = isWelcomed ? currentTask : nil
        let lastInbound = lastInboundUptime
        sendLock.unlock()
        guard let task else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastInbound > 15 else { return }
        let sentAt = now
        sendImmediate(["t": "ping"])
        Task.detached { [weak self, weak task] in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            guard !Task.isCancelled, let self, let task else { return }
            if self.isStale(task: task, since: sentAt) {
                task.cancel(with: .goingAway, reason: nil)
            }
        }
    }

    /// Answered with `.alive` by a connection that lives. One that is not welcomed yet has its list to tell instead.
    func askAlive() { _ = sendWelcomed(["t": "ping"]) }

    private func handleSendFailure(task: URLSessionWebSocketTask, error: Error) {
        sendLock.lock()
        let matches = currentTask === task
        sendLock.unlock()
        guard matches else { return }
        task.cancel(with: .abnormalClosure, reason: nil)
    }

    private func recordInbound(for task: URLSessionWebSocketTask) {
        sendLock.lock()
        if currentTask === task {
            lastInboundUptime = ProcessInfo.processInfo.systemUptime
        }
        sendLock.unlock()
    }

    private func isStale(task: URLSessionWebSocketTask, since sentAt: TimeInterval) -> Bool {
        sendLock.lock()
        defer { sendLock.unlock() }
        return currentTask === task && lastInboundUptime < sentAt
    }

    public func sendImmediate(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else {
            return
        }
        sendLock.lock()
        let task = currentTask
        sendLock.unlock()
        task?.send(.string(text)) { [weak self, weak task] error in
            guard let error, let task else { return }
            self?.handleSendFailure(task: task, error: error)
        }
    }

    public func send(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else {
            return
        }
        sendLock.lock()
        let task = currentTask
        let ready = isWelcomed && task != nil
        if !ready {
            if pendingQueue.count >= 48 { pendingQueue.removeFirst() }
            pendingQueue.append(text)
        }
        sendLock.unlock()
        if ready, let task {
            task.send(.string(text)) { [weak self, weak task] error in
                guard let error, let task else { return }
                self?.handleSendFailure(task: task, error: error)
            }
        }
    }

    /// Sends only when welcomed (never buffered in volatile RAM); reports failure immediately on send error.
    private func sendWelcomed(_ payload: [String: Any], session wanted: Int? = nil) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else {
            return false
        }
        sendLock.lock()
        let sessionMatches = wanted == nil || session == wanted
        let task = (isWelcomed && sessionMatches) ? currentTask : nil
        sendLock.unlock()
        guard let task else { return false }
        task.send(.string(text)) { [weak self, weak task] error in
            guard let error, let task else { return }
            self?.handleSendFailure(task: task, error: error)
        }
        return true
    }

    /// Sends now or not at all: words in clear never wait here for a next connection, which may find them encrypted.
    private func sendClear(_ payload: [String: Any], session wanted: Int) -> Bool {
        sendWelcomed(payload, session: wanted)
    }

    private func markWelcomedAndFlush() -> Int {
        sendLock.lock()
        isWelcomed = true
        session += 1
        let current = session
        let task = currentTask
        let queued = pendingQueue
        pendingQueue.removeAll()
        sendLock.unlock()
        for text in queued {
            task?.send(.string(text)) { [weak self, weak task] error in
                guard let error, let task else { return }
                self?.handleSendFailure(task: task, error: error)
            }
        }
        return current
    }

    // MARK: - High-Level Commands

    public func openDM(with target: String, after: Int64? = nil, around: Int64? = nil) {
        var msg: [String: Any] = ["t": "open", "with": target]
        if let after { msg["after"] = after }
        if let around { msg["around"] = around }
        send(msg)
    }
    public func loadOlderDM(with target: String, before: Int64) { send(["t": "older", "with": target, "before": before]) }
    public func sendTyping(to target: String) { send(["t": "typing", "to": target]) }
    /// False when nothing left: a wizz is never kept for later.
    @discardableResult
    public func sendWizz(to target: String) -> Bool { sendWelcomed(["t": "wizz", "to": target]) }
    /// Played to the call of a conversation, now or not at all.
    func sendCallSound(to target: String, sound: PlayedSound) -> Bool {
        sendWelcomed(["t": "say", "to": target, "text": "", "sound": sound.json, "call": true])
    }
    /// Keeps a sound of one's own, its file already sent, or renames it.
    func keepSound(file: String, name: String, emoji: String) {
        var msg: [String: Any] = ["t": "sound", "file": file, "name": name]
        if !emoji.isEmpty { msg["emoji"] = emoji }
        send(msg)
    }
    func dropSound(file: String) { send(["t": "unsound", "file": file]) }
    public func markRead(with target: String) { send(["t": "read", "with": target]) }
    public func markUnread(with target: String) { send(["t": "read", "with": target, "unread": true]) }
    public func setDmPref(with target: String, pinned: Bool? = nil, hidden: Bool? = nil, muted: Bool? = nil, mutedUntil: Int64? = nil, clearMutedUntil: Bool = false) {
        var msg: [String: Any] = ["t": "dm_pref", "with": target]
        if let pinned { msg["pinned"] = pinned }
        if let hidden { msg["hidden"] = hidden }
        if let muted { msg["muted"] = muted }
        if clearMutedUntil {
            msg["mutedUntil"] = NSNull()
        } else if let mutedUntil {
            msg["mutedUntil"] = mutedUntil
        }
        send(msg)
    }
    public func pinDm(with target: String, noteID: Int64, pin: Bool) { send(Self.pinDmMessage(with: target, noteID: noteID, pin: pin)) }
    /// Answered with `.mutuals`.
    func askMutuals(with person: String) { send(["t": "mutuals", "person": person]) }
    public func fetchDmPins(with target: String) { send(["t": "dm_pins", "with": target]) }
    public func searchDm(with target: String, query: String) { send(Self.searchDmMessage(with: target, query: query)) }
    static func pinDmMessage(with target: String, noteID: Int64, pin: Bool) -> [String: Any] {
        ["t": "pin_dm", "with": target, "id": noteID, "on": pin]
    }
    static func searchDmMessage(with target: String, query: String) -> [String: Any] {
        ["t": "search_dm", "with": target, "q": query]
    }
    public func kickOtherDevices() { send(["t": "kick_other_devices"]) }
    public func setDmPrivacy(_ mode: DmPrivacy) { send(Self.dmPrivacyMessage(mode)) }
    func setRoomPref(_ pref: RoomPref) { send(Self.roomPrefMessage(pref)) }
    static func roomPrefMessage(_ pref: RoomPref) -> [String: Any] {
        var message: [String: Any] = ["t": "roompref", "room": pref.room, "notify": pref.notify.rawValue]
        if let until = pref.until { message["until"] = until }
        return message
    }
    static func dmPrivacyMessage(_ mode: DmPrivacy) -> [String: Any] { ["t": "set_privacy", "dmPrivacy": mode.rawValue] }
    public func kickDevice(id: String) { send(["t": "kick_device", "id": id]) }
    public func broadcastWhere(base: String?, room: String?) {
        var msg: [String: Any] = ["t": "where"]
        if let base, !base.isEmpty { msg["base"] = base }
        if let room, !room.isEmpty { msg["room"] = room }
        send(msg)
    }

    /// In clear, under the welcome `session`. False when that connection is gone: nothing left, nothing is queued.
    func sendNote(to target: String, text: String, files: [String] = [], names: [String: String] = [:], notes: [String: FileNote] = [:], reply: Int64? = nil, nonce: String, session: Int, persona: MessagePersona? = nil) -> Bool {
        var msg: [String: Any] = ["t": "say", "to": target, "text": text, "nonce": nonce]
        if !files.isEmpty { msg["files"] = files }
        if let meta = FileRef.meta(files, names: names, notes: notes) { msg["fileMeta"] = meta }
        if let reply { msg["reply"] = reply }
        if let persona { msg["persona"] = persona.toJSONDictionary() }
        return sendClear(msg, session: session)
    }

    /// Sends an encrypted note only when welcomed (never buffered in volatile RAM `pendingQueue`).
    @discardableResult
    public func sendEncryptedNote(to target: String, envelope: [String: Any], files: [String] = [], reply: Int64? = nil, nonce: String = UUID().uuidString, session: Int? = nil) -> Bool {
        var msg: [String: Any] = ["t": "say", "to": target, "text": "", "e2ee": envelope, "nonce": nonce]
        if !files.isEmpty { msg["files"] = files }
        if let reply { msg["reply"] = reply }
        return sendWelcomed(msg, session: session)
    }

    func editNote(with target: String, noteID: Int64, text: String, session: Int) -> Bool {
        sendClear(["t": "edit", "with": target, "note": noteID, "text": text], session: session)
    }

    public func editEncryptedNote(with target: String, noteID: Int64, envelope: [String: Any]) {
        send(["t": "edit", "with": target, "note": noteID, "text": "", "e2ee": envelope])
    }

    public func setDmE2ee(with target: String, enabled: Bool, deviceId: String? = nil, ts: Int64? = nil, sig: String? = nil) {
        var msg: [String: Any] = ["t": "dm_e2ee", "with": target, "enabled": enabled]
        if let deviceId { msg["deviceId"] = deviceId }
        if let ts { msg["ts"] = ts }
        if let sig { msg["sig"] = sig }
        send(msg)
    }

    public func sendE2ee(_ op: [String: Any]) {
        var msg = op
        msg["t"] = "e2ee"
        send(msg)
    }

    public func deleteNote(with target: String, noteID: Int64) {
        send(["t": "unsay", "with": target, "note": noteID])
    }

    public func react(with target: String, noteID: Int64, emoji: String) {
        send(["t": "react", "with": target, "note": noteID, "emoji": emoji])
    }

    public func addFriend(name: String) { send(["t": "add", "name": name]) }
    public func acceptFriend(id: String) { send(["t": "accept", "id": id]) }
    public func removeFriend(id: String) { send(["t": "remove", "id": id]) }
    /// `id`: an account id, or `name:<accountHandle>` for someone met on a server. The answer is the whole list; a refusal
    /// gives the nonce back.
    public func blockUser(id: String, on: Bool, nonce: String) { send(["t": "block", "id": id, "on": on, "nonce": nonce]) }

    public func report(with target: String, why: String, noteID: Int64? = nil, detail: String? = nil) {
        var msg: [String: Any] = ["t": "report", "with": target, "why": why]
        if let noteID { msg["note"] = noteID }
        if let detail, !detail.isEmpty { msg["detail"] = detail }
        send(msg)
    }

    public func createGroup(with firstFriend: String, add: [String], name: String? = nil) {
        var msg: [String: Any] = ["t": "group", "with": firstFriend, "add": add]
        if let name, !name.isEmpty { msg["name"] = name }
        send(msg)
    }

    /// Now or not at all: what is asked of a group is confirmed on screen, never done later by surprise.
    func changeGroup(_ change: GroupChange, of id: String) -> Bool { sendWelcomed(change.message(id)) }

    public func setPresence(status: PresenceStatus? = nil, mood: String? = nil, moodEmoji: String? = nil) {
        var msg: [String: Any] = ["t": "presence"]
        if let status { msg["status"] = status.rawValue }
        if let mood { msg["mood"] = mood }
        if let moodEmoji { msg["moodEmoji"] = moodEmoji }
        send(msg)
    }

    /// Now or not at all: whoever changes their card is told whether it is kept.
    func saveProfile(_ change: ProfileChange) -> Bool {
        sendWelcomed(["t": "profile_save", "profile": change.patch])
    }

    public func saveProfileStyle(
        id: String = RooftopChatStyleEngine.defaultProfileID,
        color: String? = nil,
        style: ChatStyle? = nil,
        clearStyle: Bool = false
    ) {
        var profile: [String: Any] = ["id": id]
        if let color { profile["color"] = color }
        if clearStyle {
            profile["style"] = NSNull()
        } else if let cleaned = RooftopChatStyleEngine.cleanChatStyle(style) {
            profile["style"] = cleaned.toJSONDictionary()
        }
        send([
            "t": "profile_save",
            "profile": profile,
        ])
    }

    public func setVoice(with target: String?, muted: Bool, deafened: Bool, cam: Bool = false, screen: Bool = false, noClips: Bool = false, resume: Bool = false) {
        if let target {
            var msg: [String: Any] = ["t": "voice", "with": target, "muted": muted, "deafened": deafened, "cam": cam, "screen": screen]
            if noClips { msg["noClips"] = true }
            if resume { msg["resume"] = true }
            send(msg)
        } else {
            send(["t": "voice", "with": NSNull()])
        }
    }

    /// Our seat in a call, said again after a cut.
    public func sendAgain(_ seat: VoiceState) { send(Self.again(seat)) }

    static func again(_ seat: VoiceState) -> [String: Any] {
        var msg: [String: Any] = [
            "t": "voice",
            "with": seat.channel,
            "muted": seat.muted,
            "deafened": seat.deafened,
            "cam": seat.cam == true,
            "screen": seat.screen == true,
            "resume": true,
        ]
        if seat.noClips == true { msg["noClips"] = true }
        return msg
    }

    public func requestMedia(with target: String) { send(["t": "media", "with": target]) }
    public func declineCall(with target: String) { send(["t": "decline", "with": target]) }

    /// False when the connection is down: the keys' messages never wait in line, they are made again once it is back.
    public func sendMls(with target: String, payload: [String: Any]) -> Bool {
        sendLock.lock()
        let ready = isWelcomed && currentTask != nil
        sendLock.unlock()
        guard ready else { return false }
        var msg = payload
        msg["t"] = "mls"
        msg["with"] = target
        send(msg)
        return true
    }

    public func registerPushDevice(token: String, keyBase64: String, lang: String, showText: Bool, sandbox: Bool, voipToken: String? = nil) {
        var payload: [String: Any] = [
            "t": "device",
            "token": token,
            "platform": "ios",
            "key": keyBase64,
            "lang": lang,
            "text": showText,
            "sandbox": sandbox,
        ]
        if let voipToken, !voipToken.isEmpty {
            payload["voipToken"] = voipToken
        }
        send(payload)
    }

    public func unregisterPushDevice(token: String) {
        send(["t": "undevice", "token": token])
    }

    public func setLooking(_ on: Bool) { send(["t": "looking", "on": on]) }
    public func sendTestPush() { send(["t": "push_test"]) }
    public func openLootCrate(id: String) { send(["t": "loot_open", "id": id]) }
    public func equipBadge(id: String, equipped: Bool) { send(["t": "badge_equip", "badge": id, "equipped": equipped]) }
    public func refreshInventory() { send(["t": "inventory_refresh"]) }
    public func startDm(name: String) { send(["t": "dm_start", "name": name]) }
    public func respondDmRequest(from: String, action: String) { send(["t": "dm_request_action", "from": from, "action": action]) }
    public func joinSpace(slug: String) { send(["t": "space_join", "slug": slug]) }
    public func sendRate(ask: String, score: Int, reasons: [CallRatingReason], text: String) {
        send(CallRatingProtocol.ratePayload(ask: ask, score: score, reasons: reasons, text: text))
    }
    public func sendRateSkip(ask: String) {
        send(CallRatingProtocol.skipPayload(ask: ask))
    }
    public func dropSpace(slug: String) { send(["t": "space_drop", "slug": slug]) }
    public func markSpaceRead(slug: String) { send(["t": "space_read", "slug": slug]) }

    /// Never queued: a change made offline goes with the next welcome, once the account's own is known.
    public func sendSpaceLayout(order: [String], folders: [SpaceFolder]) {
        let list: [[String: Any]] = folders.map { ["id": $0.id, "name": $0.name, "color": $0.color, "slugs": $0.slugs] }
        sendImmediate(["t": "space_layout", "order": order, "folders": list])
    }

    /// For a server that keeps the order alone.
    public func sendSpaceOrder(_ order: [String]) {
        sendImmediate(["t": "space_order", "order": order])
    }

    // MARK: - Connection Loop

    private func setCurrentTask(_ task: URLSessionWebSocketTask?) {
        sendLock.lock()
        currentTask = task
        isWelcomed = false
        lastInboundUptime = task != nil ? ProcessInfo.processInfo.systemUptime : 0
        sendLock.unlock()
    }

    private func clearCurrentTask(ifSameAs task: URLSessionWebSocketTask) {
        sendLock.lock()
        if currentTask === task {
            currentTask = nil
            isWelcomed = false
            lastInboundUptime = 0
        }
        sendLock.unlock()
    }

    private func runLoop() async {
        var tries = 0
        var absence = Absence()
        while !Task.isCancelled {
            guard api.store.hasSessionCookie else {
                continuation.yield(.disconnected)
                return
            }
            let pass: String
            do {
                pass = try await api.getPass(for: api.frontURL)
            } catch RooftopAPIError.unauthorized {
                continuation.yield(.revoked)
                return
            } catch {
                if absence.failed(at: ProcessInfo.processInfo.systemUptime) {
                    api.reportError(whereTag: "home_pass", error: error, context: "home_ws_pass")
                }
                let woken = await reconnectWaiter.pause(tries: tries)
                tries = woken ? 0 : tries + 1
                continue
            }

            let url = RooftopConfig.homeWebSocketURL(frontURL: api.frontURL)
            var req = URLRequest(url: url)
            req.setValue(api.siteURL, forHTTPHeaderField: "Origin")
            req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")

            let task = wsSession.webSocketTask(with: req)
            setCurrentTask(task)
            task.resume()

            // Send hello immediately.
            sendImmediate([
                "t": "hello",
                "pass": pass,
                "device": [
                    "kind": "ios",
                    "os": "iOS",
                    "version": RooftopConfig.appVersionString,
                ],
            ])

            let pingTask = Task.detached { [weak self, weak task] in
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 15_000_000_000)
                    guard !Task.isCancelled, let self, let task else { break }
                    let sentAt = ProcessInfo.processInfo.systemUptime
                    self.sendImmediate(["t": "ping"])
                    try? await Task.sleep(nanoseconds: 15_000_000_000)
                    guard !Task.isCancelled else { break }
                    if self.isStale(task: task, since: sentAt) {
                        task.cancel(with: .goingAway, reason: nil)
                        break
                    }
                }
            }

            var welcomed = false
            var wasRevoked = false
            while !Task.isCancelled {
                do {
                    let message = try await task.receive()
                    recordInbound(for: task)
                    switch message {
                    case .string(let text):
                        if let data = text.data(using: .utf8) {
                            let res = handleFrame(data)
                            if res.welcomed {
                                welcomed = true
                                tries = 0
                            }
                            if res.revoked {
                                wasRevoked = true
                            }
                        }
                    case .data(let data):
                        let res = handleFrame(data)
                        if res.welcomed {
                            welcomed = true
                            tries = 0
                        }
                        if res.revoked {
                            wasRevoked = true
                        }
                    @unknown default:
                        break
                    }
                    if wasRevoked { break }
                } catch {
                    if !welcomed && !Task.isCancelled && absence.failed(at: ProcessInfo.processInfo.systemUptime) {
                        api.reportError(whereTag: "home_ws", error: error, context: "closed before welcome")
                    }
                    break
                }
            }

            pingTask.cancel()
            task.cancel(with: .goingAway, reason: nil)
            clearCurrentTask(ifSameAs: task)

            if wasRevoked {
                continuation.yield(.revoked)
                return
            }
            continuation.yield(.disconnected)
            if welcomed {
                tries = 0
                absence.over()
            }
            let woken = await reconnectWaiter.pause(tries: tries)
            tries = woken ? 0 : tries + 1
        }
    }

    func handleFrame(_ data: Data) -> (welcomed: Bool, revoked: Bool) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tag = obj["t"] as? String else {
            api.reportErrorAsync(whereTag: "home_ws", message: "invalid_json_frame bytes=\(data.count)")
            return (false, false)
        }
        let decoder = JSONDecoder()
        // For `note` frames that decode a `DirectNote` with `nonce`, `handleHomeEvent(.note)` settles the outbox
        // atomically in the same MainActor turn so there is zero 1-frame flicker.
        var noteSettledInline = false
        if tag == "note",
           let with = obj["with"] as? String,
           let note = decodeOne(obj["note"], as: DirectNote.self, decoder: decoder) {
            noteSettledInline = note.nonce?.isEmpty == false
            continuation.yield(.note(with: with, note: note))
        }
        if !noteSettledInline, let answer = SendAnswer(frame: obj) {
            continuation.yield(.sendAnswered(answer))
        }

        switch tag {
        case "pong":
            continuation.yield(.alive)
        case "revoked":
            return (false, true)
        case "refused":
            // This pass was turned down (too old after a sleep, for one), not the session: the next try asks for a new
            // pass, and only a session that ended is refused one.
            api.store.invalidatePass(for: RooftopConfig.audience(of: api.frontURL))
            return (false, false)
        case "welcome":
            let me = obj["me"] as? String ?? ""
            let session = markWelcomedAndFlush()
            let payload = HomeWelcomePayload(
                me: me,
                friends: decodeArray(obj["friends"], as: Person.self, decoder: decoder),
                asks: decodeArray(obj["asks"], as: Person.self, decoder: decoder),
                asked: decodeArray(obj["asked"], as: Person.self, decoder: decoder),
                blocked: decodeArray(obj["blocked"], as: Person.self, decoder: decoder),
                dmPrivacy: (obj["dmPrivacy"] as? String).flatMap(DmPrivacy.init(rawValue:)),
                roomPrefs: decodeArray(obj["roomPrefs"], as: RoomPref.self, decoder: decoder),
                dmPrefs: decodeArray(obj["dmPrefs"], as: DmPref.self, decoder: decoder),
                groups: decodeArray(obj["groups"], as: GroupChat.self, decoder: decoder),
                spaces: decodeArray(obj["spaces"], as: SpaceEntry.self, decoder: decoder),
                hubLeft: obj["hubLeft"] as? Bool ?? false,
                uploadToken: obj["upload"] as? String,
                status: obj["status"] as? String,
                mood: obj["mood"] as? String,
                moodEmoji: obj["moodEmoji"] as? String,
                avatar: obj["avatar"] as? String,
                devices: decodeArray(obj["devices"], as: LiveDevice.self, decoder: decoder),
                dmRequests: decodeArray(obj["dmRequests"], as: DmRequest.self, decoder: decoder) + decodeArray(obj["dmHistory"], as: DmRequest.self, decoder: decoder),
                inventory: decodeOne(obj["inventory"], as: InventorySnapshot.self, decoder: decoder) ?? InventorySnapshot(),
                profiles: decodeArray(obj["profiles"], as: UserProfile.self, decoder: decoder),
                dmE2ee: (obj["dmE2ee"] as? [String]) ?? [],
                session: session,
                spaceLayout: SpaceLayout(json: obj["spaceLayout"]),
                spaceOrder: (obj["spaceOrder"] as? [String]) ?? [],
                sounds: decodeArray(obj["sounds"], as: OwnSound.self, decoder: decoder)
            )
            continuation.yield(.connected)
            continuation.yield(.welcome(payload))
            return (true, false)
        case "spaces":
            let list = decodeArray(obj["list"], as: SpaceEntry.self, decoder: decoder)
            continuation.yield(.spaces(list: list, order: (obj["spaceOrder"] as? [String]) ?? [], hubLeft: obj["hubLeft"] as? Bool ?? false))
        case "space_layout":
            if let layout = SpaceLayout(json: obj) {
                continuation.yield(.spaceLayout(layout))
            }
        case "person":
            if let role = obj["as"] as? String,
               let person = decodeOne(obj["person"], as: Person.self, decoder: decoder) {
                continuation.yield(.person(role: role, person: person))
            }
        case "gone":
            if let id = obj["id"] as? String {
                continuation.yield(.gone(id: id))
            }
        case "group":
            if let group = decodeOne(obj["group"], as: GroupChat.self, decoder: decoder) {
                continuation.yield(.group(group, open: obj["open"] as? Bool ?? false))
            }
        case "ungroup":
            if let id = obj["id"] as? String {
                continuation.yield(.ungroup(id: id, kicked: obj["kicked"] as? Bool ?? false))
            }
        case "note":
            // Already decoded and yielded above so outbox settlement and message insertion stay atomic.
            break
        case "notes":
            if let with = obj["with"] as? String {
                let notes = decodeArray(obj["notes"], as: DirectNote.self, decoder: decoder)
                let more = obj["more"] as? Bool ?? false
                let before = (obj["before"] as? NSNumber)?.int64Value
                let after = (obj["after"] as? NSNumber)?.int64Value
                let newer = obj["newer"] as? Bool ?? false
                let around = (obj["around"] as? NSNumber)?.int64Value
                continuation.yield(.notes(with: with, notes: notes, more: more, before: before, after: after, newer: newer, around: around))
            }
        case "edited":
            if let with = obj["with"] as? String,
               let note = decodeOne(obj["note"], as: DirectNote.self, decoder: decoder) {
                continuation.yield(.edited(with: with, note: note))
            }
        case "unnoted":
            if let with = obj["with"] as? String,
               let id = (obj["id"] as? NSNumber)?.int64Value {
                let lastAt = (obj["lastAt"] as? NSNumber)?.int64Value
                let hasPreview = obj.keys.contains("lastPreview")
                let lastPreview = decodeOne(obj["lastPreview"], as: LastNotePreview.self, decoder: decoder)
                continuation.yield(.unnoted(with: with, id: id, lastAt: lastAt, hasPreview: hasPreview, lastPreview: lastPreview))
            }
        case "reactions":
            if let with = obj["with"] as? String,
               let noteID = (obj["note"] as? NSNumber)?.int64Value {
                let reactions = decodeArray(obj["reactions"], as: Reaction.self, decoder: decoder)
                continuation.yield(.reactions(with: with, note: noteID, reactions: reactions))
            }
        case "typing":
            if let with = obj["with"] as? String, let from = obj["from"] as? String {
                continuation.yield(.typing(with: with, from: from))
            }
        case "read":
            if let with = obj["with"] as? String {
                continuation.yield(.read(with: with, unread: obj["unread"] as? Int))
            }
        case "space_activity":
            if let slug = obj["slug"] as? String, !slug.isEmpty {
                let roomId = (obj["roomId"] as? String) ?? ""
                let unread = (obj["unread"] as? NSNumber)?.intValue ?? 0
                let mentions = (obj["mentions"] as? NSNumber)?.intValue ?? 0
                continuation.yield(.spaceActivity(slug: slug, roomId: roomId, unread: unread, mentions: mentions))
            }
        case "call":
            if let with = obj["with"] as? String {
                let people = decodeArray(obj["people"], as: InCallPerson.self, decoder: decoder)
                let startedAt = (obj["startedAt"] as? NSNumber)?.int64Value
                continuation.yield(.call(with: with, people: people, startedAt: startedAt))
            }
        case "ring":
            if let with = obj["with"] as? String, let from = obj["from"] as? String {
                continuation.yield(.ring(with: with, from: from))
            }
        case "unring":
            if let with = obj["with"] as? String {
                continuation.yield(.unring(with: with))
            }
        case "media":
            if let with = obj["with"] as? String,
               let url = obj["url"] as? String,
               let token = obj["token"] as? String {
                let resolved = RooftopConfig.resolveMediaURL(serverBase: api.frontURL, mediaURL: url)
                continuation.yield(.media(with: with, url: resolved, token: token, e2eeSuite: obj["e2eeSuite"] as? String))
            }
        case "mls":
            if let with = obj["with"] as? String {
                let wrapped = obj.mapValues(AnyCodable.init)
                continuation.yield(.mls(with: with, raw: wrapped))
            }
        case "e2ee":
            continuation.yield(.e2ee(raw: obj.mapValues(AnyCodable.init)))
        case "dm_e2ee":
            if let with = obj["with"] as? String,
               let enabled = obj["enabled"] as? Bool {
                let by = obj["by"] as? String ?? ""
                let deviceId = obj["deviceId"] as? String
                let ts = (obj["ts"] as? NSNumber)?.int64Value
                let sig = obj["sig"] as? String
                continuation.yield(.dmE2ee(with: with, enabled: enabled, by: by, deviceId: deviceId, ts: ts, sig: sig))
            }
        case "moved":
            if let with = obj["with"] as? String {
                continuation.yield(.moved(with: with))
            }
        case "inventory":
            if let inv = decodeOne(obj["inventory"], as: InventorySnapshot.self, decoder: decoder) {
                continuation.yield(.inventory(inv))
            }
        case "loot_opened":
            if let crate = decodeOne(obj["crate"], as: LootCrate.self, decoder: decoder),
               let inv = decodeOne(obj["inventory"], as: InventorySnapshot.self, decoder: decoder) {
                continuation.yield(.lootOpened(crate: crate, inventory: inv))
            }
        case "blocked":
            continuation.yield(.blocked(decodeArray(obj["blocked"], as: Person.self, decoder: decoder)))
        case "privacy":
            if let mode = (obj["dmPrivacy"] as? String).flatMap(DmPrivacy.init(rawValue:)) { continuation.yield(.privacy(mode)) }
        case "roompref":
            if let pref = decodeOne(obj["pref"], as: RoomPref.self, decoder: decoder) { continuation.yield(.roomPref(pref)) }
        case "dm_pref":
            if let pref = decodeOne(obj["pref"], as: DmPref.self, decoder: decoder) { continuation.yield(.dmPref(pref)) }
        case "dm_requests":
            var rows = decodeArray(obj["requests"], as: DmRequest.self, decoder: decoder) + decodeArray(obj["dmHistory"], as: DmRequest.self, decoder: decoder)
            if let start = decodeOne(obj["start"], as: DmRequest.self, decoder: decoder) {
                rows.removeAll { $0.from == start.from }
                rows.append(start)
            }
            continuation.yield(.dmRequests(rows))
        case "devices":
            continuation.yield(.devices(decodeArray(obj["devices"], as: LiveDevice.self, decoder: decoder)))
        case "self":
            continuation.yield(.selfUpdated(
                status: obj["status"] as? String,
                mood: obj["mood"] as? String,
                moodEmoji: obj["moodEmoji"] as? String,
                avatar: obj["avatar"] as? String
            ))
        case "wizz":
            if let with = obj["with"] as? String, let from = obj["from"] as? String {
                continuation.yield(.wizz(with: with, from: from))
            }
        case "sound", "sound_ui":
            if let with = obj["with"] as? String, let from = obj["from"] as? String, let sound = PlayedSound(json: obj["sound"]) {
                continuation.yield(.sound(with: with, from: from, sound: sound, streamed: tag == "sound_ui"))
            }
        case "sounds":
            continuation.yield(.sounds(decodeArray(obj["sounds"], as: OwnSound.self, decoder: decoder)))
        case "dm_pins":
            if let with = obj["with"] as? String {
                let list = decodeArray(obj["notes"] ?? obj["pins"], as: DirectNote.self, decoder: decoder)
                continuation.yield(.dmPins(with: with, notes: list))
            }
        case "mutuals":
            if let person = obj["person"] as? String, let mutuals = decodeOne(obj, as: Mutuals.self, decoder: decoder) {
                continuation.yield(.mutuals(person: person, mutuals))
            }
        case "dm_pinned":
            if let with = obj["with"] as? String, let noteID = (obj["id"] as? NSNumber)?.int64Value, let pinned = obj["on"] as? Bool {
                continuation.yield(.dmPinned(with: with, noteID: noteID, pinned: pinned))
            }
        case "dm_search_results":
            if let with = obj["with"] as? String {
                let query = obj["q"] as? String ?? ""
                let list = decodeArray(obj["results"], as: DirectNote.self, decoder: decoder)
                continuation.yield(.dmSearchResults(with: with, query: query, notes: list))
            }
        case "push_tested":
            continuation.yield(.pushTested(
                sent: obj["sent"] as? Int ?? 0,
                failed: obj["failed"] as? Int ?? 0,
                detail: obj["detail"] as? String
            ))
        case "profiles":
            continuation.yield(.profiles(decodeArray(obj["profiles"], as: UserProfile.self, decoder: decoder)))
        case "rate_ask":
            if let ask = obj["ask"] as? String, !ask.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                continuation.yield(.rateAsk(ask: ask, ctx: obj["ctx"] as? String ?? "voice"))
            }
        case "reported":
            continuation.yield(.reported)
        case "error":
            if let code = obj["code"] as? String {
                continuation.yield(.error(code: code, nonce: obj["nonce"] as? String))
            }
        default:
            break
        }
        return (false, false)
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
