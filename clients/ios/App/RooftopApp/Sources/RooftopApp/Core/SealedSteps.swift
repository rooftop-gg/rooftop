import Foundation

/// When our microphone, camera and screen may really be sent. The library announces a track, then puts its encryption in place:
/// what passes in between would reach the server in clear. So a source leaves hushed or black, and opens only once each
/// of its tracks is said encrypted, and while its owner still wants it.
struct SealedSteps {
    enum Source: CaseIterable, Sendable { case microphone, camera, screen }

    private struct Line {
        var wanted = false
        var opening = false
        var live: Set<String> = []
        var sealed: Set<String> = []
        /// Those whose encryption said that it does not work.
        var refused: Set<String> = []
    }

    private var lines: [Source: Line] = [:]
    /// Tracks of before a full cut, or taken back: what is said of them late counts for nothing.
    private(set) var gone: Set<String> = []
    /// The way to the media server is cut.
    private(set) var cut = false
    /// Nothing sent before the cut survives it: all is published anew once the way is found.
    private(set) var anew = false
    private var cuts = 0
    /// The call goes without encryption, and shows it.
    var inClear = false

    private subscript(_ source: Source) -> Line {
        get { lines[source] ?? Line() }
        set { lines[source] = newValue }
    }

    func wanted(_ source: Source) -> Bool { self[source].wanted }
    mutating func wants(_ source: Source, _ on: Bool) { self[source].wanted = on }

    /// Takes the turn to open `source`. False while another has it, or without a way to publish it: it is asked again
    /// then. A track that a short cut leaves in place needs no publishing.
    mutating func begins(_ source: Source) -> Bool {
        guard !self[source].opening, !cut || (!anew && !self[source].live.isEmpty) else { return false }
        self[source].opening = true
        return true
    }

    /// Takes the same turn to take back `source`, no longer wanted: nobody opens a track that is leaving. Its turn over
    /// (`ended`), whoever wants it again starts from a new track, black until it is said encrypted.
    mutating func closes(_ source: Source) -> Bool {
        guard !self[source].wanted, !self[source].opening, !cut, !self[source].live.isEmpty else { return false }
        self[source].opening = true
        return true
    }

    /// Gives the other tracks of `source`, which have to go: the one just opened stays, whichever was announced first.
    @discardableResult
    mutating func ended(_ source: Source, _ id: String?) -> Set<String> {
        self[source].opening = false
        if let id { published(source, id) }
        let live = self[source].live
        return live.subtracting([id.flatMap { live.contains($0) ? $0 : nil } ?? live.min()].compactMap { $0 })
    }

    /// True for a second track of the same source, which has to go. While one is opening, `ended` tells which. So does a
    /// screen no longer wanted: after a full cut the library sends it again by itself, maybe once it was stopped.
    @discardableResult
    mutating func published(_ source: Source, _ id: String) -> Bool {
        guard !gone.contains(id), self[source].live.insert(id).inserted else { return false }
        return !self[source].opening && (self[source].live.count > 1 || (source == .screen && !self[source].wanted))
    }

    mutating func unpublished(_ source: Source, _ id: String) {
        gone.insert(id)
        self[source].live.remove(id)
        self[source].sealed.remove(id)
        self[source].refused.remove(id)
    }

    mutating func sealed(_ source: Source, _ id: String, _ works: Bool) {
        guard !gone.contains(id) else { return }
        if works {
            self[source].sealed.insert(id)
            self[source].refused.remove(id)
        } else {
            self[source].sealed.remove(id)
            self[source].refused.insert(id)
        }
    }

    func refused(_ source: Source) -> Bool { !self[source].live.isDisjoint(with: self[source].refused) }

    /// `all`: nothing of what was sent survives, everything is published anew. Gives what `found` has to say it answers.
    @discardableResult
    mutating func lost(all: Bool) -> Int {
        cut = true
        cuts += 1
        guard all else { return cuts }
        anew = true
        for source in Source.allCases {
            gone.formUnion(self[source].live)
            self[source].live = []
            self[source].sealed = []
            self[source].refused = []
        }
        return cuts
    }

    /// False when the way was cut again since `loss`.
    mutating func found(_ loss: Int) -> Bool {
        guard loss == cuts else { return false }
        cut = false
        anew = false
        return true
    }

    /// A short cut does not shut what is open: its tracks keep their encryption.
    func opens(_ source: Source) -> Bool {
        let line = self[source]
        guard line.wanted else { return false }
        return inClear || (!line.opening && !line.live.isEmpty && line.live.isSubset(of: line.sealed))
    }
}

/// How long a source wanted has stayed shut, asked ten times a second. As long as nothing can leave, the connection is
/// only slow. The encryption is late only from when something does leave.
struct SealedWait {
    enum Said: Sendable { case slow, never }
    static let long = 80

    private var still = 0
    private var leaving = 0

    mutating func tick(leaves: Bool, cut: Bool) -> Said? {
        guard leaves, !cut else {
            leaving = 0
            still += 1
            return still == Self.long ? .slow : nil
        }
        leaving += 1
        return leaving == Self.long ? .never : nil
    }
}
