import Foundation

// MARK: - Constants & URL Helpers

public enum RooftopConfig {
    public static let protocolVersion: Int = 2
    #if DEBUG
    public static var siteURL: String {
        ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_SITE_URL"] ?? "https://rooftop.gg"
    }
    public static var frontURL: String {
        ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_FRONT_URL"] ?? "https://new.rooftop.gg"
    }
    public static var hubURL: String {
        ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_HUB_URL"] ?? "https://hub.rooftop.gg"
    }
    #else
    public static let siteURL = "https://rooftop.gg"
    public static let frontURL = "https://new.rooftop.gg"
    public static let hubURL = "https://hub.rooftop.gg"
    #endif
    public static let downloadsURL = "https://dl.rooftop.gg"
    public static let appGroupID = "group.gg.rooftop.Rooftop"
    public static let supportBotID = "sys-rooftop-support"
    public static let voiceMlsSuite = "mls-xwing-sframe-v1"
    public static let sframeRatchetSalt = "LKFrameEncryptionKey"
    public static let sframeKeyRingSize: UInt32 = 16
    public static let uploadMaxBytes = 1100 * 1024 * 1024
    public static let uploadStandardMaxBytes = 100 * 1024 * 1024
    public static let uploadMultipartThreshold = 16 * 1024 * 1024
    public static let uploadPartSize = 8 * 1024 * 1024
    public static let filesMax = 10
    public static let messageMaxChars = 4000

    public static var appVersionString: String {
        let short = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "2792"
        let trimmed = short.trimmingCharacters(in: .whitespacesAndNewlines)
        if let first = trimmed.split(separator: ".").first, !first.isEmpty, first != "0" {
            return String(first)
        }
        return trimmed.isEmpty ? "2792" : trimmed
    }

    public static func isValidSpaceSlug(_ raw: String) -> Bool {
        let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !clean.isEmpty else { return false }
        let parts = clean.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 1 || parts.count == 2 else { return false }
        func validLabel(_ label: Substring, maxLen: Int) -> Bool {
            guard !label.isEmpty, label.count <= maxLen,
                  let first = label.first, let last = label.last,
                  first.isASCII && (first.isLetter || first.isNumber),
                  last.isASCII && (last.isLetter || last.isNumber) else { return false }
            return label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        }
        guard validLabel(parts[0], maxLen: 63) else { return false }
        if parts.count == 2 {
            return validLabel(parts[1], maxLen: 31)
        }
        return true
    }

    /// Extracts the composite first-party space slug relative to `frontURL`'s root domain
    /// (e.g. `https://guild.ap.rooftop.gg` -> `guild.ap`, `https://guild.rooftop.gg` -> `guild`).
    public static func spaceSlug(from rawAddress: String, frontURL: String = RooftopConfig.frontURL) -> String? {
        guard let url = URL(string: rawAddress.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = url.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")),
              !host.isEmpty else { return nil }
        let frontHost = URL(string: frontURL)?.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")) ?? "new.rooftop.gg"
        let rootDomain = frontHost.hasPrefix("new.") ? String(frontHost.dropFirst(4)) : frontHost
        guard !rootDomain.isEmpty, host != "new.\(rootDomain)" else { return nil }
        let suffix = ".\(rootDomain)"
        guard host.hasSuffix(suffix) else { return nil }
        let candidate = String(host.dropLast(suffix.count))
        return isValidSpaceSlug(candidate) ? candidate : nil
    }

    public static func isTrustedRooftopHost(_ rawURL: String, frontURL: String = RooftopConfig.frontURL) -> Bool {
        guard let parsed = URL(string: rawURL.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parsed.scheme?.lowercased(),
              let host = parsed.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")),
              !host.isEmpty else { return false }
        let isLoopback = host == "127.0.0.1" || host == "localhost" || host.hasSuffix(".localhost")
        guard scheme == "https" || (scheme == "http" && isLoopback) else { return false }
        if host == "rooftop.gg" || host.hasSuffix(".rooftop.gg") { return true }
        guard let frontHost = URL(string: frontURL)?.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")),
              !frontHost.isEmpty else { return false }
        if host == frontHost { return true }
        let rootDomain = frontHost.hasPrefix("new.") ? String(frontHost.dropFirst(4)) : frontHost
        let validRoot = rootDomain.contains(".") || rootDomain == "localhost"
        return validRoot && (host == rootDomain || host.hasSuffix(".\(rootDomain)"))
    }

    public static func spaceBaseURL(slug: String, frontURL: String = RooftopConfig.frontURL) -> String {
        let clean = slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if clean.isEmpty || clean == "hub" || !isValidSpaceSlug(clean) {
            return hubURL
        }
        guard let url = URL(string: frontURL), let host = url.host else {
            return "https://\(clean).rooftop.gg"
        }
        let scheme = url.scheme ?? "https"
        let port = url.port.map { ":\($0)" } ?? ""
        let rootHost = host.hasPrefix("new.") ? String(host.dropFirst(4)) : host
        return "\(scheme)://\(clean).\(rootHost)\(port)"
    }

    public static func homeWebSocketURL(frontURL: String = RooftopConfig.frontURL) -> URL {
        let trimmed = frontURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase: String
        if trimmed.hasPrefix("https://") {
            wsBase = "wss://" + trimmed.dropFirst("https://".count)
        } else if trimmed.hasPrefix("http://") {
            wsBase = "ws://" + trimmed.dropFirst("http://".count)
        } else if trimmed.hasPrefix("wss://") || trimmed.hasPrefix("ws://") {
            wsBase = trimmed
        } else {
            wsBase = "wss://" + trimmed
        }
        return URL(string: "\(wsBase)/api/home")!
    }

    public static func placeWebSocketURL(serverBase: String) -> URL {
        let trimmed = serverBase.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase: String
        if trimmed.hasPrefix("https://") {
            wsBase = "wss://" + trimmed.dropFirst("https://".count)
        } else if trimmed.hasPrefix("http://") {
            wsBase = "ws://" + trimmed.dropFirst("http://".count)
        } else if trimmed.hasPrefix("wss://") || trimmed.hasPrefix("ws://") {
            wsBase = trimmed
        } else {
            wsBase = "wss://" + trimmed
        }
        let final = wsBase.hasSuffix("/ws") ? wsBase : "\(wsBase)/ws"
        return URL(string: final)!
    }

    public static func audience(of urlString: String) -> String {
        URL(string: urlString)?.host?.lowercased() ?? urlString.lowercased()
    }

    public static func resolveMediaURL(serverBase: String, mediaURL: String) -> String {
        let trimmed = mediaURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("wss://") || trimmed.hasPrefix("ws://") {
            return trimmed
        }
        if trimmed.hasPrefix("https://") {
            return "wss://" + trimmed.dropFirst("https://".count)
        }
        if trimmed.hasPrefix("http://") {
            return "ws://" + trimmed.dropFirst("http://".count)
        }
        let base = serverBase.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase: String
        if base.hasPrefix("https://") {
            wsBase = "wss://" + base.dropFirst("https://".count)
        } else if base.hasPrefix("http://") {
            wsBase = "ws://" + base.dropFirst("http://".count)
        } else {
            wsBase = "wss://" + base
        }
        let path = trimmed.hasPrefix("/") ? trimmed : "/\(trimmed)"
        return "\(wsBase)\(path)"
    }

    public static func voiceMlsScope(serverOrigin: String, roomName: String) -> String {
        let trimmed = serverOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        var normalizedOrigin = trimmed.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmed.contains("://"), let url = URL(string: trimmed), let scheme = url.scheme, let host = url.host {
            let port = url.port.map { ":\($0)" } ?? ""
            normalizedOrigin = "\(scheme)://\(host)\(port)".lowercased()
        }
        let cleanRoom = roomName.trimmingCharacters(in: .whitespacesAndNewlines)
        let originByteLen = normalizedOrigin.utf8.count
        return "rooftop-voice-v1:\(originByteLen):\(normalizedOrigin):\(cleanRoom)"
    }

    public static func fileURL(fileID: String, serverBase: String?, isHome: Bool) -> URL? {
        let trimmed = fileID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.hasPrefix("preset:") else { return nil }
        if trimmed.hasPrefix("https://") || trimmed.hasPrefix("http://") {
            return URL(string: trimmed)
        }
        let base = (isHome ? frontURL : (serverBase ?? hubURL)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let path = isHome ? "/home/files/\(trimmed)" : "/files/\(trimmed)"
        return URL(string: "\(base)\(path)")
    }
}

// MARK: - Account & Identity

public struct AccountPrefs: Codable, Equatable, Sendable {
    public var theme: String?
    public var fontSize: Int?
    public var chatStyleView: String?
    public var ambiance: String?
    public var accent: String?

    public init(theme: String? = nil, fontSize: Int? = nil, chatStyleView: String? = nil, ambiance: String? = nil, accent: String? = nil) {
        self.theme = theme
        self.fontSize = fontSize
        self.chatStyleView = chatStyleView
        self.ambiance = ambiance
        self.accent = accent
    }

    public var isEmpty: Bool {
        theme == nil && fontSize == nil && chatStyleView == nil && ambiance == nil && accent == nil
    }

    func changed(by patch: AccountPrefs) -> AccountPrefs {
        AccountPrefs(
            theme: patch.theme ?? theme,
            fontSize: patch.fontSize ?? fontSize,
            chatStyleView: patch.chatStyleView ?? chatStyleView,
            ambiance: patch.ambiance ?? ambiance,
            accent: patch.accent ?? accent
        )
    }
}

public struct AccountInfo: Codable, Equatable, Sendable {
    public var signedIn: Bool
    public var name: String?
    public var email: String?
    public var lang: String?
    public var prefs: AccountPrefs?
    public var sessionId: String?
    public var error: String?
    /// Only where the server asks why one leaves.
    public var goodbye: Goodbye?

    public init(signedIn: Bool = false, name: String? = nil, email: String? = nil, lang: String? = nil, prefs: AccountPrefs? = nil, sessionId: String? = nil, error: String? = nil, goodbye: Goodbye? = nil) {
        self.signedIn = signedIn
        self.name = name
        self.email = email
        self.lang = lang
        self.prefs = prefs
        self.sessionId = sessionId
        self.error = error
        self.goodbye = goodbye
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        signedIn = (try? c.decode(Bool.self, forKey: .signedIn)) ?? false
        name = try? c.decodeIfPresent(String.self, forKey: .name)
        email = try? c.decodeIfPresent(String.self, forKey: .email)
        lang = try? c.decodeIfPresent(String.self, forKey: .lang)
        prefs = try? c.decodeIfPresent(AccountPrefs.self, forKey: .prefs)
        sessionId = try? c.decodeIfPresent(String.self, forKey: .sessionId)
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        goodbye = try? c.decodeIfPresent(Goodbye.self, forKey: .goodbye)
    }
}

public struct PublicKeyJWK: Codable, Equatable, Sendable {
    public let kty: String
    public let crv: String
    public let x: String
    public let y: String
}

public enum PresenceStatus: String, Codable, CaseIterable, Sendable {
    case online
    case away
    case busy
    case invisible
}

// MARK: - Spaces, Channels, Members, Roles

public struct SpaceEntry: Codable, Identifiable, Equatable, Sendable {
    public var id: String { slug }
    public let slug: String
    public let name: String
    public let kind: String // "mine" | "recent"
    public let talked: Int64
    public let added: Int64
    public let access: String
    public let owner: Bool?
    public let icon: String?
    public var unread: Int?
    public var mentions: Int?
    /// Set for locally bookmarked third-party self-hosted servers (`ext:<hash>`).
    public var customURL: String? = nil

    public func baseURL(frontURL: String = RooftopConfig.frontURL) -> String {
        if let customURL, !customURL.isEmpty {
            return customURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        }
        return RooftopConfig.spaceBaseURL(slug: slug, frontURL: frontURL)
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = (try? c.decode(String.self, forKey: .slug)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? slug
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "mine"
        talked = (try? c.decode(Int64.self, forKey: .talked)) ?? 0
        added = (try? c.decode(Int64.self, forKey: .added)) ?? 0
        access = (try? c.decode(String.self, forKey: .access)) ?? "public"
        owner = try? c.decodeIfPresent(Bool.self, forKey: .owner)
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        unread = try? c.decodeIfPresent(Int.self, forKey: .unread)
        mentions = try? c.decodeIfPresent(Int.self, forKey: .mentions)
        customURL = try? c.decodeIfPresent(String.self, forKey: .customURL)
    }

    public init(slug: String, name: String, kind: String = "mine", talked: Int64 = 0, added: Int64 = 0, access: String = "public", owner: Bool? = nil, icon: String? = nil, unread: Int? = nil, mentions: Int? = nil, customURL: String? = nil) {
        self.slug = slug
        self.name = name
        self.kind = kind
        self.talked = talked
        self.added = added
        self.access = access
        self.owner = owner
        self.icon = icon
        self.unread = unread
        self.mentions = mentions
        self.customURL = customURL
    }
}

public struct PublicPlace: Codable, Identifiable, Equatable, Sendable {
    public var id: String { slug }
    public let slug: String
    public let name: String
    public let about: String
    public let address: String
    public let icon: String?
    public let banner: String?
    public let online: Int
    public let voice: Int
    public let members: Int
    public let rooms: Int
    public let tags: [String]
    public let region: String?

    public init(
        slug: String,
        name: String,
        about: String = "",
        address: String = "",
        icon: String? = nil,
        banner: String? = nil,
        online: Int = 0,
        voice: Int = 0,
        members: Int = 0,
        rooms: Int = 0,
        tags: [String] = [],
        region: String? = nil
    ) {
        self.slug = slug
        self.name = name
        self.about = about
        self.address = address
        self.icon = icon
        self.banner = banner
        self.online = online
        self.voice = voice
        self.members = members
        self.rooms = rooms
        self.tags = tags
        self.region = region
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = (try? c.decode(String.self, forKey: .slug)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? slug
        about = (try? c.decode(String.self, forKey: .about)) ?? ""
        address = (try? c.decode(String.self, forKey: .address)) ?? ""
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        banner = try? c.decodeIfPresent(String.self, forKey: .banner)
        online = (try? c.decode(Int.self, forKey: .online)) ?? 0
        voice = (try? c.decode(Int.self, forKey: .voice)) ?? 0
        members = (try? c.decode(Int.self, forKey: .members)) ?? 0
        rooms = (try? c.decode(Int.self, forKey: .rooms)) ?? 0
        tags = (try? c.decode([String].self, forKey: .tags)) ?? []
        region = try? c.decodeIfPresent(String.self, forKey: .region)
    }
}

/// One regional LiveKit media node advertised by multi-region Rooftop hosts (`shared/protocol/voice.ts`).
public struct VoiceRegion: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let label: String

    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

public struct ServerInfo: Codable, Equatable, Sendable {
    public var app: String?
    public var name: String
    public var about: String?
    public var icon: String?
    public var banner: String?
    public var site: String?
    public var access: String?
    public var rules: [String]?
    /// The server everyone shares.
    public var open: Bool?
    /// People new to it come in with a link.
    public var invitation: Bool?
    /// Can be deleted by its owner. Unknown to a server of before.
    public var removable: Bool?
    public var afkChannelId: String?
    public var online: Int?
    public var members: Int?
    public var voice: Int?
    public var gifs: Bool?
    public var regions: [VoiceRegion]?
    /// True only on single self-hosted VPS instances (`!hosted && !adminExtension`).
    public var standalone: Bool?
    /// Effective max bytes allowed per uploaded public file on this server (default 1100 MiB).
    public var uploadMaxBytes: Int64?

    public init(name: String = "Rooftop", about: String? = nil, icon: String? = nil, standalone: Bool? = nil) {
        self.name = name
        self.about = about
        self.icon = icon
        self.standalone = standalone
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        app = try? c.decodeIfPresent(String.self, forKey: .app)
        name = (try? c.decode(String.self, forKey: .name)) ?? "Rooftop"
        about = try? c.decodeIfPresent(String.self, forKey: .about)
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        banner = try? c.decodeIfPresent(String.self, forKey: .banner)
        site = try? c.decodeIfPresent(String.self, forKey: .site)
        access = try? c.decodeIfPresent(String.self, forKey: .access)
        rules = try? c.decodeIfPresent([String].self, forKey: .rules)
        open = try? c.decodeIfPresent(Bool.self, forKey: .open)
        invitation = try? c.decodeIfPresent(Bool.self, forKey: .invitation)
        removable = try? c.decodeIfPresent(Bool.self, forKey: .removable)
        afkChannelId = try? c.decodeIfPresent(String.self, forKey: .afkChannelId)
        online = try? c.decodeIfPresent(Int.self, forKey: .online)
        members = try? c.decodeIfPresent(Int.self, forKey: .members)
        voice = try? c.decodeIfPresent(Int.self, forKey: .voice)
        gifs = try? c.decodeIfPresent(Bool.self, forKey: .gifs)
        regions = try? c.decodeIfPresent([VoiceRegion].self, forKey: .regions)
        standalone = try? c.decodeIfPresent(Bool.self, forKey: .standalone)
        uploadMaxBytes = try? c.decodeIfPresent(Int64.self, forKey: .uploadMaxBytes)
    }
}

// MARK: - Self-Hosted VPS Owner Management (`/api/server/hosting*`, matches `shared/protocol/rooms.ts`)

public struct HostingAuthMethods: Codable, Equatable, Sendable {
    public var emailCode: Bool
    public var emailPassword: Bool
    public var passkey: Bool
    public var source: String?

    public init(emailCode: Bool, emailPassword: Bool, passkey: Bool, source: String? = nil) {
        self.emailCode = emailCode
        self.emailPassword = emailPassword
        self.passkey = passkey
        self.source = source
    }
}

public struct HostingSmtpConfig: Codable, Equatable, Sendable {
    public var configured: Bool
    public var source: String?
    public var host: String
    public var port: Int
    public var secure: Bool
    public var requireTLS: Bool?
    public var user: String
    public var hasPass: Bool
    public var from: String
}

public struct HostingSmtpSaveRequest: Codable, Equatable, Sendable {
    public var host: String
    public var port: Int
    public var secure: Bool
    public var requireTLS: Bool
    public var user: String
    public var pass: String
    public var clearPass: Bool
    public var from: String

    public init(host: String, port: Int, secure: Bool, requireTLS: Bool = false, user: String, pass: String, clearPass: Bool = false, from: String) {
        self.host = host
        self.port = port
        self.secure = secure
        self.requireTLS = requireTLS
        self.user = user
        self.pass = pass
        self.clearPass = clearPass
        self.from = from
    }
}

public struct HostingVoiceNode: Codable, Equatable, Sendable {
    public var id: String
    public var label: String
    public var up: Bool
    public var latencyMs: Int?
    public var rooms: Int
    public var participants: Int
}

public struct HostingAccount: Codable, Identifiable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var email: String
    public var createdAt: Int64
    public var role: String
    public var banned: Bool
    public var online: Bool
}

public struct HostingHealth: Codable, Equatable, Sendable {
    public var online: Int
    public var voice: Int
    public var streaming: Int
    public var accounts: Int
    public var voiceReady: Bool
    public var voiceNodes: [HostingVoiceNode]
}

public struct HostingUploadLimit: Codable, Equatable, Sendable {
    public var maxMb: Int
    public var maxBytes: Int64
    public var source: String?
}

public struct HostingSnapshot: Codable, Equatable, Sendable {
    public var version: String
    public var url: String
    public var upgradeCommand: String
    public var authMethods: HostingAuthMethods
    public var smtp: HostingSmtpConfig
    public var uploadLimit: HostingUploadLimit?
    public var health: HostingHealth
    public var accounts: [HostingAccount]
}

/// What one may do on a server. What it does not tell is not allowed.
public struct PlaceCapabilities: Decodable, Equatable, Sendable {
    public var manageChannels = false
    public var manageRoles = false
    public var manageServer = false
    public var manageAfk = false
    public var manageEmojis = false
    public var viewAuditLog = false
    public var banMembers = false
    public var removeMembers = false
    public var deleteServer = false
    public var createInvite = false

    private enum CodingKeys: String, CodingKey {
        case manageChannels, manageRoles, manageServer, manageAfk, manageEmojis, viewAuditLog, banMembers, removeMembers, deleteServer, createInvite
    }

    public init() {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func may(_ key: CodingKeys) -> Bool { (try? c.decode(Bool.self, forKey: key)) ?? false }
        manageChannels = may(.manageChannels)
        manageRoles = may(.manageRoles)
        manageServer = may(.manageServer)
        manageAfk = may(.manageAfk)
        manageEmojis = may(.manageEmojis)
        viewAuditLog = may(.viewAuditLog)
        banMembers = may(.banMembers)
        removeMembers = may(.removeMembers)
        deleteServer = may(.deleteServer)
        createInvite = may(.createInvite)
    }
}

public struct Category: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let position: Int

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        position = (try? c.decode(Int.self, forKey: .position)) ?? 0
    }
}

/// What we may do in a room, as the server says it.
public struct ChannelCaps: Codable, Equatable, Sendable {
    public var pinMessages: Bool?
    public var edit: Bool?
    public var rename: Bool?
    public var delete: Bool?
    public var manageAccess: Bool?
    public var changeAccessMode: Bool?
    public var lockWithKey: Bool?
    public var moderate: Bool?
    public var manageWebhooks: Bool?
    public var write: Bool?
    public var speak: Bool?
    public var attachFiles: Bool?
}

/// What a role or a member may (`allow`) or may not (`deny`) do in one room, whatever the server says.
public struct ChannelOverride: Codable, Equatable, Sendable {
    public let targetKind: String
    public let targetId: String
    public let allow: Int
    public let deny: Int
}

public struct Channel: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let kind: String // "text" | "voice"
    public let position: Int
    public let categoryId: String?
    public let ephemeral: Bool?
    public let owner: String?
    public let textId: String?
    public let readonly: Bool?
    public let closed: Bool?
    public let access: String?
    public let encrypted: Bool?
    public let muteOnJoin: Bool?
    public let topic: String?
    /// Since when someone talks there (epoch ms); nil when nobody does.
    public let voiceStartedAt: Int64?
    public let pins: [Int64]?
    public let caps: ChannelCaps?
    public let stylePolicy: String?
    public let bg: String?
    public let image: String?
    public let banner: String?
    /// The members kept out of it, told to who leads it alone.
    public let bans: [String]?
    /// The key of its link, told to who may hand it out.
    public let inviteCode: String?
    public let noInvite: Bool?
    /// Nobody talks there: a room to listen to its radio.
    public let micLocked: Bool?
    /// Until when each member is paused there, in ms: one is told of oneself, who leads it of everyone.
    public let pauses: [String: Int64]?
    public let mods: [String]?
    /// Who was given its key, told to who leads it alone.
    public let keys: [String]?
    public let overrides: [ChannelOverride]?

    public var isVoice: Bool { kind == "voice" }
    public var isText: Bool { kind == "text" }
    /// Where its messages are: a voice room has its own chat.
    var effectiveTextId: String { (textId?.isEmpty == false ? textId : nil) ?? id }

    public init(id: String, name: String, kind: String, position: Int = 0, categoryId: String? = nil, textId: String? = nil, readonly: Bool? = nil, topic: String? = nil, stylePolicy: String? = nil, bg: String? = nil, image: String? = nil, banner: String? = nil) {
        self.id = id
        self.name = name
        self.kind = kind
        self.position = position
        self.categoryId = categoryId
        self.ephemeral = nil
        self.owner = nil
        self.textId = textId
        self.readonly = readonly
        self.closed = nil
        self.access = nil
        self.encrypted = nil
        self.muteOnJoin = nil
        self.topic = topic
        self.voiceStartedAt = nil
        self.pins = nil
        self.caps = nil
        self.stylePolicy = stylePolicy
        self.bg = bg
        self.image = image
        self.banner = banner
        self.bans = nil
        self.inviteCode = nil
        self.noInvite = nil
        self.micLocked = nil
        self.pauses = nil
        self.mods = nil
        self.keys = nil
        self.overrides = nil
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "text"
        position = (try? c.decode(Int.self, forKey: .position)) ?? 0
        categoryId = try? c.decodeIfPresent(String.self, forKey: .categoryId)
        ephemeral = try? c.decodeIfPresent(Bool.self, forKey: .ephemeral)
        owner = try? c.decodeIfPresent(String.self, forKey: .owner)
        textId = try? c.decodeIfPresent(String.self, forKey: .textId)
        readonly = try? c.decodeIfPresent(Bool.self, forKey: .readonly)
        closed = try? c.decodeIfPresent(Bool.self, forKey: .closed)
        access = try? c.decodeIfPresent(String.self, forKey: .access)
        encrypted = try? c.decodeIfPresent(Bool.self, forKey: .encrypted)
        muteOnJoin = try? c.decodeIfPresent(Bool.self, forKey: .muteOnJoin)
        topic = try? c.decodeIfPresent(String.self, forKey: .topic)
        voiceStartedAt = try? c.decodeIfPresent(Int64.self, forKey: .voiceStartedAt)
        pins = try? c.decodeIfPresent([Int64].self, forKey: .pins)
        caps = try? c.decodeIfPresent(ChannelCaps.self, forKey: .caps)
        stylePolicy = try? c.decodeIfPresent(String.self, forKey: .stylePolicy)
        bg = try? c.decodeIfPresent(String.self, forKey: .bg)
        image = try? c.decodeIfPresent(String.self, forKey: .image)
        banner = try? c.decodeIfPresent(String.self, forKey: .banner)
        bans = try? c.decodeIfPresent([String].self, forKey: .bans)
        inviteCode = try? c.decodeIfPresent(String.self, forKey: .inviteCode)
        noInvite = try? c.decodeIfPresent(Bool.self, forKey: .noInvite)
        micLocked = try? c.decodeIfPresent(Bool.self, forKey: .micLocked)
        pauses = try? c.decodeIfPresent([String: Int64].self, forKey: .pauses)
        mods = try? c.decodeIfPresent([String].self, forKey: .mods)
        keys = try? c.decodeIfPresent([String].self, forKey: .keys)
        overrides = try? c.decodeIfPresent([ChannelOverride].self, forKey: .overrides)
    }
}

extension Array where Element == Channel {
    /// The picture and the banner of a conversation: those of the voice room it belongs to, then its own picture.
    public func roomPicture(_ channelID: String) -> String? {
        [room(of: channelID)?.image, first { $0.id == channelID }?.image].compactMap { $0 }.first { !$0.isEmpty }
    }

    public func roomBanner(_ channelID: String) -> String? {
        room(of: channelID)?.banner.flatMap { $0.isEmpty ? nil : $0 }
    }

    private func room(of channelID: String) -> Channel? {
        first { $0.isVoice && $0.textId == channelID } ?? first { $0.id == channelID }
    }
}

public struct VoiceState: Codable, Equatable, Sendable {
    public var channel: String
    public var muted: Bool
    public var deafened: Bool
    public var serverDeafened: Bool?
    public var listen: Bool?
    public var cam: Bool?
    public var screen: Bool?
    public var reconnecting: Bool?
    public var noClips: Bool?
    public var recording: Bool?

    public init(channel: String, muted: Bool, deafened: Bool, cam: Bool? = nil, screen: Bool? = nil, noClips: Bool? = nil, recording: Bool? = nil) {
        self.channel = channel
        self.muted = muted
        self.deafened = deafened
        self.serverDeafened = nil
        self.listen = nil
        self.cam = cam
        self.screen = screen
        self.reconnecting = nil
        self.noClips = noClips
        self.recording = recording
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        channel = (try? c.decode(String.self, forKey: .channel)) ?? ""
        muted = (try? c.decode(Bool.self, forKey: .muted)) ?? false
        deafened = (try? c.decode(Bool.self, forKey: .deafened)) ?? false
        serverDeafened = try? c.decodeIfPresent(Bool.self, forKey: .serverDeafened)
        listen = try? c.decodeIfPresent(Bool.self, forKey: .listen)
        cam = try? c.decodeIfPresent(Bool.self, forKey: .cam)
        screen = try? c.decodeIfPresent(Bool.self, forKey: .screen)
        reconnecting = try? c.decodeIfPresent(Bool.self, forKey: .reconnecting)
        noClips = try? c.decodeIfPresent(Bool.self, forKey: .noClips)
        recording = try? c.decodeIfPresent(Bool.self, forKey: .recording)
    }
}

public struct Member: Codable, Identifiable, Equatable, Sendable {
    public var profileBanner: String?
    public let id: String
    public let name: String
    public let admin: Bool
    public let mod: Bool?
    public var platformOwner: Bool?
    public var rooftopTeam: Bool?
    public let bot: Bool?
    public let banned: Bool?
    public let online: Bool
    public let status: String?
    public let avatar: String?
    public let mood: String?
    public let color: String?
    public let handle: String?
    /// The handle the server verified. The name shown can change, or be someone else's.
    public let accountHandle: String?
    /// Has an account there: a guest has none.
    public let player: Bool?
    public let early26: Bool?
    public let o4b: Bool?
    public let werewolf: Bool?
    public let roleIds: [String]?
    public let voice: VoiceState?
    public let left: Bool?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? "Member"
        admin = (try? c.decode(Bool.self, forKey: .admin)) ?? false
        mod = try? c.decodeIfPresent(Bool.self, forKey: .mod)
        platformOwner = try? c.decodeIfPresent(Bool.self, forKey: .platformOwner)
        rooftopTeam = try? c.decodeIfPresent(Bool.self, forKey: .rooftopTeam)
        bot = try? c.decodeIfPresent(Bool.self, forKey: .bot)
        banned = try? c.decodeIfPresent(Bool.self, forKey: .banned)
        online = (try? c.decode(Bool.self, forKey: .online)) ?? false
        status = try? c.decodeIfPresent(String.self, forKey: .status)
        profileBanner = try? c.decodeIfPresent(String.self, forKey: .profileBanner)
        avatar = try? c.decodeIfPresent(String.self, forKey: .avatar)
        mood = try? c.decodeIfPresent(String.self, forKey: .mood)
        color = try? c.decodeIfPresent(String.self, forKey: .color)
        handle = try? c.decodeIfPresent(String.self, forKey: .handle)
        accountHandle = try? c.decodeIfPresent(String.self, forKey: .accountHandle)
        player = try? c.decodeIfPresent(Bool.self, forKey: .player)
        early26 = try? c.decodeIfPresent(Bool.self, forKey: .early26)
        o4b = try? c.decodeIfPresent(Bool.self, forKey: .o4b)
        werewolf = try? c.decodeIfPresent(Bool.self, forKey: .werewolf)
        roleIds = try? c.decodeIfPresent([String].self, forKey: .roleIds)
        voice = try? c.decodeIfPresent(VoiceState.self, forKey: .voice)
        left = try? c.decodeIfPresent(Bool.self, forKey: .left)
    }
}

public struct Role: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let color: String
    public let badge: String?
    public let icon: String?
    public let position: Int
    public let hoist: Bool
    public let perms: Int
    public let isDefault: Bool?
    public let isSystem: Bool?

    public init(
        id: String,
        name: String,
        color: String = "#9CA3AF",
        badge: String? = nil,
        icon: String? = nil,
        position: Int = 0,
        hoist: Bool = false,
        perms: Int = 0,
        isDefault: Bool? = nil,
        isSystem: Bool? = nil
    ) {
        self.id = id
        self.name = name
        self.color = color
        self.badge = badge
        self.icon = icon
        self.position = position
        self.hoist = hoist
        self.perms = perms
        self.isDefault = isDefault
        self.isSystem = isSystem
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        color = (try? c.decode(String.self, forKey: .color)) ?? "#9CA3AF"
        badge = try? c.decodeIfPresent(String.self, forKey: .badge)
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        position = (try? c.decode(Int.self, forKey: .position)) ?? 0
        hoist = (try? c.decode(Bool.self, forKey: .hoist)) ?? false
        perms = (try? c.decode(Int.self, forKey: .perms)) ?? 0
        isDefault = try? c.decodeIfPresent(Bool.self, forKey: .isDefault)
        isSystem = try? c.decodeIfPresent(Bool.self, forKey: .isSystem)
    }
}

public struct CustomEmoji: Codable, Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let fileId: String
    public let createdBy: String?
    public let createdAt: Int64?

    public var token: String { ":\(name):" }

    public func imageURL(serverBase: String?) -> URL? {
        RooftopConfig.fileURL(fileID: fileId, serverBase: serverBase, isHome: false)
    }

    /// Extracts `name` from a `:name:` custom emoji reaction/inline token (`[a-z0-9_]{2,32}`), or `nil`.
    public static func customTokenName(from raw: String) -> String? {
        guard raw.count >= 4, raw.count <= 34, raw.first == ":", raw.last == ":" else { return nil }
        let inner = String(raw.dropFirst().dropLast())
        guard inner.count >= 2, inner.count <= 32 else { return nil }
        for scalar in inner.unicodeScalars {
            let v = scalar.value
            let isLower = v >= 97 && v <= 122
            let isDigit = v >= 48 && v <= 57
            let isUnderscore = v == 95
            if !(isLower || isDigit || isUnderscore) { return nil }
        }
        return inner
    }

    public init(id: String = "", name: String, fileId: String, createdBy: String? = nil, createdAt: Int64? = nil) {
        self.id = id.isEmpty ? name : id
        self.name = name
        self.fileId = fileId
        self.createdBy = createdBy
        self.createdAt = createdAt
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, fileId, file, url, createdBy, createdAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let decodedName = (try? c.decode(String.self, forKey: .name)) ?? ""
        let decodedID = (try? c.decode(String.self, forKey: .id)) ?? ""
        let decodedFile = (try? c.decode(String.self, forKey: .fileId))
            ?? (try? c.decode(String.self, forKey: .file))
            ?? (try? c.decode(String.self, forKey: .url))
            ?? ""
        self.name = decodedName
        self.id = decodedID.isEmpty ? decodedName : decodedID
        self.fileId = decodedFile
        self.createdBy = try? c.decodeIfPresent(String.self, forKey: .createdBy)
        self.createdAt = try? c.decodeIfPresent(Int64.self, forKey: .createdAt)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(fileId, forKey: .fileId)
        try c.encodeIfPresent(createdBy, forKey: .createdBy)
        try c.encodeIfPresent(createdAt, forKey: .createdAt)
    }
}

// MARK: - Webhook Embeds & Workflows

public struct WebhookMeta: Codable, Equatable, Hashable, Sendable {
    public let id: String
    public let color: String?
    public let avatar: String?

    public init(id: String, color: String? = nil, avatar: String? = nil) {
        self.id = id
        self.color = color
        self.avatar = avatar
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        color = try? c.decodeIfPresent(String.self, forKey: .color)
        avatar = try? c.decodeIfPresent(String.self, forKey: .avatar)
    }
}

public struct WebhookEmbedField: Codable, Equatable, Hashable, Sendable {
    public let name: String
    public let value: String
    public let inline: Bool?

    public init(name: String, value: String, inline: Bool? = nil) {
        self.name = name
        self.value = value
        self.inline = inline
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        value = (try? c.decode(String.self, forKey: .value)) ?? ""
        inline = try? c.decodeIfPresent(Bool.self, forKey: .inline)
    }
}

public struct WebhookWorkflowStep: Codable, Equatable, Hashable, Sendable {
    public let name: String
    public let state: String
    public let seconds: Double?
    public let info: String?

    public init(name: String, state: String, seconds: Double? = nil, info: String? = nil) {
        self.name = name
        self.state = state
        self.seconds = seconds
        self.info = info
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        state = (try? c.decode(String.self, forKey: .state)) ?? "pending"
        seconds = try? c.decodeIfPresent(Double.self, forKey: .seconds)
        info = try? c.decodeIfPresent(String.self, forKey: .info)
    }
}

public struct WebhookWorkflow: Codable, Equatable, Hashable, Sendable {
    public let state: String
    public let steps: [WebhookWorkflowStep]
    public let error: String?

    public init(state: String, steps: [WebhookWorkflowStep] = [], error: String? = nil) {
        self.state = state
        self.steps = steps
        self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = (try? c.decode(String.self, forKey: .state)) ?? "running"
        steps = (try? c.decode([WebhookWorkflowStep].self, forKey: .steps)) ?? []
        error = try? c.decodeIfPresent(String.self, forKey: .error)
    }
}

public struct WebhookEmbed: Codable, Equatable, Hashable, Sendable {
    public let title: String?
    public let description: String?
    public let url: String?
    public let color: Int?
    public let icon: String?
    public let thumbnail: String?
    public let authorAvatar: String?
    public let fields: [WebhookEmbedField]?
    public let workflow: WebhookWorkflow?
    public let footer: String?
    public let timestamp: String?

    public init(
        title: String? = nil,
        description: String? = nil,
        url: String? = nil,
        color: Int? = nil,
        icon: String? = nil,
        thumbnail: String? = nil,
        authorAvatar: String? = nil,
        fields: [WebhookEmbedField]? = nil,
        workflow: WebhookWorkflow? = nil,
        footer: String? = nil,
        timestamp: String? = nil
    ) {
        self.title = title
        self.description = description
        self.url = url
        self.color = color
        self.icon = icon
        self.thumbnail = thumbnail
        self.authorAvatar = authorAvatar
        self.fields = fields
        self.workflow = workflow
        self.footer = footer
        self.timestamp = timestamp
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try? c.decodeIfPresent(String.self, forKey: .title)
        description = try? c.decodeIfPresent(String.self, forKey: .description)
        url = try? c.decodeIfPresent(String.self, forKey: .url)
        if let intColor = try? c.decode(Int.self, forKey: .color) {
            color = (0...0xFFFFFF).contains(intColor) ? intColor : nil
        } else if let hexColor = try? c.decode(String.self, forKey: .color) {
            color = Self.parseHexColor(hexColor)
        } else {
            color = nil
        }
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        thumbnail = Self.safeFileID(try? c.decodeIfPresent(String.self, forKey: .thumbnail))
        authorAvatar = Self.safeFileID(try? c.decodeIfPresent(String.self, forKey: .authorAvatar))
        fields = try? c.decodeIfPresent([WebhookEmbedField].self, forKey: .fields)
        workflow = try? c.decodeIfPresent(WebhookWorkflow.self, forKey: .workflow)
        footer = try? c.decodeIfPresent(String.self, forKey: .footer)
        timestamp = try? c.decodeIfPresent(String.self, forKey: .timestamp)
    }

    /// Accepts only a server-hosted 32-hex file ID (never external URLs).
    public static func safeFileID(_ raw: String?) -> String? {
        guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              s.count == 32,
              s.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }) else {
            return nil
        }
        return s
    }

    /// Parses `"#RRGGBB"` or `"RRGGBB"` into a 24-bit RGB integer (`0x000000...0xFFFFFF`).
    public static func parseHexColor(_ raw: String) -> Int? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let clean = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
        guard clean.count == 6, let value = Int(clean, radix: 16), (0...0xFFFFFF).contains(value) else {
            return nil
        }
        return value
    }

    /// Returns a validated `https://` URL only (rejects `http:`, `javascript:`, `data:`, etc.).
    public var safeHTTPSURL: URL? {
        guard let raw = url?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              let parsed = URL(string: raw),
              parsed.scheme?.lowercased() == "https",
              let host = parsed.host, !host.isEmpty else {
            return nil
        }
        return parsed
    }

    public var safeDisplayHost: String? {
        guard let host = safeHTTPSURL?.host?.lowercased() else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}

// MARK: - Files, Reactions, Replies, Polls, Messages

public struct FileRef: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let type: String
    public let width: Int?
    public let height: Int?
    public let name: String?
    public let size: Int64?
    public let poster: String?
    public let alt: String?
    public let spoiler: Bool?
    public let encrypted: Bool?

    public var isImage: Bool { type.hasPrefix("image/") }
    public var isVideo: Bool { type == "video/mp4" || type == "video/quicktime" || type == "video/webm" || type == "video/ogg" }
    public var isAudio: Bool { type.hasPrefix("audio/") }

    public init(id: String, type: String, width: Int? = nil, height: Int? = nil, name: String? = nil, size: Int64? = nil, poster: String? = nil, alt: String? = nil, spoiler: Bool? = nil, encrypted: Bool? = nil) {
        self.id = id
        self.type = type
        self.width = width
        self.height = height
        self.name = name
        self.size = size
        self.poster = poster
        self.alt = alt
        self.spoiler = spoiler
        self.encrypted = encrypted
    }

    /// What goes with the files sent (`fileMeta`): the names of the pictures, since the server keeps the same bytes once for
    /// everyone under nobody's name, what one wrote of them, and whether they are hidden until touched.
    static func meta(_ files: [String], names: [String: String], notes: [String: FileNote] = [:]) -> [String: [String: AnyHashable]]? {
        var out: [String: [String: AnyHashable]] = [:]
        for id in files {
            var one: [String: AnyHashable] = [:]
            if let name = notes[id]?.name ?? names[id], !name.isEmpty { one["name"] = name }
            if let alt = notes[id]?.alt, !alt.isEmpty { one["alt"] = alt }
            if notes[id]?.spoiler == true { one["spoiler"] = true }
            if !one.isEmpty { out[id] = one }
        }
        return out.isEmpty ? nil : out
    }

    /// A file of an encrypted message, as its words describe it.
    init(decrypted att: E2eeAttachmentDescriptor) {
        self.init(
            id: att.id,
            type: att.mime,
            width: att.width.map(Int.init),
            height: att.height.map(Int.init),
            name: att.name,
            size: Int64(att.size),
            alt: att.alt,
            spoiler: att.spoiler,
            encrypted: true
        )
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        type = (try? c.decode(String.self, forKey: .type)) ?? "application/octet-stream"
        width = try? c.decodeIfPresent(Int.self, forKey: .width)
        height = try? c.decodeIfPresent(Int.self, forKey: .height)
        name = try? c.decodeIfPresent(String.self, forKey: .name)
        size = try? c.decodeIfPresent(Int64.self, forKey: .size)
        poster = try? c.decodeIfPresent(String.self, forKey: .poster)
        alt = try? c.decodeIfPresent(String.self, forKey: .alt)
        spoiler = try? c.decodeIfPresent(Bool.self, forKey: .spoiler)
        encrypted = try? c.decodeIfPresent(Bool.self, forKey: .encrypted)
    }
}

/// What one says of a file one sends.
struct FileNote: Codable, Equatable, Sendable {
    /// As the server cuts it (`FILE_ALT_MAX`).
    static let altMax = 1000
    var alt: String?
    var spoiler: Bool?
    var name: String?

    /// On one line, as the server keeps it. Nil when nothing is said.
    static func cleanAlt(_ raw: String) -> String? {
        let line = ServerText.oneLine(raw, altMax)
        return line.isEmpty ? nil : line
    }
}

public struct Reaction: Codable, Equatable, Sendable, Hashable {
    public let emoji: String
    public let by: [String]
}

public struct ReplyRef: Codable, Equatable, Sendable {
    public let id: Int64
    public let author: String
    public let name: String
    public let text: String
    public let image: String?
    public let gone: Bool?

    public init(id: Int64, author: String, name: String, text: String, image: String? = nil, gone: Bool? = nil) {
        self.id = id
        self.author = author
        self.name = name
        self.text = text
        self.image = image
        self.gone = gone
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(Int64.self, forKey: .id)) ?? 0
        author = (try? c.decode(String.self, forKey: .author)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        image = try? c.decodeIfPresent(String.self, forKey: .image)
        gone = try? c.decodeIfPresent(Bool.self, forKey: .gone)
    }
}

public struct SystemEvent: Codable, Equatable, Sendable {
    public let kind: String
    public let target: String
    public let actor: String?
    public let reason: String?
    public let to: String?
}

public struct MessagePersona: Codable, Equatable, Sendable {
    public let id: String?
    public let name: String?
    public let handle: String?
    public let avatar: String?
    public let color: String?
    public let style: ChatStyle?

    public init(
        id: String? = nil,
        name: String? = nil,
        handle: String? = nil,
        avatar: String? = nil,
        color: String? = nil,
        style: ChatStyle? = nil
    ) {
        self.id = id
        self.name = name
        self.handle = handle
        self.avatar = avatar
        self.color = color
        self.style = style
    }

    public func toJSONDictionary() -> [String: Any] {
        var out: [String: Any] = [:]
        if let id { out["id"] = id }
        if let name { out["name"] = name }
        if let handle { out["handle"] = handle }
        if let avatar { out["avatar"] = avatar }
        if let color { out["color"] = color }
        if let style = RooftopChatStyleEngine.cleanChatStyle(style) {
            out["style"] = style.toJSONDictionary()
        }
        return out
    }
}

public struct ResolvedChatAuthor: Equatable, Sendable {
    public let avatarID: String?
    public let colorHex: String?
    public let isOfficial: Bool

    public init(avatarID: String?, colorHex: String?, isOfficial: Bool) {
        self.avatarID = avatarID
        self.colorHex = colorHex
        self.isOfficial = isOfficial
    }
}

/// Unified chat item displayed by `ChatView` for both Server Channels (`Message`) and Direct/Group Conversations (`Note`).
public struct ChatItem: Identifiable, Codable, Equatable, Sendable {
    public let id: Int64
    public let authorID: String
    public var authorName: String
    public var text: String
    public let at: Int64
    public var files: [FileRef]
    public var reactions: [Reaction]
    public var reply: ReplyRef?
    public var edited: Int64?
    public var isSystem: Bool
    public var isCall: Bool
    public var callDurationSec: Int?
    public var callMissed: Bool
    public var isWizz: Bool
    var sound: PlayedSound?
    /// A wizz or a sound: written across the conversation, not in it.
    var isAcross: Bool { isWizz || sound != nil }
    public var pinned: Bool
    public var persona: MessagePersona?
    public var isEncrypted: Bool
    public var e2eeEnvelope: [String: AnyCodable]?
    public var e2eeUnreadableReason: String?
    public var embeds: [WebhookEmbed]
    public var webhook: WebhookMeta?
    public var nonce: String?

    public init(
        id: Int64,
        authorID: String,
        authorName: String,
        text: String,
        at: Int64,
        files: [FileRef],
        reactions: [Reaction],
        reply: ReplyRef?,
        edited: Int64?,
        isSystem: Bool,
        isCall: Bool,
        callDurationSec: Int?,
        callMissed: Bool,
        isWizz: Bool,
        pinned: Bool,
        persona: MessagePersona?,
        isEncrypted: Bool,
        e2eeEnvelope: [String: AnyCodable]?,
        e2eeUnreadableReason: String?,
        embeds: [WebhookEmbed] = [],
        webhook: WebhookMeta? = nil,
        nonce: String? = nil,
        sound: PlayedSound? = nil
    ) {
        self.sound = sound
        self.id = id
        self.authorID = authorID
        self.authorName = authorName
        self.text = text
        self.at = at
        self.files = files
        self.reactions = reactions
        self.reply = reply
        self.edited = edited
        self.isSystem = isSystem
        self.isCall = isCall
        self.callDurationSec = callDurationSec
        self.callMissed = callMissed
        self.isWizz = isWizz
        self.pinned = pinned
        self.persona = persona
        self.isEncrypted = isEncrypted
        self.e2eeEnvelope = e2eeEnvelope
        self.e2eeUnreadableReason = e2eeUnreadableReason
        self.embeds = embeds
        self.webhook = webhook
        self.nonce = nonce
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(Int64.self, forKey: .id)) ?? 0
        authorID = (try? c.decode(String.self, forKey: .authorID)) ?? ""
        authorName = (try? c.decode(String.self, forKey: .authorName)) ?? ""
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        at = (try? c.decode(Int64.self, forKey: .at)) ?? 0
        files = (try? c.decode([FileRef].self, forKey: .files)) ?? []
        reactions = (try? c.decode([Reaction].self, forKey: .reactions)) ?? []
        reply = try? c.decodeIfPresent(ReplyRef.self, forKey: .reply)
        edited = try? c.decodeIfPresent(Int64.self, forKey: .edited)
        isSystem = (try? c.decode(Bool.self, forKey: .isSystem)) ?? false
        isCall = (try? c.decode(Bool.self, forKey: .isCall)) ?? false
        callDurationSec = try? c.decodeIfPresent(Int.self, forKey: .callDurationSec)
        callMissed = (try? c.decode(Bool.self, forKey: .callMissed)) ?? false
        isWizz = (try? c.decode(Bool.self, forKey: .isWizz)) ?? false
        sound = try? c.decodeIfPresent(PlayedSound.self, forKey: .sound)
        pinned = (try? c.decode(Bool.self, forKey: .pinned)) ?? false
        persona = try? c.decodeIfPresent(MessagePersona.self, forKey: .persona)
        isEncrypted = (try? c.decode(Bool.self, forKey: .isEncrypted)) ?? false
        e2eeEnvelope = try? c.decodeIfPresent([String: AnyCodable].self, forKey: .e2eeEnvelope)
        e2eeUnreadableReason = try? c.decodeIfPresent(String.self, forKey: .e2eeUnreadableReason)
        embeds = (try? c.decode([WebhookEmbed].self, forKey: .embeds)) ?? []
        webhook = try? c.decodeIfPresent(WebhookMeta.self, forKey: .webhook)
        nonce = try? c.decodeIfPresent(String.self, forKey: .nonce)
    }

    public var date: Date {
        Date(timeIntervalSince1970: TimeInterval(at) / 1000.0)
    }
}

public struct ChannelMessage: Codable, Equatable, Sendable {
    public let id: Int64
    public let channel: String
    public let author: String
    public let name: String
    public let text: String
    public let at: Int64
    public let files: [FileRef]?
    public let reactions: [Reaction]?
    public let reply: ReplyRef?
    public let edited: Int64?
    public let wizz: Bool?
    let sound: PlayedSound?
    public let event: SystemEvent?
    public let persona: MessagePersona?
    public let e2ee: AnyCodable?
    public let embeds: [WebhookEmbed]?
    public let webhook: WebhookMeta?
    public let nonce: String?

    /// Whether this channel message counts toward unread indicators (matches server & Android `countsUnread`).
    public var countsUnread: Bool { event == nil }

    public func toChatItem() -> ChatItem {
        let displayText: String
        if let ev = event, text.isEmpty {
            displayText = "\(ev.target) (\(ev.kind))"
        } else {
            displayText = text
        }
        let envDict = (e2ee?.value as? [String: Any])?.mapValues(AnyCodable.init)
        return ChatItem(
            id: id,
            authorID: author,
            authorName: persona?.name ?? name,
            text: displayText,
            at: at,
            files: files ?? [],
            reactions: reactions ?? [],
            reply: reply,
            edited: edited,
            isSystem: event != nil,
            isCall: false,
            callDurationSec: nil,
            callMissed: false,
            isWizz: wizz == true,
            pinned: false,
            persona: persona,
            isEncrypted: e2ee != nil,
            e2eeEnvelope: envDict,
            e2eeUnreadableReason: nil,
            embeds: embeds ?? [],
            webhook: webhook,
            nonce: nonce,
            sound: sound
        )
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(Int64.self, forKey: .id)) ?? 0
        channel = (try? c.decode(String.self, forKey: .channel)) ?? ""
        author = (try? c.decode(String.self, forKey: .author)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        at = (try? c.decode(Int64.self, forKey: .at)) ?? 0
        files = try? c.decodeIfPresent([FileRef].self, forKey: .files)
        reactions = try? c.decodeIfPresent([Reaction].self, forKey: .reactions)
        reply = try? c.decodeIfPresent(ReplyRef.self, forKey: .reply)
        edited = try? c.decodeIfPresent(Int64.self, forKey: .edited)
        wizz = try? c.decodeIfPresent(Bool.self, forKey: .wizz)
        sound = try? c.decodeIfPresent(PlayedSound.self, forKey: .sound)
        event = try? c.decodeIfPresent(SystemEvent.self, forKey: .event)
        persona = try? c.decodeIfPresent(MessagePersona.self, forKey: .persona)
        e2ee = try? c.decodeIfPresent(AnyCodable.self, forKey: .e2ee)
        embeds = try? c.decodeIfPresent([WebhookEmbed].self, forKey: .embeds)
        webhook = try? c.decodeIfPresent(WebhookMeta.self, forKey: .webhook)
        nonce = try? c.decodeIfPresent(String.self, forKey: .nonce)
    }
}

public struct ChannelRead: Codable, Equatable, Sendable {
    public let channel: String
    public let upTo: Int64
    public let unread: Int
    public let tagged: Int

    public init(channel: String, upTo: Int64, unread: Int, tagged: Int) {
        self.channel = channel
        self.upTo = upTo
        self.unread = unread
        self.tagged = tagged
    }
}

// MARK: - Home (Friends, DMs, Groups, Calls, Catch-up, Drops/Inventory)

public struct WhereInfo: Codable, Equatable, Sendable {
    public let base: String
    public let server: String
    public let room: String?
    public let roomId: String?
}

/// Lightweight server-synced summary of the latest visible message in a DM or group conversation.
/// When `e2ee` is present, `text` is always empty on the wire and on disk; clients decrypt locally in RAM.
public struct LastNotePreview: Codable, Equatable, Sendable {
    public let id: Int64
    public let from: String
    public var fromName: String?
    public var text: String
    public let at: Int64
    public var kind: String?
    public var fileCount: Int?
    public var callDurationSec: Int?
    public var e2ee: [String: AnyCodable]?

    public init(
        id: Int64,
        from: String,
        fromName: String? = nil,
        text: String = "",
        at: Int64,
        kind: String? = nil,
        fileCount: Int? = nil,
        callDurationSec: Int? = nil,
        e2ee: [String: AnyCodable]? = nil
    ) {
        self.id = id
        self.from = from
        self.fromName = fromName
        self.text = text
        self.at = at
        self.kind = kind
        self.fileCount = fileCount
        self.callDurationSec = callDurationSec
        self.e2ee = e2ee
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(Int64.self, forKey: .id)) ?? 0
        from = (try? c.decode(String.self, forKey: .from)) ?? ""
        fromName = try? c.decodeIfPresent(String.self, forKey: .fromName)
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        at = (try? c.decode(Int64.self, forKey: .at)) ?? 0
        kind = try? c.decodeIfPresent(String.self, forKey: .kind)
        fileCount = try? c.decodeIfPresent(Int.self, forKey: .fileCount)
        callDurationSec = try? c.decodeIfPresent(Int.self, forKey: .callDurationSec)
        e2ee = try? c.decodeIfPresent([String: AnyCodable].self, forKey: .e2ee)
    }

    /// Defense-in-depth before persisting to disk: never store decrypted plaintext alongside an E2EE envelope.
    public func strippedForDisk() -> LastNotePreview {
        guard e2ee != nil else { return self }
        return LastNotePreview(
            id: id,
            from: from,
            fromName: fromName,
            text: "",
            at: at,
            kind: "e2ee",
            fileCount: nil,
            callDurationSec: nil,
            e2ee: e2ee
        )
    }
}

/// Account-synced per-DM / group preferences: pin, hide/close, and mute/snooze (`shared/home.ts` `DmPref`).
public struct DmPref: Codable, Equatable, Sendable {
    public let with: String
    public var pinned: Bool?
    public var hidden: Bool?
    public var muted: Bool?
    public var mutedUntil: Int64?

    public init(with: String, pinned: Bool? = nil, hidden: Bool? = nil, muted: Bool? = nil, mutedUntil: Int64? = nil) {
        self.with = with
        self.pinned = pinned
        self.hidden = hidden
        self.muted = muted
        self.mutedUntil = mutedUntil
    }

    public func isMutedNow(nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> Bool {
        if muted == true { return true }
        if let until = mutedUntil, until > nowMs { return true }
        return false
    }

    public var isEmpty: Bool {
        pinned != true && hidden != true && muted != true && (mutedUntil ?? 0) <= 0
    }
}

public struct Person: Codable, Identifiable, Equatable, Sendable {
    public var profileBanner: String?
    public let id: String
    public var name: String
    public var avatar: String?
    public var online: Bool
    public var afk: Bool?
    public var official: Bool?
    public var rooftopTeam: Bool?
    public var early26: Bool?
    public var o4b: Bool?
    public var werewolf: Bool?
    public var status: String?
    public var mood: String?
    public var moodEmoji: String?
    public var displayName: String?
    public var color: String?
    public var whereInfo: WhereInfo?
    public var unread: Int
    public var lastAt: Int64
    public var lastPreview: LastNotePreview?

    enum CodingKeys: String, CodingKey {
        case profileBanner
        case id, name, avatar, online, afk, official, rooftopTeam, early26, o4b, werewolf, status, mood, moodEmoji, displayName, color, unread, lastAt, lastPreview
        case whereInfo = "where"
    }

    public var effectiveStatus: String {
        if !online { return "offline" }
        if status == "invisible" { return "offline" }
        if status == "busy" { return "busy" }
        if status == "away" || afk == true { return "away" }
        return "online"
    }

    public init(
        id: String,
        name: String,
        avatar: String? = nil,
        online: Bool = false,
        official: Bool? = nil,
        color: String? = nil,
        unread: Int = 0,
        lastAt: Int64 = 0,
        lastPreview: LastNotePreview? = nil
    ) {
        self.id = id
        self.name = name
        self.avatar = avatar
        self.online = online
        self.official = official
        self.color = color
        self.unread = unread
        self.lastAt = lastAt
        self.lastPreview = lastPreview
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        profileBanner = try? c.decodeIfPresent(String.self, forKey: .profileBanner)
        avatar = try? c.decodeIfPresent(String.self, forKey: .avatar)
        online = (try? c.decode(Bool.self, forKey: .online)) ?? false
        afk = try? c.decodeIfPresent(Bool.self, forKey: .afk)
        official = try? c.decodeIfPresent(Bool.self, forKey: .official)
        rooftopTeam = try? c.decodeIfPresent(Bool.self, forKey: .rooftopTeam)
        early26 = try? c.decodeIfPresent(Bool.self, forKey: .early26)
        o4b = try? c.decodeIfPresent(Bool.self, forKey: .o4b)
        werewolf = try? c.decodeIfPresent(Bool.self, forKey: .werewolf)
        status = try? c.decodeIfPresent(String.self, forKey: .status)
        mood = try? c.decodeIfPresent(String.self, forKey: .mood)
        moodEmoji = try? c.decodeIfPresent(String.self, forKey: .moodEmoji)
        displayName = try? c.decodeIfPresent(String.self, forKey: .displayName)
        color = try? c.decodeIfPresent(String.self, forKey: .color)
        whereInfo = try? c.decodeIfPresent(WhereInfo.self, forKey: .whereInfo)
        unread = (try? c.decode(Int.self, forKey: .unread)) ?? 0
        lastAt = (try? c.decode(Int64.self, forKey: .lastAt)) ?? 0
        lastPreview = try? c.decodeIfPresent(LastNotePreview.self, forKey: .lastPreview)
    }

    public func strippedForDisk() -> Person {
        guard let prev = lastPreview, prev.e2ee != nil else { return self }
        var copy = self
        copy.lastPreview = prev.strippedForDisk()
        return copy
    }
}

public struct GroupMember: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let avatar: String?
    public let rooftopTeam: Bool?

    public init(id: String, name: String, avatar: String? = nil, rooftopTeam: Bool? = nil) {
        self.id = id
        self.name = name
        self.avatar = avatar
        self.rooftopTeam = rooftopTeam
    }
}

public struct GroupChat: Codable, Identifiable, Equatable, Sendable {
    /// As the server counts them (`GROUP_MAX`, and the cut of `namegroup`).
    static let most = 10, nameMax = 40

    public let id: String
    public var name: String
    public var icon: String?
    public var owner: String?
    public var people: [GroupMember]
    public var unread: Int
    public var lastAt: Int64
    public var lastPreview: LastNotePreview?

    public init(
        id: String,
        name: String,
        icon: String? = nil,
        owner: String? = nil,
        people: [GroupMember] = [],
        unread: Int = 0,
        lastAt: Int64 = 0,
        lastPreview: LastNotePreview? = nil
    ) {
        self.id = id
        self.name = name
        self.icon = icon
        self.owner = owner
        self.people = people
        self.unread = unread
        self.lastAt = lastAt
        self.lastPreview = lastPreview
    }

    public var displayTitle: String {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.isEmpty { return clean }
        let names = people.map(\.name).filter { !$0.isEmpty }
        return names.isEmpty ? "Group" : names.joined(separator: ", ")
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        owner = try? c.decodeIfPresent(String.self, forKey: .owner)
        people = (try? c.decode([GroupMember].self, forKey: .people)) ?? []
        unread = (try? c.decode(Int.self, forKey: .unread)) ?? 0
        lastAt = (try? c.decode(Int64.self, forKey: .lastAt)) ?? 0
        lastPreview = try? c.decodeIfPresent(LastNotePreview.self, forKey: .lastPreview)
    }

    public func strippedForDisk() -> GroupChat {
        guard let prev = lastPreview, prev.e2ee != nil else { return self }
        var copy = self
        copy.lastPreview = prev.strippedForDisk()
        return copy
    }
}

public struct DmRequest: Codable, Identifiable, Equatable, Sendable {
    public let mode: String?
    public var id: String { from }
    public let from: String
    public let name: String
    public let avatar: String?
    public let preview: String
    public let at: Int64
    public let unread: Int

    public init(from: String, name: String, avatar: String? = nil, preview: String = "", at: Int64 = 0, unread: Int = 0) {
        self.mode = nil
        self.from = from
        self.name = name
        self.avatar = avatar
        self.preview = preview
        self.at = at
        self.unread = unread
    }
}

public struct DirectNote: Codable, Equatable, Sendable {
    public let id: Int64
    public let from: String
    public let text: String
    public let at: Int64
    public let files: [FileRef]?
    public let reactions: [Reaction]?
    public let wizz: Bool?
    let sound: PlayedSound?
    public let call: Bool?
    public let callDurationSec: Int?
    public let callMissed: Bool?
    public let system: Bool?
    /// A sound played to the call of the conversation.
    let heard: PlayedSound?
    public let reply: ReplyRef?
    public let edited: Int64?
    public let pinned: Bool?
    public let persona: MessagePersona?
    public let e2ee: AnyCodable?
    public let nonce: String?

    /// Whether it makes its conversation unread, as the server counts: not a system line (someone pinned, joined…) nor a sound played to a call.
    public var countsUnread: Bool { system != true && heard == nil }

    public func toChatItem(authorName: String) -> ChatItem {
        let envDict = (e2ee?.value as? [String: Any])?.mapValues(AnyCodable.init)
        return ChatItem(
            id: id,
            authorID: from,
            authorName: persona?.name ?? authorName,
            text: text,
            at: at,
            files: files ?? [],
            reactions: reactions ?? [],
            reply: reply,
            edited: edited,
            isSystem: system == true,
            isCall: call == true,
            callDurationSec: callDurationSec,
            callMissed: callMissed == true,
            isWizz: wizz == true,
            pinned: pinned == true,
            persona: persona,
            isEncrypted: e2ee != nil,
            e2eeEnvelope: envDict,
            e2eeUnreadableReason: nil,
            nonce: nonce,
            sound: sound ?? heard
        )
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(Int64.self, forKey: .id)) ?? 0
        from = (try? c.decode(String.self, forKey: .from)) ?? ""
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        at = (try? c.decode(Int64.self, forKey: .at)) ?? 0
        files = try? c.decodeIfPresent([FileRef].self, forKey: .files)
        reactions = try? c.decodeIfPresent([Reaction].self, forKey: .reactions)
        wizz = try? c.decodeIfPresent(Bool.self, forKey: .wizz)
        sound = try? c.decodeIfPresent(PlayedSound.self, forKey: .sound)
        call = try? c.decodeIfPresent(Bool.self, forKey: .call)
        callDurationSec = try? c.decodeIfPresent(Int.self, forKey: .callDurationSec)
        callMissed = try? c.decodeIfPresent(Bool.self, forKey: .callMissed)
        system = try? c.decodeIfPresent(Bool.self, forKey: .system)
        heard = try? c.decodeIfPresent(PlayedSound.self, forKey: .heard)
        reply = try? c.decodeIfPresent(ReplyRef.self, forKey: .reply)
        edited = try? c.decodeIfPresent(Int64.self, forKey: .edited)
        pinned = try? c.decodeIfPresent(Bool.self, forKey: .pinned)
        persona = try? c.decodeIfPresent(MessagePersona.self, forKey: .persona)
        e2ee = try? c.decodeIfPresent(AnyCodable.self, forKey: .e2ee)
        nonce = try? c.decodeIfPresent(String.self, forKey: .nonce)
    }
}

public struct InCallPerson: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let muted: Bool
    public let deafened: Bool
    public let cam: Bool?
    public let screen: Bool?
    public let noClips: Bool?
    public let recording: Bool?
}

public struct LiveDevice: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String
    public let os: String
    public let version: String?
    public let connectedAt: Int64?
    public let current: Bool?
}

/// One sign-in of the account, connected now or not (`GET /account/devices`).
public struct AccountDevice: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public var label: String?
    public let kind: String?
    public let os: String?
    public let browser: String?
    public let version: String?
    public let current: Bool?

    /// The name given to it, or what it is.
    public var title: String {
        if let label, !label.isEmpty { return label }
        switch kind {
        case "ios": return "iPhone"
        case "android": return "Android"
        default:
            let what = (kind == "web" ? [browser, os] : [os]).compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            return what.isEmpty ? "Rooftop" : what
        }
    }
}

/// Who may write to one in private (`shared/home.ts` DM_PRIVACY_MODES).
public enum DmPrivacy: String, CaseIterable, Sendable {
    case friends
    case privateServers = "private_servers"
    case servers
    case everyone
}

public struct LootCrate: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String
    public let rewardType: String
    public let rewardId: String
    public let grantedAt: Int64
    public let openedAt: Int64?

    public var isOpened: Bool { (openedAt ?? 0) > 0 }
}

public struct OwnedBadge: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let earnedAt: Int64
    public let equipped: Bool
}

public struct InventorySnapshot: Codable, Equatable, Sendable {
    public var crates: [LootCrate]
    public var badges: [OwnedBadge]
    public var early26VoiceMs: Int64

    public init(crates: [LootCrate] = [], badges: [OwnedBadge] = [], early26VoiceMs: Int64 = 0) {
        self.crates = crates
        self.badges = badges
        self.early26VoiceMs = early26VoiceMs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        crates = (try? c.decode([LootCrate].self, forKey: .crates)) ?? []
        badges = (try? c.decode([OwnedBadge].self, forKey: .badges)) ?? []
        early26VoiceMs = (try? c.decode(Int64.self, forKey: .early26VoiceMs)) ?? 0
    }

    public var unopenedCount: Int {
        crates.filter { !$0.isOpened }.count
    }
}

public struct CatchupLiveMember: Codable, Equatable, Sendable {
    public let name: String
    public let avatar: String?
}

public struct CatchupServerSummary: Codable, Identifiable, Equatable, Sendable {
    public var id: String { slug }
    public let slug: String
    public let name: String
    public let icon: String?
    public let unread: Int
    public let mentions: Int
    public let liveCount: Int

    public init(slug: String, name: String, icon: String? = nil, unread: Int = 0, mentions: Int = 0, liveCount: Int = 0) {
        self.slug = slug
        self.name = name
        self.icon = icon
        self.unread = unread
        self.mentions = mentions
        self.liveCount = liveCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = (try? c.decode(String.self, forKey: .slug)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? slug
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        unread = (try? c.decode(Int.self, forKey: .unread)) ?? 0
        mentions = (try? c.decode(Int.self, forKey: .mentions)) ?? 0
        liveCount = (try? c.decode(Int.self, forKey: .liveCount)) ?? 0
    }
}

public struct CatchupChannelItem: Codable, Identifiable, Equatable, Sendable {
    public var id: String { "\(serverSlug):\(channelId)" }
    public let serverSlug: String
    public let serverName: String
    public let serverIcon: String?
    public let channelId: String
    public let textChannelId: String
    public let channelName: String
    public let channelKind: String
    public let unread: Int
    public let mentions: Int
    public let muted: Bool
    public let lastAt: Int64
    public let lastAuthor: String?
    public let lastAuthorAvatar: String?
    public let lastAuthorIsWebhook: Bool
    public let lastAuthorColor: String?
    public let lastSnippet: String?
    public let lastMediaKind: String?
    public let lastMediaUrl: String?
    public let lastMediaCount: Int?
    public let unreadAuthors: Int?
    public let liveCount: Int
    public let liveMembers: [CatchupLiveMember]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        serverSlug = (try? c.decode(String.self, forKey: .serverSlug)) ?? ""
        serverName = (try? c.decode(String.self, forKey: .serverName)) ?? ""
        serverIcon = try? c.decodeIfPresent(String.self, forKey: .serverIcon)
        channelId = (try? c.decode(String.self, forKey: .channelId)) ?? ""
        textChannelId = (try? c.decode(String.self, forKey: .textChannelId)) ?? channelId
        channelName = (try? c.decode(String.self, forKey: .channelName)) ?? ""
        channelKind = (try? c.decode(String.self, forKey: .channelKind)) ?? "text"
        unread = (try? c.decode(Int.self, forKey: .unread)) ?? 0
        mentions = (try? c.decode(Int.self, forKey: .mentions)) ?? 0
        muted = (try? c.decode(Bool.self, forKey: .muted)) ?? false
        lastAt = (try? c.decode(Int64.self, forKey: .lastAt)) ?? 0
        lastAuthor = try? c.decodeIfPresent(String.self, forKey: .lastAuthor)
        lastAuthorAvatar = try? c.decodeIfPresent(String.self, forKey: .lastAuthorAvatar)
        lastAuthorIsWebhook = (try? c.decode(Bool.self, forKey: .lastAuthorIsWebhook)) ?? false
        lastAuthorColor = try? c.decodeIfPresent(String.self, forKey: .lastAuthorColor)
        lastSnippet = try? c.decodeIfPresent(String.self, forKey: .lastSnippet)
        lastMediaKind = try? c.decodeIfPresent(String.self, forKey: .lastMediaKind)
        lastMediaUrl = try? c.decodeIfPresent(String.self, forKey: .lastMediaUrl)
        lastMediaCount = try? c.decodeIfPresent(Int.self, forKey: .lastMediaCount)
        unreadAuthors = try? c.decodeIfPresent(Int.self, forKey: .unreadAuthors)
        liveCount = (try? c.decode(Int.self, forKey: .liveCount)) ?? 0
        liveMembers = (try? c.decode([CatchupLiveMember].self, forKey: .liveMembers)) ?? []
    }
}

public struct HomeCatchupResponse: Codable, Equatable, Sendable {
    public var items: [CatchupChannelItem]
    public var servers: [CatchupServerSummary]
    public var totalUnread: Int
    public var totalMentions: Int

    public init(items: [CatchupChannelItem] = [], servers: [CatchupServerSummary] = [], totalUnread: Int = 0, totalMentions: Int = 0) {
        self.items = items
        self.servers = servers
        self.totalUnread = totalUnread
        self.totalMentions = totalMentions
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = (try? c.decode([CatchupChannelItem].self, forKey: .items)) ?? []
        servers = (try? c.decode([CatchupServerSummary].self, forKey: .servers)) ?? []
        totalUnread = (try? c.decode(Int.self, forKey: .totalUnread)) ?? 0
        totalMentions = (try? c.decode(Int.self, forKey: .totalMentions)) ?? 0
    }
}

/// What `/api/preview` says of a link.
public struct LinkPreview: Decodable, Equatable, Sendable {
    public let title: String?
    public let description: String?
    public let siteName: String?
    public let image: String?
}

public struct GifItem: Codable, Identifiable, Equatable, Sendable {
    public var id: String { url }
    public let url: String
    public let preview: String
    public let width: Int
    public let height: Int
    public let title: String

    public var messageText: String {
        "\(url)#\(width)x\(height)"
    }
}

public struct UserProfile: Codable, Equatable, Sendable {
    public var profileBanner: String?
    public var id: String?
    public var isDefault: Bool?
    public var name: String?
    public var displayName: String?
    public var avatar: String?
    public var mood: String?
    public var color: String?
    public var style: ChatStyle?

    enum CodingKeys: String, CodingKey {
        case profileBanner
        case id
        case isDefault = "default"
        case name
        case displayName
        case avatar
        case mood
        case color
        case style
    }

    public init(
        id: String? = RooftopChatStyleEngine.defaultProfileID,
        isDefault: Bool? = nil,
        name: String? = nil,
        displayName: String? = nil,
        avatar: String? = nil,
        mood: String? = nil,
        color: String? = nil,
        style: ChatStyle? = nil
    ) {
        self.id = id
        self.isDefault = isDefault
        self.name = name
        self.displayName = displayName
        self.avatar = avatar
        self.mood = mood
        self.color = color
        self.style = style
    }
}

public struct SharedIntakePayload: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public struct SharedFile: Identifiable, Equatable, Sendable {
        public let id = UUID()
        public let url: URL
        public let name: String
        public let mimeType: String
        public let size: Int64

        public init(url: URL, name: String, mimeType: String, size: Int64 = 0) {
            self.url = url
            self.name = name
            self.mimeType = mimeType
            self.size = size
        }

        public var isImage: Bool { mimeType.lowercased().hasPrefix("image/") }
        public var isVideo: Bool { mimeType.lowercased().hasPrefix("video/") }
        public var isAudio: Bool { mimeType.lowercased().hasPrefix("audio/") }
    }

    public let title: String?
    public let texts: [String]
    public let files: [SharedFile]
    public let suggestedTarget: String?

    public init(title: String? = nil, texts: [String] = [], files: [SharedFile] = [], suggestedTarget: String? = nil) {
        self.title = title
        self.texts = texts
        self.files = files
        self.suggestedTarget = suggestedTarget
    }
}

// MARK: - Lightweight AnyCodable helper for opaque JSON fields

public struct AnyCodable: Codable, Equatable, @unchecked Sendable {
    public let value: Any

    public init(_ value: Any) {
        self.value = value
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            value = NSNull()
        } else if let b = try? container.decode(Bool.self) {
            value = b
        } else if let i = try? container.decode(Int64.self) {
            value = i
        } else if let d = try? container.decode(Double.self) {
            value = d
        } else if let s = try? container.decode(String.self) {
            value = s
        } else if let a = try? container.decode([AnyCodable].self) {
            value = a.map(\.value)
        } else if let o = try? container.decode([String: AnyCodable].self) {
            value = o.mapValues(\.value)
        } else {
            value = NSNull()
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch value {
        case is NSNull:
            try container.encodeNil()
        case let nested as AnyCodable:
            try nested.encode(to: encoder)
        case let b as Bool:
            try container.encode(b)
        case let i as Int:
            try container.encode(i)
        case let i as Int64:
            try container.encode(i)
        case let u as UInt:
            try container.encode(u)
        case let u as UInt64:
            try container.encode(u)
        case let d as Double:
            try container.encode(d)
        case let s as String:
            try container.encode(s)
        case let arr as [AnyCodable]:
            try container.encode(arr)
        case let arr as [Any]:
            try container.encode(arr.map(AnyCodable.init))
        case let dict as [String: AnyCodable]:
            try container.encode(dict)
        case let dict as [String: Any]:
            try container.encode(dict.mapValues(AnyCodable.init))
        default:
            try container.encodeNil()
        }
    }

    public static func == (lhs: AnyCodable, rhs: AnyCodable) -> Bool {
        String(describing: lhs.value) == String(describing: rhs.value)
    }
}
