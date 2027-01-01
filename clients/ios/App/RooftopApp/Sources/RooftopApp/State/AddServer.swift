import CryptoKit
import Foundation

/// A bookmarked third-party standalone Rooftop server kept locally on this device (never synced to `rooftop.gg`).
public struct SavedCustomServer: Codable, Equatable, Sendable {
    public let url: String
    public var name: String
    public var icon: String?
    public var invite: String?
    public var password: String?
    /// Its own session, from its own accounts: never the one of rooftop.gg, and never sent anywhere but there.
    public var accountCookie: String?
    /// One's handle on it.
    public var accountName: String?
    public var addedAtMs: Int64

    public var slug: String { AddServer.customSpaceSlug(for: url) }

    public init(
        url: String,
        name: String,
        icon: String? = nil,
        invite: String? = nil,
        password: String? = nil,
        accountCookie: String? = nil,
        accountName: String? = nil,
        addedAtMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) {
        self.url = url
        self.name = name
        self.icon = icon
        self.invite = invite
        self.password = password
        self.accountCookie = accountCookie
        self.accountName = accountName
        self.addedAtMs = addedAtMs
    }
}

/// How one signs in to a self-hosted server: `auth` of its `/api/info`, with the desktop's defaults for what it leaves out.
public struct SelfHostAuthMethods: Equatable, Sendable {
    public var emailCode = true
    public var emailPassword = true
    public var passkey = true
    /// Whether it can send a mail at all.
    public var emailCodeReady = false

    public init(emailCode: Bool = true, emailPassword: Bool = true, passkey: Bool = true, emailCodeReady: Bool = false) {
        self.emailCode = emailCode
        self.emailPassword = emailPassword
        self.passkey = passkey
        self.emailCodeReady = emailCodeReady
    }
}

/// Verified metadata returned by `GET /api/info` on a standalone self-hosted Rooftop server.
public struct SelfHostProbe: Equatable, Sendable {
    public let name: String
    public let icon: String?
    public let password: Bool
    public let access: String?
    public let auth: SelfHostAuthMethods

    public init(name: String, icon: String? = nil, password: Bool = false, access: String? = nil, auth: SelfHostAuthMethods = .init()) {
        self.name = name
        self.icon = icon
        self.password = password
        self.access = access
        self.auth = auth
    }
}

/// The rules of the page that adds a server, the same as Android's (`core/model/AddServer.kt`).
enum AddServer {
    /// Rooftop's own server, whose slug never changes.
    static let official = "hub"
    /// How many public servers show before « Show all » (`DIRECTORY_FEW` in `shared/spaces.ts`).
    static let few = 3
    /// Hard cap on locally saved self-hosted servers (matches Desktop Rust `CUSTOM_SERVERS_MAX`).
    static let customServersMax = 32
    /// Rail slug prefix for locally saved third-party self-hosted servers (never synced to `rooftop.gg`).
    static let customSpaceSlugPrefix = "ext:"
    /// Maximum `/api/info` response body read from an untrusted third-party server.
    static let probeMaxBytes = 64 * 1024

    static func isCustomSpaceSlug(_ slug: String) -> Bool {
        slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix(customSpaceSlugPrefix)
    }

    /// Canonical `scheme://host[:port]` for a self-hosted server (HTTPS remote, HTTP loopback only, no credentials).
    static func canonicalCustomServerURL(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { return nil }
        let hasScheme = trimmed.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*://", options: .regularExpression) != nil
        guard let url = URLComponents(string: hasScheme ? trimmed : "https://\(trimmed)"),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              url.user == nil, url.password == nil,
              let rawHost = url.host?.lowercased(), !rawHost.isEmpty else { return nil }
        let isLocal = rawHost == "localhost" || rawHost == "127.0.0.1" || rawHost == "::1" || rawHost == "[::1]" || rawHost.hasSuffix(".localhost")
        if scheme == "http" && !isLocal { return nil }
        if !isLocal && (!rawHost.contains(".") || rawHost.hasPrefix(".") || rawHost.hasSuffix(".")) { return nil }
        if !rawHost.contains(":"), rawHost.range(of: "^[a-z0-9.-]+$", options: .regularExpression) == nil { return nil }
        let hostText = rawHost.contains(":") && !rawHost.hasPrefix("[") ? "[\(rawHost)]" : rawHost
        let portPart: String
        if let port = url.port, !((scheme == "https" && port == 443) || (scheme == "http" && port == 80)) {
            portPart = ":\(port)"
        } else {
            portPart = ""
        }
        return "\(scheme)://\(hostText)\(portPart)"
    }

    /// Deterministic local rail slug `ext:<16-hex>` derived from SHA-256 of canonical server URL (matches Desktop Rust).
    static func customSpaceSlug(for rawURL: String) -> String {
        let canonical = canonicalCustomServerURL(rawURL) ?? rawURL.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let digest = SHA256.hash(data: Data(canonical.utf8))
        let hex = digest.prefix(8).map { String(format: "%02x", $0) }.joined()
        return "\(customSpaceSlugPrefix)\(hex)"
    }

    /// Concise `host[:port]` subtitle for menus and accessibility labels.
    static func customServerHost(_ rawURL: String) -> String {
        guard let comps = URLComponents(string: rawURL), let host = comps.host?.lowercased(), !host.isEmpty else {
            return rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let hostText = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        let scheme = comps.scheme?.lowercased() ?? "https"
        if let port = comps.port, !((scheme == "https" && port == 443) || (scheme == "http" && port == 80)) {
            return "\(hostText):\(port)"
        }
        return hostText
    }

    /// Deduplicates, canonicalizes, and caps locally saved self-hosted servers (evicting oldest entries past 32).
    static func normalizeCustomServers(_ list: [SavedCustomServer]) -> [SavedCustomServer] {
        var byURL: [String: SavedCustomServer] = [:]
        for item in list {
            guard let canonical = canonicalCustomServerURL(item.url) else { continue }
            let clean = SavedCustomServer(
                url: canonical,
                name: item.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? customServerHost(canonical) : item.name.trimmingCharacters(in: .whitespacesAndNewlines),
                icon: item.icon?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
                invite: item.invite?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
                password: item.password?.isEmpty == false ? item.password : nil,
                accountCookie: item.accountCookie?.isEmpty == false ? item.accountCookie : nil,
                accountName: item.accountName?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
                addedAtMs: item.addedAtMs
            )
            if let prev = byURL[canonical], prev.addedAtMs > clean.addedAtMs { continue }
            byURL[canonical] = clean
        }
        var out = Array(byURL.values)
        out.sort { ($0.addedAtMs, $0.url) < ($1.addedAtMs, $1.url) }
        if out.count > customServersMax {
            out.removeFirst(out.count - customServersMax)
        }
        return out
    }

    /// Strips locally bookmarked `ext:` custom slugs so they never leak into `rooftop.gg` Home SpaceLayout sync.
    static func stripCustomSlugs(order: [String], folders: [SpaceFolder]) -> (order: [String], folders: [SpaceFolder]) {
        let cleanOrder = order.filter { !isCustomSpaceSlug($0) }
        let cleanFolders = folders.compactMap { folder -> SpaceFolder? in
            let kept = folder.slugs.filter { !isCustomSpaceSlug($0) }
            guard !kept.isEmpty else { return nil }
            var copy = folder
            copy.slugs = kept
            return copy
        }
        return (cleanOrder, cleanFolders)
    }

    /// The name of the server a voice room in one tap makes (`quickVoiceRoomName` in `shared/spaces.ts`).
    static func quickVoiceRoomName(_ displayName: String, french: Bool, maxLen: Int = ServerText.nameMax) -> String {
        let usual = french ? "Mon salon" : "My room"
        let plain = String(String.UnicodeScalarView(displayName.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7F ? " " : $0 }))
        let name = plain.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !name.isEmpty else { return usual }
        let whole = french ? "Salon de \(name)" : "\(name)'s room"
        guard whole.unicodeScalars.count > maxLen else { return whole }
        let cut = String(String.UnicodeScalarView(whole.unicodeScalars.prefix(maxLen))).trimmingCharacters(in: .whitespacesAndNewlines)
        return cut.isEmpty ? usual : cut
    }

    /// The server a voice room in one tap opens again rather than making another: one's own, never the official one.
    static func ownedToReuse(_ spaces: [SpaceEntry]) -> SpaceEntry? {
        spaces.first { $0.owner == true && !$0.slug.isEmpty && $0.slug.lowercased() != official }
    }

    /// The room it opens: the first voice room that is not the away room.
    static func firstVoiceRoom(_ channels: [Channel], _ info: ServerInfo) -> Channel? {
        channels.filter { $0.isVoice && !$0.isAway(info) }.min { $0.position < $1.position }
    }

    /// The servers one is in, by slug. The official one is told apart: it is everyone's until they leave it.
    static func mine(_ spaces: [SpaceEntry], leftOfficial: Bool) -> Set<String> {
        Set(spaces.map { $0.slug.lowercased() }).union(leftOfficial ? [] : [official])
    }

    /// What « Discover » shows (`directoryShown` in `shared/spaces.ts`): without a search, the servers one is not in yet, the
    /// official one first, a few of them; with one, every match. The order is the server's, the liveliest first.
    static func shown(_ places: [PublicPlace], mine: Set<String>, searching: Bool, all: Bool) -> (rows: [PublicPlace], more: Bool) {
        if searching { return (places, false) }
        let left = places.filter { !mine.contains($0.slug.lowercased()) }
        let sorted = left.filter { $0.slug == official } + left.filter { $0.slug != official }
        let rows = all ? sorted : Array(sorted.prefix(few))
        return (rows, rows.count < sorted.count)
    }

    enum DiscoverSort: String, CaseIterable {
        case active, voice, popular
    }

    struct DiscoverResult {
        let rows: [PublicPlace]
        let tags: [String]
        let totalServers: Int
        let totalOnline: Int
        let totalVoice: Int
    }

    /// Pure filter, tag-extraction, summary, and sort for the full Discover (`/list`) view (`discoverFilterAndSort` in `shared/spaces.ts`).
    static func discover(
        _ places: [PublicPlace],
        query: String = "",
        sort: DiscoverSort = .active,
        tag: String? = nil
    ) -> DiscoverResult {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let activeTag = tag?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""

        var tagCounts: [String: (label: String, count: Int)] = [:]
        var totalOnline = 0
        var totalVoice = 0
        for p in places {
            totalOnline += max(0, p.online)
            totalVoice += max(0, p.voice)
            for raw in p.tags {
                let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if clean.isEmpty { continue }
                let key = clean.lowercased()
                if let prev = tagCounts[key] {
                    tagCounts[key] = (prev.label, prev.count + 1)
                } else {
                    tagCounts[key] = (clean, 1)
                }
            }
        }
        let tags = tagCounts.values
            .sorted { a, b in
                if a.count != b.count { return a.count > b.count }
                return a.label.localizedCaseInsensitiveCompare(b.label) == .orderedAscending
            }
            .prefix(12)
            .map(\.label)

        let filtered = places.filter { p in
            if sort == .voice && p.voice <= 0 { return false }
            if !activeTag.isEmpty && !p.tags.contains(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == activeTag }) {
                return false
            }
            if q.isEmpty { return true }
            return p.name.lowercased().contains(q)
                || p.slug.lowercased().contains(q)
                || p.about.lowercased().contains(q)
                || p.tags.contains(where: { $0.lowercased().contains(q) })
        }

        let rows = filtered.sorted { a, b in
            switch sort {
            case .popular:
                if a.members != b.members { return a.members > b.members }
                if a.online != b.online { return a.online > b.online }
                if a.voice != b.voice { return a.voice > b.voice }
                return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
            case .active, .voice:
                if a.voice != b.voice { return a.voice > b.voice }
                if a.online != b.online { return a.online > b.online }
                if a.members != b.members { return a.members > b.members }
                return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
            }
        }

        return DiscoverResult(
            rows: rows,
            tags: tags,
            totalServers: places.count,
            totalOnline: totalOnline,
            totalVoice: totalVoice
        )
    }

    /// Where an invitation leads: the site's link, the app's, or the server's name alone. Only the site and what is under it is
    /// Rooftop: the name of another address must never be taken for a slug, which would open someone else's server with its key.
    static func invitation(_ raw: String, site: String = RooftopConfig.siteURL) -> Invitation? {
        let input = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty else { return nil }
        let parts = input.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        let said = Fragment(parts.count > 1 ? parts[1] : "")
        let address = parts[0]
        if !address.contains("/"), !address.contains(".") { return slug(address).map { said.to($0) } }

        guard let url = URLComponents(string: address.contains("://") ? address : "https://\(address)"),
              let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
        let asked = url.queryItems?.first { $0.name == "invite" }?.value.flatMap { $0.isEmpty ? nil : $0 }
        let path = url.path.split(separator: "/").map(String.init)
        /// `/r/<slug>/<room>` names its room in the path.
        func at(_ kind: String, _ rest: [String]) -> Invitation? {
            rest.first.flatMap(slug).map { said.to($0, asked: asked, room: kind == "r" && rest.count > 1 ? rest[1] : nil) }
        }
        if scheme == "rooftop", host == "i" || host == "r" { return at(host, path) }

        var home = URLComponents(string: site)?.host?.lowercased() ?? "rooftop.gg"
        if home.hasPrefix("www.") { home.removeFirst(4) }
        guard ["http", "https", "rooftop"].contains(scheme), host == home || host.hasSuffix(".\(home)") else { return nil }
        if let kind = path.first?.lowercased(), kind == "i" || kind == "r" { return at(kind, Array(path.dropFirst())) }
        guard host != home, path.isEmpty || path.first?.lowercased() == "join" else { return nil }
        let sub = String(host.dropLast(home.count + 1))
        return sub == "www" || sub == "new" ? nil : slug(sub).map { said.to($0, asked: asked) }
    }

    struct Invitation: Equatable {
        let slug: String
        var invite: String?
        /// The room it opens (`r=`), and the key of that room when it is locked (`rk=`).
        var room: String?
        var roomKey: String?
    }

    private static func slug(_ raw: String) -> String? {
        let one = raw.lowercased()
        return RooftopConfig.isValidSpaceSlug(one) ? one : nil
    }

    /// What follows « # »: the server's key alone, or `i=`, `r=` and `rk=` (`parseInviteHash` in `shared/protocol/invites.ts`).
    private struct Fragment {
        var invite: String?
        var room: String?
        var roomKey: String?

        init(_ text: String) {
            guard text.contains("=") else {
                invite = Self.plain(text)
                return
            }
            let fields = text.split(separator: "&").map(String.init)
            func field(_ name: String) -> String? {
                fields.first { $0.hasPrefix("\(name)=") }.flatMap { Self.plain($0.dropFirst(name.count + 1).replacingOccurrences(of: "+", with: " ")) }
            }
            invite = field("i")
            room = field("r")
            roomKey = field("rk")
        }

        private static func plain(_ raw: String) -> String? {
            let text = (raw.removingPercentEncoding ?? raw).trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? nil : text
        }

        func to(_ slug: String, asked: String? = nil, room named: String? = nil) -> Invitation {
            let opened = named ?? room
            return Invitation(slug: slug, invite: invite ?? asked, room: opened, roomKey: opened == nil ? nil : roomKey)
        }
    }

    /// A server someone runs themselves (`parseSelfHostUrl` in `shared/spaces.ts`): HTTPS for remote hosts, HTTP for loopback only,
    /// never credentials, and never Rooftop's own domain (which belongs to `invitation`).
    struct SelfHostServer: Equatable {
        let base: String
        let invite: String?
        let admin: String?
        /// The room it leads to.
        let visit: RoomVisit?

        init(base: String, invite: String?, admin: String? = nil, visit: RoomVisit? = nil) {
            self.base = base
            self.invite = invite
            self.admin = admin
            self.visit = visit
        }
    }

    static func selfHost(_ raw: String, site: String = RooftopConfig.siteURL, front: String = RooftopConfig.frontURL) -> SelfHostServer? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { return nil }
        guard let base = canonicalCustomServerURL(trimmed) else { return nil }
        let hasScheme = trimmed.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*://", options: .regularExpression) != nil
        guard let url = URLComponents(string: hasScheme ? trimmed : "https://\(trimmed)"),
              let rawHost = url.host?.lowercased(), !rawHost.isEmpty else { return nil }

        let home = rootDomain(site, strip: "www.")
        let frontRoot = rootDomain(front, strip: "new.")
        let basePort = url.port ?? (url.scheme?.lowercased() == "http" ? 80 : 443)
        let sitePort = URLComponents(string: site).map { $0.port ?? ($0.scheme?.lowercased() == "http" ? 80 : 443) }
        let frontPort = URLComponents(string: front).map { $0.port ?? ($0.scheme?.lowercased() == "http" ? 80 : 443) }
        let isLocal = rawHost == "localhost" || rawHost == "127.0.0.1" || rawHost == "::1" || rawHost == "[::1]" || rawHost.hasSuffix(".localhost")
        if !home.isEmpty && (rawHost == home || rawHost.hasSuffix(".\(home)")) && (!isLocal || sitePort == basePort) { return nil }
        if !frontRoot.isEmpty && (rawHost == frontRoot || rawHost.hasSuffix(".\(frontRoot)")) && (!isLocal || frontPort == basePort) { return nil }

        var invite: String?
        var admin: String?
        if let frag = url.percentEncodedFragment, !frag.isEmpty {
            if frag.contains("=") {
                for field in frag.split(separator: "&") {
                    let s = String(field)
                    if s.hasPrefix("i="), invite == nil {
                        let rawVal = String(s.dropFirst(2))
                        let decoded = rawVal.replacingOccurrences(of: "+", with: " ").removingPercentEncoding?.trimmingCharacters(in: .whitespacesAndNewlines)
                        if let decoded, !decoded.isEmpty { invite = decoded }
                    } else if (s.hasPrefix("owner=") || s.hasPrefix("admin=") || s.hasPrefix("a=")), admin == nil {
                        let rawVal = s.hasPrefix("owner=") ? String(s.dropFirst(6)) : (s.hasPrefix("admin=") ? String(s.dropFirst(6)) : String(s.dropFirst(2)))
                        let decoded = rawVal.replacingOccurrences(of: "+", with: " ").removingPercentEncoding?.trimmingCharacters(in: .whitespacesAndNewlines)
                        if let decoded, !decoded.isEmpty { admin = decoded }
                    }
                }
            } else if frag.range(of: "^[a-zA-Z0-9_-]{4,128}$", options: .regularExpression) != nil {
                invite = frag
            }
        }
        let said = Fragment(url.percentEncodedFragment ?? "")
        return SelfHostServer(base: base, invite: invite, admin: admin, visit: said.room.map { RoomVisit(serverURL: base, room: $0, key: said.roomKey) })
    }

    /// Parses and validates `/api/info` from a standalone self-hosted Rooftop server (rejects multi-tenant `places` hubs and oversized bodies).
    static func parseSelfHostInfo(_ data: Data, fallbackHost: String = "") -> SelfHostProbe? {
        guard data.count <= probeMaxBytes,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (obj["app"] as? String) == "rooftop" else { return nil }
        if let places = obj["places"], !(places is NSNull) {
            if let text = places as? String, text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                // empty string is treated as standalone
            } else {
                return nil
            }
        }
        let rawName = (obj["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let name = rawName.isEmpty ? (fallbackHost.isEmpty ? "Rooftop" : fallbackHost) : rawName
        let icon = (obj["icon"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        let password = (obj["password"] as? Bool) ?? false
        let access = (obj["access"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        let said = obj["auth"] as? [String: Any] ?? [:]
        let usual = SelfHostAuthMethods()
        let auth = SelfHostAuthMethods(
            emailCode: said["emailCode"] as? Bool ?? usual.emailCode,
            emailPassword: said["emailPassword"] as? Bool ?? usual.emailPassword,
            passkey: said["passkey"] as? Bool ?? usual.passkey,
            emailCodeReady: said["emailCodeReady"] as? Bool ?? usual.emailCodeReady
        )
        return SelfHostProbe(name: name, icon: icon, password: password, access: access, auth: auth)
    }

    /// True when `/api/info` answers as a standalone Rooftop server (never a multi-tenant hub carrying `places`).
    static func isSelfHostInfo(_ data: Data) -> Bool {
        parseSelfHostInfo(data) != nil
    }

    /// Shareable join URL for a standalone self-hosted server (never uses `rooftop.gg/i/ext:...`).
    static func selfHostShareURL(base: String, invite: String?) -> String {
        let cleanBase = base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let invite, !invite.isEmpty {
            var allowed = CharacterSet.alphanumerics
            allowed.insert(charactersIn: "-._~")
            let enc = invite.addingPercentEncoding(withAllowedCharacters: allowed) ?? invite
            return "\(cleanBase)/join#i=\(enc)"
        }
        return "\(cleanBase)/join"
    }

    /// The browser URL that enters a standalone self-hosted server in the user's current language.
    static func selfHostJoinURL(base: String, invite: String?, lang: String) -> URL? {
        let cleanBase = base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let encLang = lang.addingPercentEncoding(withAllowedCharacters: allowed) ?? lang
        let frag: String
        if let invite, !invite.isEmpty, let encInvite = invite.addingPercentEncoding(withAllowedCharacters: allowed) {
            frag = "#i=\(encInvite)"
        } else {
            frag = ""
        }
        return URL(string: "\(cleanBase)/join?lang=\(encLang)\(frag)")
    }

    private static func rootDomain(_ raw: String, strip prefix: String) -> String {
        guard var host = URLComponents(string: raw)?.host?.lowercased() else { return "" }
        if host.hasPrefix(prefix) { host.removeFirst(prefix.count) }
        return host
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// Why a server was not created, the cases of the web (`src/app/spaces/create-space-error.ts`).
struct CreateRefusal: Equatable {
    enum Trouble { case name, limit, full, slow, account, timeout, network, other }

    var trouble: Trouble
    var max = 5
    /// What to report, for a refusal nobody expects.
    var report: String?

    /// What the server answered, as one word: its own when it gives one, else what the status means.
    static func code(status: Int, error: String?, max: Int?) -> String {
        switch error {
        case "limit"?: return max.map { "limit:\($0)" } ?? "limit"
        case let known? where ["name", "full", "slow", "account"].contains(known): return known
        default:
            switch status {
            case 401: return "account"
            case 429: return "slow"
            case 503: return "full"
            default: return "http:\(status)"
            }
        }
    }

    init(_ trouble: Trouble, max: Int = 5, report: String? = nil) {
        self.trouble = trouble
        self.max = max
        self.report = report
    }

    init(_ error: Error) {
        switch error {
        case RooftopAPIError.serverError(let code): self.init(code: code)
        case RooftopAPIError.http(let status, _): self.init(code: Self.code(status: status, error: nil, max: nil))
        case RooftopAPIError.unauthorized, RooftopAPIError.missingSessionCookie, RooftopAPIError.authChanged: self.init(.account)
        case RooftopAPIError.network: self.init(.network)
        case let lost as URLError: self.init(lost.code == .timedOut ? .timeout : .network)
        default: self.init(.other, report: String(describing: type(of: error)))
        }
    }

    private init(code: String) {
        switch code {
        case "name": self.init(.name)
        case "full": self.init(.full)
        case "slow": self.init(.slow)
        case "account": self.init(.account)
        default:
            if code == "limit" || code.hasPrefix("limit:") { self.init(.limit, max: Int(code.dropFirst(6)) ?? 5) }
            else { self.init(.other, report: code) }
        }
    }

    /// The answer may be lost after the server was made: ours by that name is the one asked for.
    func madeAnyway(_ name: String, _ spaces: [SpaceEntry]) -> SpaceEntry? {
        guard trouble == .timeout || trouble == .name else { return nil }
        func plain(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        return spaces.first { $0.owner == true && !$0.slug.isEmpty && plain($0.name) == plain(name) }
    }

    /// In the words of the web (`src/app/spaces/add-space.ts`).
    func why(_ l10n: L10n) -> String {
        switch trouble {
        case .name: return l10n.t("Ce nom est pris ou ne va pas : essaie un autre.", "That name is taken or not valid: try another.")
        case .limit:
            return l10n.t("Limite de {0} serveurs atteinte. Supprime un de tes serveurs pour en créer un nouveau.", "You reached the limit of {0} servers. Delete one of your servers to create a new one.")
                .replacingOccurrences(of: "{0}", with: String(max))
        case .full: return l10n.t("Plus de place pour un nouveau serveur pour l'instant.", "No room for a new server right now.")
        case .slow: return l10n.t("Doucement : réessaie dans un moment.", "Slow down: try again in a moment.")
        case .account: return l10n.t("Connecte-toi pour créer un serveur.", "Sign in to create a server.")
        case .timeout: return l10n.t("Délai dépassé : vérifie si ton serveur apparaît dans la barre à gauche.", "Request timed out: check if your server appears in the left sidebar.")
        case .network: return l10n.t("Impossible de joindre le serveur Rooftop pour l'instant.", "Could not reach the Rooftop server right now.")
        case .other: return l10n.t("Le serveur n'a pas pu être créé.", "The server could not be created.")
        }
    }

    /// The same for a voice room in one tap: nobody asked for a server there, so only what one can act on is told apart.
    func whyNoVoice(_ l10n: L10n) -> String {
        switch trouble {
        case .limit, .slow, .account: return why(l10n)
        default: return l10n.t("Impossible de lancer le salon vocal pour l'instant.", "Could not start the voice room right now.")
        }
    }
}
