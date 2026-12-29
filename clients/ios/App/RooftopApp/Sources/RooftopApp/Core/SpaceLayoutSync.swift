import Foundation

/// The order and folders of the servers as this phone keeps them, for one account. `at`: the account's version they come
/// from. `changed`: something was changed here that the account has not confirmed. `openFolders`: those open, on this phone alone.
public struct KeptSpaceLayout: Codable, Equatable, Sendable {
    public var account: String
    public var order: [String] = []
    public var folders: [SpaceFolder] = []
    public var at: Int64 = 0
    public var changed = false
    public var openFolders: [String] = []

    public init(account: String = "") {
        self.account = account
    }

    fileprivate mutating func take(order: [String], folders: [SpaceFolder], at: Int64, changed: Bool) {
        self.order = order
        self.folders = folders
        self.at = at
        self.changed = changed
        openFolders = openFolders.filter { id in folders.contains { $0.id == id } }
    }
}

/// Keeps the servers' order and folders the same on every device of the account. Only what the person changes is sent.
@MainActor
final class SpaceLayoutSync {
    private(set) var kept = KeptSpaceLayout()

    private let load: @MainActor (String) -> KeptSpaceLayout
    private let save: @MainActor (KeptSpaceLayout?) -> Void
    private let send: @MainActor ([String], [SpaceFolder]) -> Void
    private let sendOrder: @MainActor ([String]) -> Void
    private let sendAfter: UInt64
    private var connected = false
    /// The server of this connection keeps folders; an older one keeps the order alone, and the folders stay here.
    private var keepsFolders = false
    private var waiting: Task<Void, Never>?

    /// `save` gets each new state, nil once signed out.
    init(
        sendAfter: UInt64 = 500_000_000,
        load: @escaping @MainActor (String) -> KeptSpaceLayout,
        save: @escaping @MainActor (KeptSpaceLayout?) -> Void,
        send: @escaping @MainActor ([String], [SpaceFolder]) -> Void,
        sendOrder: @escaping @MainActor ([String]) -> Void
    ) {
        self.sendAfter = sendAfter
        self.load = load
        self.save = save
        self.send = send
        self.sendOrder = sendOrder
    }

    private func keep(_ next: KeptSpaceLayout) {
        kept = next
        save(next)
    }

    private func stopWaiting() {
        waiting?.cancel()
        waiting = nil
    }

    /// `order`: the account's, from a server that does not keep folders.
    func welcome(account: String, sent: SpaceLayout?, order: [String]) {
        stopWaiting()
        connected = true
        keepsFolders = sent != nil
        var next = kept.account == account ? kept : load(account)
        guard let sent else {
            if !order.isEmpty { next.order = order }
            keep(next)
            if order.isEmpty && !next.order.isEmpty {
                let clean = AddServer.stripCustomSlugs(order: next.order, folders: next.folders)
                if !clean.order.isEmpty { sendOrder(clean.order) }
            }
            return
        }
        let what = SpaceFolders.sync(
            ownAt: next.at, changed: next.changed, at: sent.at, ordered: !sent.order.isEmpty,
            welcome: true, order: !next.order.isEmpty, folders: !next.folders.isEmpty
        )
        switch what {
        case .take:
            next.take(order: sent.order, folders: sent.folders, at: sent.at, changed: false)
            keep(next)
        case .keep:
            keep(next)
        case .send, .join:
            if what == .join { next.order = sent.order }
            next.at = sent.at
            next.changed = true
            keep(next)
            let clean = AddServer.stripCustomSlugs(order: next.order, folders: next.folders)
            send(clean.order, clean.folders)
        }
    }

    /// The account's order changed on a server that does not keep folders; the others say it with the folders.
    func ordered(_ order: [String]) {
        guard connected, !keepsFolders, !order.isEmpty, waiting == nil else { return }
        var next = kept
        next.order = order
        keep(next)
    }

    func received(_ sent: SpaceLayout) {
        guard !kept.account.isEmpty,
              SpaceFolders.sync(ownAt: kept.at, changed: kept.changed, at: sent.at, ordered: true, welcome: false, order: true, folders: true) == .take else { return }
        var next = kept
        if waiting != nil {
            // A change still waiting to be sent is the last one: it stays on screen and follows in a moment.
            next.at = sent.at
        } else {
            next.take(order: sent.order, folders: sent.folders, at: sent.at, changed: false)
        }
        keep(next)
    }

    func disconnected() {
        connected = false
    }

    /// What the person made of the list. Nothing can be changed before the servers are known.
    func change(_ items: [SpaceRailItem]) {
        guard !kept.account.isEmpty else { return }
        var next = kept
        let all = SpaceFolders.keepHidden(items, order: kept.order, folders: kept.folders)
        next.take(order: all.flatMap(\.slugs), folders: all.compactMap(\.folder), at: kept.at, changed: true)
        keep(next)
        stopWaiting()
        let delay = sendAfter
        waiting = Task { [weak self] in
            try? await Task.sleep(nanoseconds: delay)
            guard !Task.isCancelled, let self else { return }
            self.waiting = nil
            // Offline, it goes with the next welcome instead.
            guard self.connected else { return }
            let clean = AddServer.stripCustomSlugs(order: self.kept.order, folders: self.kept.folders)
            if self.keepsFolders {
                self.send(clean.order, clean.folders)
            } else {
                self.sendOrder(clean.order)
            }
        }
    }

    func toggle(_ id: String) {
        guard !kept.account.isEmpty else { return }
        var next = kept
        if next.openFolders.contains(id) {
            next.openFolders.removeAll { $0 == id }
        } else {
            next.openFolders.append(id)
        }
        keep(next)
    }

    func clear() {
        stopWaiting()
        connected = false
        kept = KeptSpaceLayout()
        save(nil)
    }
}
