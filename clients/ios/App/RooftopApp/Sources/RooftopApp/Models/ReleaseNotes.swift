import Foundation

public struct ReleaseNoteSection: Codable, Equatable, Sendable {
    public let title: String?
    public let new: [String]?
    public let better: [String]?
    public let fixed: [String]?

    public init(title: String? = nil, new: [String]? = nil, better: [String]? = nil, fixed: [String]? = nil) {
        self.title = title
        self.new = new
        self.better = better
        self.fixed = fixed
    }

    public var isEmpty: Bool {
        (new?.isEmpty ?? true) && (better?.isEmpty ?? true) && (fixed?.isEmpty ?? true)
    }
}

public struct ReleaseNoteEntry: Codable, Identifiable, Equatable, Sendable {
    public var id: String { version }
    public let version: String
    public let date: String
    public var at: String? = nil
    public let fr: ReleaseNoteSection
    public let en: ReleaseNoteSection
    /// Additional localized sections (`es`, `es-419`, `pt`, `pt-PT`, `de`, `ja`, `zh-CN`, `zh-TW`, `ar`).
    public var i18n: [String: ReleaseNoteSection]? = nil
    /// Which apps each line is about, line for line with `fr` and `en` (`shared/notes.ts` `Release.on`).
    public var on: ReleaseNoteSection? = nil

    public init(
        version: String,
        date: String,
        at: String? = nil,
        fr: ReleaseNoteSection,
        en: ReleaseNoteSection,
        i18n: [String: ReleaseNoteSection]? = nil,
        on: ReleaseNoteSection? = nil
    ) {
        self.version = version
        self.date = date
        self.at = at
        self.fr = fr
        self.en = en
        self.i18n = i18n
        self.on = on
    }

    /// Does this app have what this version changed? The list is the newest one, and the store is often behind it.
    func isHere(_ app: String = RooftopConfig.appVersionString) -> Bool {
        func number(_ version: String) -> Int? { version.split(separator: ".").first.flatMap { Int($0) } }
        guard let own = number(app), let note = number(version) else { return true }
        return note <= own
    }

    /// The lines about this app only, nil when there is none: the other apps' are on the site.
    func forThisApp() -> ReleaseNoteEntry? {
        func keep(_ lines: [String]?, _ on: [String]?) -> [String]? {
            lines?.enumerated().filter { at, _ in
                guard let on, at < on.count else { return true }
                return on[at].split(separator: " ").contains { ["all", "phones", "ios"].contains($0) }
            }.map(\.element)
        }
        func mine(_ said: ReleaseNoteSection) -> ReleaseNoteSection {
            ReleaseNoteSection(
                title: said.title,
                new: keep(said.new, on?.new),
                better: keep(said.better, on?.better),
                fixed: keep(said.fixed, on?.fixed)
            )
        }
        let filteredI18n = i18n?.mapValues { mine($0) }
        let own = ReleaseNoteEntry(
            version: version,
            date: date,
            at: at,
            fr: mine(fr),
            en: mine(en),
            i18n: filteredI18n
        )
        let count = [own.en.new, own.en.better, own.en.fixed].reduce(0) { $0 + ($1?.count ?? 0) }
        return count > 0 ? own : nil
    }

    public func localized(for lang: RooftopLang) -> ReleaseNoteSection {
        if lang == .fr { return fr }
        if lang == .en { return en }
        if let mapped = i18n?[lang.rawValue], !mapped.isEmpty { return mapped }
        if lang == .es419, let mapped = i18n?["es"], !mapped.isEmpty { return mapped }
        return en
    }
}

public enum ReleaseNotesCatalog {
    /// No stale hardcoded fallback: offline launches read the last cached `notes.json` or show an honest retry state.
    public static let bundled: [ReleaseNoteEntry] = []

    private static var cacheFileURL: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("rooftop-notes-cache.json")
    }

    public static func decodeEntries(from data: Data, appVersion: String = RooftopConfig.appVersionString) -> [ReleaseNoteEntry] {
        if let list = try? JSONDecoder().decode([ReleaseNoteEntry].self, from: data)
            .compactMap({ $0.isHere(appVersion) ? $0.forThisApp() : nil }),
           !list.isEmpty
        {
            return Array(list.prefix(30))
        }
        struct Envelope: Decodable { let releases: [ReleaseNoteEntry]? }
        if let env = try? JSONDecoder().decode(Envelope.self, from: data),
           let list = env.releases?.compactMap({ $0.isHere(appVersion) ? $0.forThisApp() : nil }),
           !list.isEmpty
        {
            return Array(list.prefix(30))
        }
        return []
    }

    public static func loadCached(appVersion: String = RooftopConfig.appVersionString) -> [ReleaseNoteEntry] {
        guard let url = cacheFileURL, let data = try? Data(contentsOf: url) else {
            return []
        }
        return decodeEntries(from: data, appVersion: appVersion)
    }

    private static func saveCached(_ data: Data) {
        guard let url = cacheFileURL else { return }
        try? data.write(to: url, options: .atomic)
    }

    /// True only when `entries` has at least one iOS-visible note strictly newer than `prevSeen` and `<= current`.
    public static func hasUnseenNotes(
        _ entries: [ReleaseNoteEntry],
        since prevSeen: String,
        upTo current: String = RooftopConfig.appVersionString
    ) -> Bool {
        func major(_ v: String) -> Int? { v.split(separator: ".").first.flatMap { Int($0) } }
        guard let prevNum = major(prevSeen), let curNum = major(current), curNum > prevNum else {
            return false
        }
        return entries.contains { entry in
            guard let n = major(entry.version) else { return false }
            return n > prevNum && n <= curNum && (!entry.en.isEmpty || !entry.fr.isEmpty)
        }
    }

    /// Fetches the single-source `notes.json` from `dl.rooftop.gg`, persisting to local cache for offline use.
    public static func fetchLatest(session: URLSession = .shared) async -> [ReleaseNoteEntry] {
        let stamp = Int(Date().timeIntervalSince1970)
        guard let url = URL(string: "\(RooftopConfig.downloadsURL)/notes.json?at=\(stamp)") else {
            return loadCached()
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                return loadCached()
            }
            let decoded = decodeEntries(from: data)
            if !decoded.isEmpty {
                saveCached(data)
                return decoded
            }
        } catch {
            // Fall back cleanly to cached notes.
        }
        return loadCached()
    }
}
