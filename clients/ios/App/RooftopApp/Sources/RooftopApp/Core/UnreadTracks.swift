import Foundation

/// What reaches us and cannot be read, track by track (on the desktop: `room/unread.rs`).
///
/// The media library speaks only when the reading of a track changes. When the last thing someone sent before going quiet
/// came just ahead of its key, nothing follows to say that the key is good now. So what failed is unreadable only while
/// more of it arrives.
@MainActor
final class UnreadTracks {
    enum Look: Equatable {
        /// Stopped, or no longer listened to.
        case gone
        /// No telling right now whether more of it arrives.
        case unknown
        /// All that ever arrived of it.
        case arrived(UInt64)
    }

    private struct Unread {
        let who: String
        var since: TimeInterval
        var bytes: UInt64?
        var quiet = false
    }

    /// Nothing more of it for this long: quiet, not unreadable.
    private static let quietAfter: TimeInterval = 2

    private let look: (_ who: String, _ sid: String) -> Look
    /// Whether all that arrives of someone can be read.
    private let heard: (_ who: String, _ ok: Bool) -> Void
    private var tracks: [String: Unread] = [:]
    private var watch: Task<Void, Never>?

    init(look: @escaping (String, String) -> Look, heard: @escaping (String, Bool) -> Void) {
        self.look = look
        self.heard = heard
    }

    deinit { watch?.cancel() }

    func changed(_ who: String, _ sid: String, readable: Bool, at now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        if readable {
            tracks[sid] = nil
        } else {
            var track = tracks[sid] ?? Unread(who: who, since: now)
            track.since = now
            track.quiet = false
            tracks[sid] = track
            lookEachSecond()
        }
        tell(who)
    }

    func close() {
        watch?.cancel()
        watch = nil
        tracks.removeAll()
    }

    /// Of what could not be read, does more arrive?
    func lookAgain(at now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        for (sid, was) in tracks {
            var track = was
            let seen = look(was.who, sid)
            switch seen {
            case .gone:
                tracks[sid] = nil
            case .unknown:
                continue
            case .arrived(let bytes):
                if let before = track.bytes {
                    if bytes > before {
                        track.since = now
                        track.quiet = false
                    } else if now - track.since >= Self.quietAfter {
                        track.quiet = true
                    }
                } else {
                    // The first look only says where to count from.
                    track.since = now
                }
                track.bytes = bytes
                tracks[sid] = track
            }
            if seen == .gone || track.quiet != was.quiet { tell(was.who) }
        }
    }

    private func tell(_ who: String) {
        heard(who, !tracks.values.contains { $0.who == who && !$0.quiet })
    }

    private func lookEachSecond() {
        guard watch == nil else { return }
        watch = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                self.lookAgain()
                if self.tracks.isEmpty {
                    self.watch = nil
                    return
                }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }
}
