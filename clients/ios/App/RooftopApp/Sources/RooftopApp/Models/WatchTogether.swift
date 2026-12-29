import Foundation

/// Watching together: what a room watches, what is asked of the server, and which links are accepted. The same rules as
/// `shared/watch.ts`: YouTube and Twitch alone, by their official players.
enum WatchProvider: String, Codable, Sendable { case youtube, twitch }
enum WatchKind: String, Codable, Sendable { case live, vod, clip }

/// A video, by its provider and its id there. One can only be made with an id that its provider could have given.
struct WatchVideo: Equatable, Hashable, Sendable {
    let provider: WatchProvider
    /// Of Twitch alone.
    let kind: WatchKind?
    let id: String

    init?(provider: WatchProvider, kind: WatchKind?, id: String) {
        switch provider {
        case .youtube:
            guard WatchLink.isYouTubeID(id) else { return nil }
            self.kind = nil
        case .twitch:
            let what = kind ?? .live
            switch what {
            case .live: guard WatchLink.isTwitchChannel(id) else { return nil }
            case .vod: guard WatchLink.isTwitchVOD(id) else { return nil }
            case .clip: guard WatchLink.isTwitchClip(id) else { return nil }
            }
            self.kind = what
        }
        self.provider = provider
        self.id = id
    }

    /// Its page, for who would rather open it there.
    func page(atSec sec: Int = 0) -> URL {
        switch (provider, kind) {
        case (.twitch, .vod?): return URL(string: "https://www.twitch.tv/videos/\(id)")!
        case (.twitch, .clip?): return URL(string: "https://clips.twitch.tv/\(id)")!
        case (.twitch, _): return URL(string: "https://www.twitch.tv/\(id)")!
        default: return URL(string: "https://www.youtube.com/watch?v=\(id)\(sec > 1 ? "&t=\(sec)s" : "")")!
        }
    }

    var picture: URL? {
        switch (provider, kind) {
        case (.youtube, _): return URL(string: "https://i.ytimg.com/vi/\(id)/hqdefault.jpg")
        case (.twitch, .live?): return URL(string: "https://static-cdn.jtvnw.net/previews-ttv/live_user_\(id)-320x180.jpg")
        default: return nil
        }
    }

    /// Whether it can be paused, moved in, and ends. Never a live, nor a Twitch clip, which the room does not follow.
    func hasTime(live: Bool) -> Bool { !live && kind != .live && kind != .clip }

    fileprivate enum Keys: String, CodingKey { case videoId, provider, kind }

    fileprivate init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        // Without a provider: YouTube, as servers have always said it.
        let named = try c.decodeIfPresent(String.self, forKey: .provider) ?? WatchProvider.youtube.rawValue
        let kind = (try? c.decodeIfPresent(String.self, forKey: .kind)).flatMap { $0 }.flatMap(WatchKind.init)
        guard let provider = WatchProvider(rawValue: named),
              let video = WatchVideo(provider: provider, kind: kind, id: try c.decode(String.self, forKey: .videoId)) else {
            throw DecodingError.dataCorruptedError(forKey: .videoId, in: c, debugDescription: "unknown video")
        }
        self = video
    }
}

struct WatchQueueItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let video: WatchVideo
    let title: String
    let addedBy: String

    private enum CodingKeys: String, CodingKey { case id, title, addedBy }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        video = try WatchVideo(from: decoder)
        title = (try? c.decode(String.self, forKey: .title)) ?? video.id
        addedBy = (try? c.decode(String.self, forKey: .addedBy)) ?? ""
    }
}

public struct WatchState: Decodable, Equatable, Sendable {
    var video: WatchVideo
    var title: String
    var playing: Bool
    /// Where it was at `updatedAt`, in milliseconds.
    var atMs: Double
    var updatedAt: Double
    var live: Bool
    var by: String
    /// Only who leads the room may control it.
    var hostOnly: Bool
    var queue: [WatchQueueItem]

    private enum CodingKeys: String, CodingKey { case title, playing, atMs, updatedAt, live, by, hostOnly, queue }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        video = try WatchVideo(from: decoder)
        title = (try? c.decode(String.self, forKey: .title)) ?? video.id
        playing = (try? c.decode(Bool.self, forKey: .playing)) ?? false
        atMs = (try? c.decode(Double.self, forKey: .atMs)) ?? 0
        updatedAt = (try? c.decode(Double.self, forKey: .updatedAt)) ?? 0
        live = (try? c.decode(Bool.self, forKey: .live)) ?? false
        by = (try? c.decode(String.self, forKey: .by)) ?? ""
        hostOnly = (try? c.decode(Bool.self, forKey: .hostOnly)) ?? false
        queue = ((try? c.decode([Kept].self, forKey: .queue)) ?? []).compactMap(\.item)
    }

    /// One that cannot be read does not take the others with it.
    private struct Kept: Decodable {
        let item: WatchQueueItem?
        init(from decoder: Decoder) throws { item = try? WatchQueueItem(from: decoder) }
    }

    /// Where the room is, in milliseconds.
    func positionMs(at now: Double) -> Double {
        if live { return 0 }
        let base = max(0, atMs.rounded(.down))
        return playing ? base + max(0, (now - updatedAt).rounded(.down)) : base
    }

    /// `1:02:03`, or `2:03` under an hour.
    static func clock(_ ms: Double) -> String {
        let total = Int(max(0, ms / 1000))
        let (h, m, s) = (total / 3600, total % 3600 / 60, total % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}

/// What is asked of the server.
enum WatchOp: Equatable, Sendable {
    case start(WatchTarget)
    case queueAdd(WatchTarget)
    case queueRemove(String)
    case play(atMs: Int)
    case pause(atMs: Int)
    case seek(atMs: Int)
    /// With the video that ended, so that several phones saying it skip one alone.
    case next(ended: String?)
    case stop
    case policy(hostOnly: Bool)

    func message(channel: String) -> [String: Any] {
        var out: [String: Any] = ["t": "watch", "channel": channel]
        func name(_ target: WatchTarget) {
            out["videoId"] = target.video.id
            if target.video.provider == .twitch {
                out["provider"] = target.video.provider.rawValue
                out["kind"] = target.video.kind?.rawValue
            }
            out["title"] = target.title
            if target.live { out["live"] = true }
        }
        switch self {
        case .start(let target): out["op"] = "start"; name(target)
        case .queueAdd(let target): out["op"] = "queue_add"; name(target)
        case .queueRemove(let id): out["op"] = "queue_remove"; out["itemId"] = id
        case .play(let at): out["op"] = "play"; out["atMs"] = at
        case .pause(let at): out["op"] = "pause"; out["atMs"] = at
        case .seek(let at): out["op"] = "seek"; out["atMs"] = at
        case .next(let ended): out["op"] = "next"; out["videoId"] = ended
        case .stop: out["op"] = "stop"
        case .policy(let hostOnly): out["op"] = "policy"; out["hostOnly"] = hostOnly
        }
        return out
    }
}

/// What a pasted link points at.
struct WatchTarget: Equatable, Sendable {
    let video: WatchVideo
    /// Nil for YouTube: the server finds it.
    var title: String?
    var live = false
}

/// The links that are accepted, and no other: `parseWatchTarget` of `shared/watch.ts`.
enum WatchLink {
    private static let reserved: Set<String> = [
        "directory", "downloads", "settings", "p", "search", "videos", "clip", "clips", "jobs", "turbo",
        "prime", "bits", "wallet", "subscriptions", "inventory", "drops", "friends", "messages", "login",
        "signup", "moderator", "popout", "embed", "u", "team", "communities", "collections", "store",
    ]

    private static func only(_ s: String, _ length: ClosedRange<Int>, _ ok: (UInt8) -> Bool) -> Bool {
        length.contains(s.utf8.count) && s.utf8.allSatisfy(ok)
    }
    private static func digit(_ b: UInt8) -> Bool { (48...57).contains(b) }
    private static func lower(_ b: UInt8) -> Bool { (97...122).contains(b) }
    private static func word(_ b: UInt8) -> Bool { digit(b) || lower(b) || (65...90).contains(b) || b == 95 || b == 45 }

    static func isYouTubeID(_ s: String) -> Bool { only(s, 11...11, word) }
    static func isTwitchChannel(_ s: String) -> Bool { only(s, 2...32) { digit($0) || lower($0) || $0 == 95 } && !reserved.contains(s) }
    static func isTwitchVOD(_ s: String) -> Bool { only(s, 5...15, digit) }
    static func isTwitchClip(_ s: String) -> Bool { only(s, 4...120, word) }

    static func target(_ raw: String) -> WatchTarget? {
        if let twitch = twitch(raw) { return twitch }
        return youTubeID(raw).flatMap { WatchVideo(provider: .youtube, kind: nil, id: $0) }.map { WatchTarget(video: $0) }
    }

    /// A link, with or without `https://`.
    private static func address(_ raw: String) -> (host: String, path: [String], query: [URLQueryItem])? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, s.utf16.count <= 512 else { return nil }
        let schemed = s.lowercased().hasPrefix("https://") || s.lowercased().hasPrefix("http://")
        guard let url = URLComponents(string: schemed ? s : "https://\(s)"), var host = url.host?.lowercased() else { return nil }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return (host, url.percentEncodedPath.split(separator: "/").map(String.init), url.queryItems ?? [])
    }

    private static func twitch(_ raw: String) -> WatchTarget? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        func live(_ named: String) -> WatchTarget? {
            WatchVideo(provider: .twitch, kind: .live, id: named.lowercased()).map { WatchTarget(video: $0, title: "\(named) · Twitch", live: true) }
        }
        if s.lowercased().hasPrefix("twitch:") {
            var named = s.dropFirst("twitch:".count)
            for _ in 0..<2 where named.first == "/" { named.removeFirst() }
            if named.first == "@" { named.removeFirst() }
            return live(String(named))
        }
        guard let link = address(s) else { return nil }
        let path = link.path
        let site = link.host == "twitch.tv" || link.host == "m.twitch.tv"
        if link.host == "clips.twitch.tv" || (site && path.count > 2 && path[1] == "clip") {
            guard let slug = site ? path[2] : path.first, let video = WatchVideo(provider: .twitch, kind: .clip, id: slug) else { return nil }
            let channel = site ? path[0].lowercased() : ""
            return WatchTarget(video: video, title: isTwitchChannel(channel) ? "\(channel) · Clip Twitch" : "Clip Twitch")
        }
        guard site, let first = path.first else { return nil }
        if first == "videos", path.count > 1, let video = WatchVideo(provider: .twitch, kind: .vod, id: path[1]) {
            return WatchTarget(video: video, title: "Twitch VOD #\(video.id)")
        }
        return live(first)
    }

    private static func youTubeHost(_ host: String) -> String { host.hasPrefix("m.") ? String(host.dropFirst(2)) : host }
    private static let youTubeHosts: Set<String> = ["youtube.com", "music.youtube.com", "youtube-nocookie.com"]

    static func youTubeID(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if isYouTubeID(s) { return s }
        guard let link = address(s) else { return nil }
        let host = youTubeHost(link.host)
        if host == "youtu.be" { return link.path.first.flatMap { isYouTubeID($0) ? $0 : nil } }
        guard youTubeHosts.contains(host) else { return nil }
        if let v = link.query.first(where: { $0.name == "v" })?.value, isYouTubeID(v) { return v }
        guard link.path.count >= 2, ["embed", "live", "shorts", "v"].contains(link.path[0]), isYouTubeID(link.path[1]) else { return nil }
        return link.path[1]
    }
}

/// The addresses of the official players, and the size below which each must not be shown.
enum WatchEmbed {
    /// Twitch only plays for a site it is told the name of, YouTube asks who shows it: the app's own site.
    static let parent = "rooftop.gg"
    static let origin = "https://\(parent)"

    static func fits(_ provider: WatchProvider, width: Double, height: Double) -> Bool {
        provider == .twitch ? width >= 400 && height >= 300 : width >= 200 && height >= 200
    }

    private static func url(_ base: String, _ query: [(String, String)]) -> URL {
        var parts = URLComponents(string: base)!
        parts.queryItems = query.map(URLQueryItem.init)
        return parts.url!
    }

    /// `fs=0`: its own full screen would leave the page, and pause for the whole room on the way back. The app has one.
    static func youTube(_ id: String, startSec: Int, playing: Bool, muted: Bool, mainHost: Bool) -> URL {
        var query = [("enablejsapi", "1"), ("rel", "0"), ("modestbranding", "1"), ("playsinline", "1"), ("fs", "0")]
        if playing { query.append(("autoplay", "1")) }
        if muted { query.append(("mute", "1")) }
        if startSec > 0 { query.append(("start", "\(startSec)")) }
        query.append(("origin", origin))
        return url("https://\(mainHost ? "www.youtube.com" : "www.youtube-nocookie.com")/embed/\(id)", query)
    }

    /// Twitch's plain frame: clips, and the others when its player's script could not load.
    static func twitch(_ video: WatchVideo, startSec: Int, playing: Bool, muted: Bool) -> URL {
        if video.kind == .clip {
            return url("https://clips.twitch.tv/embed", [("clip", video.id), ("parent", parent), ("autoplay", "true")])
        }
        var query = [(video.kind == .vod ? "video" : "channel", video.id), ("parent", parent), ("autoplay", "\(video.kind != .vod || playing)"), ("muted", "\(muted)")]
        if video.kind == .vod, startSec > 1 { query.append(("time", time(startSec))) }
        return url("https://player.twitch.tv/", query)
    }

    static func chat(_ channel: String) -> URL { URL(string: "https://www.twitch.tv/embed/\(channel)/chat?parent=\(parent)&darkpopout")! }

    static func time(_ sec: Int) -> String {
        let s = min(max(sec, 0), 86_400)
        return "\(s / 3600)h\(s % 3600 / 60)m\(s % 60)s"
    }
}
