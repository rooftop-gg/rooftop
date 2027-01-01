import Foundation

/// Authoritative Keychain-backed session cookie jar + UserDefaults preferences & persistent drafts.
/// Enforces atomic epoch guards (matching `native/crates/rooftop-net/src/account/cookies.rs`)
/// and bounded cache/draft retention.
public final class SessionStore: @unchecked Sendable {
    private static let cookieService = "gg.rooftop.Rooftop.session"
    private static let cookieAccount = "account-cookie-jar"
    private static let customServersAccount = "saved-custom-servers"

    private let lock = NSLock()
    private let defaults: UserDefaults
    let useKeychain: Bool

    private var cookies: [String: String] = [:]
    private var cookieRev: UInt64 = 0
    private var authEpoch: UInt64 = 0
    private var signoutEpoch: UInt64 = 0
    private var passCache: [String: (token: String, at: Date)] = [:]

    private enum Keys {
        static let themeChoice = "rooftop.ios.themeChoice"
        static let langOverride = "rooftop.ios.langOverride"
        static let translateLang = "rooftop.ios.translateLang"
        static let translateOff = "rooftop.ios.translateOff"
        static let rememberedEmail = "rooftop.ios.rememberedEmail"
        static let legacyShellReads = "rooftop.ios.legacyShellReads"
        static let seenVersion = "rooftop.ios.seenReleaseVersion"
        static let feedbackDraft = "rooftop.ios.feedbackDraft"
        static let draftLangs = "rooftop.ios.draftLangs"
        static let recentDraftLangs = "rooftop.ios.recentDraftLangs"
        static let autoTranslateTargets = "rooftop.ios.autoTranslateTargets"
        static let sentPlaces = "rooftop.ios.sentPlaces"
        static let recentEmails = "rooftop.ios.recentEmails"
        static let customServers = "rooftop.ios.customServers"
        static let savedCustomServers = "rooftop.ios.savedCustomServers"
        static let lastOwnServer = "rooftop.ios.lastOwnServer"
        static let pushShowText = "rooftop.ios.pushShowText"
        static let speakerDefault = "rooftop.ios.speakerDefault"
        static let cameraQuality = "rooftop.ios.cameraQuality"
        static let allowVoiceInClips = "rooftop.ios.allowVoiceInClips"
        static let fontScale = "rooftop.ios.fontScale"
        static let accountID = "rooftop.ios.accountID"
        static let lastAccount = "rooftop.ios.lastAccount"
        static let dmE2ee = "rooftop.ios.dmE2ee"
        static let dmE2eeToggleTs = "rooftop.ios.dmE2eeToggleTs"
        static let encryptedChannels = "rooftop.ios.encryptedChannels"
        static let spaceLayout = "rooftop.ios.spaceLayout"
        static let chatStyleView = "rooftop.ios.chatStyleView"
        static let ambiance = "rooftop.ios.ambiance"
        static let unsentLook = "rooftop.ios.unsentLook"
        static let hearing = "rooftop.ios.hearing"
        static let rulesRead = "rooftop.ios.rulesRead."
        static let soundboxVolume = "rooftop.ios.soundboxVolume"
        static let soundboxFavorites = "rooftop.ios.soundboxFavorites"
        static let soundboxEntrance = "rooftop.ios.soundboxEntrance"
        static let voiceChoices = "rooftop.ios.voiceChoices"
        static let homeCatchupHiddenServers = "rooftop.ios.homeCatchupHiddenServers"
        static let updateLastCheckedAt = "rooftop.ios.update.lastCheckedAt"
        static let updateDismissedAt = "rooftop.ios.update.dismissedAt"
        static let updateFirstSeenVersion = "rooftop.ios.update.firstSeenVersion"
        static let updateFirstSeenAt = "rooftop.ios.update.firstSeenAt"
    }

    public init(defaults: UserDefaults = .standard, useKeychain: Bool = true) {
        self.defaults = defaults
        self.useKeychain = useKeychain
        _ = readKeptSession()
    }

    /// False while the phone was not unlocked since it started: a call can open the app before that, and a session that
    /// cannot be read yet is not a session that ended.
    func readKeptSession() -> Bool {
        guard useKeychain, !hasSessionCookie else { return true }
        let kept = DeviceIdentity.lookUpKeychain(service: Self.cookieService, account: Self.cookieAccount)
        if let raw = kept.data, let header = String(data: raw, encoding: .utf8), !header.isEmpty {
            lock.lock()
            if cookies.isEmpty { cookies = Self.parseCookieHeader(header) }
            lock.unlock()
        }
        return !kept.locked
    }

    // MARK: - Cookie Jar (Thread-Safe)

    public struct CookieSnapshot: Sendable {
        public let header: String?
        public let authEpoch: UInt64
        public let signoutEpoch: UInt64
        public let cookieRev: UInt64
    }

    public func snapshot() -> CookieSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return CookieSnapshot(
            header: Self.formatCookieHeader(cookies),
            authEpoch: authEpoch,
            signoutEpoch: signoutEpoch,
            cookieRev: cookieRev
        )
    }

    public var hasSessionCookie: Bool {
        lock.lock()
        defer { lock.unlock() }
        return !cookies.isEmpty
    }

    public func currentCookieHeader() -> String? {
        lock.lock()
        defer { lock.unlock() }
        return Self.formatCookieHeader(cookies)
    }

    public func replaceCookieHeader(_ rawHeader: String?) -> String? {
        lock.lock()
        let prev = Self.formatCookieHeader(cookies)
        if let rawHeader, !rawHeader.isEmpty {
            cookies = Self.parseCookieHeader(rawHeader)
        } else {
            cookies.removeAll()
        }
        cookieRev &+= 1
        authEpoch &+= 1
        signoutEpoch &+= 1
        passCache.removeAll()
        let next = Self.formatCookieHeader(cookies)
        lock.unlock()
        persistCookieHeader(next)
        return prev
    }

    public func clearInvalidatedSession(expectedAuth: UInt64, expectedRev: UInt64) {
        lock.lock()
        guard !cookies.isEmpty, authEpoch == expectedAuth, cookieRev == expectedRev else {
            lock.unlock()
            return
        }
        cookies.removeAll()
        cookieRev &+= 1
        authEpoch &+= 1
        passCache.removeAll()
        lock.unlock()
        persistCookieHeader(nil)
    }

    /// Apply `Set-Cookie` headers from an HTTP response if authEpoch has not changed since the request started.
    @discardableResult
    public func absorbSetCookies(_ setCookies: [String], expectedAuth: UInt64, serverDate: Date = Date()) -> (authEpoch: UInt64, cookieRev: UInt64)? {
        lock.lock()
        guard authEpoch == expectedAuth else {
            lock.unlock()
            return nil
        }
        var mutated = false
        for raw in setCookies {
            guard let (name, value, expired) = Self.parseSetCookie(raw, now: serverDate) else { continue }
            if expired {
                if cookies.removeValue(forKey: name) != nil { mutated = true }
            } else {
                if cookies[name] != value {
                    cookies[name] = value
                    mutated = true
                }
            }
        }
        if mutated {
            cookieRev &+= 1
        }
        let result = (authEpoch, cookieRev)
        let persisted = mutated ? Self.formatCookieHeader(cookies) : nil
        let isEmptyAfterMutation = mutated && cookies.isEmpty
        lock.unlock()
        if mutated {
            persistCookieHeader(isEmptyAfterMutation ? nil : persisted)
        }
        return result
    }

    /// Install cookies from a completed OTP sign-in only if no explicit sign-out occurred in flight.
    public func commitSignInCookies(_ merged: [String: String?], expectedSignoutEpoch: UInt64) -> Bool {
        lock.lock()
        guard signoutEpoch == expectedSignoutEpoch else {
            lock.unlock()
            return false
        }
        for (name, val) in merged {
            if let val {
                cookies[name] = val
            } else {
                cookies.removeValue(forKey: name)
            }
        }
        guard !cookies.isEmpty else {
            lock.unlock()
            return false
        }
        cookieRev &+= 1
        authEpoch &+= 1
        passCache.removeAll()
        let next = Self.formatCookieHeader(cookies)
        lock.unlock()
        persistCookieHeader(next)
        return true
    }

    // MARK: - Per-Audience Pass Token Cache (240s TTL)

    public func cachedPass(for audience: String) -> String? {
        lock.lock()
        defer { lock.unlock() }
        guard !cookies.isEmpty, let entry = passCache[audience] else { return nil }
        if Date().timeIntervalSince(entry.at) < 240 {
            return entry.token
        }
        passCache.removeValue(forKey: audience)
        return nil
    }

    public func storePass(_ token: String, for audience: String, expectedAuth: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard authEpoch == expectedAuth, !cookies.isEmpty else { return false }
        passCache[audience] = (token, Date())
        return true
    }

    public func invalidatePass(for audience: String) {
        lock.lock()
        defer { lock.unlock() }
        passCache.removeValue(forKey: audience)
    }

    public func clearPassCache() {
        lock.lock()
        defer { lock.unlock() }
        passCache.removeAll()
    }

    // MARK: - Preferences & Persistent Drafts

    public var themeChoice: RooftopThemeChoice {
        get {
            guard let raw = defaults.string(forKey: Keys.themeChoice),
                  let parsed = RooftopThemeChoice(rawValue: raw) else {
                return .obsidian
            }
            return parsed
        }
        set { defaults.set(newValue.rawValue, forKey: Keys.themeChoice) }
    }

    public var langOverride: RooftopLang? {
        get { RooftopLang.parse(defaults.string(forKey: Keys.langOverride)) }
        set {
            if let newValue {
                defaults.set(newValue.rawValue, forKey: Keys.langOverride)
            } else {
                defaults.removeObject(forKey: Keys.langOverride)
            }
        }
    }

    public static let maxHiddenCatchupServers = 128

    public static func normalizeHiddenCatchupServers(_ raw: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for entry in raw {
            let slug = entry.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !slug.isEmpty, seen.insert(slug).inserted else { continue }
            out.append(slug)
            if out.count >= maxHiddenCatchupServers { break }
        }
        return out
    }

    public var homeCatchupHiddenServers: [String] {
        get { Self.normalizeHiddenCatchupServers(defaults.stringArray(forKey: Keys.homeCatchupHiddenServers) ?? []) }
        set {
            let clean = Self.normalizeHiddenCatchupServers(newValue)
            if clean.isEmpty {
                defaults.removeObject(forKey: Keys.homeCatchupHiddenServers)
            } else {
                defaults.set(clean, forKey: Keys.homeCatchupHiddenServers)
            }
        }
    }

    public var effectiveLang: RooftopLang {
        langOverride ?? RooftopLang.fromDeviceLocale()
    }

    /// The language chosen to translate the chat into. Nil follows the app's.
    public var translateLang: String? {
        get { TranslateLang.of(defaults.string(forKey: Keys.translateLang))?.code }
        set {
            if let code = TranslateLang.of(newValue)?.code {
                defaults.set(code, forKey: Keys.translateLang)
            } else {
                defaults.removeObject(forKey: Keys.translateLang)
            }
        }
    }

    /// The language one answers in, by conversation: apart from the one messages are read in.
    func draftLang(_ conversation: String) -> String? { DraftTranslation.lang(of: conversation, in: draftLangs) }

    func setDraftLang(_ code: String?, for conversation: String) {
        defaults.set(DraftTranslation.set(code, for: conversation, in: draftLangs), forKey: Keys.draftLangs)
        if let code { defaults.set(DraftTranslation.recent(code, before: recentDraftLangs), forKey: Keys.recentDraftLangs) }
    }

    func forgetDraftLangs() {
        defaults.removeObject(forKey: Keys.draftLangs)
        defaults.removeObject(forKey: Keys.recentDraftLangs)
        defaults.removeObject(forKey: Keys.autoTranslateTargets)
        defaults.removeObject(forKey: Keys.sentPlaces)
    }

    /// Conversations where auto-translation is turned on, kept per account and cleared on sign-out.
    public var autoTranslateTargets: Set<String> {
        get { Set(defaults.stringArray(forKey: Keys.autoTranslateTargets) ?? []) }
        set {
            let trimmed = Array(newValue.prefix(200))
            if trimmed.isEmpty {
                defaults.removeObject(forKey: Keys.autoTranslateTargets)
            } else {
                defaults.set(trimmed, forKey: Keys.autoTranslateTargets)
            }
        }
    }

    /// Recent share destinations (`destination.id` -> unix ms), bounded and cleared on sign-out.
    public var sentPlaces: [String: Int64] {
        get {
            guard let raw = defaults.dictionary(forKey: Keys.sentPlaces) else { return [:] }
            var out: [String: Int64] = [:]
            for (k, v) in raw {
                if let n = (v as? NSNumber)?.int64Value { out[k] = n }
            }
            return out
        }
        set {
            let capped = newValue.sorted { $0.value > $1.value }.prefix(120)
            var dict: [String: NSNumber] = [:]
            for (k, v) in capped { dict[k] = NSNumber(value: v) }
            if dict.isEmpty {
                defaults.removeObject(forKey: Keys.sentPlaces)
            } else {
                defaults.set(dict, forKey: Keys.sentPlaces)
            }
        }
    }

    public func rememberSentPlace(_ key: String, at ms: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        guard !key.isEmpty else { return }
        var current = sentPlaces
        current[key] = ms
        sentPlaces = current
    }

    var recentDraftLangs: [String] { defaults.stringArray(forKey: Keys.recentDraftLangs) ?? [] }

    private var draftLangs: [[String]] { defaults.array(forKey: Keys.draftLangs) as? [[String]] ?? [] }

    /// Whether the chat offers to translate at all.
    public var translateOn: Bool {
        get { !defaults.bool(forKey: Keys.translateOff) }
        set { defaults.set(!newValue, forKey: Keys.translateOff) }
    }

    public var rememberedEmail: String? {
        get { defaults.string(forKey: Keys.rememberedEmail) }
        set {
            if let newValue, !newValue.isEmpty {
                defaults.set(newValue, forKey: Keys.rememberedEmail)
            } else {
                defaults.removeObject(forKey: Keys.rememberedEmail)
            }
        }
    }

    static let legacyShellDone = 99
    /// Launches that tried to read what the web shell left, or `legacyShellDone` once it is settled.
    var legacyShellReads: Int {
        get { defaults.integer(forKey: Keys.legacyShellReads) }
        set { defaults.set(newValue, forKey: Keys.legacyShellReads) }
    }

    public var seenReleaseVersion: String? {
        get { defaults.string(forKey: Keys.seenVersion) }
        set { defaults.set(newValue, forKey: Keys.seenVersion) }
    }

    /// Preserved across accidental modal dismissal so mobile feedback drafts are not lost.
    public var feedbackDraft: String {
        get { defaults.string(forKey: Keys.feedbackDraft) ?? "" }
        set {
            let clamped = String(newValue.prefix(4000))
            if clamped.isEmpty {
                defaults.removeObject(forKey: Keys.feedbackDraft)
            } else {
                defaults.set(clamped, forKey: Keys.feedbackDraft)
            }
        }
    }

    /// On this phone only: never sent, left out of its backups, and gone as one signs out.
    func friendNote(_ id: String) -> String { FriendNoteFile.onThisPhone.read()[id] ?? "" }

    func setFriendNote(_ words: String, for id: String) {
        let file = FriendNoteFile.onThisPhone
        file.write(FriendNote.set(words, for: id, in: file.read()))
    }

    func forgetFriendNotes() { FriendNoteFile.onThisPhone.write([:]) }

    /// The account signed in, as the server last named it. Nil once signed out.
    var accountID: String? {
        get { defaults.string(forKey: Keys.accountID) }
        set { defaults.set(newValue, forKey: Keys.accountID) }
    }

    var updateLastCheckedAt: Date? {
        get { defaults.object(forKey: Keys.updateLastCheckedAt) as? Date }
        set {
            if let newValue { defaults.set(newValue, forKey: Keys.updateLastCheckedAt) }
            else { defaults.removeObject(forKey: Keys.updateLastCheckedAt) }
        }
    }

    var updateDismissedAt: Date? {
        get { defaults.object(forKey: Keys.updateDismissedAt) as? Date }
        set {
            if let newValue { defaults.set(newValue, forKey: Keys.updateDismissedAt) }
            else { defaults.removeObject(forKey: Keys.updateDismissedAt) }
        }
    }

    var updateFirstSeenVersion: Int {
        get { defaults.integer(forKey: Keys.updateFirstSeenVersion) }
        set { defaults.set(newValue, forKey: Keys.updateFirstSeenVersion) }
    }

    var updateFirstSeenAt: Date? {
        get { defaults.object(forKey: Keys.updateFirstSeenAt) as? Date }
        set {
            if let newValue { defaults.set(newValue, forKey: Keys.updateFirstSeenAt) }
            else { defaults.removeObject(forKey: Keys.updateFirstSeenAt) }
        }
    }

    /// Who is signed in, as last said by the server: the app opens on it without waiting for the network. Nil once signed out.
    var lastAccount: AccountInfo? {
        get { defaults.data(forKey: Keys.lastAccount).flatMap { try? JSONDecoder().decode(AccountInfo.self, from: $0) } }
        set {
            if let newValue, newValue.signedIn, let data = try? JSONEncoder().encode(newValue) {
                defaults.set(data, forKey: Keys.lastAccount)
            } else {
                defaults.removeObject(forKey: Keys.lastAccount)
            }
        }
    }

    /// The conversations known as encrypted, until the server says it again. Emptied as the account signs out.
    var dmE2eeTargets: Set<String> {
        get { Set(defaults.stringArray(forKey: Keys.dmE2ee) ?? []) }
        set {
            if newValue.isEmpty {
                defaults.removeObject(forKey: Keys.dmE2ee)
            } else {
                defaults.set(newValue.sorted(), forKey: Keys.dmE2ee)
            }
        }
    }

    /// Monotonic DM E2EE toggle timestamps per target (anti-replay, M1). Cleared on sign-out.
    var dmE2eeToggleTs: [String: Int64] {
        get {
            guard let data = defaults.data(forKey: Keys.dmE2eeToggleTs),
                  let decoded = try? JSONDecoder().decode([String: Int64].self, from: data) else {
                return [:]
            }
            return decoded
        }
        set {
            if newValue.isEmpty {
                defaults.removeObject(forKey: Keys.dmE2eeToggleTs)
            } else if let data = try? JSONEncoder().encode(newValue) {
                defaults.set(data, forKey: Keys.dmE2eeToggleTs)
            }
        }
    }

    func lastDmE2eeToggleTs(for target: String) -> Int64 {
        dmE2eeToggleTs[target] ?? 0
    }

    func recordDmE2eeToggleTs(_ target: String, ts: Int64) {
        guard !target.isEmpty, ts > 0 else { return }
        var map = dmE2eeToggleTs
        if ts > (map[target] ?? 0) {
            map[target] = ts
            dmE2eeToggleTs = map
        }
    }

    /// Client-pinned encrypted private channel IDs per server origin (anti-downgrade).
    func pinnedEncryptedChannels(for serverURL: String) -> Set<String> {
        let key = serverURL.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !key.isEmpty,
              let data = defaults.data(forKey: Keys.encryptedChannels),
              let map = try? JSONDecoder().decode([String: [String]].self, from: data),
              let list = map[key] else {
            return []
        }
        return Set(list)
    }

    func pinEncryptedChannels(_ ids: [String], for serverURL: String) {
        let key = serverURL.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !key.isEmpty, !ids.isEmpty else { return }
        var map: [String: [String]] = [:]
        if let data = defaults.data(forKey: Keys.encryptedChannels),
           let existing = try? JSONDecoder().decode([String: [String]].self, from: data) {
            map = existing
        }
        var set = Set(map[key] ?? [])
        let before = set.count
        set.formUnion(ids.filter { !$0.isEmpty })
        if set.count != before, let encoded = try? JSONEncoder().encode(map.merging([key: set.sorted()]) { _, new in new }) {
            defaults.set(encoded, forKey: Keys.encryptedChannels)
        }
    }

    /// The rules last read on a server (`ServerCard.stamp`), by `ServerCard.readKey`: shown again only once they change.
    func rulesRead(_ key: String) -> String { defaults.string(forKey: Keys.rulesRead + key) ?? "" }

    func keepRulesRead(_ key: String, _ stamp: String) { defaults.set(stamp, forKey: Keys.rulesRead + key) }

    /// The servers' order and folders of the account signed in, removed as it signs out.
    public func spaceLayout(for accountID: String) -> KeptSpaceLayout {
        guard let data = defaults.data(forKey: Keys.spaceLayout),
              let kept = try? JSONDecoder().decode(KeptSpaceLayout.self, from: data),
              kept.account == accountID else {
            return KeptSpaceLayout(account: accountID)
        }
        return kept
    }

    public func setSpaceLayout(_ value: KeptSpaceLayout?) {
        if let value, let data = try? JSONEncoder().encode(value) {
            defaults.set(data, forKey: Keys.spaceLayout)
        } else {
            defaults.removeObject(forKey: Keys.spaceLayout)
        }
    }

    public var pushShowText: Bool {
        get { defaults.object(forKey: Keys.pushShowText) as? Bool ?? true }
        set { defaults.set(newValue, forKey: Keys.pushShowText) }
    }

    public var fontScale: Double {
        get {
            let v = defaults.double(forKey: Keys.fontScale)
            return v > 0.5 ? min(max(v, 0.85), 1.30) : 1.0
        }
        set { defaults.set(min(max(newValue, 0.85), 1.30), forKey: Keys.fontScale) }
    }

    public var speakerDefault: Bool {
        get { defaults.object(forKey: Keys.speakerDefault) as? Bool ?? true }
        set { defaults.set(newValue, forKey: Keys.speakerDefault) }
    }

    var cameraQuality: CameraQuality {
        get { defaults.string(forKey: Keys.cameraQuality).flatMap(CameraQuality.init(rawValue:)) ?? .hd }
        set { defaults.set(newValue.rawValue, forKey: Keys.cameraQuality) }
    }

    var voiceChoices: VoiceChoices {
        get { defaults.data(forKey: Keys.voiceChoices).flatMap { try? JSONDecoder().decode(VoiceChoices.self, from: $0) } ?? VoiceChoices() }
        set { if let data = try? JSONEncoder().encode(newValue) { defaults.set(data, forKey: Keys.voiceChoices) } }
    }

    public var allowVoiceInClips: Bool {
        get { defaults.object(forKey: Keys.allowVoiceInClips) as? Bool ?? true }
        set { defaults.set(newValue, forKey: Keys.allowVoiceInClips) }
    }

    /// How loud one hears each person, by their id in a call. Kept from one call to the next, gone at sign-out.
    var hearing: [String: Hearing] {
        get { defaults.data(forKey: Keys.hearing).flatMap { try? JSONDecoder().decode([String: Hearing].self, from: $0) } ?? [:] }
        set {
            if newValue.isEmpty { return defaults.removeObject(forKey: Keys.hearing) }
            if let data = try? JSONEncoder().encode(newValue) { defaults.set(data, forKey: Keys.hearing) }
        }
    }

    /// What was chosen here and not confirmed by the server yet: it belongs to the account, and leaves with it.
    var unsentLook: AccountPrefs {
        get { defaults.data(forKey: Keys.unsentLook).flatMap { try? JSONDecoder().decode(AccountPrefs.self, from: $0) } ?? AccountPrefs() }
        set {
            if newValue.isEmpty { return defaults.removeObject(forKey: Keys.unsentLook) }
            if let data = try? JSONEncoder().encode(newValue) { defaults.set(data, forKey: Keys.unsentLook) }
        }
    }

    var ambiance: RooftopAmbiance {
        get { RooftopAmbiance.parse(defaults.string(forKey: Keys.ambiance)) ?? .off }
        set { defaults.set(newValue.rawValue, forKey: Keys.ambiance) }
    }

    /// How loud the soundbox plays, from 0 to 1, on this phone.
    var soundboxVolume: Double {
        get { min(max(defaults.object(forKey: Keys.soundboxVolume) as? Double ?? Soundbox.defaultVolume, 0), 1) }
        set { defaults.set(newValue, forKey: Keys.soundboxVolume) }
    }

    var soundboxFavorites: [String] {
        get { defaults.stringArray(forKey: Keys.soundboxFavorites) ?? [] }
        set { defaults.set(newValue, forKey: Keys.soundboxFavorites) }
    }

    var soundboxEntrance: String? {
        get { defaults.string(forKey: Keys.soundboxEntrance) }
        set { defaults.set(newValue, forKey: Keys.soundboxEntrance) }
    }

    public var chatStyleView: ChatStyleView {
        get { ChatStyleView.fromWire(defaults.string(forKey: Keys.chatStyleView)) }
        set { defaults.set(newValue.rawValue, forKey: Keys.chatStyleView) }
    }

    public var customServers: [String] {
        get { defaults.stringArray(forKey: Keys.customServers) ?? [] }
        set { defaults.set(Array(newValue.prefix(20)), forKey: Keys.customServers) }
    }

    /// Locally bookmarked third-party self-hosted servers (stored in Keychain when available so optional
    /// server passwords stay encrypted at rest; wiped on sign-out).
    public var savedCustomServers: [SavedCustomServer] {
        get {
            let raw: Data?
            if useKeychain {
                raw = DeviceIdentity.lookUpKeychain(service: Self.cookieService, account: Self.customServersAccount).data
                    ?? defaults.data(forKey: Keys.savedCustomServers)
            } else {
                raw = defaults.data(forKey: Keys.savedCustomServers)
            }
            guard let raw, let decoded = try? JSONDecoder().decode([SavedCustomServer].self, from: raw) else {
                return []
            }
            return AddServer.normalizeCustomServers(decoded)
        }
        set {
            let clean = AddServer.normalizeCustomServers(newValue)
            if clean.isEmpty {
                if useKeychain {
                    DeviceIdentity.deleteKeychainData(service: Self.cookieService, account: Self.customServersAccount)
                }
                defaults.removeObject(forKey: Keys.savedCustomServers)
                return
            }
            guard let encoded = try? JSONEncoder().encode(clean) else { return }
            if useKeychain {
                _ = DeviceIdentity.writeKeychainData(encoded, service: Self.cookieService, account: Self.customServersAccount)
                defaults.removeObject(forKey: Keys.savedCustomServers)
            } else {
                defaults.set(encoded, forKey: Keys.savedCustomServers)
            }
        }
    }

    /// The self-hosted server opened last, by its slug.
    var lastOwnServer: String? {
        get { defaults.string(forKey: Keys.lastOwnServer) }
        set { defaults.set(newValue, forKey: Keys.lastOwnServer) }
    }

    /// Clear all user-scoped state on explicit sign-out while preserving non-PII UI theme/language.
    public func clearAccountData() {
        _ = replaceCookieHeader(nil)
        defaults.removeObject(forKey: Keys.customServers)
        defaults.removeObject(forKey: Keys.savedCustomServers)
        defaults.removeObject(forKey: Keys.lastOwnServer)
        if useKeychain {
            DeviceIdentity.deleteKeychainData(service: Self.cookieService, account: Self.customServersAccount)
        }
        defaults.removeObject(forKey: Keys.dmE2eeToggleTs)
        defaults.removeObject(forKey: Keys.encryptedChannels)
        accountID = nil
        lastAccount = nil
        unsentLook = AccountPrefs()
    }

    /// Keep temporary image/media caches strictly bounded (< 50 MB / 7 days).
    public static func pruneCaches() {
        URLCache.shared.memoryCapacity = 16 * 1024 * 1024
        URLCache.shared.diskCapacity = 50 * 1024 * 1024
        if let tmp = try? FileManager.default.contentsOfDirectory(
            at: FileManager.default.temporaryDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) {
            let cutoff = Date().addingTimeInterval(-24 * 3600)
            for file in tmp where file.lastPathComponent.hasPrefix("rooftop-") {
                if let date = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate,
                   date < cutoff {
                    try? FileManager.default.removeItem(at: file)
                }
            }
        }
    }

    // MARK: - Cookie Parsing Helpers

    private func persistCookieHeader(_ header: String?) {
        guard useKeychain else { return }
        if let header, let data = header.data(using: .utf8), !data.isEmpty {
            _ = DeviceIdentity.writeKeychainData(data, service: Self.cookieService, account: Self.cookieAccount)
        } else {
            DeviceIdentity.deleteKeychainData(service: Self.cookieService, account: Self.cookieAccount)
        }
    }

    public static func parseCookieHeader(_ header: String) -> [String: String] {
        var map: [String: String] = [:]
        for part in header.split(separator: ";") {
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let eq = trimmed.firstIndex(of: "=") else { continue }
            let name = String(trimmed[..<eq]).trimmingCharacters(in: .whitespaces)
            let val = String(trimmed[trimmed.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
            if !name.isEmpty {
                map[name] = val
            }
        }
        return map
    }

    public static func formatCookieHeader(_ map: [String: String]) -> String? {
        guard !map.isEmpty else { return nil }
        return map.keys.sorted().compactMap { k in
            guard let v = map[k] else { return nil }
            return "\(k)=\(v)"
        }.joined(separator: "; ")
    }

    public static func parseSetCookie(_ raw: String, now: Date = Date()) -> (name: String, value: String, expired: Bool)? {
        let parts = raw.split(separator: ";").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard let first = parts.first, let eq = first.firstIndex(of: "=") else { return nil }
        let name = String(first[..<eq]).trimmingCharacters(in: .whitespaces)
        let value = String(first[first.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return nil }

        var maxAge: Int?
        var expires: Date?
        for attr in parts.dropFirst() {
            guard let aEq = attr.firstIndex(of: "=") else { continue }
            let k = String(attr[..<aEq]).trimmingCharacters(in: .whitespaces).lowercased()
            let v = String(attr[attr.index(after: aEq)...]).trimmingCharacters(in: .whitespaces)
            if k == "max-age", let secs = Int(v) {
                maxAge = secs
            } else if k == "expires" {
                expires = parseHTTPDate(v)
            }
        }
        let expired: Bool
        if let maxAge {
            expired = maxAge <= 0
        } else if let expires {
            expired = expires <= now
        } else {
            expired = false
        }
        return (name, value, expired)
    }

    private static func parseHTTPDate(_ str: String) -> Date? {
        let formats = [
            "EEE, dd MMM yyyy HH:mm:ss zzz",
            "EEEE, dd-MMM-yy HH:mm:ss zzz",
            "EEE MMM d HH:mm:ss yyyy",
        ]
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        for fmt in formats {
            formatter.dateFormat = fmt
            if let date = formatter.date(from: str) {
                return date
            }
        }
        return nil
    }
}
