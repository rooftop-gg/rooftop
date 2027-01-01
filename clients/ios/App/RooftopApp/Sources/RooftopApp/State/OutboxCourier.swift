import Foundation
import UIKit

/// Where a message of ours stands before the server has written it (docs/sending.md).
enum SendPhase: Equatable {
    case sending
    /// The encryption waits for the keys of someone.
    case keys
    /// No connection: nobody's failure, never « not sent ».
    case offline
    /// The server cannot take it for now.
    case ours
    case notSent
    /// The server does not want one of its files.
    case refused
}

/// Takes what is in the outbox to the server: the files, then the message, each conversation in the order it was
/// written, again and again until it is taken.
@MainActor
final class OutboxCourier: ObservableObject {
    enum Delivery {
        /// On its way: the server answers with its nonce.
        case left
        case noConnection
        case waitsForKeys
        /// Given back, or not ours to send.
        case over
    }

    struct Arrived {
        let id: String
        let sealed: Bool
        var descriptor: E2eeAttachmentDescriptor?
    }

    enum Failure: Error {
        case refused(UploadRefusal)
        /// The server answered that it cannot.
        case server
        /// Nobody answered.
        case link
        /// Not allowed: a tap may try again.
        case forbidden
    }

    struct Hooks {
        var connected: @MainActor (HeldSend) -> Bool
        var sealed: @MainActor (HeldSend) -> Bool
        var upload: @MainActor (HeldSend, HeldFile, Data, @escaping @Sendable (Double) -> Void) async throws -> Arrived
        /// Streams a large public file (>= 16 MiB) straight from disk without loading 1100 MiB into RAM.
        var uploadFileURL: (@MainActor (HeldSend, HeldFile, URL, @escaping @Sendable (Double) -> Void) async throws -> Arrived)? = nil
        var deliver: @MainActor (HeldSend) -> Delivery
        /// Nil once it left after a trouble that was told.
        var tell: @MainActor (HeldSend, SendPhase?) -> Void = { _, _ in }
        /// Something is on its way: the app is given time to finish when it is left.
        var busy: @MainActor (Bool) -> Void = { _ in }
    }

    private struct Trouble {
        enum Kind { case link, server }
        let kind: Kind
        let since: Date
    }

    static let quiet: TimeInterval = 10
    static let lasting: TimeInterval = 60
    static let tooOld: TimeInterval = 24 * 3600
    static let answerWait: TimeInterval = 15

    let outbox: MessageOutbox
    let files: OutboxFiles
    var hooks: Hooks?
    /// Whether the phone has a network at all.
    private(set) var hasNetwork = true

    @Published private(set) var progress: [String: Double] = [:]
    /// Moves when a phase does.
    @Published private(set) var revision = 0

    private var thumbnails: [String: UIImage] = [:]
    private var running: [String: Task<Void, Never>] = [:]
    private var leftAt: [String: Date] = [:]
    /// When the files of one on its way last moved.
    private var movedAt: [String: Date] = [:]
    private var withKeys: Set<String> = []
    private var troubles: [String: Trouble] = [:]
    private var tries: [String: Int] = [:]
    private var next: [String: Date] = [:]
    /// Files sent a second time because the server no longer knew them: once, not for ever.
    private var resent: Set<String> = []
    private var told: [String: SendPhase] = [:]
    private var ticking: Task<Void, Never>?
    private var wasBusy = false
    private let clock: () -> Date
    private let chance: () -> Double

    init(outbox: MessageOutbox, files: OutboxFiles, clock: @escaping () -> Date = Date.init, chance: @escaping () -> Double = { .random(in: 0..<1) }) {
        self.outbox = outbox
        self.files = files
        self.clock = clock
        self.chance = chance
    }

    // MARK: - What is known of a message

    /// 2 s, 4 s, 8 s… 60 s at most, each between half and all of it: everyone does not come back at once.
    static func wait(tries: Int, chance: Double) -> TimeInterval {
        min(60, 2 * pow(2, Double(min(tries, 10) - 1))) * (0.5 + chance / 2)
    }

    func phase(of item: HeldSend) -> SendPhase {
        if item.media?.contains(where: { $0.refused != nil }) == true { return .refused }
        if needsTap(item) { return .notSent }
        if !hasNetwork { return .offline }
        if withKeys.contains(item.nonce) { return .keys }
        guard let trouble = troubles[item.nonce] else { return .sending }
        let lasted = clock().timeIntervalSince(trouble.since)
        if lasted < Self.quiet { return .sending }
        if trouble.kind == .link { return .offline }
        return lasted < Self.lasting ? .ours : .notSent
    }

    /// Nothing leaves by itself any more: refused by the server, or too old.
    private func needsTap(_ item: HeldSend) -> Bool {
        if item.notSent == true { return true }
        guard let at = item.askedAt else { return false }
        return clock().timeIntervalSince1970 - at > Self.tooOld
    }

    /// How far the files are, together: nil when there is none to send.
    func progress(of item: HeldSend) -> Double? {
        guard let media = item.media, !media.isEmpty else { return nil }
        return media.reduce(0) { $0 + ($1.sent != nil ? 1 : progress[$1.id] ?? 0) } / Double(media.count)
    }

    func thumbnail(of file: HeldFile) -> UIImage? {
        if let known = thumbnails[file.id] { return known }
        guard file.mime.hasPrefix("image/"), let data = files.read(file.id),
              let small = RooftopImageDecoder.downsample(data: data, maxPixelSize: RooftopImageDecoder.inlineChatMaxPixelSize) else { return nil }
        thumbnails[file.id] = small
        return small
    }

    // MARK: - What happens to it

    func add(_ item: HeldSend) {
        var item = item
        item.askedAt = clock().timeIntervalSince1970
        outbox.add(item)
        advance()
    }

    /// What was kept, matched with the files that are here: a message whose files went with a removed app cannot leave
    /// whole, and a file no message carries is of no use.
    func settleKept() {
        guard outbox.isLoaded else { return }
        if files.isNew {
            for item in outbox.items where item.media?.contains(where: { $0.sent == nil && files.read($0.id) == nil }) == true {
                outbox.remove(nonce: item.nonce)
            }
        }
        files.forgetAll(but: Set(outbox.items.flatMap { $0.media ?? [] }.map(\.id)))
    }

    /// A tap: at once, and as if it had never failed.
    func retry(_ nonce: String) {
        guard var item = held(nonce) else { return }
        item.notSent = nil
        item.errorCode = nil
        item.state = .queued
        item.sealedEnvelope = nil
        item.askedAt = clock().timeIntervalSince1970
        outbox.add(item)
        forgetTries(nonce)
        advance()
    }

    /// One file taken off: the rest leaves, if anything is left.
    func removeFile(_ id: String, from nonce: String) {
        guard var item = held(nonce) else { return }
        running.removeValue(forKey: nonce)?.cancel()
        item.media?.removeAll { $0.id == id }
        drop(id)
        guard !item.text.isEmpty || item.media?.isEmpty == false else {
            forget(nonce)
            return
        }
        outbox.add(item)
        retry(nonce)
    }

    @discardableResult
    func forget(_ nonce: String) -> HeldSend? {
        running.removeValue(forKey: nonce)?.cancel()
        forgetTries(nonce)
        resent.remove(nonce)
        told[nonce] = nil
        guard let item = outbox.remove(nonce: nonce) else { return nil }
        for file in item.media ?? [] { drop(file.id) }
        advance()
        return item
    }

    /// The server's word on one of ours. False: it is not for us to keep, whoever wrote it is told.
    func answered(_ answer: SendAnswer) {
        guard var item = held(answer.nonce) else { return }
        leftAt[answer.nonce] = nil
        if answer.taken {
            if let said = told[answer.nonce], said != .sending, said != .keys { hooks?.tell(item, nil) }
            forget(answer.nonce)
        } else if answer.later {
            outbox.markQueued(nonce: answer.nonce)
            failed(answer.nonce, .server)
        } else if answer.code == "bad", item.media?.isEmpty == false, resent.insert(answer.nonce).inserted {
            for index in item.media!.indices { item.media![index].sent = nil }
            outbox.add(item)
            advance()
        } else {
            giveUp(answer.nonce, code: answer.code)
        }
    }

    /// It waits for a tap.
    func giveUp(_ nonce: String, code: String? = nil) {
        guard var item = held(nonce) else { return }
        forgetTries(nonce)
        item.errorCode = code
        item.notSent = true
        item.state = .failed
        item.sealedEnvelope = nil
        outbox.add(item)
        advance()
    }

    /// An encrypted message that was waiting for keys finished encryption and was handed to the socket.
    func noteEncryptedDispatched(_ nonce: String, sent: Bool) {
        guard withKeys.remove(nonce) != nil else { return }
        if sent {
            leftAt[nonce] = clock()
        } else {
            leftAt[nonce] = nil
            trouble(nonce, .link)
        }
        advance()
    }

    /// A connection of the conversations (`home`) or of a server is there anew: what was on its way may be lost.
    func welcomed(home: Bool, replayed: Bool = false) {
        if !replayed {
            for item in outbox.items where (item.serverURL == nil) == home {
                leftAt[item.nonce] = nil
                withKeys.remove(item.nonce)
            }
        }
        comeBack()
    }

    func disconnected(home: Bool) {
        for item in outbox.items where (item.serverURL == nil) == home {
            withKeys.remove(item.nonce)
            if leftAt.removeValue(forKey: item.nonce) != nil { trouble(item.nonce, .link) }
        }
        advance()
    }

    func networkChanged(_ has: Bool) {
        guard has != hasNetwork else { return }
        hasNetwork = has
        if has { comeBack() } else { advance() }
    }

    /// No wait any more: the network, a connection or the app is back.
    func comeBack() {
        next = [:]
        troubles = troubles.filter { $0.value.kind == .server }
        advance()
    }

    /// Signing out: nothing stays on the phone.
    func erase() {
        for task in running.values { task.cancel() }
        ticking?.cancel()
        ticking = nil
        (running, leftAt, movedAt, withKeys, troubles, tries, next) = ([:], [:], [:], [], [:], [:], [:])
        (resent, told, thumbnails, progress) = ([], [:], [:], [:])
        outbox.clear()
        files.erase()
        settleBusy()
    }

    // MARK: - The round

    /// Sends what may leave now. In a conversation, texts leave in their order and messages with files in theirs: a text
    /// never waits for a file. One that is stuck or in trouble holds nobody.
    func advance() {
        guard let hooks else { return }
        var held: Set<String> = []
        for listed in outbox.items where listed.editID == nil {
            let nonce = listed.nonce
            let lane = "\(listed.serverURL ?? "")\n\(listed.target)\n\(listed.media?.isEmpty == false ? "files" : "text")"
            guard !held.contains(lane), let item = self.held(nonce) else { continue }
            if let at = leftAt[nonce], clock().timeIntervalSince(at) >= Self.answerWait {
                leftAt[nonce] = nil
                outbox.markQueued(nonce: nonce)
                failed(nonce, .link, quietly: true)
            }
            if mayGo(item) {
                if hooks.connected(item) { start(item) } else { trouble(nonce, .link) }
            }
            if let now = self.held(nonce), leftAt[nonce] == nil, phase(of: now) == .sending, !isStuck(nonce) { held.insert(lane) }
        }
        settleBusy()
        tellChanges()
        keepTicking()
    }

    /// Its files are leaving, and nothing moved for a while.
    private func isStuck(_ nonce: String) -> Bool {
        guard running[nonce] != nil, let at = movedAt[nonce] else { return false }
        return clock().timeIntervalSince(at) > Self.quiet
    }

    private func mayGo(_ item: HeldSend) -> Bool {
        hasNetwork && running[item.nonce] == nil && leftAt[item.nonce] == nil && !withKeys.contains(item.nonce)
            && !needsTap(item) && item.media?.contains { $0.refused != nil } != true
            && (next[item.nonce] ?? .distantPast) <= clock()
    }

    private func start(_ item: HeldSend) {
        let sealed = hooks?.sealed(item) == true
        let todo = (item.media ?? []).filter { $0.sent == nil || ($0.sealed == true) != sealed }
        guard !todo.isEmpty else {
            hand(item.nonce)
            return
        }
        movedAt[item.nonce] = clock()
        running[item.nonce] = Task { [weak self] in
            let worst = await self?.upload(todo, of: item)
            guard !Task.isCancelled, let self else { return }
            self.running[item.nonce] = nil
            switch worst {
            case .none: self.hand(item.nonce)
            case .refused: self.forgetTries(item.nonce)
            case .server: self.failed(item.nonce, .server, quietly: true)
            case .link: self.failed(item.nonce, .link, quietly: true)
            case .forbidden: self.giveUp(item.nonce)
            }
            self.advance()
        }
    }

    /// Two at a time. Gives back what went wrong, a refused file first: nothing leaves without the person's word on it.
    private func upload(_ todo: [HeldFile], of item: HeldSend) async -> Failure? {
        var failures: [Failure] = []
        var waiting = todo[...]
        await withTaskGroup(of: Failure?.self) { group in
            func takeNext() {
                guard let file = waiting.popFirst() else { return }
                group.addTask { [weak self] in await self?.uploadOne(file, of: item) }
            }
            takeNext()
            takeNext()
            for await failure in group {
                if let failure { failures.append(failure) }
                // Not about the file: the others would meet the same.
                if case .none = failure { takeNext() } else if case .refused = failure { takeNext() }
            }
        }
        return failures.first { if case .refused = $0 { true } else { false } } ?? failures.first
    }

    private func uploadOne(_ file: HeldFile, of item: HeldSend) async -> Failure? {
        guard let hooks else { return .link }
        let rawURL = files.rawFileURL(file.id)
        let data: Data? = rawURL == nil ? files.read(file.id) : nil
        if rawURL == nil && data == nil {
            change(file.id, of: item.nonce) { $0.refused = UploadRefusal.lost.rawValue }
            return .refused(.lost)
        }
        progress[file.id] = 0
        do {
            let onProg: @Sendable (Double) -> Void = { value in
                Task { @MainActor [weak self] in
                    guard let self, self.progress[file.id] != nil else { return }
                    guard value > self.progress[file.id] ?? 0 else { return }
                    self.progress[file.id] = value
                    self.movedAt[item.nonce] = self.clock()
                }
            }
            let arrived: Arrived
            if let rawURL, let uploadFromURL = hooks.uploadFileURL {
                arrived = try await uploadFromURL(item, file, rawURL, onProg)
            } else if let rawURL {
                guard let loaded = try? Data(contentsOf: rawURL) else {
                    change(file.id, of: item.nonce) { $0.refused = UploadRefusal.lost.rawValue }
                    return .refused(.lost)
                }
                arrived = try await hooks.upload(item, file, loaded, onProg)
            } else {
                arrived = try await hooks.upload(item, file, data!, onProg)
            }
            change(file.id, of: item.nonce) { $0.sent = arrived.id; $0.sealed = arrived.sealed; $0.descriptor = arrived.descriptor }
            movedAt[item.nonce] = clock()
            return nil
        } catch let failure as Failure {
            progress[file.id] = 0
            if case .refused(let why) = failure { change(file.id, of: item.nonce) { $0.refused = why.rawValue } }
            return failure
        } catch {
            progress[file.id] = 0
            return .link
        }
    }

    private func hand(_ nonce: String) {
        guard var item = held(nonce), let hooks else { return }
        if let media = item.media, !media.isEmpty {
            item.files = media.compactMap(\.sent)
            item.attachments = media.compactMap { file in file.descriptor.map { $0.saying(alt: file.alt, spoiler: file.spoiler) } }
            let notes = media.compactMap { file in file.sent.map { ($0, FileNote(alt: file.alt, spoiler: file.spoiler)) } }
                .filter { $0.1 != FileNote() }
            item.fileNotes = notes.isEmpty ? nil : Dictionary(notes, uniquingKeysWith: { first, _ in first })
            outbox.add(item)
        }
        let delivery = hooks.deliver(item)
        // Refused at once by the encryption: that was told already.
        guard let now = held(nonce), now.notSent != true else { return }
        switch delivery {
        case .left: leftAt[nonce] = clock()
        case .noConnection: trouble(nonce, .link)
        case .waitsForKeys: withKeys.insert(nonce)
        case .over: break
        }
    }

    // MARK: - Small things

    private func held(_ nonce: String) -> HeldSend? { outbox.items.first { $0.nonce == nonce } }

    private func change(_ file: String, of nonce: String, _ edit: (inout HeldFile) -> Void) {
        guard var item = held(nonce), let index = item.media?.firstIndex(where: { $0.id == file }) else { return }
        edit(&item.media![index])
        outbox.add(item)
    }

    private func trouble(_ nonce: String, _ kind: Trouble.Kind) {
        if troubles[nonce]?.kind != kind { troubles[nonce] = Trouble(kind: kind, since: clock()) }
    }

    private func failed(_ nonce: String, _ kind: Trouble.Kind, quietly: Bool = false) {
        guard held(nonce) != nil else { return }
        trouble(nonce, kind)
        tries[nonce, default: 0] += 1
        next[nonce] = clock().addingTimeInterval(Self.wait(tries: tries[nonce]!, chance: chance()))
        if !quietly { advance() }
    }

    private func forgetTries(_ nonce: String) {
        movedAt[nonce] = nil
        leftAt[nonce] = nil
        withKeys.remove(nonce)
        troubles[nonce] = nil
        tries[nonce] = nil
        next[nonce] = nil
    }

    private func drop(_ file: String) {
        files.forget(file)
        thumbnails[file] = nil
        progress[file] = nil
    }

    private func settleBusy() {
        let busy = !running.isEmpty || !leftAt.isEmpty
        guard busy != wasBusy else { return }
        wasBusy = busy
        hooks?.busy(busy)
    }

    private func tellChanges() {
        var changed = false
        for item in outbox.items where item.editID == nil {
            let now = phase(of: item)
            guard told[item.nonce] != now else { continue }
            if told[item.nonce] != nil || now != .sending { changed = true }
            told[item.nonce] = now
            if now != .sending, now != .keys { hooks?.tell(item, now) }
        }
        if changed { revision += 1 }
    }

    private func keepTicking() {
        guard ticking == nil, outbox.items.contains(where: { $0.editID == nil }) else { return }
        ticking = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self else { return }
                guard self.outbox.items.contains(where: { $0.editID == nil }) else {
                    self.ticking = nil
                    return
                }
                self.advance()
            }
        }
    }
}
