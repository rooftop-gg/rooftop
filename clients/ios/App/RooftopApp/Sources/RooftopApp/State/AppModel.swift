import Combine
import Foundation
import Network
import Security
import SwiftUI
import UIKit

public enum AppTab: Hashable {
    case home
    case servers
    case messages
    case profile
}

public enum ChatDestination: Hashable, Identifiable {
    case channel(serverURL: String, channelID: String, title: String)
    case direct(targetID: String, title: String, isGroup: Bool)

    public var id: String {
        switch self {
        case .channel(let s, let c, _): return "ch:\(s):\(c)"
        case .direct(let t, _, _): return "dm:\(t)"
        }
    }

    /// A room of that server.
    func isOn(_ base: String?) -> Bool {
        guard let base, case .channel(let serverURL, _, _) = self else { return false }
        return LocalCacheStore.normalizeServerURL(serverURL) == LocalCacheStore.normalizeServerURL(base)
    }

    public var draftKey: String {
        switch self {
        case .channel(let s, let c, _):
            return "ch:\(LocalCacheStore.normalizeServerURL(s)):\(c)"
        case .direct(let t, _, _):
            return "dm:\(t)"
        }
    }

    public var title: String {
        switch self {
        case .channel(_, _, let t): return t
        case .direct(_, let t, _): return t
        }
    }
}

public struct IncomingRing: Equatable, Identifiable {
    public var id: String { withID }
    public let withID: String
    public let fromID: String
    public let callerName: String
}

/// Single main-actor source of truth for the entire native SwiftUI iOS application.
@MainActor
public final class AppModel: ObservableObject {
    public let store: SessionStore
    public let identity: DeviceIdentity
    public let api: RooftopAPI
    public let homeSocket: HomeSocket
    public let placeSocket: PlaceSocketManager
    public let voice: VoiceEngine
    /// What the room of the call watches together.
    let watching = WatchRoom()
    public let push = PushManager.shared
    public let callKit = CallKitManager.shared

    // MARK: - Auth & Shell State
    @Published public var isBootstrapping = true
    @Published public var account = AccountInfo() {
        didSet { if account.signedIn, account.name != nil { store.lastAccount = account } }
    }
    /// Signed in, but nobody could say yet under which name: no network, and nothing kept from the last time.
    @Published public private(set) var accountUnheard = false
    @Published public var selectedTab: AppTab = .home {
        didSet {
            if !tabs.contains(selectedTab) { selectedTab = .servers }
            // One left before the room of the link came: it must not open, nor count as read, behind.
            if selectedTab != .servers { roomVisit = nil }
        }
    }
    @Published public var themeChoice: RooftopThemeChoice
    @Published public var lang: RooftopLang {
        didSet { WidgetSnapshotStore.saveLanguage(lang) }
    }
    @Published public var fontScale: Double
    @Published public var chatStyleView: ChatStyleView
    @Published private(set) var ambiance: RooftopAmbiance
    @Published public var toastMessage: String?
    /// What « Retry » does beside it, when there is something to try again.
    @Published private(set) var toastRetry: (() -> Void)?
    /// Sticky security alert (e.g. `new_device`) shown in a dedicated banner with direct action to review Devices.
    @Published public var securityAlertMessage: String?
    /// Triggers pushing AccountSettingsView from ProfileView when tapping "Review" on a security alert.
    @Published public var openDevicesFromAlert: Bool = false
    @Published public var wizzPulseCount: Int = 0
    @Published public private(set) var wizzCooldowns: [String: Date] = [:]
    private var wizzCooldownTasks: [String: Task<Void, Never>] = [:]
    @Published public var passkeys: [AccountPasskeyInfo] = []
    @Published public var pendingFeedbackScreenshotData: Data?
    public var pendingFeedbackScreenshot: String?

    private struct SendWaiter {
        let done: CheckedContinuation<Bool, Never>
        let timeout: Task<Void, Never>
    }
    /// Sends whose answer is awaited, by nonce.
    private var sendWaiters: [String: SendWaiter] = [:]
    /// Nonces explicitly cancelled by the user while an E2EE send was awaiting keys so late `readySends` never transmit.
    private var cancelledOutboxNonces: Set<String> = []
    private var cancelledOutboxOrder: [String] = []
    internal var encryptedSendOverrideForTesting: (@MainActor (_ isDM: Bool, _ target: String, _ text: String, _ nonce: String, _ files: [String], _ attachments: [E2eeAttachmentDescriptor]) -> E2eeStepOutcome?)?
    internal var encryptedDispatchObserverForTesting: (@MainActor (_ isDM: Bool, _ target: String, _ nonce: String, _ envelope: E2eeEnvelope) -> Void)?
    internal var onHistoryRequestForTesting: (@MainActor (_ serverURL: String, _ channelID: String, _ before: Int64?, _ after: Int64?) -> Void)?
    internal var onDMOpenRequestForTesting: (@MainActor (_ targetID: String, _ after: Int64?) -> Void)?
    internal var cacheFactory: ((String) -> LocalCacheStore)?
    internal var cacheNow: @Sendable () -> Int64 = { HeldSend.nowMs() }
    internal var localCache: LocalCacheStore?
    private var spaceLoadTasks: [String: Task<Void, Never>] = [:]
    private var chatHydrateTasks: [String: Task<Void, Never>] = [:]
    private var prewarmTask: Task<Void, Never>?
    /// Messages that could not leave yet.
    let outbox: MessageOutbox
    /// Takes them to the server.
    let courier: OutboxCourier
    private let network = NWPathMonitor()
    private var timeToFinish = UIBackgroundTaskIdentifier.invalid
    private(set) var roomSanctions = RoomSanctions()
    /// The current `welcome` of the conversations' connection, nil until it comes.
    private var homeSession: Int?
    /// The server whose `welcome` came on the connection of now.
    private var placeWelcomedURL: String?

    // MARK: - Modals & Sheets
    @Published public var showWhatsNew = false
    @Published public var showFeedback = false
    @Published public var showVoiceStage = false
    @Published public var releaseNotes: [ReleaseNoteEntry] = ReleaseNotesCatalog.loadCached()
    @Published public var releaseNotesLoading = false
    @Published public var remoteStoreVersion: StoreVersionInfo?
    @Published public var updateBannerDismissedAt: Date?
    internal var updateChannelOverrideForTesting: AppDistributionChannel?
    internal var updateNowForTesting: Date?
    @Published public var pendingShare: SharedIntakePayload?
    @Published public var incomingRing: IncomingRing?
    @Published public var pendingCallRating: PendingCallRating?
    @Published public var pendingChatNavigation: ChatDestination?
    @Published public var pendingJumpTarget: PendingJumpTarget?
    @Published public var channelHasNewer: [String: Bool] = [:]
    @Published public var dmHasNewer: [String: Bool] = [:]
    @Published public var channelAroundMiss: [String: Int64] = [:]
    @Published public var dmAroundMiss: [String: Int64] = [:]
    private var activeChannelAround: [String: Int64] = [:]
    private var activeDMAround: [String: Int64] = [:]
    private var pendingPlainDMOpenCount: [String: Int] = [:]
    private var loadingNewerChannelLastID: [String: Int64] = [:]
    private var loadingNewerDMLastID: [String: Int64] = [:]
    /// By friend, asked as the information of a conversation opens.
    @Published var dmMutuals: [String: Mutuals] = [:]
    @Published public var autoTranslateTargets: Set<String> = []

    // MARK: - Home State
    @Published public var homeConnected = false
    @Published public var myAccountID = "" {
        didSet { if myAccountID != oldValue { recentDMs.removeAll() } }
    }
    @Published var recentDMs: [String] = []
    @Published public var myDisplayName = ""
    @Published public var myStatus: PresenceStatus = .online
    @Published public var myMood = ""
    @Published public var myMoodEmoji = ""
    @Published public var myAvatar: String?
    private static let defaultColor = "#6554FA"
    @Published public var myColor = AppModel.defaultColor
    @Published public var myProfileColor: String? = nil
    @Published public var myStyle: ChatStyle? = nil
    @Published public var myProfiles: [UserProfile] = []
    @Published public var homeUploadToken: String?
    @Published public var friends: [Person] = []
    @Published public var incomingAsks: [Person] = []
    @Published public var outgoingAsked: [Person] = []
    /// Whom one blocked, as the server last said it: the only word on it, on every page and in calls.
    @Published public var blockedUsers: [Person] = [] { didSet { hushBlocked() } }
    /// The refused « block », by its nonce.
    @Published var blockRefused: String?
    /// The verified handles of the members of the servers one is connected to, by server then by member: the server of the
    /// call is not always the one on screen.
    var memberHandles: [String: [String: String]] = [:]
    /// Who may write to one in private: unknown until the server said it.
    @Published public var dmPrivacy: DmPrivacy?
    @Published var roomPrefs: [String: RoomPref] = [:]
    @Published public var dmPrefs: [String: DmPref] = [:]
    /// In-memory decrypted text/kind for E2EE `lastPreview` envelopes (never written to disk).
    @Published public var decryptedLastPreviews: [String: (noteID: Int64, iv: String, text: String, kind: String?, fileCount: Int?)] = [:]
    /// E2EE sync requests produced while decrypting cached previews offline, flushed on welcome so cooldown never drops sync.
    private var pendingPreviewE2eeSyncOps: [String: [String: Any]] = [:]
    @Published public var groups: [GroupChat] = []
    @Published public var dmRequests: [DmRequest] = []
    @Published public var spaces: [SpaceEntry] = []
    @Published public private(set) var savedCustomServers: [SavedCustomServer] = [] {
        didSet { api.selfHost.keep(savedCustomServers) }
    }
    /// The self-hosted server that asks one to sign in, on the page that adds a server.
    @Published public private(set) var pendingSelfHost: PendingSelfHost? = nil
    /// The self-hosted server that turned us away until one signs in there, and why.
    @Published private var signInNeeded: (url: String, words: String)?
    /// Without a Rooftop account, whether the page to sign in to it was asked for.
    @Published private(set) var signInAsked = false
    /// Volatile in-memory tracking for newly added custom servers (never persisted).
    private var pendingSelfHostAddedURL: String? = nil
    private var pendingSelfHostAdmin: (url: String, key: String)? = nil
    @Published public var hubLeft = false
    @Published public private(set) var spaceLayout = KeptSpaceLayout()
    @Published public var devices: [LiveDevice] = []
    /// Every sign-in of the account, connected now or not.
    @Published public var accountDevices: [AccountDevice] = []
    @Published public var inventory = InventorySnapshot()
    /// The crate the server just opened: its page shows what was in it.
    @Published var openedCrate: LootCrate?
    @Published public var catchup = HomeCatchupResponse()
    @Published public var isLoadingCatchup = false
    var feedToldAs = ""
    @Published public var catchupError = false
    @Published public var homeCatchupHiddenServers: Set<String> = []
    @Published public var activeDMCalls: [String: [InCallPerson]] = [:]
    /// Since when the calls go on, the rooms of the server we talk on included while another is on screen.
    @Published var voiceStarts = VoiceStarts()
    /// Who we are on each server and its rooms, as it told them: the one we talk on included while another is on screen.
    private var voicePlaces: [String: (myID: String, rooms: [Channel], info: ServerInfo)] = [:]

    // MARK: - Viewed Server State
    /// Empty when one is in no server at all.
    @Published public var selectedSpaceSlug: String = AddServer.official
    @Published public var activeServerURL: String = RooftopConfig.hubURL
    @Published public var serverConnected = false
    /// The server just left, whose rooms close wherever they are open.
    @Published private(set) var leftServerURL: String?
    /// The one being left from this phone: nobody needs to be told.
    private var leavingServerURL: String?
    private var serverOpening: PlaceDeparture.Opening?
    /// The way back to the server on screen, kept until the home told one's servers.
    private var heldReturn: (task: Task<Void, Never>, open: @MainActor () -> Void)?
    /// The connection to the server on screen has been missing long enough to be said: a short one is nobody's business.
    @Published public private(set) var serverLate = false
    private var lateTask: Task<Void, Never>?
    internal var snapshots = SpaceSnapshots()
    private var typists = Typists()
    private var roomsUpToDate: Set<String> = []
    private var dmsUpToDate: Set<String> = []
    /// Server-scoped RAM caches (`normalizedServerURL` -> `chID` -> state) so channels on different servers never collide.
    private var channelMessagesByServer: [String: [String: [ChatItem]]] = [:]
    private var channelHasMoreByServer: [String: [String: Bool]] = [:]
    private var loadedChannelsByServer: [String: Set<String>] = [:]
    private var channelLastSyncedAtByServer: [String: [String: Int64]] = [:]
    private var channelSyncedIDByServer: [String: [String: Int64]] = [:]
    private var dmLastSyncedAt: [String: Int64] = [:]
    private var dmSyncedID: [String: Int64] = [:]
    static let deltaSyncMaxAgeMs: Int64 = 10 * 60 * 1000
    @Published public var serverStatusText = ""
    @Published public var serverInfo = ServerInfo(name: "Rooftop")
    @Published public var myMemberID = ""
    @Published public var serverUploadToken: String?
    @Published public var serverInviteCode: String?
    /// nil until the server told them, and on one that tells none.
    @Published public var serverCaps: PlaceCapabilities?
    /// The server whose rules are open.
    @Published var rulesAt: String? { didSet { if rulesAt != oldValue { rulesAsked = false } } }
    /// Opened with « Rules », not by arriving.
    @Published var rulesAsked = false
    var serverWait = ServerChangeWait()
    var profileSaves = ProfileSaves()
    private var unsentLook = UnsentLook() {
        didSet { store.unsentLook = unsentLook.chosen }
    }
    /// Nothing of the look is sent before the server said its own.
    private var lookHeard = false
    private var lookTask: Task<Void, Never>?
    var serverWaitTask: Task<Void, Never>?
    private var backgroundParkTask: Task<Void, Never>?
    private var backgroundParkBgTask: UIBackgroundTaskIdentifier = .invalid
    private var isAppInBackground = false
    @Published public var channels: [Channel] = []
    @Published public var categories: [Category] = []
    @Published public var discoverPlaces: [PublicPlace] = []
    enum DiscoverLoad { case loading, ready, failed }
    @Published private(set) var discoverLoad = DiscoverLoad.loading
    /// The search `discoverPlaces` answers.
    @Published private(set) var discoverQuery = ""
    @Published public var roles: [Role] = []
    @Published public var members: [Member] = []
    @Published public var activeServerEmojis: [CustomEmoji] = []
    @Published public var channelReads: [String: ChannelRead] = [:]

    // MARK: - Chat State (keyed by channelID or dmTargetID)
    @Published public var activeChat: ChatDestination?
    @Published public var channelMessages: [String: [ChatItem]] = [:]
    @Published public var channelHasMore: [String: Bool] = [:]
    @Published public private(set) var loadedChannels: Set<String> = []
    @Published public var dmMessages: [String: [ChatItem]] = [:]
    @Published public var dmHasMore: [String: Bool] = [:]
    @Published public private(set) var loadedDMs: Set<String> = []
    @Published public var typingByTarget: [String: [String]] = [:]
    @Published public var translations: [String: String] = [:]
    /// The language chosen to translate the chat into. Nil follows the app's.
    @Published public private(set) var translateLang: String?
    /// Whether the chat offers to translate at all.
    @Published public private(set) var translateOn = true
    public var translateTarget: TranslateLang { TranslateLang.target(chosen: translateLang, app: lang) }
    @Published public var pinnedMessages: [ChatItem] = []
    @Published public var dmPinnedMessages: [ChatItem] = []
    @Published public var searchResults: [ChatItem] = []
    @Published private(set) var recentMentions: [ChannelMessage]?
    private var mentionsRequest: (base: String, query: String)?

    @Published public var dmSearchResults: [ChatItem] = []
    @Published public var draftByTarget: [String: String] = [:]
    @Published public var channelPinnedIDs: [String: Set<Int64>] = [:]

    public struct FriendLinkPrompt: Identifiable, Equatable {
        public let id: String
        public let pseudo: String
        public let incomingAskID: String?
    }

    @Published public var pendingFriendLinkConfirm: FriendLinkPrompt?
    private var pendingVoiceJoin: (wait: VoiceWait, serverName: String, channelID: String, label: String, forceMuted: Bool)?
    /// Friend handle from a deep link / Universal Link queued until Home WS connects and syncs friends.
    private var pendingFriendLinkPseudo: String?
    /// The server whose first voice room is entered once it answers.
    private var firstVoiceAt: VoiceWait?
    private var quickVoiceBusy = false
    /// How many accounts were left since the app opened: what one asked for is not written for the next.
    private(set) var signOuts = 0
    private var pendingOpenChannel: (serverURL: String, channelID: String)?
    /// An invitation opened before one was signed in and connected.
    private var pendingInvitation: AddServer.Invitation?
    /// The room a link asked for, until its server answers.
    internal var roomVisit: RoomVisit?
    /// The voice room looked at, before one walks in or not.
    @Published var lookedRoom: Channel?
    /// The one entered once its window is gone.
    var roomToEnter: Channel?

    // MARK: - Persistent Post-Quantum E2EE State (Opt-in DMs & Encrypted Private Channels)
    @Published public var dmE2eeTargets: Set<String> = [] {
        didSet { store.dmE2eeTargets = dmE2eeTargets }
    }
    private var dmE2eeLocalDisabled: Set<String> = []
    @Published public var e2eeVaultState: String = "initializing"
    @Published public var e2eeRecoveryKey: String?
    @Published public var e2eeRevision: Int = 0
    @Published public var showE2eeVaultSheet = false
    @Published public var decryptedMediaCache: [String: Data] = [:]

    private var homeE2ee: E2eeEngine?
    private var legacyShellState: LegacyShellState?
    private var placeE2ee: E2eeEngine?
    private var placeE2eeServerURL: String = ""
    private var pendingEncryptedAttachments: [String: E2eeAttachmentDescriptor] = [:]
    private var e2eeAttachmentDescriptors: [String: E2eeAttachmentDescriptor] = [:]
    /// How a picture taken from Photos or pasted is called here: it came without a name, and none is said for it.
    static let namelessPicture = "ios-"
    /// The names of the pictures sent in the clear since the app opened, by their id.
    private var sentNames: [String: String] = [:]

    private var homeListenerTask: Task<Void, Never>?
    private var placeListenerTask: Task<Void, Never>?
    private var ringedKeysSinceWelcome: Set<String> = []
    private var incomingRingReconcileTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var voiceCancellable: AnyCancellable?
    private(set) lazy var soundbox = SoundboxModel(app: self)

    private lazy var spaceLayoutSync: SpaceLayoutSync = SpaceLayoutSync(
        load: { [weak self] account in
            self?.store.spaceLayout(for: account) ?? KeptSpaceLayout(account: account)
        },
        save: { [weak self] kept in
            self?.store.setSpaceLayout(kept)
            self?.spaceLayout = kept ?? KeptSpaceLayout()
        },
        send: { [weak self] order, folders in
            self?.homeSocket.sendSpaceLayout(order: order, folders: folders)
        },
        sendOrder: { [weak self] order in
            self?.homeSocket.sendSpaceOrder(order)
        }
    )

    public var l10n: L10n { L10n(lang) }

    public static let maxSafeReadID: Int64 = 9_007_199_254_740_991

    public func isDmMutedOrHidden(_ targetID: String, nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> Bool {
        guard let pref = dmPrefs[targetID] else { return false }
        return pref.hidden == true || pref.isMutedNow(nowMs: nowMs)
    }

    public var totalUnreadDMs: Int {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let friendUnread = friends.reduce(0) { acc, f in
            isDmMutedOrHidden(f.id, nowMs: nowMs) ? acc : acc + max(0, f.unread)
        }
        let groupUnread = groups.reduce(0) { acc, g in
            isDmMutedOrHidden(g.id, nowMs: nowMs) ? acc : acc + max(0, g.unread)
        }
        return friendUnread + groupUnread + incomingAsks.count + dmRequests.filter { $0.mode == nil }.count
    }

    nonisolated public static func reconcileSpacesWithActiveReads(
        spaces: [SpaceEntry],
        activeSlug: String,
        reads: [String: ChannelRead]
    ) -> [SpaceEntry] {
        guard !activeSlug.isEmpty else { return spaces }
        let unread = min(999, max(0, reads.values.reduce(0) { $0 + max(0, $1.unread) }))
        let mentions = min(999, max(0, reads.values.reduce(0) { $0 + max(0, $1.tagged) }))
        return spaces.map { sp in
            guard sp.slug.caseInsensitiveCompare(activeSlug) == .orderedSame else { return sp }
            var copy = sp
            copy.unread = unread > 0 ? unread : nil
            copy.mentions = mentions > 0 ? mentions : nil
            return copy
        }
    }

    nonisolated public static func totalServerUnreadCount(
        spaces: [SpaceEntry],
        activeSlug: String,
        channelReads: [String: ChannelRead],
        serverConnected: Bool,
        isSpaceMuted: (String) -> Bool = { _ in false }
    ) -> Int {
        let activeUnread = (serverConnected && !isSpaceMuted(activeSlug))
            ? channelReads.values.reduce(0) { $0 + max(0, $1.unread) }
            : 0
        let otherSpacesUnread = spaces.reduce(0) { acc, sp in
            if serverConnected && sp.slug.caseInsensitiveCompare(activeSlug) == .orderedSame {
                return acc
            }
            if isSpaceMuted(sp.slug) {
                return acc
            }
            return acc + max(0, sp.unread ?? 0)
        }
        return activeUnread + otherSpacesUnread
    }

    nonisolated public static func totalServerMentionCount(
        spaces: [SpaceEntry],
        activeSlug: String,
        channelReads: [String: ChannelRead],
        serverConnected: Bool,
        isSpaceMuted: (String) -> Bool = { _ in false }
    ) -> Int {
        let activeMentions = (serverConnected && !isSpaceMuted(activeSlug))
            ? channelReads.values.reduce(0) { $0 + max(0, $1.tagged) }
            : 0
        let otherSpacesMentions = spaces.reduce(0) { acc, sp in
            if serverConnected && sp.slug.caseInsensitiveCompare(activeSlug) == .orderedSame {
                return acc
            }
            if isSpaceMuted(sp.slug) {
                return acc
            }
            return acc + max(0, sp.mentions ?? 0)
        }
        return activeMentions + otherSpacesMentions
    }

    public var totalUnreadChannels: Int {
        Self.totalServerUnreadCount(
            spaces: spaces,
            activeSlug: selectedSpaceSlug,
            channelReads: countedReads(channelReads),
            serverConnected: serverConnected,
            isSpaceMuted: { isSpaceMuted($0) }
        )
    }

    /// Server @mentions only (non-muted spaces/channels): drives the red Servers tab badge and app icon badge.
    public var totalServerMentions: Int {
        Self.totalServerMentionCount(
            spaces: spaces,
            activeSlug: selectedSpaceSlug,
            channelReads: countedReads(channelReads),
            serverConnected: serverConnected,
            isSpaceMuted: { isSpaceMuted($0) }
        )
    }

    public convenience init(store: SessionStore = SessionStore(), identity: DeviceIdentity = .loadOrCreate()) {
        self.init(store: store, identity: identity, outbox: nil)
    }

    internal init(store: SessionStore = SessionStore(), identity: DeviceIdentity = .loadOrCreate(), outbox: MessageOutbox? = nil, selfHost: SelfHostAccounts = SelfHostAccounts()) {
        self.store = store
        self.identity = identity
        self.api = RooftopAPI(store: store, selfHost: selfHost)
        self.homeSocket = HomeSocket(api: api)
        self.placeSocket = PlaceSocketManager(api: api, identity: identity)
        self.voice = VoiceEngine(store: store)
        self.themeChoice = store.themeChoice
        self.lang = store.effectiveLang
        self.translateLang = store.translateLang
        self.translateOn = store.translateOn
        self.autoTranslateTargets = store.autoTranslateTargets
        WidgetSnapshotStore.saveLanguage(store.effectiveLang)
        self.fontScale = store.fontScale
        let resolvedOutbox = outbox ?? (store.useKeychain ? .shared : MessageOutbox(useKeychain: false))
        self.outbox = resolvedOutbox
        self.courier = OutboxCourier(outbox: resolvedOutbox, files: store.useKeychain ? .onThisPhone() : OutboxFiles(folder: nil, key: nil))
        // As the last session knew them, until the server says it again.
        self.dmE2eeTargets = store.dmE2eeTargets
        self.chatStyleView = store.chatStyleView
        self.ambiance = store.ambiance
        self.unsentLook = UnsentLook(kept: store.unsentLook)
        self.savedCustomServers = store.savedCustomServers
        api.selfHost.keep(savedCustomServers)
        self.homeCatchupHiddenServers = Set(store.homeCatchupHiddenServers)
        self.updateBannerDismissedAt = store.updateDismissedAt

        wireVoiceCallbacks()
        wireWatching()
        wirePushCallbacks()
        wireDiagnosticsAndErrorReporting()
        startEventListeners()
        startCourier()
        voiceCancellable = voice.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
    }

    // MARK: - Lifecycle & Bootstrap

    public func bootstrap() async {
        SessionStore.pruneCaches()
        ShareIntake.sweepStaleFiles()
        isBootstrapping = true

        #if DEBUG
        if let debugCookie = ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_SESSION_COOKIE"], !debugCookie.isEmpty {
            _ = store.replaceCookieHeader(debugCookie)
        }
        #endif

        Task { [weak self] in
            await self?.refreshReleaseNotes()
        }
        Task { [weak self] in
            await self?.checkForAppUpdate()
        }

        await takeOverLegacyShell()

        // A call can open the app before the phone was unlocked once: the session is there, not readable yet.
        while !store.readKeptSession() { try? await Task.sleep(nanoseconds: 500_000_000) }
        outbox.load()
        courier.settleKept()

        if store.hasSessionCookie {
            if let acctID = store.accountID, !acctID.isEmpty {
                hydrateFromLocalCache(accountID: acctID)
            }
            if let known = store.lastAccount {
                enter(known, heard: false)
                Task { await checkAccount() }
            } else {
                await checkAccount()
            }
        }
        // Like the session above, they could not be read before the phone was unlocked once.
        if savedCustomServers.isEmpty { savedCustomServers = store.savedCustomServers }
        if onOwnServersOnly {
            openOwnServers()
            maybePresentWhatsNewOnce()
        }
        isBootstrapping = false
        checkPendingShareIntake()
    }

    /// Asks the server who is signed in. Only its answer ends a session: without network the app stays signed in, and
    /// asks again until it is told.
    private func checkAccount() async {
        var tries = 0
        while store.hasSessionCookie {
            do {
                let info = try await api.getAccount()
                accountUnheard = false
                if let savedLang = RooftopLang.parse(info.lang), store.langOverride == nil { lang = savedLang }
                if info.signedIn {
                    enter(info, heard: true)
                } else if account.signedIn {
                    await signOut()
                } else {
                    // Kept, it would stand for an account one is not in any more.
                    _ = store.replaceCookieHeader(nil)
                }
                return
            } catch {
                guard store.hasSessionCookie else { return }
                accountUnheard = store.lastAccount == nil
                enter(store.lastAccount ?? AccountInfo(signedIn: true), heard: false)
                // The splash leaves at once: what follows happens behind the app.
                if isBootstrapping {
                    Task { await ComeBack.pause(tries: 0); await checkAccount() }
                    return
                }
                await ComeBack.pause(tries: tries)
                tries += 1
            }
        }
    }

    /// `heard`: the server just said it. Without it, this is what the phone kept of the last time.
    private func enter(_ info: AccountInfo, heard: Bool) {
        let already = account.signedIn, before = account.prefs
        account = info
        guard !already else {
            // The app opened with what it kept: the server then says what another device chose meanwhile.
            if heard { hearLook(info.prefs, before: before) }
            return
        }
        onSignedIn(info, heard: heard)
        #if DEBUG
        openDebugRoute()
        #endif
    }

    #if DEBUG
    /// The card of a debug route, opened by `RootView` or by the call.
    @Published var debugCard: PersonCardTarget?

    private func openDebugRoute() {
        if let debugRoute = ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"] {
            switch debugRoute {
            case "home": selectedTab = .home
            case "servers": selectedTab = .servers
            // Its pages « Add a server » and « Discover », opened by `ServersView`.
            case "add-server", "discover": selectedTab = .servers
            case "messages": selectedTab = .messages
            case "profile": selectedTab = .profile
            case "whatsnew": showWhatsNew = true
            case "feedback", "feedback:marks": showFeedback = true
            // "room-new", "room-new:category", opened by `ServersView`; "loot", "loot:open", by `ProfileView`.
            case let page where page.hasPrefix("room-new"): selectedTab = .servers
            case let page where page.hasPrefix("loot"): selectedTab = .profile
            // Something of a conversation, done by its page: "forward:", "info:", "leave:" or "alt:", then the place as below.
            case let inside where ["forward:", "info:", "leave:", "alt:"].contains(where: inside.hasPrefix):
                openPushKey(String(inside.drop { $0 != ":" }.dropFirst()))
            case let call where call.hasPrefix("call:"):
                // "call:<friend>:card" opens their card during the call.
                let asked = call.dropFirst(5).split(separator: ":").map(String.init)
                let friend = asked[0]
                Task {
                    while !homeConnected { try? await Task.sleep(nanoseconds: 100_000_000) }
                    startDMCall(targetID: friend, title: memberName(for: friend))
                    showVoiceStage = true
                    guard asked.last == "card", let who = person(for: friend) else { return }
                    while facts(of: PersonCardTarget(who)).voiceID == nil { try? await Task.sleep(nanoseconds: 100_000_000) }
                    debugCard = PersonCardTarget(who)
                }
            // Someone's card: "card:<friend>", "card:<friend>:block".
            case let card where card.hasPrefix("card:"):
                let asked = card.dropFirst(5).split(separator: ":")
                Task {
                    while !homeConnected { try? await Task.sleep(nanoseconds: 100_000_000) }
                    guard let id = asked.first, let who = person(for: String(id)) else { return }
                    selectedTab = .messages
                    debugCard = PersonCardTarget(who, step: asked.last == "block" ? .block : .none)
                }
            // As after « Share » in another app: the simulator has no finger to do it.
            case "share":
                Task {
                    while !homeConnected { try? await Task.sleep(nanoseconds: 100_000_000) }
                    let file = FileManager.default.temporaryDirectory.appendingPathComponent("rooftop-share-test.png")
                    let picture = UIGraphicsImageRenderer(size: CGSize(width: 900, height: 600)).image { paper in
                        UIColor(RooftopPalette.palette(for: .paper).accent).setFill()
                        paper.fill(CGRect(x: 0, y: 0, width: 900, height: 600))
                    }
                    try? picture.pngData()?.write(to: file)
                    pendingShare = SharedIntakePayload(files: [.init(url: file, name: file.lastPathComponent, mimeType: "image/png")])
                }
            // A message that leaves at once, with a picture drawn here, and a PDF the server refuses for "refused": the
            // simulator has no finger to pick one (tests/phones-sending.mjs).
            case let send where send.hasPrefix("send:"):
                let parts = send.split(separator: ":", maxSplits: 2).map(String.init)
                openPushKey("dm:\(parts[2])")
                Task {
                    while !homeConnected || myAccountID.isEmpty { try? await Task.sleep(nanoseconds: 100_000_000) }
                    debugSend(to: parts[2], refused: parts[1] == "refused")
                }
            // Any place a notification can open: "dm:<id>", "room:<id>:<server>" (tests/phones.mjs).
            default: openPushKey(debugRoute)
            }
        }
    }

    private func debugSend(to friend: String, refused: Bool) {
        let size = CGSize(width: 1200, height: 800)
        let picture = UIGraphicsImageRenderer(size: size, format: { let one = UIGraphicsImageRendererFormat(); one.scale = 1; return one }()).image { paper in
            let sky = CGGradient(colorsSpace: nil, colors: [UIColor.systemIndigo.cgColor, UIColor.systemOrange.cgColor] as CFArray, locations: nil)!
            paper.cgContext.drawLinearGradient(sky, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
            UIColor.systemYellow.setFill()
            paper.cgContext.fillEllipse(in: CGRect(x: 780, y: 330, width: 190, height: 190))
            UIColor.black.withAlphaComponent(0.78).setFill()
            for (x, y, width) in [(0, 560, 260), (240, 470, 180), (400, 620, 240), (620, 520, 170), (770, 640, 220), (970, 540, 230)] {
                paper.fill(CGRect(x: x, y: y, width: width, height: 800 - y))
            }
        }
        let script = "%PDF-1.4\n1 0 obj<</Type/Catalog/OpenAction<</S/JavaScript/JS(app.alert\\(1\\))>>>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF"
        var media: [OutgoingFiles.Prepared] = []
        if let data = picture.jpegData(compressionQuality: 0.9), let kept = try? OutgoingFiles.Kept(data) {
            media.append(.init(file: kept, name: "toits.jpg", mime: "image/jpeg", width: 1200, height: 800))
        }
        if refused, let kept = try? OutgoingFiles.Kept(Data(script.utf8)) {
            media.append(.init(file: kept, name: "planning.pdf", mime: "application/pdf"))
        }
        send(to: .direct(targetID: friend, title: memberName(for: friend), isGroup: false), text: lang == .fr ? "La vue depuis le toit" : "The view from the rooftop", media: media)
    }
    #endif

    /// First launch after the web shell: its session is taken up, so nobody signs in again, and its vault key is held
    /// until the vault says it is locked (`settleLegacyVault`).
    private func takeOverLegacyShell() async {
        let reads = store.legacyShellReads
        // A storage that cannot be read is asked at three launches, then left alone.
        guard store.useKeychain, legacyShellState == nil, reads < 3 else { return }
        guard LegacyShell.isPresent else {
            store.legacyShellReads = SessionStore.legacyShellDone
            return
        }
        store.legacyShellReads = reads + 1
        guard let left = await LegacyShell.read() else {
            api.reportErrorAsync(whereTag: "ios_legacy_shell", message: "legacy_shell_unreadable")
            return
        }
        legacyShellState = left
        // Someone who already signed in on this app, then out, is not signed in again with the old session.
        let neverSignedInHere = !FileManager.default.fileExists(atPath: Self.e2eeStorageFolder().path)
        if !store.hasSessionCookie, neverSignedInHere, let cookie = left.cookie {
            _ = store.replaceCookieHeader(cookie)
        }
    }

    /// Opens the vault with the key the web shell kept, as soon as the server has said that it is locked.
    private func settleLegacyVault() {
        guard let left = legacyShellState, let engine = homeE2ee, ["locked", "ready"].contains(e2eeVaultState) else { return }
        legacyShellState = nil
        store.legacyShellReads = SessionStore.legacyShellDone
        var opened = false
        if e2eeVaultState == "locked", let key = left.recoveryKey(origin: engine.origin, ownerID: engine.ownerID) {
            do {
                for op in try engine.unlockRecovery(key) { homeSocket.sendE2ee(op.mapValues(\.value)) }
                opened = true
                refreshE2eeVaultSnapshot()
                redecryptAllDmMessages()
            } catch {
                api.reportErrorAsync(whereTag: "ios_legacy_shell", message: "legacy_vault_key_refused")
            }
        }
        // A key that was not used stays where it was: it may be the only way back to old messages.
        if opened || left.recoveryKeys.isEmpty { Task { await LegacyShell.erase() } }
    }

    private func endBackgroundParkBgTask() {
        guard backgroundParkBgTask != .invalid else { return }
        let id = backgroundParkBgTask
        backgroundParkBgTask = .invalid
        if Bundle.main.bundleURL.pathExtension == "app" {
            UIApplication.shared.endBackgroundTask(id)
        }
    }

    private func parkViewForBackgroundNow() {
        backgroundParkTask?.cancel()
        backgroundParkTask = nil
        guard isAppInBackground, voice.session == nil else {
            endBackgroundParkBgTask()
            return
        }
        placeSocket.parkViewForBackground()
        placeConnected(false)
        placeWelcomedURL = nil
        endBackgroundParkBgTask()
    }

    private func scheduleBackgroundPark() {
        backgroundParkTask?.cancel()
        backgroundParkTask = nil
        endBackgroundParkBgTask()
        guard isAppInBackground, voice.session == nil else { return }
        if Bundle.main.bundleURL.pathExtension == "app" {
            backgroundParkBgTask = UIApplication.shared.beginBackgroundTask(withName: "rooftop.parkPlaceSockets") { [weak self] in
                Task { @MainActor [weak self] in
                    self?.parkViewForBackgroundNow()
                }
            }
        }
        backgroundParkTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            guard !Task.isCancelled, let self else { return }
            self.parkViewForBackgroundNow()
        }
    }

    public func handleScenePhase(_ phase: ScenePhase) {
        switch phase {
        case .active:
            isAppInBackground = false
            resumeFeedback()
            backgroundParkTask?.cancel()
            backgroundParkTask = nil
            endBackgroundParkBgTask()
            IosDiagnosticsReporter.markForegroundActive(
                view: activeChat != nil ? "chat" : "home",
                inCall: voice.session != nil,
                version: RooftopConfig.appVersionString
            )
            homeSocket.setLooking(true)
            ComeBack.now()
            if outbox.reloadIfUnlocked() {
                courier.settleKept()
                if homeSession != nil { flushOutbox(home: true) }
                if placeWelcomedURL != nil { flushOutbox(home: false) }
            }
            courier.comeBack()
            if let cache = localCache, cache.reloadIfUnlocked() {
                handleLocalCacheUnlocked(cache)
            }
            homeSocket.nudgeReconnect()
            if let held = heldReturn {
                returnToServer(held.open)
            } else if placeSocket.isBackgroundParked {
                returnToServer { [weak self] in self?.placeSocket.resumeFromBackground() }
            } else {
                placeSocket.resumeFromBackground()
            }
            checkPendingShareIntake()
            if account.signedIn {
                updateAppBadge()
                Task { await refreshCatchup() }
            }
            Task { [weak self] in
                await self?.checkForAppUpdate()
            }
        case .background:
            isAppInBackground = true
            IosDiagnosticsReporter.markEnteredBackground()
            // Nobody waits on the screen any more: no call begins behind their back.
            pendingVoiceJoin = nil
            firstVoiceAt = nil
            homeSocket.setLooking(false)
            // Release all idle warm pooled server sockets immediately on backgrounding so APNs pushes
            // take over cleanly with zero background socket battery drain.
            placeSocket.closeWarmConnectionsForBackground()
            scheduleBackgroundPark()
            if account.signedIn {
                persistHomeSnapshot()
                persistCurrentSpaceSnapshot()
                localCache?.flush()
            }
            updateAppBadge()
        default:
            break
        }
    }

    /// Extract a decoded Rooftop friend handle from `/i/@<pseudo>`, `/i/%40<pseudo>`, `/u/<pseudo>`,
    /// `/u/@<pseudo>`, `rooftop://i/@<pseudo>`, or `rooftop://u/<pseudo>`.
    public static func friendHandle(from url: URL, frontURL: String = RooftopConfig.frontURL) -> String? {
        let scheme = url.scheme?.lowercased() ?? ""
        let rawSegment: String?
        if scheme == "rooftop" {
            let host = (url.host ?? "").lowercased()
            let comps = url.pathComponents.filter { $0 != "/" }
            if host == "u", comps.count == 1 {
                rawSegment = comps[0]
            } else if host == "i", comps.count == 1, comps[0].hasPrefix("@") {
                rawSegment = String(comps[0].dropFirst())
            } else if isRooftopInviteHost(host, frontURL: frontURL) {
                rawSegment = extractFriendSegment(fromPath: url.path)
            } else {
                rawSegment = nil
            }
        } else if scheme == "https" || scheme == "http" {
            let host = (url.host ?? "").lowercased()
            guard isRooftopInviteHost(host, frontURL: frontURL) else { return nil }
            rawSegment = extractFriendSegment(fromPath: url.path)
        } else {
            rawSegment = nil
        }
        guard let raw = rawSegment else { return nil }
        guard let decoded = raw.removingPercentEncoding else { return nil }
        let clean = (decoded.hasPrefix("@") ? String(decoded.dropFirst()) : decoded)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty,
              !clean.contains("/"),
              !clean.contains("\\"),
              !clean.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
            return nil
        }
        return clean
    }

    private static func isRooftopInviteHost(_ host: String, frontURL: String) -> Bool {
        let h = host.lowercased()
        if h == "rooftop.gg" || h == "www.rooftop.gg" || h.hasSuffix(".rooftop.gg")
            || h == "localhost" || h.hasSuffix(".localhost") || h == "127.0.0.1" {
            return true
        }
        if let frontHost = URL(string: frontURL)?.host?.lowercased() {
            let root = frontHost.hasPrefix("new.") ? String(frontHost.dropFirst(4)) : frontHost
            if h == frontHost || h == root || h.hasSuffix(".\(root)") {
                return true
            }
        }
        return false
    }

    private static func extractFriendSegment(fromPath rawPath: String) -> String? {
        let trimmed = rawPath.hasSuffix("/") ? String(rawPath.dropLast()) : rawPath
        if trimmed.hasPrefix("/i/") {
            let rest = String(trimmed.dropFirst(3))
            guard !rest.contains("/") else { return nil }
            if rest.hasPrefix("@") { return String(rest.dropFirst()) }
            if rest.lowercased().hasPrefix("%40") { return String(rest.dropFirst(3)) }
            return nil
        }
        if trimmed.hasPrefix("/u/") {
            let rest = String(trimmed.dropFirst(3))
            guard !rest.isEmpty, !rest.contains("/") else { return nil }
            if rest.hasPrefix("@") { return String(rest.dropFirst()) }
            if rest.lowercased().hasPrefix("%40") { return String(rest.dropFirst(3)) }
            return rest
        }
        return nil
    }

    public func handleFriendDeepLink(_ rawPseudo: String, directFromCard: Bool = false) {
        let clean = rawPseudo.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        guard account.signedIn, homeConnected, !myAccountID.isEmpty else {
            pendingFriendLinkPseudo = clean
            if !account.signedIn && !isBootstrapping {
                if onOwnServersOnly { askRooftopSignIn() }
                showToast(l10n.t("Connecte-toi pour ajouter cet ami.", "Sign in to add this friend."))
            }
            return
        }
        pendingFriendLinkPseudo = nil
        if let me = account.name, !me.isEmpty, me.caseInsensitiveCompare(clean) == .orderedSame {
            selectedTab = .profile
            return
        }
        if let friend = friends.first(where: { $0.name.caseInsensitiveCompare(clean) == .orderedSame }) {
            let title = (friend.displayName?.isEmpty == false) ? friend.displayName! : friend.name
            let dest = ChatDestination.direct(targetID: friend.id, title: title, isGroup: false)
            selectedTab = .messages
            pendingChatNavigation = dest
            openChat(dest)
            return
        }
        if let ask = incomingAsks.first(where: { $0.name.caseInsensitiveCompare(clean) == .orderedSame }) {
            if directFromCard {
                homeSocket.acceptFriend(id: ask.id)
                incomingAsks.removeAll { $0.id == ask.id }
                selectedTab = .messages
                showToast("\(l10n.t("Demande acceptée :", "Request accepted:")) @\(ask.name)")
            } else {
                pendingFriendLinkConfirm = FriendLinkPrompt(id: "ask:\(ask.id)", pseudo: ask.name, incomingAskID: ask.id)
            }
            return
        }
        if outgoingAsked.contains(where: { $0.name.caseInsensitiveCompare(clean) == .orderedSame }) {
            selectedTab = .messages
            showToast("\(l10n.t("Demande déjà envoyée à", "Request already sent to")) @\(clean)")
            return
        }
        if directFromCard {
            homeSocket.addFriend(name: clean)
            selectedTab = .messages
            showToast("\(l10n.t("Demande envoyée à", "Request sent to")) @\(clean)")
        } else {
            pendingFriendLinkConfirm = FriendLinkPrompt(id: "add:\(clean.lowercased())", pseudo: clean, incomingAskID: nil)
        }
    }

    public func confirmPendingFriendLink() {
        guard let prompt = pendingFriendLinkConfirm else { return }
        pendingFriendLinkConfirm = nil
        if let askID = prompt.incomingAskID {
            homeSocket.acceptFriend(id: askID)
            incomingAsks.removeAll { $0.id == askID }
            selectedTab = .messages
            showToast("\(l10n.t("Demande acceptée :", "Request accepted:")) @\(prompt.pseudo)")
        } else {
            homeSocket.addFriend(name: prompt.pseudo)
            selectedTab = .messages
            showToast("\(l10n.t("Demande envoyée à", "Request sent to")) @\(prompt.pseudo)")
        }
    }

    public func cancelPendingFriendLink() {
        pendingFriendLinkConfirm = nil
    }

    public func handleIncomingURL(_ url: URL) {
        if let friendPseudo = Self.friendHandle(from: url, frontURL: api.frontURL) {
            handleFriendDeepLink(friendPseudo)
            return
        }
        if url.scheme?.lowercased() == "rooftop" {
            let host = (url.host ?? "").lowercased()
            let comps = url.pathComponents.filter { $0 != "/" }
            switch host {
            case "share":
                checkPendingShareIntake()
                return
            case "voice":
                if comps.isEmpty || comps.first == "active" {
                    if voice.session != nil {
                        showVoiceStage = true
                    } else {
                        selectedTab = .home
                    }
                    return
                }
                if comps.count >= 2 {
                    let slug = comps[0].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    let chID = comps[1]
                    let isKnownCustom = customServer(forSlug: slug) != nil
                    guard RooftopConfig.isValidSpaceSlug(slug) || isKnownCustom else { return }
                    let widgetToken = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "w" })?.value
                    let allowDirectVoiceJoin = WidgetSnapshotStore.isTrustedWidgetVoiceToken(widgetToken)
                    selectedTab = .servers
                    if !allowDirectVoiceJoin {
                        // External browsable `rooftop://voice/...` links must never silently open the mic.
                        enterServer(slug)
                        return
                    }
                    // Our own widget joins muted: only a tap in the app opens the microphone.
                    let known = spaceBaseURL(for: slug) == activeServerURL ? channels.first { $0.id == chID } : nil
                    joinVoice(
                        slug: slug, serverName: orderedSpaces.first { $0.slug == slug }?.name ?? slug, channelID: chID,
                        label: known?.name ?? chID, forceMuted: true
                    )
                    return
                }
            case "dm":
                guard !onOwnServersOnly else { return }
                if let targetID = comps.first, !targetID.isEmpty {
                    let isGrp = targetID.hasPrefix("g:")
                    let title = isGrp ? (groups.first(where: { $0.id == targetID })?.displayTitle ?? "Group") : memberName(for: targetID)
                    let dest = ChatDestination.direct(targetID: targetID, title: title, isGroup: isGrp)
                    selectedTab = .messages
                    pendingChatNavigation = dest
                    openChat(dest)
                    return
                }
            case "tab":
                switch comps.first?.lowercased() {
                case "home": selectedTab = .home
                case "servers": selectedTab = .servers
                case "messages": selectedTab = .messages
                case "profile": selectedTab = .profile
                default: break
                }
                return
            default:
                break
            }
        }
        // Handle rooftop.gg/i/<slug> invite links.
        guard let invited = AddServer.invitation(url.absoluteString, site: api.siteURL) else { return }
        guard homeConnected, account.signedIn else {
            if onOwnServersOnly { askRooftopSignIn() }
            return pendingInvitation = invited
        }
        follow(invited)
    }

    /// A server's link: the server, then the room it names, opened to read (`src/app/chat/conversations.ts` `goToRoom`).
    private func follow(_ link: AddServer.Invitation) {
        let base = RooftopConfig.spaceBaseURL(slug: link.slug, frontURL: api.frontURL)
        let here = serverConnected && placeWelcomedURL == base && activeServerURL == base && !channels.isEmpty
        showVoiceStage = false
        selectedTab = .servers
        // Already in: there is nothing left for the server's key to open, and a new connection would only make one wait.
        enterServer(link.slug, invite: here && link.room != nil ? nil : link.invite)
        api.countUse("ux_invite_funnel", detail: "opened")
        guard let room = link.room else { return }
        roomVisit = RoomVisit(serverURL: base, room: room, key: link.roomKey)
        if here { followRoomVisit() }
    }

    /// Once the server of the link told its rooms. Asked again after a cut: the answer may have been lost with it.
    private func followRoomVisit() {
        guard let visit = roomVisit, visit.serverURL == activeServerURL else { return }
        switch visit.next(channels) {
        case .open(let room):
            let destination = ChatDestination.channel(serverURL: visit.serverURL, channelID: room.effectiveTextId, title: "#\(room.name)")
            pendingChatNavigation = destination
            openChat(destination)
        case .unlock(let key):
            _ = placeSocket.sendNow(RoomVisit.unlockMessage(room: visit.room, key: key), serverURL: visit.serverURL)
        case .gone:
            roomVisit = nil
            showToast(l10n.t("Ce salon n'existe plus", "This room no longer exists"))
        }
    }

    public func checkPendingShareIntake() {
        guard ShareIntake.readyToPresent(
            bootstrapping: isBootstrapping,
            signedIn: account.signedIn,
            recipientsReady: homeConnected && !myAccountID.isEmpty,
            sheetBusy: pendingShare != nil || showVoiceStage || showFeedback || showWhatsNew
        ) else { return }
        if let payload = ShareIntake.consumePendingPayload() {
            pendingShare = payload
        }
    }

    // MARK: - Auth Actions

    public func sendOTP(email: String) async throws -> Int {
        try await api.sendOTP(email: email, lang: lang.rawValue)
    }

    public func verifyOTP(email: String, code: String, rememberEmail: Bool) async throws {
        let info = try await api.verifyOTP(email: email, otp: code, lang: lang.rawValue)
        store.rememberedEmail = rememberEmail ? email.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        account = info
        if let savedLang = RooftopLang.parse(info.lang), store.langOverride == nil {
            lang = savedLang
        }
        onSignedIn(info)
    }

    public func signInWithPasskey() async throws {
        let options = try await api.fetchPasskeyLoginOptions(lang: lang.rawValue)
        let assertion = try await PasskeyManager.shared.signIn(options: options)
        let info = try await api.verifyPasskeyLogin(payload: assertion, lang: lang.rawValue)
        account = info
        if let savedLang = RooftopLang.parse(info.lang), store.langOverride == nil {
            lang = savedLang
        }
        onSignedIn(info)
    }

    public func loadPasskeys() async {
        guard account.signedIn else {
            passkeys = []
            return
        }
        if let list = try? await api.listPasskeys(lang: lang.rawValue) {
            passkeys = list
        }
    }

    public func addPasskey() async throws {
        let options = try await api.fetchPasskeyRegisterOptions(lang: lang.rawValue)
        let registration = try await PasskeyManager.shared.register(options: options)
        let created = try await api.verifyPasskeyRegister(payload: registration, lang: lang.rawValue)
        passkeys.insert(created, at: 0)
        showToast(l10n.passkeyAddedToast)
    }

    public func removePasskey(id: String) async {
        do {
            try await api.deletePasskey(id: id, lang: lang.rawValue)
            passkeys.removeAll { $0.id == id }
            showToast(l10n.passkeyRemovedToast)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func updateAccountName(_ name: String) async throws {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let updated = try await api.updateAccount(name: clean, lang: lang.rawValue)
        account = updated
        showToast(l10n.t("Pseudo mis à jour", "Username updated"))
    }

    /// Nil follows the language of the app.
    public func updateTranslateLang(_ code: String?) {
        store.translateLang = code
        translateLang = store.translateLang
        translations = [:]
    }

    public func updateTranslateOn(_ on: Bool) {
        store.translateOn = on
        translateOn = on
        translations = [:]
    }

    public func updateLanguage(_ newLang: RooftopLang) {
        lang = newLang
        // « Automatic » follows the app's language.
        if translateLang == nil { translations = [:] }
        store.langOverride = newLang
        if account.signedIn {
            Task {
                _ = try? await api.updateAccount(langPref: newLang.rawValue, lang: newLang.rawValue)
                registerPushIfReady()
            }
        }
    }

    public func updateTheme(_ choice: RooftopThemeChoice) {
        themeChoice = choice
        store.themeChoice = choice
        api.countUse("feat_theme", detail: choice.rawValue)
        chooseLook(AccountPrefs(theme: choice.rawValue))
    }

    /// Its theme comes with it, as on the web and the desktop; another one can be taken after.
    func updateAmbiance(_ choice: RooftopAmbiance) {
        ambiance = choice
        store.ambiance = choice
        if let theme = choice.theme {
            themeChoice = theme
            store.themeChoice = theme
        }
        chooseLook(AccountPrefs(theme: choice.theme?.rawValue, ambiance: choice.rawValue))
        if account.signedIn { api.countUse("feat_ambiance", detail: choice.rawValue) }
    }

    public func updateFontScale(_ scale: Double) {
        let clamped = min(max(scale, 0.85), 1.30)
        fontScale = clamped
        store.fontScale = clamped
        chooseLook(AccountPrefs(fontSize: Self.fontScaleToPx(clamped)))
    }

    private static func fontSizePxToScale(_ px: Int) -> Double {
        switch px {
        case 12: return 0.86
        case 14: return 1.00
        case 16: return 1.14
        case 18: return 1.22
        case 20: return 1.30
        default: return 1.00
        }
    }

    private static func fontScaleToPx(_ scale: Double) -> Int {
        if scale <= 0.93 { return 12 }
        if scale <= 1.07 { return 14 }
        if scale <= 1.18 { return 16 }
        if scale <= 1.26 { return 18 }
        return 20
    }

    private func chooseLook(_ choice: AccountPrefs) {
        guard account.signedIn else { return }
        unsentLook.choose(choice)
        sendLook()
    }

    /// One at a time, so that the last choice is the last one said, and again until the server takes it.
    private func sendLook() {
        guard lookHeard, lookTask == nil, !unsentLook.chosen.isEmpty else { return }
        lookTask = Task { [weak self] in
            var tries = 0
            while let self, !Task.isCancelled, !self.unsentLook.chosen.isEmpty {
                let patch = self.unsentLook.chosen
                do {
                    let info = try await self.api.updateAccount(prefs: patch, lang: self.lang.rawValue)
                    guard !Task.isCancelled else { return }
                    self.account.prefs = info.prefs
                    self.unsentLook.sent(patch)
                    tries = 0
                } catch {
                    guard !Task.isCancelled else { return }
                    // Refused: kept for the next opening, not asked again and again.
                    if case RooftopAPIError.http(let status, _) = error, status < 500, status != 429 { break }
                    await ComeBack.pause(tries: tries)
                    tries += 1
                }
            }
            if !Task.isCancelled { self?.lookTask = nil }
        }
    }

    private func forgetUnsentLook() {
        lookTask?.cancel()
        lookTask = nil
        lookHeard = false
        unsentLook = UnsentLook()
    }

    private func hearLook(_ server: AccountPrefs?, before: AccountPrefs?) {
        let size = Self.fontScaleToPx(fontScale)
        let phone = AccountPrefs(
            theme: themeChoice == .obsidian ? nil : themeChoice.rawValue,
            fontSize: size == 14 ? nil : size,
            chatStyleView: chatStyleView == .full ? nil : chatStyleView.rawValue,
            ambiance: ambiance == .off ? nil : ambiance.rawValue
        )
        showLook(unsentLook.heard(server, before: before, phone: phone))
        lookHeard = true
        sendLook()
    }

    /// A value this app does not know changes nothing here.
    private func showLook(_ look: AccountPrefs) {
        if let rawTheme = look.theme?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            let mapped = rawTheme == "dark" ? "obsidian" : (rawTheme == "light" ? "paper" : rawTheme)
            if let choice = RooftopThemeChoice(rawValue: mapped), themeChoice != choice {
                themeChoice = choice
                store.themeChoice = choice
            }
        }
        // The phone's own steps are finer than the account's sizes: the same size changes nothing.
        if let size = look.fontSize, [12, 14, 16, 18, 20].contains(size), Self.fontScaleToPx(fontScale) != size {
            fontScale = Self.fontSizePxToScale(size)
            store.fontScale = fontScale
        }
        if let rawView = look.chatStyleView?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           let view = ChatStyleView(rawValue: rawView), chatStyleView != view {
            chatStyleView = view
            store.chatStyleView = view
        }
        if let kept = RooftopAmbiance.parse(look.ambiance), ambiance != kept {
            ambiance = kept
            store.ambiance = kept
        }
    }

    /// The account of now, also when its server never answered since the app opened.
    private var accountInUse: String {
        myAccountID.isEmpty ? (store.accountID ?? "") : myAccountID
    }

    public func signOut() async {
        backgroundParkTask?.cancel()
        backgroundParkTask = nil
        endBackgroundParkBgTask()
        let leaving = accountInUse
        forgetUnsentLook()
        if let token = push.deviceTokenHex {
            homeSocket.unregisterPushDevice(token: token)
        }
        await voice.leave(notifyServer: true)
        homeE2ee?.wipeOnLogout()
        placeE2ee?.wipeOnLogout()
        homeE2ee = nil
        placeE2ee = nil
        placeE2eeServerURL = ""
        passkeys = []
        homeSocket.disconnect()
        placeSocket.disconnectAll()
        await api.signOut()
        resetInMemoryAccountState(leaving: leaving)
    }

    /// Whether to ask why they leave, as the server says it now. Unheard, nothing is asked.
    func askGoodbye() async -> Goodbye? {
        (try? await api.getAccount())?.goodbye
    }

    private func handleRateAsk(ask: String, ctx: String, isHome: Bool, serverURL: String = "") {
        guard ctx == "voice" else { return }
        let clean = ask.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        if pendingCallRating != nil {
            if isHome { homeSocket.sendRateSkip(ask: clean) }
            else { placeSocket.sendRateSkip(serverURL: serverURL, ask: clean) }
            return
        }
        pendingCallRating = PendingCallRating(ask: clean, isHome: isHome, serverURL: serverURL)
    }

    public func submitCallRating(score: Int, reasons: [CallRatingReason], text: String) {
        guard let pending = pendingCallRating else { return }
        pendingCallRating = nil
        let clamped = min(5, max(0, score))
        if clamped <= 1 {
            let why = reasons.isEmpty ? "none" : reasons.map(\.rawValue).joined(separator: ",")
            let ctx = pending.isHome ? "dm" : "room"
            api.reportErrorAsync(whereTag: "call_rating_low", message: "ctx=\(ctx) score=\(clamped) reasons=\(why)")
        }
        if pending.isHome {
            homeSocket.sendRate(ask: pending.ask, score: clamped, reasons: reasons, text: text)
        } else {
            placeSocket.sendRate(serverURL: pending.serverURL, ask: pending.ask, score: clamped, reasons: reasons, text: text)
        }
        showToast(l10n.t("Merci, c'est noté.", "Thanks, noted."))
    }

    public func dismissCallRating() {
        guard let pending = pendingCallRating else { return }
        pendingCallRating = nil
        if pending.isHome {
            homeSocket.sendRateSkip(ask: pending.ask)
        } else {
            placeSocket.sendRateSkip(serverURL: pending.serverURL, ask: pending.ask)
        }
    }

    func deleteAccount(_ answer: GoodbyeAnswer) async throws {
        backgroundParkTask?.cancel()
        backgroundParkTask = nil
        endBackgroundParkBgTask()
        let leaving = accountInUse
        // Refused or cut off, it throws here: nothing was touched, and the account goes on as before.
        try await api.deleteAccount(answer, diag: answer.given ? feedbackDiagnosticsSummary : "")
        await voice.leave(notifyServer: true)
        homeE2ee?.wipeOnLogout()
        placeE2ee?.wipeOnLogout()
        homeE2ee = nil
        placeE2ee = nil
        placeE2eeServerURL = ""
        passkeys = []
        homeSocket.disconnect()
        placeSocket.disconnectAll()
        resetInMemoryAccountState(leaving: leaving)
    }

    private func onSignedIn(_ info: AccountInfo, heard: Bool = true) {
        if let acctID = store.accountID, !acctID.isEmpty {
            hydrateFromLocalCache(accountID: acctID)
        }
        if heard {
            hearLook(info.prefs, before: nil)
        } else {
            showLook(unsentLook.shown(over: info.prefs))
        }
        if signInAsked {
            signInAsked = false
            selectedTab = .home
        }
        homeSocket.connect()
        openSelectedServer()
        push.requestAuthorizationIfNeeded()
        Task { await refreshCatchup() }
        if !ShareIntake.hasPendingPayload { maybePresentWhatsNewOnce() }
    }

    // MARK: - Local Encrypted Disk Cache Hydration & Persistence

    @discardableResult
    internal func ensureLocalCache(accountID: String) -> LocalCacheStore? {
        guard !accountID.isEmpty else { return nil }
        if let existing = localCache, existing.accountID == accountID {
            return existing
        }
        let created: LocalCacheStore?
        if let factory = cacheFactory {
            created = factory(accountID)
        } else if store.useKeychain {
            created = LocalCacheStore(accountID: accountID, useKeychain: true, now: cacheNow)
        } else {
            created = nil
        }
        localCache = created
        created?.pruneOnBootstrap()
        return created
    }

    internal func hydrateFromLocalCache(accountID: String) {
        guard let cache = ensureLocalCache(accountID: accountID) else { return }
        if myAccountID.isEmpty { myAccountID = accountID }
        if spaceLayout.order.isEmpty && spaceLayout.folders.isEmpty {
            spaceLayout = store.spaceLayout(for: accountID)
        }
        if savedCustomServers.isEmpty {
            savedCustomServers = store.savedCustomServers
        }
        if let home = cache.loadHome() {
            if spaces.isEmpty { spaces = home.spaces }
            hubLeft = home.hubLeft
            if friends.isEmpty { friends = home.friends }
            if groups.isEmpty { groups = home.groups }
            if dmRequests.isEmpty { dmRequests = home.dmRequests }
            if roomPrefs.isEmpty { roomPrefs = home.roomPrefs }
            if dmPrefs.isEmpty { dmPrefs = home.dmPrefs }
            if catchup.items.isEmpty { catchup = home.catchup }
            let kept = home.selectedSpaceSlug
            let isGone = kept.isEmpty || (hubLeft && PlaceDeparture.isHub(kept))
                || (AddServer.isCustomSpaceSlug(kept) && customServer(forSlug: kept) == nil)
            selectedSpaceSlug = isGone ? defaultServer() ?? "" : kept
            if myDisplayName.isEmpty { myDisplayName = home.myDisplayName }
            if myAvatar == nil { myAvatar = home.myAvatar }
            if myColor == Self.defaultColor && !home.myColor.isEmpty { myColor = home.myColor }
            if myProfileColor == nil { myProfileColor = home.myProfileColor }
            if myStyle == nil { myStyle = home.myStyle }
            if myProfiles.isEmpty { myProfiles = home.myProfiles }
        }
        if let drafts = cache.loadDrafts(), draftByTarget.isEmpty {
            draftByTarget = drafts
        }
        if store.useKeychain {
            initHomeE2ee(ownerID: accountID, sendConnectedOps: false)
            decryptAllLastPreviews()
        }
        let targetURL = spaceBaseURL(for: selectedSpaceSlug)
        if !selectedSpaceSlug.isEmpty, channels.isEmpty, let cachedSpace = cache.loadSpace(serverURL: targetURL) {
            snapshots.keep(cachedSpace, for: targetURL)
            activeServerURL = targetURL
            if !cachedSpace.me.isEmpty { myMemberID = cachedSpace.me }
            serverInfo = cachedSpace.info
            serverInviteCode = cachedSpace.invite
            channels = cachedSpace.channels
            categories = cachedSpace.categories
            members = cachedSpace.members
            roles = cachedSpace.roles
            activeServerEmojis = cachedSpace.emojis
            channelReads = cachedSpace.reads
            channelPinnedIDs = cachedSpace.pins
            if store.useKeychain && !cachedSpace.me.isEmpty && cachedSpace.channels.contains(where: { $0.encrypted == true }) {
                initPlaceE2ee(serverURL: targetURL, memberID: cachedSpace.me, sendConnectedOps: false)
            }
        }
        prewarmRecentCachesAsync(accountID: accountID)
    }

    /// Background-preloads recent spaces, active space channels, and recent DM threads into RAM
    /// off MainActor so tapping any recent server, channel, or DM hits RAM on Frame 0.
    private func prewarmRecentCachesAsync(accountID: String) {
        prewarmTask?.cancel()
        guard let cache = ensureLocalCache(accountID: accountID) else { return }
        let activeURL = activeServerURL
        let activeNorm = LocalCacheStore.normalizeServerURL(activeURL)
        let activeTextChannelIDs = channels.filter(\.isText).prefix(4).map(\.id)
        let spaceURLs = orderedSpaces
            .map { spaceBaseURL(for: $0.slug) }
            .filter { !$0.isEmpty && LocalCacheStore.normalizeServerURL($0) != activeNorm && snapshots[$0] == nil }
            .prefix(6)
        let dmIDs = (friends.filter { $0.official != true }.prefix(6).map(\.id) + groups.prefix(4).map(\.id))
            .filter { dmMessages[$0] == nil && !loadedDMs.contains($0) }
            .prefix(6)
        guard !activeTextChannelIDs.isEmpty || !spaceURLs.isEmpty || !dmIDs.isEmpty else { return }
        let urlsToWarm = Array(spaceURLs)
        let dmsToWarm = Array(dmIDs)
        prewarmTask = Task { [weak self] in
            if !activeURL.isEmpty {
                for chID in activeTextChannelIDs {
                    guard !Task.isCancelled, let self, self.accountInUse == accountID else { return }
                    if (self.channelMessages[chID]?.isEmpty == false) || self.loadedChannels.contains(chID) { continue }
                    if let slice = await cache.loadChannelMessagesAsync(serverURL: activeURL, channelID: chID) {
                        guard !Task.isCancelled, self.accountInUse == accountID else { return }
                        let activeNow = LocalCacheStore.normalizeServerURL(self.activeServerURL) == activeNorm
                        let populated = activeNow
                            ? ((self.channelMessages[chID]?.isEmpty == false) || self.loadedChannels.contains(chID))
                            : ((self.channelMessagesByServer[activeNorm]?[chID]?.isEmpty == false) || (self.loadedChannelsByServer[activeNorm]?.contains(chID) == true))
                        if populated { continue }
                        let decrypted = slice.messages.map { item -> ChatItem in
                            item.isEncrypted ? self.decryptChatItem(item, isDM: false, target: chID) : item
                        }
                        self.channelMessagesByServer[activeNorm, default: [:]][chID] = decrypted
                        self.channelHasMoreByServer[activeNorm, default: [:]][chID] = slice.hasMore
                        self.loadedChannelsByServer[activeNorm, default: []].insert(chID)
                        self.channelLastSyncedAtByServer[activeNorm, default: [:]][chID] = slice.lastSyncedAt
                        if let sid = slice.lastSyncedID, sid > 0 {
                            self.channelSyncedIDByServer[activeNorm, default: [:]][chID] = sid
                        }
                        if activeNow {
                            self.channelMessages[chID] = decrypted
                            self.channelHasMore[chID] = slice.hasMore
                            self.loadedChannels.insert(chID)
                        }
                    }
                }
            }
            for url in urlsToWarm {
                guard !Task.isCancelled, let self, self.accountInUse == accountID else { return }
                if self.snapshots[url] != nil { continue }
                if let snap = await cache.loadSpaceAsync(serverURL: url) {
                    guard !Task.isCancelled, self.accountInUse == accountID else { return }
                    if self.snapshots[url] == nil {
                        self.snapshots.keep(snap, for: url)
                    }
                }
            }
            for targetID in dmsToWarm {
                guard !Task.isCancelled, let self, self.accountInUse == accountID else { return }
                if (self.dmMessages[targetID]?.isEmpty == false) || self.loadedDMs.contains(targetID) { continue }
                if let slice = await cache.loadDMMessagesAsync(targetID: targetID) {
                    guard !Task.isCancelled, self.accountInUse == accountID else { return }
                    if (self.dmMessages[targetID]?.isEmpty == false) || self.loadedDMs.contains(targetID) { continue }
                    let decrypted = slice.messages.map { item -> ChatItem in
                        item.isEncrypted ? self.decryptChatItem(item, isDM: true, target: targetID) : item
                    }
                    self.dmMessages[targetID] = decrypted
                    self.dmHasMore[targetID] = slice.hasMore
                    self.loadedDMs.insert(targetID)
                    self.dmLastSyncedAt[targetID] = slice.lastSyncedAt
                    if let sid = slice.lastSyncedID, sid > 0 {
                        self.dmSyncedID[targetID] = sid
                    }
                }
            }
        }
    }

    /// Awaits any in-flight off-MainActor space/chat disk hydration tasks (for deterministic tests).
    internal func waitForPendingHydrationForTesting() async {
        let tasks = Array(spaceLoadTasks.values) + Array(chatHydrateTasks.values)
        for task in tasks {
            await task.value
        }
    }

    private func handleLocalCacheUnlocked(_ cache: LocalCacheStore) {
        if spaces.isEmpty && channels.isEmpty && draftByTarget.isEmpty {
            hydrateFromLocalCache(accountID: cache.accountID)
        } else {
            persistHomeSnapshot()
            persistCurrentSpaceSnapshot()
            if !draftByTarget.isEmpty {
                cache.scheduleSaveDrafts(draftByTarget)
            }
            cache.flush()
        }
    }

    private func recentChannelAuthorIDs() -> Set<String> {
        var ids = Set<String>()
        for list in channelMessages.values {
            for item in list.suffix(LocalCacheStore.maxMessagesPerSlice) where !item.authorID.isEmpty {
                ids.insert(item.authorID)
            }
        }
        return ids
    }

    internal func persistHomeSnapshot() {
        let acct = accountInUse
        guard !acct.isEmpty, !onOwnServersOnly, let cache = ensureLocalCache(accountID: acct) else { return }
        let snap = CachedHomeSnapshot(
            spaces: spaces,
            hubLeft: hubLeft,
            friends: friends,
            groups: groups,
            dmRequests: dmRequests.filter { $0.mode != "compose" },
            roomPrefs: roomPrefs,
            dmPrefs: dmPrefs,
            catchup: catchup,
            selectedSpaceSlug: selectedSpaceSlug,
            myDisplayName: myDisplayName,
            myAvatar: myAvatar,
            myColor: myColor,
            myProfileColor: myProfileColor,
            myStyle: myStyle,
            myProfiles: myProfiles,
            savedAt: cacheNow()
        )
        cache.scheduleSaveHome(snap)
    }

    internal func persistCurrentSpaceSnapshot() {
        let acct = accountInUse
        guard !acct.isEmpty, !channels.isEmpty, let cache = ensureLocalCache(accountID: acct) else { return }
        let shot = SpaceSnapshot(
            me: myMemberID,
            info: serverInfo,
            invite: serverInviteCode,
            channels: channels,
            categories: categories,
            members: members,
            roles: roles,
            reads: channelReads,
            pins: channelPinnedIDs,
            emojis: activeServerEmojis
        )
        snapshots.keep(shot, for: activeServerURL)
        cache.scheduleSaveSpace(shot, for: activeServerURL, prioritizedMemberIDs: recentChannelAuthorIDs())
    }

    private func persistChannelMessages(serverURL: String, channelID: String) {
        let norm = LocalCacheStore.normalizeServerURL(serverURL)
        let list: [ChatItem]
        let hasMore: Bool
        if norm == LocalCacheStore.normalizeServerURL(activeServerURL) {
            list = channelMessages[channelID] ?? []
            hasMore = channelHasMore[channelID] ?? true
            channelMessagesByServer[norm, default: [:]][channelID] = list
            channelHasMoreByServer[norm, default: [:]][channelID] = hasMore
            if loadedChannels.contains(channelID) {
                loadedChannelsByServer[norm, default: []].insert(channelID)
            }
        } else {
            list = channelMessagesByServer[norm]?[channelID] ?? []
            hasMore = channelHasMoreByServer[norm]?[channelID] ?? true
        }
        let syncedAt = channelLastSyncedAtByServer[norm]?[channelID] ?? 0
        let syncedID = channelSyncedIDByServer[norm]?[channelID]
        let acct = accountInUse
        guard !acct.isEmpty, let cache = ensureLocalCache(accountID: acct) else { return }
        cache.scheduleSaveChannelMessages(list, hasMore: hasMore, lastSyncedAt: syncedAt, lastSyncedID: syncedID, serverURL: serverURL, channelID: channelID)
    }

    private func persistDMMessages(targetID: String) {
        let list = dmMessages[targetID] ?? []
        let hasMore = dmHasMore[targetID] ?? true
        let syncedAt = dmLastSyncedAt[targetID] ?? 0
        let syncedID = dmSyncedID[targetID]
        let acct = accountInUse
        guard !acct.isEmpty, let cache = ensureLocalCache(accountID: acct) else { return }
        cache.scheduleSaveDMMessages(list, hasMore: hasMore, lastSyncedAt: syncedAt, lastSyncedID: syncedID, targetID: targetID)
    }

    private func hydrateChannelMessagesFromDiskIfNeeded(serverURL: String, channelID: String) {
        let norm = LocalCacheStore.normalizeServerURL(serverURL)
        let isActive = norm == LocalCacheStore.normalizeServerURL(activeServerURL)
        let alreadyInRAM = isActive
            ? ((channelMessages[channelID]?.isEmpty == false) || loadedChannels.contains(channelID))
            : ((channelMessagesByServer[norm]?[channelID]?.isEmpty == false) || (loadedChannelsByServer[norm]?.contains(channelID) == true))
        guard !alreadyInRAM else { return }
        let acct = accountInUse
        guard !acct.isEmpty, let cache = ensureLocalCache(accountID: acct) else { return }
        let taskKey = "ch:\(norm):\(channelID)"
        guard chatHydrateTasks[taskKey] == nil else { return }
        // Non-blocking off-MainActor disk read so tapping a channel starts navigation on Frame 0.
        chatHydrateTasks[taskKey] = Task { [weak self] in
            defer { self?.chatHydrateTasks.removeValue(forKey: taskKey) }
            guard let slice = await cache.loadChannelMessagesAsync(serverURL: serverURL, channelID: channelID) else { return }
            guard !Task.isCancelled, let self, self.accountInUse == acct else { return }
            let activeNow = norm == LocalCacheStore.normalizeServerURL(self.activeServerURL)
            let populatedMeanwhile = activeNow
                ? ((self.channelMessages[channelID]?.isEmpty == false) || self.loadedChannels.contains(channelID))
                : ((self.channelMessagesByServer[norm]?[channelID]?.isEmpty == false) || (self.loadedChannelsByServer[norm]?.contains(channelID) == true))
            guard !populatedMeanwhile else { return }
            let hasEncrypted = slice.messages.contains(where: \.isEncrypted)
            if hasEncrypted && self.store.useKeychain && self.placeE2ee == nil && !self.myMemberID.isEmpty && activeNow {
                self.initPlaceE2ee(serverURL: serverURL, memberID: self.myMemberID, sendConnectedOps: false)
            }
            let decrypted = slice.messages.map { item -> ChatItem in
                item.isEncrypted ? self.decryptChatItem(item, isDM: false, target: channelID) : item
            }
            self.channelMessagesByServer[norm, default: [:]][channelID] = decrypted
            self.channelHasMoreByServer[norm, default: [:]][channelID] = slice.hasMore
            self.loadedChannelsByServer[norm, default: []].insert(channelID)
            self.channelLastSyncedAtByServer[norm, default: [:]][channelID] = slice.lastSyncedAt
            if let sid = slice.lastSyncedID, sid > 0 {
                self.channelSyncedIDByServer[norm, default: [:]][channelID] = sid
            }
            if activeNow {
                self.channelMessages[channelID] = decrypted
                self.channelHasMore[channelID] = slice.hasMore
                self.loadedChannels.insert(channelID)
            }
        }
    }

    private func hydrateDMMessagesFromDiskIfNeeded(targetID: String) {
        guard (dmMessages[targetID]?.isEmpty != false) && !loadedDMs.contains(targetID) else { return }
        let acct = accountInUse
        guard !acct.isEmpty, let cache = ensureLocalCache(accountID: acct) else { return }
        let taskKey = "dm:\(targetID)"
        guard chatHydrateTasks[taskKey] == nil else { return }
        // Non-blocking off-MainActor disk read so tapping a DM starts navigation on Frame 0.
        chatHydrateTasks[taskKey] = Task { [weak self] in
            defer { self?.chatHydrateTasks.removeValue(forKey: taskKey) }
            guard let slice = await cache.loadDMMessagesAsync(targetID: targetID) else { return }
            guard !Task.isCancelled, let self, self.accountInUse == acct else { return }
            guard (self.dmMessages[targetID]?.isEmpty != false) && !self.loadedDMs.contains(targetID) else { return }
            let hasEncrypted = slice.messages.contains(where: \.isEncrypted)
            if hasEncrypted && self.store.useKeychain && self.homeE2ee == nil && !acct.isEmpty {
                self.initHomeE2ee(ownerID: acct, sendConnectedOps: false)
            }
            let decrypted = slice.messages.map { item -> ChatItem in
                item.isEncrypted ? self.decryptChatItem(item, isDM: true, target: targetID) : item
            }
            self.dmMessages[targetID] = decrypted
            self.dmHasMore[targetID] = slice.hasMore
            self.loadedDMs.insert(targetID)
            self.dmLastSyncedAt[targetID] = slice.lastSyncedAt
            if let sid = slice.lastSyncedID, sid > 0 {
                self.dmSyncedID[targetID] = sid
            }
        }
    }

    private func sendHistoryRequest(serverURL: String, channelID: String, before: Int64? = nil, after: Int64? = nil, around: Int64? = nil) {
        onHistoryRequestForTesting?(serverURL, channelID, before, after)
        placeSocket.sendHistory(channel: channelID, before: before, after: after, around: around)
    }

    private func sendOpenDMRequest(targetID: String, after: Int64? = nil, around: Int64? = nil) {
        if after == nil && around == nil {
            pendingPlainDMOpenCount[targetID, default: 0] += 1
        }
        onDMOpenRequestForTesting?(targetID, after)
        homeSocket.openDM(with: targetID, after: after, around: around)
    }

    public func hasNewerMessages(for destination: ChatDestination) -> Bool {
        switch destination {
        case .channel(_, let chID, _): return channelHasNewer[chID] == true
        case .direct(let targetID, _, _): return dmHasNewer[targetID] == true
        }
    }

    public func aroundMissID(for destination: ChatDestination) -> Int64? {
        switch destination {
        case .channel(_, let chID, _): return channelAroundMiss[chID]
        case .direct(let targetID, _, _): return dmAroundMiss[targetID]
        }
    }

    /// Requests the centered history slice around `messageID` when it is not already held in memory.
    public func jumpToMessage(in destination: ChatDestination, messageID: Int64) {
        guard messageID > 0 else { return }
        if messages(for: destination).contains(where: { $0.id == messageID }) { return }
        switch destination {
        case .channel(let serverURL, let chID, _):
            channelAroundMiss.removeValue(forKey: chID)
            activeChannelAround[chID] = messageID
            sendHistoryRequest(serverURL: serverURL, channelID: chID, before: nil, after: nil, around: messageID)
        case .direct(let targetID, _, _):
            dmAroundMiss.removeValue(forKey: targetID)
            activeDMAround[targetID] = messageID
            sendOpenDMRequest(targetID: targetID, after: nil, around: messageID)
        }
    }

    public func loadNewerMessages(for destination: ChatDestination) {
        guard hasNewerMessages(for: destination) else { return }
        switch destination {
        case .channel(let serverURL, let chID, _):
            guard let lastID = channelMessages[chID]?.last?.id,
                  loadingNewerChannelLastID[chID] != lastID else { return }
            loadingNewerChannelLastID[chID] = lastID
            sendHistoryRequest(serverURL: serverURL, channelID: chID, before: nil, after: lastID, around: nil)
        case .direct(let targetID, _, _):
            guard let lastID = dmMessages[targetID]?.last?.id,
                  loadingNewerDMLastID[targetID] != lastID else { return }
            loadingNewerDMLastID[targetID] = lastID
            sendOpenDMRequest(targetID: targetID, after: lastID, around: nil)
        }
    }

    public func jumpToPresent(for destination: ChatDestination) {
        switch destination {
        case .channel(let serverURL, let chID, _):
            activeChannelAround.removeValue(forKey: chID)
            channelAroundMiss.removeValue(forKey: chID)
            channelHasNewer[chID] = false
            sendHistoryRequest(serverURL: serverURL, channelID: chID, before: nil, after: nil, around: nil)
        case .direct(let targetID, _, _):
            activeDMAround.removeValue(forKey: targetID)
            dmAroundMiss.removeValue(forKey: targetID)
            dmHasNewer[targetID] = false
            sendOpenDMRequest(targetID: targetID, after: nil, around: nil)
        }
    }

    private func requestChannelSync(serverURL: String, channelID: String) {
        hydrateChannelMessagesFromDiskIfNeeded(serverURL: serverURL, channelID: channelID)
        let norm = LocalCacheStore.normalizeServerURL(serverURL)
        let existing = (norm == LocalCacheStore.normalizeServerURL(activeServerURL))
            ? (channelMessages[channelID] ?? [])
            : (channelMessagesByServer[norm]?[channelID] ?? [])
        let lastSynced = channelLastSyncedAtByServer[norm]?[channelID] ?? 0
        let syncedID = channelSyncedIDByServer[norm]?[channelID] ?? 0
        let nowMs = cacheNow()
        let isLive = norm == LocalCacheStore.normalizeServerURL(activeServerURL) && roomsUpToDate.contains(channelID)
        let isFresh = lastSynced > 0 && nowMs - lastSynced < Self.deltaSyncMaxAgeMs
        if !existing.isEmpty && syncedID > 0 && (isLive || isFresh) {
            sendHistoryRequest(serverURL: serverURL, channelID: channelID, before: nil, after: syncedID)
        } else {
            sendHistoryRequest(serverURL: serverURL, channelID: channelID, before: nil, after: nil)
        }
    }

    private func requestDMSync(targetID: String) {
        hydrateDMMessagesFromDiskIfNeeded(targetID: targetID)
        let existing = dmMessages[targetID] ?? []
        let lastSynced = dmLastSyncedAt[targetID] ?? 0
        let syncedID = dmSyncedID[targetID] ?? 0
        let nowMs = cacheNow()
        let isFresh = lastSynced > 0 && nowMs - lastSynced < Self.deltaSyncMaxAgeMs
        if !existing.isEmpty && syncedID > 0 && (dmsUpToDate.contains(targetID) || isFresh) {
            sendOpenDMRequest(targetID: targetID, after: syncedID)
        } else {
            sendOpenDMRequest(targetID: targetID, after: nil)
        }
    }

    private func forgetCachedServer(_ base: String) {
        let norm = LocalCacheStore.normalizeServerURL(base)
        placeSocket.evict(serverURL: base)
        snapshots.forget(base)
        channelMessagesByServer.removeValue(forKey: norm)
        channelHasMoreByServer.removeValue(forKey: norm)
        loadedChannelsByServer.removeValue(forKey: norm)
        channelLastSyncedAtByServer.removeValue(forKey: norm)
        channelSyncedIDByServer.removeValue(forKey: norm)
        localCache?.forgetSpace(serverURL: base)
    }

    /// Merges a delta (`after`) page into existing messages: deduplicates by `id` (newer wins) and sorts ascending.
    nonisolated static func mergeDeltaMessages(existing: [ChatItem], incoming: [ChatItem]) -> [ChatItem] {
        guard !incoming.isEmpty else { return existing }
        var byID: [Int64: ChatItem] = Dictionary(uniqueKeysWithValues: existing.map { ($0.id, $0) })
        for item in incoming {
            byID[item.id] = item
        }
        return byID.values.sorted { $0.id < $1.id }
    }

    /// Merges an authoritative latest page (`before == nil && after == nil`). Keeps older paginated
    /// messages only when the previous contiguous watermark overlaps `incoming` (no permanent hole).
    nonisolated static func mergeLatestPageMessages(
        existing: [ChatItem],
        incoming: [ChatItem],
        more: Bool,
        syncedID: Int64? = nil
    ) -> [ChatItem] {
        guard more,
              let firstIncomingID = incoming.first?.id,
              let syncedID,
              syncedID >= firstIncomingID,
              existing.contains(where: { $0.id == firstIncomingID }) else {
            return incoming
        }
        let older = existing.filter { $0.id < firstIncomingID }
        if older.isEmpty { return incoming }
        return older + incoming
    }

    /// Prepends an older (`before`) page only when `before` still matches the oldest held message ID;
    /// returns `nil` when a fresh page replaced the window while the older page was in flight.
    nonisolated static func mergeOlderPageMessages(
        existing: [ChatItem],
        incoming: [ChatItem],
        before: Int64
    ) -> [ChatItem]? {
        guard let oldestID = existing.first?.id, oldestID == before else {
            return nil
        }
        let ids = Set(existing.map(\.id))
        let prepend = incoming.filter { !ids.contains($0.id) }
        return prepend + existing
    }

    public func draft(for destination: ChatDestination) -> String {
        draftByTarget[destination.draftKey] ?? ""
    }

    public func setDraft(_ text: String, for destination: ChatDestination) {
        let key = destination.draftKey
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            if draftByTarget.removeValue(forKey: key) != nil {
                localCache?.scheduleSaveDrafts(draftByTarget)
            }
        } else {
            let bounded = String(text.prefix(LocalCacheStore.maxDraftChars))
            if draftByTarget[key] != bounded {
                draftByTarget[key] = bounded
                localCache?.scheduleSaveDrafts(draftByTarget)
            }
        }
    }

    public func clearDraft(for destination: ChatDestination) {
        let key = destination.draftKey
        if draftByTarget.removeValue(forKey: key) != nil {
            localCache?.scheduleSaveDrafts(draftByTarget)
        }
    }

    internal func resetInMemoryAccountState(leaving: String) {
        signOuts += 1
        let queuedShare = ShareIntake.consumePendingPayload()
        ShareIntake.forgetFiles((pendingShare?.files ?? []).map(\.url) + (queuedShare?.files ?? []).map(\.url))
        pendingShare = nil
        spaceLayoutSync.clear()
        watching.forget()
        account = AccountInfo(signedIn: false)
        homeConnected = false
        homeSession = nil
        profileSaves.allSilent()
        forgetUnsentLook()
        serverConnected = false
        placeWelcomedURL = nil
        cancelledOutboxNonces.removeAll()
        cancelledOutboxOrder.removeAll()
        for item in outbox.items { settleHeld(item.nonce, taken: false) }
        courier.erase()
        feedbackDelivery?.cancel()
        feedbackDelivery = nil
        feedbackRetry?.cancel()
        feedbackAttempt = 0
        Task { [feedbackQueue] in await feedbackQueue.clear() }
        store.accountID = nil
        myAccountID = ""
        myDisplayName = ""
        myStatus = .online
        myMood = ""
        myMoodEmoji = ""
        myAvatar = nil
        myColor = Self.defaultColor
        myProfileColor = nil
        myStyle = nil
        myProfiles = []
        homeUploadToken = nil
        devices = []
        accountDevices = []
        dmPrivacy = nil
        roomPrefs = [:]
        roomSanctions = RoomSanctions()
        friends = []
        incomingAsks = []
        outgoingAsked = []
        memberHandles = [:]
        blockedUsers = []
        blockRefused = nil
        soundbox.told([])
        voice.forgetHearing()
        voiceStarts = VoiceStarts()
        voicePlaces = [:]
        groups = []
        dmRequests = []
        spaces = []
        hubLeft = false
        dropHeldReturn()
        serverOpening = nil
        leftServerURL = nil
        for server in savedCustomServers { signOutThere(server) }
        savedCustomServers = []
        pendingSelfHost = nil
        pendingSelfHostAddedURL = nil
        pendingSelfHostAdmin = nil
        signInNeeded = nil
        signInAsked = false
        channels = []
        categories = []
        members = []
        roles = []
        activeServerEmojis = []
        serverInviteCode = nil
        serverCaps = nil
        rulesAt = nil
        serverWait.silent()
        channelMessages = [:]
        channelHasMore = [:]
        loadedChannels = []
        channelMessagesByServer = [:]
        channelHasMoreByServer = [:]
        loadedChannelsByServer = [:]
        channelLastSyncedAtByServer = [:]
        channelSyncedIDByServer = [:]
        roomsUpToDate = []
        dmsUpToDate = []
        dmMessages = [:]
        dmHasMore = [:]
        loadedDMs = []
        dmLastSyncedAt = [:]
        dmSyncedID = [:]
        dmPrefs = [:]
        decryptedLastPreviews = [:]
        pendingPreviewE2eeSyncOps = [:]
        channelReads = [:]
        snapshots.clear()
        prewarmTask?.cancel()
        prewarmTask = nil
        spaceLoadTasks.values.forEach { $0.cancel() }
        spaceLoadTasks.removeAll()
        chatHydrateTasks.values.forEach { $0.cancel() }
        chatHydrateTasks.removeAll()
        selectedSpaceSlug = AddServer.official
        localCache?.clear()
        if !leaving.isEmpty && localCache?.accountID != leaving && store.useKeychain {
            LocalCacheStore.wipeAccount(leaving, useKeychain: true)
        }
        localCache = nil
        activeChat = nil
        push.activeConversationKey = nil
        translations = [:]
        autoTranslateTargets = []
        pinnedMessages = []
        dmPinnedMessages = []
        searchResults = []
        clearRecentMentions()
        dmSearchResults = []
        draftByTarget = [:]
        channelPinnedIDs = [:]
        pendingFeedbackScreenshotData = nil
        pendingFeedbackScreenshot = nil
        pendingVoiceJoin = nil
        pendingFriendLinkPseudo = nil
        pendingFriendLinkConfirm = nil
        firstVoiceAt = nil
        pendingOpenChannel = nil
        pendingInvitation = nil
        roomVisit = nil
        lookedRoom = nil
        roomToEnter = nil
        store.feedbackDraft = ""
        store.forgetFriendNotes()
        store.forgetDraftLangs()
        dmMutuals = [:]
        feedbackID = UUID().uuidString
        catchup = HomeCatchupResponse()
        catchupError = false
        inventory = InventorySnapshot()
        openedCrate = nil
        if store.useKeychain { forgetE2eeStorage(of: leaving) }
        dmE2eeTargets = []
        dmE2eeLocalDisabled = []
        store.dmE2eeToggleTs = [:]
        e2eeVaultState = "initializing"
        e2eeRecoveryKey = nil
        e2eeRevision = 0
        showE2eeVaultSheet = false
        decryptedMediaCache = [:]
        pendingEncryptedAttachments = [:]
        e2eeAttachmentDescriptors = [:]
        sentNames = [:]
        push.setBadge(0)
        WidgetSnapshotStore.clear()
        VoiceLiveActivityManager.shared.endAll()
    }

    public func refreshReleaseNotes() async {
        releaseNotesLoading = true
        let latest = await ReleaseNotesCatalog.fetchLatest()
        releaseNotesLoading = false
        if !latest.isEmpty {
            releaseNotes = latest
        }
    }

    private func maybePresentWhatsNewOnce() {
        let current = RooftopConfig.appVersionString
        guard let seen = store.seenReleaseVersion else {
            // Never interrupt brand-new first-time installs with a changelog popup.
            store.seenReleaseVersion = current
            return
        }
        guard seen != current else { return }
        Task { [weak self] in
            guard let self else { return }
            if self.releaseNotes.isEmpty {
                await self.refreshReleaseNotes()
            }
            // Only auto-open What's New when real iOS-visible notes landed since the previous version.
            let hasNew = ReleaseNotesCatalog.hasUnseenNotes(self.releaseNotes, since: seen, upTo: current)
            self.store.seenReleaseVersion = current
            if hasNew {
                self.showWhatsNew = true
            }
        }
    }

    // MARK: - Spaces & Servers

    /// The servers in the account's order, those of a folder together.
    public var orderedSpaces: [SpaceEntry] {
        let list = listedSpaces
        return spaceRail.flatMap(\.slugs).compactMap { slug in list.first(where: { $0.slug == slug }) }
    }

    /// The same with their folders.
    public var spaceRail: [SpaceRailItem] {
        SpaceFolders.rail(slugs: listedSpaces.map(\.slug), order: spaceLayout.order, folders: spaceLayout.folders)
    }

    public func changeSpaceRail(_ items: [SpaceRailItem]) {
        // Before the list of servers came, what shows is not one's own yet.
        guard !spaces.isEmpty else { return }
        spaceLayoutSync.change(items)
    }

    public func saveSpaceFolder(_ id: String, name: String, color: String) {
        guard spaceRail.contains(where: { $0.folder?.id == id }) else { return }
        changeSpaceRail(spaceRail.map { item in
            guard var folder = item.folder, folder.id == id else { return item }
            folder.name = name
            folder.color = color
            return .folder(folder)
        })
    }

    public func toggleSpaceFolder(_ id: String) {
        spaceLayoutSync.toggle(id)
    }

    public func markSpacesRead(_ slugs: [String]) {
        let cleanSet = Set(slugs.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty })
        guard !cleanSet.isEmpty else { return }
        spaces = spaces.map { sp in
            guard cleanSet.contains(sp.slug.lowercased()) else { return sp }
            var copy = sp
            copy.unread = nil
            copy.mentions = nil
            return copy
        }
        if cleanSet.contains(selectedSpaceSlug.lowercased()) {
            var cleared: [String: ChannelRead] = [:]
            for (k, r) in channelReads {
                cleared[k] = ChannelRead(channel: r.channel, upTo: r.upTo, unread: 0, tagged: 0)
            }
            channelReads = cleared
        }
        for slug in cleanSet { homeSocket.markSpaceRead(slug: slug) }
        updateAppBadge()
    }

    public func markActiveSpaceAllRead() {
        var cleared: [String: ChannelRead] = [:]
        for (k, r) in channelReads {
            cleared[k] = ChannelRead(channel: r.channel, upTo: r.upTo, unread: 0, tagged: 0)
        }
        channelReads = cleared
        spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
        placeSocket.sendReadAll()
        updateAppBadge()
    }

    public func isCustomSpace(slug: String) -> Bool {
        AddServer.isCustomSpaceSlug(slug) || customServer(forSlug: slug) != nil
    }

    public func customServer(forSlug slug: String) -> SavedCustomServer? {
        let low = slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return savedCustomServers.first { $0.slug.lowercased() == low }
    }

    public func customServer(forURL rawURL: String) -> SavedCustomServer? {
        let norm = LocalCacheStore.normalizeServerURL(rawURL)
        return savedCustomServers.first { LocalCacheStore.normalizeServerURL($0.url) == norm }
    }

    public func spaceBaseURL(for slug: String) -> String {
        if let cs = customServer(forSlug: slug) {
            return cs.url
        }
        return RooftopConfig.spaceBaseURL(slug: slug, frontURL: api.frontURL)
    }

    private var listedSpaces: [SpaceEntry] {
        var list = spaces
        if !hubLeft && !onOwnServersOnly && !list.contains(where: { $0.slug == AddServer.official }) {
            list.insert(SpaceEntry(slug: AddServer.official, name: "Rooftop", kind: "mine", access: "public"), at: 0)
        }
        let existing = Set(list.map { $0.slug.lowercased() })
        for cs in savedCustomServers {
            if !existing.contains(cs.slug.lowercased()) {
                list.append(SpaceEntry(slug: cs.slug, name: cs.name, kind: "mine", added: cs.addedAtMs, access: "private", icon: cs.icon, customURL: cs.url))
            }
        }
        return list
    }

    public func selectSpace(slug: String, invite: String? = nil, rejoin: Bool = false) {
        guard !slug.isEmpty else { return openDefaultServer() }
        let changed = selectedSpaceSlug != slug
        selectedSpaceSlug = slug
        if changed {
            persistHomeSnapshot()
        }
        noteOpening(slug)
        // Another server was chosen meanwhile.
        firstVoiceAt = nil
        roomVisit = nil
        lookedRoom = nil
        connectToSpace(slug: slug, invite: invite, rejoin: rejoin)
    }

    private func noteOpening(_ slug: String) {
        serverOpening = PlaceDeparture.Opening(slug: slug, at: Date(), homeHeard: homeSession != nil)
    }

    /// The server that shows when none was asked for, nil when one is in none.
    private func defaultServer(besides left: String? = nil) -> String? {
        PlaceDeparture.next(orderedSpaces.map(\.slug), hubLeft: hubLeft, besides: left)
    }

    private func openDefaultServer(besides left: String? = nil) {
        selectedSpaceSlug = defaultServer(besides: left) ?? ""
        persistHomeSnapshot()
        pendingVoiceJoin = nil
        firstVoiceAt = nil
        roomVisit = nil
        lookedRoom = nil
        serverOpening = nil
        openSelectedServer()
    }

    /// The server chosen earlier, or by default: nobody asked for it just now.
    private func openSelectedServer() {
        guard !selectedSpaceSlug.isEmpty else { return show(serverURL: "", slug: "") }
        // Held back, it shows as one left it.
        if PlaceDeparture.waitsForList(selectedSpaceSlug, spaces) {
            show(serverURL: spaceBaseURL(for: selectedSpaceSlug), slug: selectedSpaceSlug)
        }
        returnToServer { [weak self] in
            guard let self else { return }
            self.connectToSpace(slug: self.selectedSpaceSlug)
        }
    }

    /// Goes back to the server on screen unasked: when it must, once the home told one's servers or answered that nothing
    /// changed, and never long after.
    private func returnToServer(_ open: @escaping @MainActor () -> Void) {
        dropHeldReturn()
        guard PlaceDeparture.waitsForList(selectedSpaceSlug, spaces) else { return open() }
        let task = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled else { return }
            self?.openHeldReturn()
        }
        heldReturn = (task: task, open: open)
        homeSocket.askAlive()
    }

    /// In the background it stays held, and waits anew once the app is back.
    private func openHeldReturn() {
        guard !isAppInBackground, let held = heldReturn else { return }
        dropHeldReturn()
        held.open()
    }

    private func dropHeldReturn() {
        heldReturn?.task.cancel()
        heldReturn = nil
    }

    /// The home told one's servers: the one on screen may have been left from another device.
    private func serversHeard(before: PlaceDeparture.Mine) {
        let (slug, base) = (selectedSpaceSlug, activeServerURL)
        let screen = PlaceDeparture.Screen(
            slug: slug,
            isCustom: isCustomSpace(slug: slug),
            opening: serverOpening,
            isAwaited: [roomVisit?.serverURL, pendingVoiceJoin?.wait.serverURL, firstVoiceAt?.serverURL].contains(base),
            inCall: isInCall(at: base)
        )
        serverOpening = nil
        if spaceBaseURL(for: slug) == base,
           PlaceDeparture.isLeft(screen, before: before, now: PlaceDeparture.Mine(spaces: spaces, hubLeft: hubLeft)) {
            exitServer(saying: l10n.t("Serveur retiré", "Server removed"))
        } else if slug.isEmpty, defaultServer() != nil {
            openDefaultServer()
        }
        openHeldReturn()
    }

    /// This server answered that one left it.
    private func serverLeft(at url: String) {
        let norm = LocalCacheStore.normalizeServerURL(url)
        if norm == LocalCacheStore.normalizeServerURL(spaceBaseURL(for: AddServer.official)) {
            hubLeft = true
        }
        // Off the list at once: the home may say it late.
        spaces.removeAll { LocalCacheStore.normalizeServerURL($0.baseURL(frontURL: api.frontURL)) == norm }
        persistHomeSnapshot()
        endCall(at: url)
        // Another server is on screen since: there is nothing to leave.
        guard norm == LocalCacheStore.normalizeServerURL(activeServerURL) else { return forgetCachedServer(url) }
        exitServer(saying: PlaceRefusal.text("left", l10n: l10n))
    }

    /// Out of the server on screen, which one is not in any more: the next one opens, or the home page without any.
    /// `words` are for who was looking at it.
    private func exitServer(saying words: String?) {
        let (slug, base) = (selectedSpaceSlug, activeServerURL)
        let chat = activeChat.flatMap { $0.isOn(base) ? $0 : nil }
        let isLookedAt = leavingServerURL != base && (selectedTab == .servers || chat != nil)
        endCall(at: base)
        if let chat { closeChat(chat) }
        if pendingChatNavigation?.isOn(base) == true { pendingChatNavigation = nil }
        leftServerURL = base
        placeSocket.closeView()
        openDefaultServer(besides: slug)
        if selectedSpaceSlug.isEmpty, selectedTab == .servers { selectedTab = .home }
        // Last: what was on screen is kept when another server opens.
        forgetCachedServer(base)
        if let words, isLookedAt { showToast(words) }
    }

    private func isInCall(at base: String) -> Bool {
        guard let call = voice.session, !call.isHome else { return false }
        return LocalCacheStore.normalizeServerURL(call.serverURL) == LocalCacheStore.normalizeServerURL(base)
    }

    private func endCall(at base: String) {
        guard isInCall(at: base) else { return }
        Task { await voice.leave(notifyServer: false) }
    }

    public func connectToSpace(slug: String, invite: String? = nil, password: String? = nil, admin: String? = nil, rejoin: Bool = false, renewed: Bool = false) {
        let custom = customServer(forSlug: slug)
        let targetURL = custom?.url ?? RooftopConfig.spaceBaseURL(slug: slug, frontURL: api.frontURL)
        let effInvite = invite ?? custom?.invite
        let effPassword = password ?? custom?.password
        let isCustom = custom != nil || AddServer.isCustomSpaceSlug(slug)
        let useAccountPass = !isCustom && RooftopConfig.isTrustedRooftopHost(targetURL, frontURL: api.frontURL)
        // Opened again at the next launch, when there is no Rooftop account to remember it.
        if isCustom { store.lastOwnServer = slug }
        let forceReconnect = (invite?.isEmpty == false) || (password?.isEmpty == false) || (admin?.isEmpty == false) || rejoin || renewed
        // Another server was chosen meanwhile.
        if pendingVoiceJoin?.wait.serverURL != targetURL { pendingVoiceJoin = nil }
        // Never wipe channels/members when re-selecting the already-connected active server!
        if !forceReconnect && targetURL == activeServerURL && serverConnected && !channels.isEmpty {
            return
        }
        let targetAlreadyWarm = !forceReconnect && placeSocket.isWarmOrActiveConnected(serverURL: targetURL)
        show(serverURL: targetURL, slug: slug, targetAlreadyWarm: targetAlreadyWarm)
        if !isCustom && !api.store.hasSessionCookie { return }
        placeSocket.connect(serverURL: targetURL, displayName: account.name ?? "", invite: effInvite, password: effPassword, admin: admin, useAccountPass: useAccountPass, rejoin: rejoin, forceReconnect: forceReconnect)
    }

    /// Puts a server on screen: as it was when one left it, or its name alone the first time.
    private func show(serverURL: String, slug: String, targetAlreadyWarm: Bool = false) {
        dropHeldReturn()
        signInNeeded = nil
        if leftServerURL == serverURL { leftServerURL = nil }
        let oldNorm = LocalCacheStore.normalizeServerURL(activeServerURL)
        let newNorm = LocalCacheStore.normalizeServerURL(serverURL)
        if newNorm != oldNorm {
            // If we are in a voice call on the currently viewed server and browsing elsewhere, park it so voice stays live!
            if let v = voice.session, !v.isHome, v.serverURL == activeServerURL { placeSocket.parkVoiceConnection() }
            // Messages sent on a warm server while away are not appended into `channelMessages`;
            // clear `roomsUpToDate` so opening any channel fetches the delta cleanly.
            roomsUpToDate = []
            // Only revert `.sending` items when the outgoing server will NOT stay connected in the foreground warm pool.
            if !placeSocket.isWarmOrActiveConnected(serverURL: activeServerURL) {
                _ = outbox.resetSendingToQueued(serverURL: activeServerURL, isHome: false)
            }
            if !channels.isEmpty {
                let outgoing = SpaceSnapshot(
                    me: myMemberID, info: serverInfo, invite: serverInviteCode, channels: channels, categories: categories,
                    members: members, roles: roles, reads: channelReads, pins: channelPinnedIDs, emojis: activeServerEmojis
                )
                snapshots.keep(outgoing, for: activeServerURL)
                localCache?.scheduleSaveSpace(outgoing, for: activeServerURL, prioritizedMemberIDs: recentChannelAuthorIDs())
            }
            channelMessagesByServer[oldNorm] = channelMessages
            channelHasMoreByServer[oldNorm] = channelHasMore
            loadedChannelsByServer[oldNorm] = loadedChannels
            channelMessages = channelMessagesByServer[newNorm] ?? [:]
            channelHasMore = channelHasMoreByServer[newNorm] ?? [:]
            loadedChannels = loadedChannelsByServer[newNorm] ?? []
        }
        serverCaps = nil
        rulesAt = nil
        serverWait.silent()
        let known = snapshots[serverURL]
        activeServerURL = serverURL
        placeWelcomedURL = targetAlreadyWarm ? serverURL : nil
        if newNorm != oldNorm && !targetAlreadyWarm {
            courier.disconnected(home: false)
        }
        placeConnected(targetAlreadyWarm, anew: !targetAlreadyWarm)
        channels = known?.channels ?? []
        categories = known?.categories ?? []
        members = known?.members ?? []
        roles = known?.roles ?? []
        activeServerEmojis = known?.emojis ?? []
        channelReads = known?.reads ?? [:]
        channelPinnedIDs = known?.pins ?? [:]
        serverInviteCode = known?.invite
        serverUploadToken = nil
        if let known {
            myMemberID = known.me
            if store.useKeychain && !known.me.isEmpty && known.channels.contains(where: { $0.encrypted == true }) {
                initPlaceE2ee(serverURL: serverURL, memberID: known.me, sendConnectedOps: false)
            }
        } else {
            scheduleAsyncSpaceHydrate(serverURL: serverURL, slug: slug)
        }
        serverInfo = known?.info ?? SpaceEntry.fallbackInfo(slug: slug, spaces: orderedSpaces)
    }

    /// Loads an uncached server snapshot off MainActor so server taps never block the UI thread.
    private func scheduleAsyncSpaceHydrate(serverURL: String, slug: String) {
        let acct = accountInUse
        guard !acct.isEmpty, let cache = ensureLocalCache(accountID: acct) else { return }
        let norm = LocalCacheStore.normalizeServerURL(serverURL)
        guard !norm.isEmpty, spaceLoadTasks[norm] == nil else { return }
        spaceLoadTasks[norm] = Task { [weak self] in
            defer { self?.spaceLoadTasks.removeValue(forKey: norm) }
            guard let diskShot = await cache.loadSpaceAsync(serverURL: serverURL) else { return }
            guard !Task.isCancelled, let self, self.accountInUse == acct else { return }
            self.snapshots.keep(diskShot, for: serverURL)
            guard LocalCacheStore.normalizeServerURL(self.activeServerURL) == norm, self.channels.isEmpty else { return }
            self.myMemberID = diskShot.me
            self.serverInfo = diskShot.info
            self.serverInviteCode = diskShot.invite
            self.channels = diskShot.channels
            self.categories = diskShot.categories
            self.members = diskShot.members
            self.roles = diskShot.roles
            self.activeServerEmojis = diskShot.emojis
            self.channelReads = diskShot.reads
            self.channelPinnedIDs = diskShot.pins
            if self.store.useKeychain && !diskShot.me.isEmpty && diskShot.channels.contains(where: { $0.encrypted == true }) {
                self.initPlaceE2ee(serverURL: serverURL, memberID: diskShot.me, sendConnectedOps: false)
            }
        }
    }

    public func messages(for destination: ChatDestination) -> [ChatItem] {
        switch destination {
        case .channel(let srv, let chID, _):
            let norm = LocalCacheStore.normalizeServerURL(srv)
            if norm == LocalCacheStore.normalizeServerURL(activeServerURL) {
                return channelMessages[chID] ?? []
            }
            return channelMessagesByServer[norm]?[chID] ?? []
        case .direct(let id, _, _):
            return dmMessages[id] ?? []
        }
    }

    public func hasMoreMessages(for destination: ChatDestination) -> Bool {
        switch destination {
        case .channel(let srv, let chID, _):
            let norm = LocalCacheStore.normalizeServerURL(srv)
            if norm == LocalCacheStore.normalizeServerURL(activeServerURL) {
                return channelHasMore[chID] == true
            }
            return channelHasMoreByServer[norm]?[chID] == true
        case .direct(let id, _, _):
            return dmHasMore[id] == true
        }
    }

    public func isLoadingHistory(for destination: ChatDestination) -> Bool {
        switch destination {
        case .channel(let srv, let chID, _):
            let norm = LocalCacheStore.normalizeServerURL(srv)
            if norm == LocalCacheStore.normalizeServerURL(activeServerURL) {
                return (channelMessages[chID] ?? []).isEmpty && !loadedChannels.contains(chID)
            }
            let msgs = channelMessagesByServer[norm]?[chID] ?? []
            let loaded = loadedChannelsByServer[norm]?.contains(chID) == true
            return msgs.isEmpty && !loaded
        case .direct(let id, _, _):
            return (dmMessages[id] ?? []).isEmpty && !loadedDMs.contains(id)
        }
    }

    /// Test-only seam that routes through the single `show(serverURL:slug:targetAlreadyWarm:)` door without weakening its access control.
    internal func switchDisplayedServerForTesting(serverURL: String, slug: String, targetAlreadyWarm: Bool = false) {
        show(serverURL: serverURL, slug: slug, targetAlreadyWarm: targetAlreadyWarm)
    }

    internal var roomsUpToDateForTesting: Set<String> {
        get { roomsUpToDate }
        set { roomsUpToDate = newValue }
    }

    /// Said again at each try: the wait before calling it late starts at the first one alone.
    private func placeConnected(_ connected: Bool, anew: Bool = false) {
        let waiting = !serverConnected && lateTask != nil
        serverConnected = connected
        // What was written meanwhile did not come here: each room asks again as it opens.
        if !connected {
            roomsUpToDate = []
            activeChannelAround.removeAll()
            loadingNewerChannelLastID.removeAll()
        }
        guard connected || anew || !waiting else { return }
        lateTask?.cancel()
        lateTask = nil
        serverLate = false
        guard !connected else { return }
        lateTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            guard !Task.isCancelled else { return }
            self?.serverLate = true
        }
    }

    public func shareableInviteURL(for slug: String) -> String {
        if let cs = customServer(forSlug: slug) {
            let activeInvite = slug.caseInsensitiveCompare(selectedSpaceSlug) == .orderedSame ? serverInviteCode : cs.invite
            return AddServer.selfHostShareURL(base: cs.url, invite: activeInvite)
        }
        let base = "\(RooftopConfig.siteURL)/i/\(slug)"
        if slug.caseInsensitiveCompare(selectedSpaceSlug) == .orderedSame,
           let secret = serverInviteCode, !secret.isEmpty {
            return "\(base)#\(secret)"
        }
        return base
    }

    /// Safely joins a live voice room from Home catch-up, waiting for `.welcome` (and the new server's real `myMemberID`)
    /// when switching to a different server so the voice frame is never dropped or signed with a stale member ID.
    public func joinLiveVoiceFromCatchup(item: CatchupChannelItem) {
        joinVoice(slug: item.serverSlug, serverName: item.serverName, channelID: item.channelId, label: item.channelName)
    }

    /// Enters a voice room once its server answers. It never does: that is said, and it may be tried again.
    private func waitForVoice(slug: String, at base: String, serverName: String, channelID: String, label: String, forceMuted: Bool) {
        let wait = VoiceWait(serverURL: base, during: voice.session?.startedAt)
        pendingVoiceJoin = (wait: wait, serverName: serverName, channelID: channelID, label: label, forceMuted: forceMuted)
        selectSpace(slug: slug)
        Task {
            guard await tooLate(wait, { pendingVoiceJoin?.wait }) else { return }
            pendingVoiceJoin = nil
            showToast(l10n.errTimeout) { [weak self] in self?.joinVoice(slug: slug, serverName: serverName, channelID: channelID, label: label, forceMuted: forceMuted) }
        }
    }

    /// Whether `wait` still stands, unanswered, once its time is over.
    private func tooLate(_ wait: VoiceWait, _ standing: () -> VoiceWait?) async -> Bool {
        try? await Task.sleep(nanoseconds: UInt64(VoiceWait.patience * 1_000_000_000))
        return standing() == wait && voice.session?.startedAt == wait.during
    }

    /// Already there, a way in only shows the call: joining again would open a microphone one had cut.
    private func isInRoom(_ channelID: String, at base: String) -> Bool {
        voice.session.map { !$0.isHome && $0.serverURL == base && $0.targetID == channelID } ?? false
    }

    /// `forceMuted`: what asked for it is not a tap in the app, so the microphone waits for one.
    func joinVoice(slug: String, serverName: String, channelID: String, label: String, forceMuted: Bool = false) {
        let base = spaceBaseURL(for: slug)
        if isInRoom(channelID, at: base) {
            showVoiceStage = true
        } else if base == activeServerURL && serverConnected && !myMemberID.isEmpty {
            Task {
                await voice.join(
                    isHome: false,
                    serverURL: base,
                    serverName: serverName,
                    targetID: channelID,
                    label: label,
                    localIdentity: myMemberID,
                    startMuted: forceMuted || VoiceWait.startsMuted(channelID, channels),
                    preferSpeaker: store.speakerDefault
                )
                showVoiceStage = true
            }
        } else {
            waitForVoice(slug: slug, at: base, serverName: serverName, channelID: channelID, label: label, forceMuted: forceMuted)
            showToast(l10n.voiceConnecting)
        }
    }

    // MARK: - Adding a Server

    /// nil once the server is open, or why there is none.
    func createServer(name: String, isPrivate: Bool) async -> String? {
        switch await makeServer(name, isPrivate: isPrivate, reportAs: "add_space_create") {
        case .success(let slug):
            countChoice("created")
            selectSpace(slug: slug)
            showToast(l10n.t("Serveur créé", "Server created"))
            return nil
        case .failure(let refused): return refused.refusal.why(l10n)
        }
    }

    private struct NotCreated: Error { let refusal: CreateRefusal }

    /// Its slug: the one just made, or the one whose answer was lost on the way.
    private func makeServer(_ name: String, isPrivate: Bool, reportAs: String) async -> Result<String, NotCreated> {
        do {
            let address = try await api.createPlace(name: name, isPrivate: isPrivate)
            let slug = RooftopConfig.spaceSlug(from: address, frontURL: api.frontURL)
                ?? URL(string: address)?.host?.split(separator: ".").first.map(String.init)
                ?? address
            return .success(slug)
        } catch {
            let refusal = CreateRefusal(error)
            if let made = refusal.madeAnyway(name, spaces) { return .success(made.slug) }
            countChoice("error")
            if let report = refusal.report { api.reportErrorAsync(whereTag: reportAs, message: report) }
            return .failure(NotCreated(refusal: refusal))
        }
    }

    /// What is chosen on the page that adds a server, counted like on the web and the desktop.
    private func countChoice(_ detail: String) { api.countUse("ux_onboarding_choice", detail: detail) }

    /// A voice room in one tap (`launchQuickVoiceRoom` in `src/app/spaces/first-launch.ts`): one's own server, or a private
    /// one made on the spot, its first voice room, and the link of that room copied. nil once it is on, or why it is not.
    func launchQuickVoice() async -> String? {
        guard !quickVoiceBusy else { return nil }
        quickVoiceBusy = true
        defer { quickVoiceBusy = false }
        countChoice("quick_voice")
        let during = voice.session?.startedAt
        let slug: String
        if let own = AddServer.ownedToReuse(spaces) {
            slug = own.slug
        } else if spaces.isEmpty && !homeConnected {
            // Whether one has a server is not known yet: making a second one is worse than waiting.
            return CreateRefusal(.network).why(l10n)
        } else {
            let name = AddServer.quickVoiceRoomName(account.name ?? "", french: lang == .fr)
            switch await makeServer(name, isPrivate: true, reportAs: "onboarding_create") {
            case .success(let made): slug = made
            case .failure(let refused): return refused.refusal.whyNoVoice(l10n)
            }
        }
        // A call answered while the server was being made is not left for its room.
        if voice.session?.startedAt == during { openFirstVoice(slug) }
        return nil
    }

    private func openFirstVoice(_ slug: String) {
        selectSpace(slug: slug)
        if serverConnected && placeWelcomedURL == activeServerURL { return enterFirstVoice() }
        let wait = VoiceWait(serverURL: activeServerURL, during: voice.session?.startedAt)
        firstVoiceAt = wait
        Task {
            guard await tooLate(wait, { firstVoiceAt }) else { return }
            firstVoiceAt = nil
            showToast(l10n.errTimeout) { [weak self] in self?.openFirstVoice(slug) }
        }
    }

    private func enterFirstVoice() {
        firstVoiceAt = nil
        guard let room = AddServer.firstVoiceRoom(channels, serverInfo) else { return }
        joinVoiceChannel(room)
        UIPasteboard.general.string = room.link(shareableInviteURL(for: selectedSpaceSlug))
        showToast(l10n.t("Lien copié : envoie-le à un ami pour parler sur le Web.", "Link copied: send it to a friend to talk on the Web."))
        countChoice("quick_voice_ready")
        api.countUse("ux_invite_funnel", detail: "copied_room")
    }

    /// What joining from the Add Server page led to.
    enum JoinServerResult: Equatable {
        case joined
        /// The server found asks one to sign in: `pendingSelfHost` says with what.
        case needsSignIn
        /// One of Rooftop's servers, which takes an account there.
        case needsRooftop
        case invalid
        case notFound
    }

    /// False when it leads nowhere.
    func joinByInvite(_ raw: String) -> Bool {
        guard let invited = AddServer.invitation(raw, site: api.siteURL) else { return false }
        follow(invited)
        countChoice("joined")
        return true
    }

    /// A hosted invite opens in the app; a standalone self-hosted server is verified via `/api/info`, signed in to, saved locally,
    /// and connected natively.
    func joinServer(_ raw: String) async -> JoinServerResult {
        if !hasRooftopAccount, AddServer.invitation(raw, site: api.siteURL) != nil { return .needsRooftop }
        if joinByInvite(raw) { return .joined }
        guard let own = AddServer.selfHost(raw, site: api.siteURL, front: api.frontURL) else { return .invalid }
        pendingSelfHost = nil
        guard let probe = await api.probeSelfHost(base: own.base) else { return .notFound }
        guard !Task.isCancelled else { return .notFound }
        let known = customServer(forURL: own.base)
        var pending = PendingSelfHost(
            base: own.base,
            name: probe.name,
            icon: probe.icon,
            invite: own.invite,
            admin: own.admin,
            auth: probe.auth,
            needsAccount: known?.accountCookie == nil,
            needsPassword: probe.password && known?.password == nil
        )
        pending.visit = own.visit
        if pending.needsAccount || pending.needsPassword {
            pendingSelfHost = pending
            return .needsSignIn
        }
        enter(pending, password: nil, entry: nil)
        return .joined
    }

    /// What the page typed, before anything is typed on it.
    func selfHostForm(_ pending: PendingSelfHost) -> SelfHostForm {
        SelfHostForm(
            pending,
            email: store.rememberedEmail ?? account.email ?? "",
            handle: customServer(forURL: pending.base)?.accountName ?? account.name ?? ""
        )
    }

    enum SelfHostAnswer: Equatable {
        case entered
        case codeSent
        case refused(String)
        /// Another server was asked for meanwhile, or none any more.
        case dropped
    }

    /// Signs in to the server that waits, one step at a time, and opens it once it is done.
    func submitSelfHost(_ form: SelfHostForm) async -> SelfHostAnswer {
        guard let pending = pendingSelfHost else { return .dropped }
        if let wrong = form.wrong(pending, l10n) { return .refused(wrong) }
        pendingSelfHost?.error = nil
        let server = api.selfHost
        let (base, said) = (pending.base, lang.rawValue)
        func words(_ code: String) -> SelfHostAnswer { .refused(SelfHostForm.words(code, way: form.way, mails: pending.auth.emailCodeReady, l10n)) }
        let entry: SelfHostEntry
        do {
            switch form.step(pending) {
            case .serverPassword:
                enter(pending, password: form.serverPassword, entry: nil)
                return .entered
            case .sendCode:
                try await server.sendCode(base, email: form.cleanEmail, lang: said)
                return pendingSelfHost?.base == base ? .codeSent : .dropped
            case .checkCode:
                entry = try await server.enter(base, email: form.cleanEmail, code: form.digits, handle: form.cleanHandle, lang: said)
            case .signIn, .create:
                let creating = form.step(pending) == .create
                entry = try await server.enter(base, email: form.cleanEmail, password: form.password, creating: creating, handle: form.cleanHandle, lang: said)
            case .handle:
                entry = try await server.setHandle(base, cookie: pending.session ?? "", handle: form.cleanHandle, lang: said)
            }
        } catch {
            guard pendingSelfHost?.base == base else { return .dropped }
            // The session of this sign-in ended before it had a handle: it starts over.
            if pending.session != nil, (error as? SelfHostRefusal)?.endsSession == true { pendingSelfHost?.session = nil }
            return words((error as? SelfHostRefusal)?.code ?? "")
        }
        guard pendingSelfHost?.base == base else {
            server.signOut(base, cookie: entry.cookie, lang: said)
            return .dropped
        }
        guard entry.name != nil else {
            pendingSelfHost?.session = entry.cookie
            return words(entry.handleRefused ?? "handle_required")
        }
        enter(pending, password: pending.needsPassword ? form.serverPassword : nil, entry: entry)
        return .entered
    }

    private func signOutThere(_ server: SavedCustomServer) {
        if let cookie = server.accountCookie { api.selfHost.signOut(server.url, cookie: cookie, lang: lang.rawValue) }
    }

    func cancelSelfHost() {
        pendingSelfHost = nil
        pendingSelfHostAddedURL = nil
        pendingSelfHostAdmin = nil
    }

    /// Why the server on screen shows nothing before one signs in there.
    var serverNeedsSignIn: String? {
        guard !serverConnected, let signInNeeded, signInNeeded.url == LocalCacheStore.normalizeServerURL(activeServerURL) else { return nil }
        return signInNeeded.words
    }

    /// Opens the page that signs in to a saved server again.
    func askOwnSignIn(at url: String, lacksPassword: Bool = false, visit: RoomVisit? = nil, saying words: String? = nil) {
        guard let kept = customServer(forURL: url) else { return }
        let norm = LocalCacheStore.normalizeServerURL(kept.url)
        let admin = pendingSelfHostAdmin.flatMap { LocalCacheStore.normalizeServerURL($0.url) == norm ? $0.key : nil }
        var pending = PendingSelfHost(
            base: kept.url, name: kept.name, icon: kept.icon, invite: kept.invite, admin: admin,
            needsAccount: kept.accountCookie == nil, needsPassword: lacksPassword, error: words
        )
        pending.visit = visit
        pendingSelfHost = pending
        // What it takes to come in may have changed since it was added.
        Task {
            guard let probe = await api.probeSelfHost(base: kept.url), pendingSelfHost?.base == kept.url else { return }
            pendingSelfHost?.auth = probe.auth
            pendingSelfHost?.needsPassword = lacksPassword || (probe.password && customServer(forURL: kept.url)?.password == nil)
        }
    }

    /// A self-hosted server does not know who we are. The session kept for it is over, and its page opens only when that
    /// server is the one on screen.
    private func ownSessionEnded(at url: String, visit: RoomVisit?) {
        let norm = LocalCacheStore.normalizeServerURL(url)
        savedCustomServers = savedCustomServers.map { server in
            guard LocalCacheStore.normalizeServerURL(server.url) == norm else { return server }
            var out = server
            out.accountCookie = nil
            return out
        }
        store.savedCustomServers = savedCustomServers
        if let added = pendingSelfHostAddedURL, LocalCacheStore.normalizeServerURL(added) == norm { pendingSelfHostAddedURL = nil }
        endCall(at: url)
        guard norm == LocalCacheStore.normalizeServerURL(activeServerURL) else { return placeSocket.evict(serverURL: url) }
        turnedAway(at: url, lacksPassword: false, visit: visit, saying: l10n.t("Connecte-toi à ton compte local sur ce serveur.", "Sign in to your local account on this server."))
    }

    /// The server on screen wants something before it lets one in: it says so, and its page opens unless another server's is.
    private func turnedAway(at url: String, lacksPassword: Bool, visit: RoomVisit?, saying words: String) {
        signInNeeded = (LocalCacheStore.normalizeServerURL(url), words)
        serverStatusText = ""
        guard pendingSelfHost == nil || pendingSelfHost?.base == customServer(forURL: url)?.url else { return }
        askOwnSignIn(at: url, lacksPassword: lacksPassword, visit: visit, saying: words)
    }

    // MARK: - Without a Rooftop account

    var hasRooftopAccount: Bool { account.signedIn || store.hasSessionCookie }

    /// In on one's own servers alone. Nothing of Rooftop's shows then, and nothing is asked of it.
    var onOwnServersOnly: Bool { !hasRooftopAccount && !savedCustomServers.isEmpty }

    /// One's handle: the one of the Rooftop account, else the one on the server on screen.
    var myHandle: String? { account.name ?? (onOwnServersOnly ? customServer(forSlug: selectedSpaceSlug)?.accountName : nil) }

    /// The pages there are: those of a Rooftop account need one.
    var tabs: [AppTab] { onOwnServersOnly ? [.servers, .profile] : [.home, .servers, .messages, .profile] }

    /// Back on the server left last, at launch or from the page that signs in to Rooftop.
    func openOwnServers() {
        guard onOwnServersOnly else { return }
        signInAsked = false
        selectedTab = .servers
        let slug = [selectedSpaceSlug, store.lastOwnServer ?? ""].first { customServer(forSlug: $0) != nil } ?? savedCustomServers.first?.slug
        if let slug { selectSpace(slug: slug) }
    }

    func askRooftopSignIn() { signInAsked = true }

    private func upsertCustomServer(_ entry: SavedCustomServer) -> SavedCustomServer? {
        guard let canonical = AddServer.canonicalCustomServerURL(entry.url) else { return nil }
        var next = savedCustomServers
        let prev = next.first { LocalCacheStore.normalizeServerURL($0.url) == LocalCacheStore.normalizeServerURL(canonical) }
        let merged = SavedCustomServer(
            url: canonical,
            name: entry.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (prev?.name ?? AddServer.customServerHost(canonical)) : entry.name.trimmingCharacters(in: .whitespacesAndNewlines),
            icon: entry.icon ?? prev?.icon,
            invite: entry.invite ?? prev?.invite,
            password: entry.password ?? prev?.password,
            accountCookie: entry.accountCookie ?? prev?.accountCookie,
            accountName: entry.accountName ?? prev?.accountName,
            addedAtMs: entry.addedAtMs
        )
        next.removeAll { LocalCacheStore.normalizeServerURL($0.url) == LocalCacheStore.normalizeServerURL(canonical) }
        next.append(merged)
        savedCustomServers = AddServer.normalizeCustomServers(next)
        store.savedCustomServers = savedCustomServers
        return savedCustomServers.first { LocalCacheStore.normalizeServerURL($0.url) == LocalCacheStore.normalizeServerURL(canonical) }
    }

    /// Saves a server one may enter, and opens it. What `entry` or `password` do not say stays as it was.
    private func enter(_ pending: PendingSelfHost, password: String?, entry: SelfHostEntry?) {
        // Signed in to again, it keeps its place in the list.
        let known = customServer(forURL: pending.base)
        guard let saved = upsertCustomServer(SavedCustomServer(
            url: pending.base,
            name: pending.name,
            icon: pending.icon,
            invite: pending.invite,
            password: password,
            accountCookie: entry?.cookie,
            accountName: entry?.name,
            addedAtMs: known?.addedAtMs ?? Int64(Date().timeIntervalSince1970 * 1000)
        )) else { return }
        let (invite, admin, visit) = (pending.invite, pending.admin, pending.visit)
        pendingSelfHost = nil
        pendingSelfHostAddedURL = known == nil ? saved.url : nil
        if let admin, !admin.isEmpty {
            pendingSelfHostAdmin = (url: saved.url, key: admin)
        } else if let prev = pendingSelfHostAdmin, LocalCacheStore.normalizeServerURL(prev.url) != LocalCacheStore.normalizeServerURL(saved.url) {
            pendingSelfHostAdmin = nil
        }
        if onOwnServersOnly {
            signInAsked = false
            selectedTab = .servers
        }
        countChoice("selfhost")
        selectedSpaceSlug = saved.slug
        persistHomeSnapshot()
        firstVoiceAt = nil
        let here = serverConnected && placeWelcomedURL == saved.url && activeServerURL == saved.url && !channels.isEmpty
        connectToSpace(slug: saved.slug, invite: invite ?? saved.invite, password: password ?? saved.password, admin: admin, renewed: entry != nil)
        if visit != nil { selectedTab = .servers }
        roomVisit = visit
        // Else once it welcomes us: one kept connected says its rooms again.
        if here, serverConnected { followRoomVisit() }
    }

    /// A public server of the list: joined, or opened when one is already in.
    func openPublicServer(_ slug: String) {
        let clean = slug.lowercased()
        if !AddServer.mine(spaces, leftOfficial: hubLeft).contains(clean) {
            countChoice("directory_join")
            if !PlaceDeparture.isHub(clean) {
                homeSocket.joinSpace(slug: clean)
            }
        }
        enterServer(slug)
    }

    /// Asked for by name: whoever left the official server comes back to it.
    private func enterServer(_ slug: String, invite: String? = nil) {
        selectSpace(slug: slug, invite: invite, rejoin: hubLeft && PlaceDeparture.isHub(slug))
    }

    public func loadDiscoverPlaces(query: String = "") async {
        let asked = query.trimmingCharacters(in: .whitespacesAndNewlines)
        discoverLoad = .loading
        // Wait for the typing to pause before asking: the next letter cancels this one.
        if !asked.isEmpty { try? await Task.sleep(nanoseconds: 250_000_000) }
        guard !Task.isCancelled else { return }
        let found = await api.discoverPlaces(query: asked)
        guard !Task.isCancelled else { return }
        discoverPlaces = found ?? []
        discoverQuery = asked
        discoverLoad = found == nil ? .failed : .ready
    }

    /// What to ask before leaving a server of one's list, nil when it cannot be left.
    func leaveAsk(_ slug: String) -> PlaceDeparture.Ask? {
        guard let space = listedSpaces.first(where: { $0.slug.caseInsensitiveCompare(slug) == .orderedSame }) else { return nil }
        let base = space.baseURL(frontURL: api.frontURL)
        let shot = snapshots[base]
        let me = base == activeServerURL ? members.first { $0.id == myMemberID } : shot?.members.first { $0.id == shot?.me }
        return PlaceDeparture.Ask(space, me: me)
    }

    func leave(_ asked: PlaceDeparture.Ask) async {
        do {
            try await leaveServer(slug: asked.slug)
        } catch {
            showToast(PlaceDeparture.refusal(error, l10n))
        }
    }

    public func leaveServer(slug: String) async throws {
        if let cs = customServer(forSlug: slug) {
            let base = cs.url
            if let v = voice.session, !v.isHome,
               LocalCacheStore.normalizeServerURL(v.serverURL) == LocalCacheStore.normalizeServerURL(base) {
                await voice.leave(notifyServer: true)
            }
            savedCustomServers.removeAll { $0.slug.lowercased() == cs.slug.lowercased() }
            store.savedCustomServers = savedCustomServers
            signOutThere(cs)
            if let pending = pendingSelfHost, LocalCacheStore.normalizeServerURL(pending.base) == LocalCacheStore.normalizeServerURL(base) {
                pendingSelfHost = nil
            }
            if let prev = pendingSelfHostAdmin, LocalCacheStore.normalizeServerURL(prev.url) == LocalCacheStore.normalizeServerURL(base) {
                pendingSelfHostAdmin = nil
            }
            if let added = pendingSelfHostAddedURL, LocalCacheStore.normalizeServerURL(added) == LocalCacheStore.normalizeServerURL(base) {
                pendingSelfHostAddedURL = nil
            }
            forgetCachedServer(base)
            if selectedSpaceSlug.caseInsensitiveCompare(slug) == .orderedSame { exitServer(saying: nil) }
            showToast(l10n.t("Serveur retiré", "Server removed"))
            return
        }
        let base = RooftopConfig.spaceBaseURL(slug: slug, frontURL: api.frontURL)
        guard leavingServerURL != base else { return }
        leavingServerURL = base
        defer { leavingServerURL = nil }
        if let v = voice.session, !v.isHome,
           LocalCacheStore.normalizeServerURL(v.serverURL) == LocalCacheStore.normalizeServerURL(base) {
            await voice.leave(notifyServer: true)
        }
        try await api.leavePlace(baseURL: base)
        homeSocket.dropSpace(slug: slug)
        // The server, or the home, may have said it first.
        serverLeft(at: base)
    }

    /// Gone for everyone: nothing to leave, and nothing kept of it.
    func serverDeleted(at base: String) {
        endCall(at: base)
        if activeServerURL == base { exitServer(saying: nil) } else { forgetCachedServer(base) }
    }

    public func toggleHomeCatchupServerHidden(_ slug: String) {
        let clean = slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !clean.isEmpty else { return }
        var next = homeCatchupHiddenServers
        if next.contains(clean) {
            next.remove(clean)
        } else if next.count < SessionStore.maxHiddenCatchupServers {
            next.insert(clean)
        }
        let normalized = SessionStore.normalizeHiddenCatchupServers(Array(next).sorted())
        homeCatchupHiddenServers = Set(normalized)
        store.homeCatchupHiddenServers = normalized
    }

    public func resetHomeCatchupHiddenServers() {
        homeCatchupHiddenServers = []
        store.homeCatchupHiddenServers = []
    }

    public func refreshCatchup(serverSlug: String? = nil) async {
        guard account.signedIn else { return }
        let showInitialLoader = catchup.items.isEmpty
        if showInitialLoader { isLoadingCatchup = true }
        defer { if showInitialLoader { isLoadingCatchup = false } }
        let cleanSlug = serverSlug?.trimmingCharacters(in: .whitespacesAndNewlines)
        let filter = (cleanSlug?.isEmpty == false) ? cleanSlug : nil
        let mine = signOuts
        do {
            let fresh = try await api.fetchCatchup(serverFilter: filter)
            // Signed out meanwhile: it is the feed of the account before.
            guard mine == signOuts else { return }
            if let filter {
                let others = catchup.items.filter { $0.serverSlug != filter }
                let mergedServers = fresh.servers.isEmpty ? catchup.servers : fresh.servers
                catchup = HomeCatchupResponse(items: others + fresh.items, servers: mergedServers, totalUnread: catchup.totalUnread)
            } else {
                catchup = fresh
            }
            catchupError = false
            countFeed()
            persistHomeSnapshot()
            syncWidgetSnapshot()
        } catch {
            if mine == signOuts, !Task.isCancelled { catchupError = true }
        }
    }

    // MARK: - Chat Operations (Unified Server Channel & DM/Group)

    /// Synchronously hydrates cached messages from local disk before `ChatView` mounts so Frame 0
    /// anchors directly on real messages instead of a loading skeleton.
    public func prehydrateChat(_ destination: ChatDestination) {
        switch destination {
        case .channel(let serverURL, let chID, _):
            hydrateChannelMessagesFromDiskIfNeeded(serverURL: serverURL, channelID: chID)
        case .direct(let targetID, _, _):
            hydrateDMMessagesFromDiskIfNeeded(targetID: targetID)
        }
    }

    public func openChat(_ destination: ChatDestination) {
        roomVisit = nil
        lookedRoom = nil
        if case .channel(let serverURL, let chID, _) = destination, let room = channels.onlyToJoin(chID),
           LocalCacheStore.normalizeServerURL(serverURL) == LocalCacheStore.normalizeServerURL(activeServerURL) {
            return look(at: room)
        }
        if case .direct(let id, _, _) = destination, !myAccountID.isEmpty {
            recentDMs = Array(([id] + recentDMs.filter { $0 != id }).prefix(5))
        }
        activeChat = destination
        switch destination {
        case .channel(let serverURL, let chID, _):
            push.activeConversationKey = "room:\(chID)"
            if LocalCacheStore.normalizeServerURL(serverURL) != LocalCacheStore.normalizeServerURL(activeServerURL) {
                pendingOpenChannel = (serverURL: serverURL, channelID: chID)
                let slug = orderedSpaces.first { LocalCacheStore.normalizeServerURL($0.baseURL(frontURL: api.frontURL)) == LocalCacheStore.normalizeServerURL(serverURL) }?.slug
                if let slug {
                    selectedSpaceSlug = slug
                    noteOpening(slug)
                }
                let custom = customServer(forURL: serverURL)
                let targetAlreadyWarm = placeSocket.isWarmOrActiveConnected(serverURL: serverURL)
                show(serverURL: serverURL, slug: slug ?? selectedSpaceSlug, targetAlreadyWarm: targetAlreadyWarm)
                if custom == nil && !api.store.hasSessionCookie {
                    hydrateChannelMessagesFromDiskIfNeeded(serverURL: serverURL, channelID: chID)
                } else {
                    placeSocket.connect(serverURL: serverURL, displayName: account.name ?? "", invite: custom?.invite, password: custom?.password, useAccountPass: custom == nil, forceReconnect: false)
                    hydrateChannelMessagesFromDiskIfNeeded(serverURL: serverURL, channelID: chID)
                }
            } else {
                hydrateChannelMessagesFromDiskIfNeeded(serverURL: serverURL, channelID: chID)
                if !roomsUpToDate.contains(chID) {
                    requestChannelSync(serverURL: serverURL, channelID: chID)
                }
                let prev = channelReads[chID]
                channelReads[chID] = ChannelRead(channel: chID, upTo: prev?.upTo ?? 0, unread: 0, tagged: 0)
                spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
                placeSocket.sendRead(channel: chID, upTo: Self.maxSafeReadID)
            }
            // Match exact server push keys: `room:<roomId>:<base>` and `tag:<channel>:<msg>:<base>`.
            push.clearNotifications(matchingKey: "room:\(chID):")
            push.clearNotifications(matchingKey: "tag:\(chID):")
        case .direct(let targetID, _, _):
            push.activeConversationKey = "dm:\(targetID)"
            requestDMSync(targetID: targetID)
            homeSocket.markRead(with: targetID)
            clearLocalUnread(for: targetID)
            push.clearNotifications(matchingKey: "dm:\(targetID)")
            push.clearNotifications(matchingKey: "call:\(targetID)")
            push.clearNotifications(matchingKey: "friend:\(targetID)")
            if targetID.hasPrefix("g:") {
                push.clearNotifications(matchingKey: "group:\(targetID)")
            }
        }
        updateAppBadge()
    }

    public func closeChat(_ destination: ChatDestination) {
        if activeChat == destination {
            activeChat = nil
            push.activeConversationKey = nil
        }
    }

    public func pinMessage(in destination: ChatDestination, item: ChatItem) {
        let nextPin = !item.pinned
        switch destination {
        case .channel(_, let chID, _):
            placeSocket.sendPinToggle(channel: chID, messageID: item.id, pin: nextPin)
            var ids = channelPinnedIDs[chID] ?? []
            if nextPin { ids.insert(item.id) } else { ids.remove(item.id) }
            channelPinnedIDs[chID] = ids
            if var list = channelMessages[chID], let idx = list.firstIndex(where: { $0.id == item.id }) {
                list[idx].pinned = nextPin
                channelMessages[chID] = list
            }
            if !nextPin {
                pinnedMessages.removeAll { $0.id == item.id }
            }
        case .direct(let targetID, _, _):
            // Shown once the server says it, with `dm_pinned`.
            homeSocket.pinDm(with: targetID, noteID: item.id, pin: nextPin)
        }
    }

    public func fetchPins(for destination: ChatDestination) {
        switch destination {
        case .channel(_, let chID, _):
            placeSocket.sendPins(channel: chID)
        case .direct(let targetID, _, _):
            homeSocket.fetchDmPins(with: targetID)
        }
    }

    func requestRecentMentions() {
        clearRecentMentions()
        guard serverConnected, let name = member(for: myMemberID)?.name.trimmingCharacters(in: .whitespacesAndNewlines),
              !name.isEmpty, name.rangeOfCharacter(from: CharacterSet(charactersIn: "\"“”«»")) == nil else {
            recentMentions = []
            return
        }
        let query = "mentions:\"\(name)\""
        mentionsRequest = (activeServerURL, query)
        placeSocket.sendSearch(query: query)
    }

    func clearRecentMentions() {
        mentionsRequest = nil
        recentMentions = nil
    }

    public func searchMessages(in destination: ChatDestination, query: String) {
        let clean = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        switch destination {
        case .channel:
            placeSocket.sendSearch(query: clean)
        case .direct(let targetID, _, _):
            homeSocket.searchDm(with: targetID, query: clean)
        }
    }

    public func loadOlderMessages(for destination: ChatDestination) {
        switch destination {
        case .channel(let serverURL, let chID, _):
            guard channelHasMore[chID] != false, let firstID = channelMessages[chID]?.first?.id else { return }
            sendHistoryRequest(serverURL: serverURL, channelID: chID, before: firstID, after: nil)
        case .direct(let targetID, _, _):
            guard dmHasMore[targetID] != false, let firstID = dmMessages[targetID]?.first?.id else { return }
            homeSocket.loadOlderDM(with: targetID, before: firstID)
        }
    }

    /// `files`: already on the server. `media`: on this phone, they leave with the message.
    func sendMessage(
        to destination: ChatDestination,
        text: String,
        files: [String] = [],
        replyTo: Int64? = nil,
        replyAuthor: String? = nil,
        replyPreview: String? = nil,
        nonce: String = UUID().uuidString,
        fileNotes: [String: FileNote]? = nil
    ) {
        send(
            to: destination,
            text: text,
            files: files,
            media: [],
            replyTo: replyTo,
            replyAuthor: replyAuthor,
            replyPreview: replyPreview,
            nonce: nonce,
            fileNotes: fileNotes
        )
    }

    func send(
        to destination: ChatDestination,
        text: String,
        files: [String] = [],
        media: [OutgoingFiles.Prepared],
        replyTo: Int64? = nil,
        replyAuthor: String? = nil,
        replyPreview: String? = nil,
        nonce: String = UUID().uuidString,
        fileNotes: [String: FileNote]? = nil
    ) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !files.isEmpty || !media.isEmpty else {
            settleSend(nonce, taken: false)
            return
        }
        guard !MessageLength.isOver(trimmed) else {
            showToast(MessageLength.refusal(l10n))
            settleSend(nonce, taken: false)
            return
        }
        if case .direct(let targetID, let title, let isGroup) = destination {
            ShareIntake.donateRecipientSuggestion(targetID: targetID, displayName: title, isGroup: isGroup)
        }
        var item = held(for: destination, text: trimmed, nonce: nonce)
        item.files = files
        item.attachments = files.compactMap { pendingEncryptedAttachments.removeValue(forKey: $0) }
        item.replyTo = replyTo
        item.replyAuthor = replyAuthor
        item.replyPreview = replyPreview
        item.encrypted = isDestinationEncrypted(destination)
        item.fileNotes = fileNotes
        if !media.isEmpty {
            let keptMedia: [HeldFile] = media.compactMap { one in
                let id = UUID().uuidString
                let fileSize = Int(one.file.byteCount)
                if !item.encrypted && one.file.byteCount >= Int64(RooftopConfig.uploadMultipartThreshold) {
                    guard courier.files.keepFile(from: one.file.url, as: id) else { return nil }
                    return HeldFile(id: id, name: one.name, mime: one.mime, width: one.width, height: one.height, size: fileSize, alt: one.alt, spoiler: one.spoiler ? true : nil)
                }
                guard let data = try? Data(contentsOf: one.file.url) else { return nil }
                courier.files.keep(data, as: id)
                return HeldFile(id: id, name: one.name, mime: one.mime, width: one.width, height: one.height, size: data.count, alt: one.alt, spoiler: one.spoiler ? true : nil)
            }
            if !keptMedia.isEmpty {
                item.media = keptMedia
            }
        }
        guard !trimmed.isEmpty || !files.isEmpty || item.media != nil else {
            settleSend(nonce, taken: false)
            return
        }
        item.state = .queued
        item.createdAt = HeldSend.nowMs()
        cancelledOutboxNonces.remove(nonce)
        // Always persist to the outbox BEFORE touching the network so the optimistic bubble renders immediately
        // and no message is ever lost on flaky LTE, offline mode, or sudden app termination.
        courier.add(item)
    }

    private func held(for destination: ChatDestination, text: String, nonce: String) -> HeldSend {
        let account = myAccountID.isEmpty ? store.accountID : myAccountID
        switch destination {
        case .channel(let serverURL, let chID, _):
            // Written on a self-hosted server, it is from who one is there: nobody needs a Rooftop account to write on it.
            let writer = customServer(forURL: serverURL) == nil || myMemberID.isEmpty ? account : myMemberID
            return HeldSend(nonce: nonce, serverURL: serverURL, target: chID, text: text, account: writer)
        case .direct(let targetID, _, _):
            return HeldSend(nonce: nonce, serverURL: nil, target: targetID, text: text, account: account)
        }
    }

    /// Whether it may leave as who its server says we are on this connection: nil until it is known.
    private func mayLeave(_ item: HeldSend) -> Bool? {
        guard let there = item.serverURL, customServer(forURL: there) != nil else { return item.mayLeave(as: myAccountID) }
        guard isWelcomed(serverURL: there), !myMemberID.isEmpty else { return nil }
        if item.mayLeave(as: myMemberID) == true { return true }
        // Written by an app that kept the Rooftop account with it.
        return hasRooftopAccount ? item.mayLeave(as: myAccountID) : false
    }

    /// Whether the server's `welcome` came on the connection of now, so that what we know of encryption is true.
    internal func isWelcomed(serverURL: String?) -> Bool {
        guard let serverURL else { return homeSession != nil }
        return placeWelcomedURL != nil && HeldSend.normalizeServerURL(placeWelcomedURL) == HeldSend.normalizeServerURL(serverURL)
    }

    private func startCourier() {
        courier.hooks = .init(
            connected: { [weak self] in self?.isWelcomed(serverURL: $0.serverURL) == true },
            sealed: { [weak self] in self?.isSealed($0) == true },
            upload: { [weak self] item, file, data, progress in
                guard let self else { throw OutboxCourier.Failure.link }
                return try await self.upload(file, of: item, data: data, progress: progress)
            },
            uploadFileURL: { [weak self] item, file, fileURL, progress in
                guard let self else { throw OutboxCourier.Failure.link }
                return try await self.uploadFileURL(file, of: item, fileURL: fileURL, progress: progress)
            },
            deliver: { [weak self] in self?.deliver($0) ?? .noConnection },
            tell: { [weak self] in self?.tellSend($0, $1) },
            busy: { [weak self] in self?.finishBeforeLeaving($0) }
        )
        network.pathUpdateHandler = { path in
            let has = path.status != .unsatisfied
            Task { @MainActor [weak self] in self?.networkChanged(has) }
        }
        network.start(queue: DispatchQueue(label: "gg.rooftop.network"))
    }

    private func networkChanged(_ has: Bool) {
        // Not at the pace of a server that went away: the network is there now (foreground only; never wake background-parked sockets).
        if has, !courier.hasNetwork, !isAppInBackground {
            ComeBack.now()
            homeSocket.nudgeReconnect()
            placeSocket.nudgeReconnect()
        }
        courier.networkChanged(has)
        if has { resumeFeedback() }
    }

    /// iOS lets an app that is left finish what it started, for a little while.
    private func finishBeforeLeaving(_ busy: Bool) {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return }
        func end() {
            guard timeToFinish != .invalid else { return }
            UIApplication.shared.endBackgroundTask(timeToFinish)
            timeToFinish = .invalid
        }
        guard busy else { return end() }
        guard timeToFinish == .invalid else { return }
        timeToFinish = UIApplication.shared.beginBackgroundTask { MainActor.assumeIsolated { end() } }
    }

    private func isSealed(_ item: HeldSend) -> Bool {
        item.encrypted || (item.serverURL == nil ? isDmE2eeEnabled(item.target) : isChannelEncrypted(item.target, serverURL: item.serverURL))
    }

    private func upload(_ file: HeldFile, of item: HeldSend, data: Data, progress: @escaping @Sendable (Double) -> Void) async throws -> OutboxCourier.Arrived {
        let destination: ChatDestination = item.serverURL.map { .channel(serverURL: $0, channelID: item.target, title: "") }
            ?? .direct(targetID: item.target, title: "", isGroup: item.target.hasPrefix("g:"))
        // One that waited may be from an account signed out since.
        guard mayLeave(item) == true else { throw OutboxCourier.Failure.link }
        let sealed = isSealed(item)
        do {
            let ref = try await uploadAttachment(
                for: destination, data: data, filename: file.name, mimeType: file.mime, width: file.width, height: file.height,
                sealed: sealed, patient: false, progress: progress
            )
            // Already on screen here: the message that comes back shows it at once.
            if !sealed, let small = courier.thumbnail(of: file), let url = RooftopConfig.fileURL(fileID: ref.id, serverBase: item.serverURL, isHome: item.serverURL == nil) {
                RooftopImageCache.shared.insert(small, for: url, maxPixelSize: RooftopImageDecoder.inlineChatMaxPixelSize)
            }
            return .init(id: ref.id, sealed: sealed, descriptor: pendingEncryptedAttachments.removeValue(forKey: ref.id))
        } catch RooftopAPIError.upload(_, let refusal, let status) {
            if let refusal, refusal.isFinal { throw OutboxCourier.Failure.refused(refusal) }
            if refusal == .unchecked || status >= 500 || status == 408 || status == 429 { throw OutboxCourier.Failure.server }
            // 401: the server no longer has our connection, and the next one brings a new ticket.
            throw status == 0 || status == 401 ? OutboxCourier.Failure.link : .forbidden
        }
    }

    private func uploadFileURL(_ file: HeldFile, of item: HeldSend, fileURL: URL, progress: @escaping @Sendable (Double) -> Void) async throws -> OutboxCourier.Arrived {
        guard mayLeave(item) == true else { throw OutboxCourier.Failure.link }
        let sealed = isSealed(item)
        if sealed {
            let size = (try? FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? NSNumber)?.intValue ?? 0
            guard size <= RooftopConfig.uploadStandardMaxBytes else {
                throw OutboxCourier.Failure.refused(.tooLarge)
            }
            guard let data = try? Data(contentsOf: fileURL) else { throw OutboxCourier.Failure.refused(.lost) }
            return try await upload(file, of: item, data: data, progress: progress)
        }
        let isHome = item.serverURL == nil
        let baseURL: String
        let token: String
        if let serverURL = item.serverURL {
            guard isWelcomed(serverURL: serverURL), let tok = serverUploadToken else { throw OutboxCourier.Failure.link }
            baseURL = serverURL
            token = tok
        } else {
            guard isWelcomed(serverURL: nil), let tok = homeUploadToken else { throw OutboxCourier.Failure.link }
            baseURL = api.frontURL
            token = tok
        }
        do {
            let ref = try await api.uploadFile(
                baseURL: baseURL,
                isHome: isHome,
                uploadToken: token,
                fileURL: fileURL,
                filename: file.name,
                mimeType: file.mime,
                width: file.width,
                height: file.height,
                patient: false,
                progress: progress
            )
            return .init(id: ref.id, sealed: false, descriptor: nil)
        } catch RooftopAPIError.upload(_, let refusal, let status) {
            if let refusal, refusal.isFinal { throw OutboxCourier.Failure.refused(refusal) }
            if refusal == .unchecked || status >= 500 || status == 408 || status == 429 { throw OutboxCourier.Failure.server }
            throw status == 0 || status == 401 ? OutboxCourier.Failure.link : .forbidden
        }
    }

    /// Said by VoiceOver when it changes, once.
    private func tellSend(_ item: HeldSend, _ phase: SendPhase?) {
        guard UIAccessibility.isVoiceOverRunning else { return }
        let words = phase.map { HeldMessages.words($0, of: item, l10n) } ?? l10n.t("Envoyé", "Sent")
        UIAccessibility.post(notification: .announcement, argument: words)
    }

    /// Encrypts it, sends it in clear, or says what it waits for. Every new message stays in the outbox
    /// until the server acknowledges its nonce or the user explicitly removes it.
    private func deliver(_ written: HeldSend) -> OutboxCourier.Delivery {
        var item = written
        item.notSent = nil
        item.errorCode = nil
        // One that waited may be from an account signed out since: the server says first who we are.
        guard let ours = mayLeave(item) else { return .noConnection }
        guard ours else {
            settleSend(item.nonce, taken: false)
            settleHeld(item.nonce, taken: false)
            return .over
        }
        let isDM = item.serverURL == nil
        let welcomed = isWelcomed(serverURL: item.serverURL)
        let engine = isDM ? homeE2ee : placeE2ee
        let route = SendRoute.of(
            welcomed: welcomed,
            encryptedNow: isDM ? isDmE2eeEnabled(item.target) : isChannelEncrypted(item.target, serverURL: item.serverURL),
            encryptedWhenWritten: item.encrypted,
            hasKeys: engine != nil || encryptedSendOverrideForTesting != nil
        )
        switch route {
        case .hold:
            if item.editID == nil {
                outbox.markQueued(nonce: item.nonce)
            }
            return .noConnection
        case .encrypt:
            // Never silently send clear-uploaded file IDs into an encrypted conversation (server strips them).
            if !item.files.isEmpty && item.attachments.count != item.files.count {
                settleSend(item.nonce, taken: false)
                courier.giveUp(item.nonce, code: "e2ee_required")
                if let key = item.notificationKey {
                    push.replySettled(nonce: item.nonce, key: key, taken: false)
                }
                return .over
            }
            // Always re-encrypt via `enqueueSend` at the current epoch with the exact same `nonce`
            // (never reuse a cached `sealedEnvelope`, which can deliver an unreadable StaleEpoch message).
            if let override = encryptedSendOverrideForTesting {
                if item.editID == nil {
                    outbox.markSending(nonce: item.nonce)
                } else {
                    outbox.remove(nonce: item.nonce)
                }
                if let outcome = override(isDM, item.target, item.text, item.nonce, item.files, item.attachments) {
                    if isDM { applyHomeE2eeOutcome(outcome) } else { applyPlaceE2eeOutcome(outcome) }
                    return item.waits(ready: outcome.readySends.map(\.nonce)) ? .waitsForKeys : .left
                }
                return .left
            }
            guard let engine else { return .noConnection }
            do {
                let outcome = try engine.enqueueSend(
                    isDM: isDM,
                    target: item.target,
                    text: item.text,
                    attachments: item.attachments,
                    fileIds: item.files,
                    reply: item.replyTo,
                    nonce: item.editID == nil ? item.nonce : nil,
                    editMsgID: item.editID
                )
                if item.editID == nil {
                    outbox.markSending(nonce: item.nonce)
                } else {
                    outbox.remove(nonce: item.nonce)
                }
                if isDM { applyHomeE2eeOutcome(outcome) } else { applyPlaceE2eeOutcome(outcome) }
                return item.waits(ready: outcome.readySends.map(\.nonce)) ? .waitsForKeys : .left
            } catch {
                api.reportError(whereTag: "ios_e2ee", error: error, context: isDM ? "enqueue_dm" : "enqueue_channel")
                showToast(error.localizedDescription)
                if item.editID == nil {
                    giveBack(item.nonce, code: "e2ee_error")
                }
                return .over
            }
        case .clear:
            if sendClear(item) {
                // The server does not answer an edit with its nonce.
                if item.editID != nil {
                    outbox.remove(nonce: item.nonce)
                } else {
                    outbox.markSending(nonce: item.nonce)
                }
                return .left
            }
            return .noConnection
        }
    }

    private func sendClear(_ item: HeldSend) -> Bool {
        if let serverURL = item.serverURL {
            if let editID = item.editID {
                return placeSocket.sendEdit(serverURL: serverURL, messageID: editID, text: item.text)
            }
            return placeSocket.sendSay(serverURL: serverURL, channel: item.target, text: item.text, files: item.files, names: sentNames, notes: item.fileNotes ?? [:], reply: item.replyTo, nonce: item.nonce, persona: buildOutgoingPersona())
        }
        guard let homeSession else { return false }
        if let editID = item.editID {
            return homeSocket.editNote(with: item.target, noteID: editID, text: item.text, session: homeSession)
        }
        return homeSocket.sendNote(to: item.target, text: item.text, files: item.files, names: sentNames, notes: item.fileNotes ?? [:], reply: item.replyTo, nonce: item.nonce, session: homeSession, persona: buildOutgoingPersona())
    }

    /// What waited for this `welcome`, in order. Sent again with its nonce, a message already taken is not written twice.
    /// Never auto-retries `.failed` items and skips already-`.sending` items on replayed cached welcomes.
    private func flushOutbox(home: Bool, replayed: Bool = false) {
        let serverURL: String? = home ? nil : placeWelcomedURL
        guard home || serverURL != nil else { return }

        if !replayed {
            _ = outbox.resetSendingToQueued(serverURL: serverURL, isHome: home)
        }

        let targetNorm = HeldSend.normalizeServerURL(serverURL)
        let foreign = outbox.items.filter { item in
            (item.serverURL == nil) == home
            && (home || HeldSend.normalizeServerURL(item.serverURL) == targetNorm)
            && item.effectiveState == .queued
            && mayLeave(item) == false
        }
        for item in foreign {
            settleSend(item.nonce, taken: false)
            settleHeld(item.nonce, taken: false)
        }

        for item in outbox.items where item.editID != nil && (item.serverURL == nil) == home && isWelcomed(serverURL: item.serverURL) {
            // The server does not answer an edit with its nonce.
            if deliver(item) != .noConnection { outbox.remove(nonce: item.nonce) }
        }

        courier.welcomed(home: home, replayed: replayed)
    }

    private func recordCancelledOutboxNonce(_ nonce: String) {
        guard !nonce.isEmpty else { return }
        if cancelledOutboxNonces.insert(nonce).inserted {
            cancelledOutboxOrder.append(nonce)
            if cancelledOutboxOrder.count > 256 {
                let oldest = cancelledOutboxOrder.removeFirst()
                cancelledOutboxNonces.remove(oldest)
            }
        }
    }

    /// Whoever waits for this answer hears it; else the message stays in its conversation until it is taken.
    private func handleSendAnswer(_ answer: SendAnswer) {
        let writerHasIt = sendWaiters[answer.nonce] != nil
        settleSend(answer.nonce, taken: answer.taken)
        guard let item = outbox.items.first(where: { $0.nonce == answer.nonce }) else { return }
        let isReply = item.notificationKey != nil

        if answer.taken {
            if isReply {
                settleHeld(answer.nonce, taken: true)
            } else {
                courier.answered(answer)
            }
            return
        }

        if answer.later {
            courier.answered(answer)
            return
        }

        if answer.code?.lowercased() == "e2ee_required" {
            if item.serverURL == nil {
                dmE2eeTargets.insert(item.target)
            } else if let srv = item.serverURL {
                store.pinEncryptedChannels([item.target], for: srv)
            }
            // Clear-uploaded files without local bytes lack E2EE attachment descriptors; fail explicitly so attachments are never stripped.
            if item.media?.isEmpty != false, !item.files.isEmpty, item.attachments.count != item.files.count {
                courier.giveUp(answer.nonce, code: "e2ee_required")
                if let key = item.notificationKey {
                    push.replySettled(nonce: answer.nonce, key: key, taken: false)
                }
                return
            }
            outbox.markEncrypted(nonce: answer.nonce)
            courier.retry(answer.nonce)
            return
        }

        if writerHasIt || isReply {
            settleHeld(answer.nonce, taken: false)
        } else {
            courier.answered(answer)
        }
    }

    /// The encryption did not let it leave: it stays in its conversation as failed, unless who wrote it still has it.
    private func giveBack(_ nonce: String, code: String? = nil) {
        let writerHasIt = sendWaiters[nonce] != nil
        settleSend(nonce, taken: false)
        guard let item = outbox.items.first(where: { $0.nonce == nonce }) else { return }
        if item.givenBack(writerHasIt: writerHasIt) != nil {
            courier.giveUp(nonce, code: code)
        } else {
            settleHeld(nonce, taken: false)
        }
    }

    func sendAgain(_ item: HeldSend) {
        cancelledOutboxNonces.remove(item.nonce)
        courier.retry(item.nonce)
    }

    /// Taken off by who wrote it: a reply from a notification has nothing more to tell.
    func forgetHeld(_ item: HeldSend) {
        recordCancelledOutboxNonce(item.nonce)
        settleSend(item.nonce, taken: false)
        settleHeld(item.nonce, taken: true)
    }

    private func settleHeld(_ nonce: String, taken: Bool, announce: Bool = false) {
        let key = outbox.items.first(where: { $0.nonce == nonce })?.notificationKey
        if announce && taken {
            courier.answered(SendAnswer(nonce: nonce, taken: true))
        } else {
            _ = courier.forget(nonce)
        }
        if let key {
            push.replySettled(nonce: nonce, key: key, taken: taken)
        }
    }

    /// Sends, then waits for the server's word: true once it took the message, false when it refused it or stays silent.
    /// Sent again with the same `nonce`, a message the server already has is not written twice.
    func sendMessageConfirmed(to destination: ChatDestination, text: String, files: [String], nonce: String, fileNotes: [String: FileNote]? = nil) async -> Bool {
        await withCheckedContinuation { cont in
            let timeout = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard !Task.isCancelled else { return }
                self?.settleSend(nonce, taken: false)
            }
            sendWaiters[nonce] = SendWaiter(done: cont, timeout: timeout)
            sendMessage(to: destination, text: text, files: files, nonce: nonce, fileNotes: fileNotes)
        }
    }

    private func settleSend(_ nonce: String, taken: Bool) {
        guard let waiter = sendWaiters.removeValue(forKey: nonce) else { return }
        waiter.timeout.cancel()
        waiter.done.resume(returning: taken)
    }

    public func editMessage(in destination: ChatDestination, id: Int64, newText: String) {
        let trimmed = newText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard !MessageLength.isOver(trimmed) else {
            showToast(MessageLength.refusal(l10n))
            return
        }
        var item = held(for: destination, text: trimmed, nonce: UUID().uuidString)
        let existing = item.serverURL == nil
            ? dmMessages[item.target]?.first(where: { $0.id == id })
            : channelMessages[item.target]?.first(where: { $0.id == id })
        item.editID = id
        item.encrypted = existing?.isEncrypted == true || isDestinationEncrypted(destination)
        guard deliver(item) == .noConnection else { return }
        outbox.add(item)
        showToast(l10n.t("Pas encore connecté : ton message partira dès que possible.", "Not connected yet: your message will go as soon as you are."))
    }

    public func deleteMessage(in destination: ChatDestination, id: Int64) {
        switch destination {
        case .channel:
            placeSocket.sendUnsay(messageID: id)
        case .direct(let targetID, _, _):
            homeSocket.deleteNote(with: targetID, noteID: id)
        }
    }

    public func react(in destination: ChatDestination, messageID: Int64, emoji: String) {
        switch destination {
        case .channel:
            placeSocket.sendReact(messageID: messageID, emoji: emoji)
        case .direct(let targetID, _, _):
            homeSocket.react(with: targetID, noteID: messageID, emoji: emoji)
        }
    }

    public func sendTyping(in destination: ChatDestination) {
        switch destination {
        case .channel(_, let chID, _): placeSocket.sendTyping(channel: chID)
        case .direct(let targetID, _, _): homeSocket.sendTyping(to: targetID)
        }
    }

    public static let wizzCooldownSeconds: TimeInterval = 10

    nonisolated public static func canDmWizz(
        targetID: String,
        homeConnected: Bool,
        friends: [Person],
        groups: [GroupChat],
        cooldownUntil: Date?,
        now: Date = Date()
    ) -> Bool {
        guard homeConnected, !targetID.isEmpty, targetID != "support" else { return false }
        if let until = cooldownUntil, until > now { return false }
        if targetID.hasPrefix("g:") {
            guard let group = groups.first(where: { $0.id == targetID }) else { return true }
            let others = group.people.filter { !$0.id.isEmpty }
            if others.isEmpty { return true }
            var sawUnknown = false
            for m in others {
                if let f = friends.first(where: { $0.id == m.id }) {
                    if f.online && f.status != "busy" { return true }
                } else {
                    sawUnknown = true
                }
            }
            return sawUnknown
        }
        if let friend = friends.first(where: { $0.id == targetID }) {
            return friend.official != true && friend.online && friend.status != "busy"
        }
        return false
    }

    nonisolated public static func canVoiceWizz(
        session: ActiveVoiceSession?,
        activeServerURL: String,
        channels: [Channel],
        serverInfo: ServerInfo,
        myMemberID: String,
        homeConnected: Bool,
        friends: [Person],
        groups: [GroupChat],
        cooldownUntil: Date?,
        now: Date = Date()
    ) -> Bool {
        guard let session, session.connected else { return false }
        if let until = cooldownUntil, until > now { return false }
        if session.isHome {
            return canDmWizz(
                targetID: session.targetID,
                homeConnected: homeConnected,
                friends: friends,
                groups: groups,
                cooldownUntil: cooldownUntil,
                now: now
            )
        }
        if session.serverMuted || session.serverDeafened { return false }
        // The rooms of another server say nothing of this call, even one with the same id: only the live session flags count then.
        guard session.serverURL.caseInsensitiveCompare(activeServerURL) == .orderedSame else { return true }
        guard let room = channels.first(where: { $0.id == session.targetID }),
              room.isVoice, !room.isAway(serverInfo), room.micLocked != true, room.caps?.speak != false else { return false }
        let nowMs = Int64(now.timeIntervalSince1970 * 1000)
        if !myMemberID.isEmpty, let pausedUntil = room.pauses?[myMemberID], pausedUntil > nowMs {
            return false
        }
        return true
    }

    private func wizzKey(isHome: Bool, targetID: String) -> String {
        isHome ? "dm:\(targetID)" : "room:\(targetID)"
    }

    public func canSendDmWizz(_ targetID: String) -> Bool {
        let key = wizzKey(isHome: true, targetID: targetID)
        return Self.canDmWizz(
            targetID: targetID,
            homeConnected: homeConnected,
            friends: friends,
            groups: groups,
            cooldownUntil: wizzCooldowns[key]
        )
    }

    public var canSendVoiceWizz: Bool {
        guard let session = voice.session else { return false }
        let key = wizzKey(isHome: session.isHome, targetID: session.targetID)
        // What the call's own server said, whichever one is on screen.
        let place = session.isHome ? nil : voicePlaces[session.serverURL]
        return Self.canVoiceWizz(
            session: session,
            activeServerURL: place == nil ? activeServerURL : session.serverURL,
            channels: place?.rooms ?? channels,
            serverInfo: place?.info ?? serverInfo,
            myMemberID: place?.myID ?? myMemberID,
            homeConnected: homeConnected,
            friends: friends,
            groups: groups,
            cooldownUntil: wizzCooldowns[key]
        )
    }

    private func startWizzCooldown(for key: String) {
        let until = Date().addingTimeInterval(Self.wizzCooldownSeconds)
        wizzCooldowns[key] = until
        wizzCooldownTasks[key]?.cancel()
        wizzCooldownTasks[key] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.wizzCooldownSeconds * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            if let cur = self.wizzCooldowns[key], cur <= Date() {
                self.wizzCooldowns.removeValue(forKey: key)
            }
            self.wizzCooldownTasks.removeValue(forKey: key)
        }
    }

    /// Sends a wizz to the currently active voice room or DM call (never a text channel).
    public func sendVoiceWizz() {
        guard let session = voice.session, canSendVoiceWizz else { return }
        let key = wizzKey(isHome: session.isHome, targetID: session.targetID)
        let sent: Bool = session.isHome
            ? homeSocket.sendWizz(to: session.targetID)
            : placeSocket.sendVoiceWizz(channel: session.targetID, serverURL: session.serverURL)
        guard sent else { return showToast(l10n.notSentStatus) }
        startWizzCooldown(for: key)
        triggerLocalWizzFeedback()
    }

    public func sendWizz(in destination: ChatDestination) {
        switch destination {
        case .direct(let targetID, _, _):
            guard canSendDmWizz(targetID) else { return }
            let key = wizzKey(isHome: true, targetID: targetID)
            guard homeSocket.sendWizz(to: targetID) else { return }
            startWizzCooldown(for: key)
            triggerLocalWizzFeedback()
        case .channel(_, let chID, _):
            // Place wizz only targets the voice room you are seated in, never a text channel.
            guard let session = voice.session, !session.isHome, session.targetID == chID else { return }
            sendVoiceWizz()
        }
    }

    public func triggerLocalWizzFeedback() {
        wizzPulseCount &+= 1
        WizzFeedback.shared.play(inVoiceCall: voice.session != nil)
        showToast("\(l10n.wizz) ⚡")
    }

    public func toggleAutoTranslate(for targetKey: String) {
        if autoTranslateTargets.contains(targetKey) {
            autoTranslateTargets.remove(targetKey)
            store.autoTranslateTargets = autoTranslateTargets
            showToast(l10n.t("Traduction auto désactivée", "Auto-translate off"))
        } else {
            autoTranslateTargets.insert(targetKey)
            store.autoTranslateTargets = autoTranslateTargets
            showToast(l10n.t("Traduction auto activée", "Auto-translate on"))
            backfillAutoTranslate(for: targetKey)
        }
    }

    /// Translates the most recent messages from others in the open conversation when auto-translate turns on.
    private func backfillAutoTranslate(for targetKey: String) {
        guard translateOn, let dest = activeChat else { return }
        let isDM: Bool
        switch dest {
        case .direct(let id, _, _):
            guard id == targetKey, !isDmE2eeEnabled(id) else { return }
            isDM = true
        case .channel(_, let chID, _):
            guard chID == targetKey, !isChannelEncrypted(chID) else { return }
            isDM = false
        }
        let mine = isDM ? myAccountID : myMemberID
        let candidates = readable(messages(for: dest), in: dest)
            .reversed()
            .filter { !$0.isEncrypted && !$0.isSystem && !$0.isCall && !$0.isAcross && $0.authorID != mine && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            .prefix(12)
        for item in candidates {
            let key = "\(targetKey):\(item.id)"
            if translations[key] == nil {
                Task { await translateMessage(key: key, text: item.text) }
            }
        }
    }


    /// A HEIC, HEIF or AVIF photo as an upright JPEG without its place or camera; nil for anything else.
    static func universalPhoto(data: Data, filename: String, mimeType: String) -> (data: Data, filename: String, width: Int, height: Int)? {
        let kinds = ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/avif"]
        let ext = (filename as NSString).pathExtension.lowercased()
        guard kinds.contains(mimeType.lowercased()) || ["heic", "heif", "avif"].contains(ext),
              let image = UIImage(data: data) else { return nil }
        let size = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let jpeg = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.88) { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        let base = (filename as NSString).deletingPathExtension
        return (jpeg, (base.isEmpty ? "photo" : base) + ".jpg", Int(size.width), Int(size.height))
    }

    public func uploadAttachment(for destination: ChatDestination, data: Data, filename: String, mimeType: String, width: Int = 0, height: Int = 0, sealed: Bool? = nil, patient: Bool = true, progress: (@Sendable (Double) -> Void)? = nil) async throws -> FileRef {
        // Files and the share sheet give iPhone photos as they are (HEIC), which most other devices cannot show.
        if let photo = Self.universalPhoto(data: data, filename: filename, mimeType: mimeType) {
            return try await uploadAttachment(for: destination, data: photo.data, filename: photo.filename, mimeType: "image/jpeg", width: photo.width, height: photo.height, sealed: sealed, patient: patient, progress: progress)
        }
        let encrypted = sealed ?? isDestinationEncrypted(destination)
        switch destination {
        case .channel(let serverURL, _, _):
            guard isWelcomed(serverURL: serverURL), let token = serverUploadToken else {
                throw RooftopAPIError.serverError(l10n.t("Téléversement indisponible sur ce serveur", "Uploads unavailable on this server"))
            }
            if encrypted {
                let (ciphertext, meta) = try E2eeEngine.encryptAttachment(data: data)
                let ref = try await api.uploadEncryptedFile(baseURL: serverURL, isHome: false, uploadToken: token, ciphertext: ciphertext, patient: patient, progress: progress)
                let desc = E2eeAttachmentDescriptor(
                    id: ref.id,
                    keyB64: meta.keyB64,
                    ivB64: meta.ivB64,
                    sha256Hex: meta.sha256Hex,
                    name: filename,
                    mime: mimeType,
                    size: UInt64(data.count),
                    width: width > 0 ? UInt32(width) : nil,
                    height: height > 0 ? UInt32(height) : nil
                )
                pendingEncryptedAttachments[ref.id] = desc
                e2eeAttachmentDescriptors[ref.id] = desc
                cacheDecryptedMedia(fileID: ref.id, data: data)
                return ref
            }
            let ref = try await api.uploadFile(baseURL: serverURL, isHome: false, uploadToken: token, data: data, filename: filename, mimeType: mimeType, width: width, height: height, patient: patient, progress: progress)
            if mimeType.hasPrefix("image/"), !filename.hasPrefix(Self.namelessPicture) { sentNames[ref.id] = filename }
            return ref
        case .direct:
            guard isWelcomed(serverURL: nil), let token = homeUploadToken else {
                throw RooftopAPIError.serverError(l10n.t("Téléversement indisponible", "Uploads unavailable"))
            }
            if encrypted {
                let (ciphertext, meta) = try E2eeEngine.encryptAttachment(data: data)
                let ref = try await api.uploadEncryptedFile(baseURL: api.frontURL, isHome: true, uploadToken: token, ciphertext: ciphertext, patient: patient, progress: progress)
                let desc = E2eeAttachmentDescriptor(
                    id: ref.id,
                    keyB64: meta.keyB64,
                    ivB64: meta.ivB64,
                    sha256Hex: meta.sha256Hex,
                    name: filename,
                    mime: mimeType,
                    size: UInt64(data.count),
                    width: width > 0 ? UInt32(width) : nil,
                    height: height > 0 ? UInt32(height) : nil
                )
                pendingEncryptedAttachments[ref.id] = desc
                e2eeAttachmentDescriptors[ref.id] = desc
                cacheDecryptedMedia(fileID: ref.id, data: data)
                return ref
            }
            let ref = try await api.uploadFile(baseURL: api.frontURL, isHome: true, uploadToken: token, data: data, filename: filename, mimeType: mimeType, width: width, height: height, patient: patient, progress: progress)
            if mimeType.hasPrefix("image/"), !filename.hasPrefix(Self.namelessPicture) { sentNames[ref.id] = filename }
            return ref
        }
    }

    /// Effective per-file upload cap for public files on the active server (default 1100 MiB; operator-configurable on self-hosted).
    var activeUploadLimitBytes: Int64 {
        if let configured = serverInfo.uploadMaxBytes, configured > 0 {
            return configured
        }
        return Int64(RooftopConfig.uploadMaxBytes)
    }

    /// Disk-backed file preparation (unified server limit for all public files; default 1100 MiB): never buffers large files in RAM.
    func sendableFile(_ url: URL, name: String, mimeType: String, progress: @escaping @Sendable (Double) -> Void = { _ in }) async throws -> (kept: OutgoingFiles.Kept, name: String, mimeType: String) {
        let isVideo = mimeType.hasPrefix("video/")
        let isImage = mimeType.hasPrefix("image/")
        let limit = isImage ? min(activeUploadLimitBytes, Int64(RooftopConfig.uploadStandardMaxBytes)) : activeUploadLimitBytes
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        let ext = (name as NSString).pathExtension.lowercased()
        guard size > limit else {
            return (try OutgoingFiles.Kept(copyingFileAt: url, ext: ext), name, mimeType)
        }
        let maxMb = max(1, Int(limit / (1024 * 1024)))
        guard isVideo else {
            throw RooftopAPIError.serverError(l10n.t("Fichier trop lourd (max \(maxMb) Mo)", "File too large (max \(maxMb) MB)"))
        }
        do {
            let lighter = try await VideoFitter.fit(url, limit: Int(min(limit, Int64(Int.max))) - 4096, progress: progress)
            defer { try? FileManager.default.removeItem(at: lighter) }
            let mp4Name = (name as NSString).deletingPathExtension + ".mp4"
            return (try OutgoingFiles.Kept(copyingFileAt: lighter, ext: "mp4"), mp4Name, "video/mp4")
        } catch VideoFitter.Failure.tooLong {
            throw RooftopAPIError.serverError(l10n.t("Vidéo trop longue pour \(maxMb) Mo", "Video too long for \(maxMb) MB"))
        } catch VideoFitter.Failure.unreadable {
            throw RooftopAPIError.serverError(l10n.t("Impossible de lire la vidéo", "Could not read video"))
        }
    }

    /// A file of the phone as it can leave: the video too heavy for the server made lighter, anything else as it is.
    func sendable(_ url: URL, name: String, mimeType: String, progress: @escaping @Sendable (Double) -> Void = { _ in }) async throws -> (data: Data, name: String, mimeType: String) {
        let isVideo = mimeType.hasPrefix("video/")
        let isImage = mimeType.hasPrefix("image/")
        let limit = isImage ? min(activeUploadLimitBytes, Int64(RooftopConfig.uploadStandardMaxBytes)) : activeUploadLimitBytes
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        guard size > limit else { return (try Data(contentsOf: url), name, mimeType) }
        let maxMb = max(1, Int(limit / (1024 * 1024)))
        guard isVideo else {
            throw RooftopAPIError.serverError(l10n.t("Fichier trop lourd (max \(maxMb) Mo)", "File too large (max \(maxMb) MB)"))
        }
        do {
            let lighter = try await VideoFitter.fit(url, limit: Int(min(limit, Int64(Int.max))) - 4096, progress: progress)
            defer { try? FileManager.default.removeItem(at: lighter) }
            return (try Data(contentsOf: lighter), (name as NSString).deletingPathExtension + ".mp4", "video/mp4")
        } catch VideoFitter.Failure.tooLong {
            throw RooftopAPIError.serverError(l10n.t("Vidéo trop longue pour \(maxMb) Mo", "Video too long for \(maxMb) MB"))
        } catch VideoFitter.Failure.unreadable {
            throw RooftopAPIError.serverError(l10n.t("Impossible de lire la vidéo", "Could not read video"))
        }
    }

    // MARK: - Post-Quantum E2EE Messaging, Opt-in DM Toggle & Account Key Vault

    public func canEnableDmE2ee(_ targetID: String) -> Bool {
        guard !targetID.isEmpty, targetID != RooftopConfig.supportBotID else { return false }
        if targetID.hasPrefix("g:") {
            return groups.contains { $0.id == targetID }
        }
        if let person = friends.first(where: { $0.id == targetID }) {
            return person.official != true
        }
        return false
    }

    public func isDmE2eeEnabled(_ targetID: String) -> Bool {
        dmE2eeTargets.contains(targetID)
    }

    public func isChannelEncrypted(_ channelID: String, serverURL: String? = nil) -> Bool {
        let targetServer = HeldSend.normalizeServerURL(serverURL) ?? HeldSend.normalizeServerURL(activeServerURL) ?? activeServerURL
        let activeNorm = HeldSend.normalizeServerURL(activeServerURL) ?? activeServerURL
        if targetServer == activeNorm,
           channels.first(where: { $0.id == channelID || $0.textId == channelID })?.encrypted == true {
            return true
        }
        return store.pinnedEncryptedChannels(for: targetServer).contains(channelID)
    }

    /// What is known now of the conversation a draft is written in. `sealed`: its words are those of an encrypted message, being edited.
    func draftPlace(_ destination: ChatDestination, sealed: Bool) -> DraftPlace {
        let told: Bool
        switch destination {
        case .channel(let serverURL, let id, _):
            let here = HeldSend.normalizeServerURL(placeWelcomedURL)
            told = serverConnected && here != nil && here == HeldSend.normalizeServerURL(serverURL)
                && here == HeldSend.normalizeServerURL(activeServerURL) && channels.contains { $0.id == id || $0.textId == id }
        case .direct:
            told = homeSession != nil
        }
        return DraftPlace(open: activeChat?.draftKey == destination.draftKey, told: told, encrypted: sealed || isDestinationEncrypted(destination))
    }

    public func isDestinationEncrypted(_ destination: ChatDestination) -> Bool {
        switch destination {
        case .channel(let serverURL, let chID, _): return isChannelEncrypted(chID, serverURL: serverURL)
        case .direct(let targetID, _, _): return isDmE2eeEnabled(targetID)
        }
    }

    public func setDmE2ee(targetID: String, enabled: Bool) {
        guard canEnableDmE2ee(targetID) else { return }
        let ts = UInt64(Date().timeIntervalSince1970 * 1000.0)
        let signed = try? homeE2ee?.signDmToggle(target: targetID, enabled: enabled, ts: ts)
        if enabled {
            dmE2eeLocalDisabled.remove(targetID)
            dmE2eeTargets.insert(targetID)
        } else {
            dmE2eeLocalDisabled.insert(targetID)
            dmE2eeTargets.remove(targetID)
        }
        store.recordDmE2eeToggleTs(targetID, ts: Int64(ts))
        homeSocket.setDmE2ee(
            with: targetID,
            enabled: enabled,
            deviceId: signed?.deviceId,
            ts: signed != nil ? Int64(ts) : nil,
            sig: signed?.sigB64
        )
        if enabled, let engine = homeE2ee, let op = (try? engine.requestDeviceSync(isDM: true, target: targetID)) ?? nil {
            homeSocket.sendE2ee(op.mapValues(\.value))
        }
    }

    public func e2eeStatus(for destination: ChatDestination) -> E2eeStatus? {
        switch destination {
        case .direct(let targetID, _, _):
            return try? homeE2ee?.status(isDM: true, target: targetID)
        case .channel(_, let chID, _):
            return try? placeE2ee?.status(isDM: false, target: chID)
        }
    }

    public func unlockE2eeVault(recoveryKey: String) -> Result<Void, Error> {
        guard let engine = homeE2ee else {
            return .failure(E2eeCryptoError.ffi(l10n.t("Coffre non initialisé", "Vault not initialized")))
        }
        do {
            let ops = try engine.unlockRecovery(recoveryKey)
            for op in ops {
                homeSocket.sendE2ee(op.mapValues(\.value))
            }
            refreshE2eeVaultSnapshot()
            redecryptAllDmMessages()
            showToast(l10n.t("Coffre de clés déverrouillé", "Key vault unlocked"))
            return .success(())
        } catch {
            return .failure(error)
        }
    }

    public func resetE2eeVault() -> Result<String, Error> {
        guard let engine = homeE2ee else {
            return .failure(E2eeCryptoError.ffi(l10n.t("Coffre non initialisé", "Vault not initialized")))
        }
        do {
            let res = try engine.resetVault()
            for op in res.outboundOps {
                homeSocket.sendE2ee(op.mapValues(\.value))
            }
            refreshE2eeVaultSnapshot()
            redecryptAllDmMessages()
            showToast(l10n.t("Nouvelle clé de récupération générée", "New recovery key generated"))
            return .success(res.recoveryKey)
        } catch {
            api.reportError(whereTag: "ios_e2ee", error: error, context: "reset_vault")
            return .failure(error)
        }
    }

    public func e2eeAttachmentDescriptor(for fileID: String) -> E2eeAttachmentDescriptor? {
        e2eeAttachmentDescriptors[fileID]
    }

    public func loadDecryptedAttachment(fileID: String, serverBase: String?, isHome: Bool) async -> Data? {
        if let cached = decryptedMediaCache[fileID] { return cached }
        guard let desc = e2eeAttachmentDescriptors[fileID],
              let url = RooftopConfig.fileURL(fileID: fileID, serverBase: serverBase, isHome: isHome) else {
            return nil
        }
        do {
            let ciphertext = try await api.downloadRawData(url: url)
            let plain = try await Task.detached(priority: .userInitiated) {
                try E2eeEngine.decryptAttachment(
                    ciphertext: ciphertext,
                    keyB64: desc.keyB64,
                    ivB64: desc.ivB64,
                    sha256Hex: desc.sha256Hex
                )
            }.value
            cacheDecryptedMedia(fileID: fileID, data: plain)
            return plain
        } catch {
            api.reportError(whereTag: "ios_e2ee_media", error: error, context: "decrypt_attachment")
            return nil
        }
    }

    private func cacheDecryptedMedia(fileID: String, data: Data) {
        if decryptedMediaCache.count >= 48 {
            decryptedMediaCache.removeAll()
        }
        decryptedMediaCache[fileID] = data
    }

    private static let e2eeKeychainService = "gg.rooftop.Rooftop.e2ee-storage"

    private static let e2eeKeyPrefix = "storage-key:"

    /// The folder itself stays: that it is there tells `takeOverLegacyShell` that someone already signed in on this app.
    private func forgetE2eeStorage(of account: String) {
        let dir = URL(fileURLWithPath: Self.e2eeStorageDirPath(), isDirectory: true)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        let files = names.map { E2eeStorage.stateFile(name: $0, data: try? Data(contentsOf: dir.appendingPathComponent($0)), frontURL: api.frontURL) }
        let keys = DeviceIdentity.keychainAccounts(service: Self.e2eeKeychainService).map { accounts in
            Set(accounts.filter { $0.hasPrefix(Self.e2eeKeyPrefix) }.map { String($0.dropFirst(Self.e2eeKeyPrefix.count)) })
        }
        let gone = E2eeStorage.leaving(account, keyAccounts: keys, files: files)
        for name in gone.files { try? FileManager.default.removeItem(at: dir.appendingPathComponent(name)) }
        if gone.key { DeviceIdentity.deleteKeychainData(service: Self.e2eeKeychainService, account: Self.e2eeKeyPrefix + account) }
    }

    /// What the encryption states on this phone are made of, for a report: how many of each form, nothing of what they hold.
    private static func e2eeStatesOnPhone() -> String {
        let dir = e2eeStorageFolder()
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasSuffix(".json") && !E2eeStorage.isAside($0) }
        return E2eeStorage.forms(of: names.map { try? Data(contentsOf: dir.appendingPathComponent($0)) })
    }

    private static func e2eeStorageFolder() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("rooftop-e2ee", isDirectory: true)
    }

    private static func e2eeStorageDirPath() -> String {
        var dir = e2eeStorageFolder()
        try? FileManager.default.createDirectory(
            at: dir,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        // Strictly exclude local E2EE key/state directory from iCloud and iTunes/Finder device backups.
        var resourceValues = URLResourceValues()
        resourceValues.isExcludedFromBackup = true
        try? dir.setResourceValues(resourceValues)
        return dir.path
    }

    /// Reads an existing device-only 32-byte sealing key from the iOS Keychain without creating one.
    enum E2eeStorageKeyLookup: Equatable {
        case ready(String)
        case disabled
        case locked
        case unavailable(OSStatus)
    }

    nonisolated static func classifyE2eeKeychainWriteStatus(_ status: OSStatus, keyB64: String) -> E2eeStorageKeyLookup {
        if status == errSecSuccess { return .ready(keyB64) }
        if status == errSecInteractionNotAllowed { return .locked }
        return .unavailable(status)
    }

    /// What the Keychain answered about the key that opens the encryption state, nil when there is none yet: only then is
    /// one made. A new key written over one that could not be read would close the state it opens for good.
    nonisolated static func classifyE2eeKeychainRead(_ data: Data?, status: OSStatus) -> E2eeStorageKeyLookup? {
        switch status {
        case errSecSuccess:
            guard let data, data.count == 32 else { return .unavailable(errSecDecode) }
            return .ready(data.base64EncodedString())
        case errSecItemNotFound: return nil
        case errSecInteractionNotAllowed: return .locked
        default: return .unavailable(status)
        }
    }

    private func readExistingE2eeStorageKeyB64(ownerID: String) -> String? {
        guard store.useKeychain, !ownerID.isEmpty else { return nil }
        let account = Self.e2eeKeyPrefix + ownerID
        guard let existing = DeviceIdentity.readKeychainData(service: Self.e2eeKeychainService, account: account),
              existing.count == 32 else {
            return nil
        }
        return existing.base64EncodedString()
    }

    /// Reads or generates a device-only 32-byte sealing key stored in the iOS Keychain
    /// (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, never backed up to iCloud).
    /// When the Keychain is locked (`errSecInteractionNotAllowed`), returns `.locked` without
    /// ever attempting to overwrite the existing key or firing false error reports.
    func e2eeStorageKeyB64(ownerID: String) -> E2eeStorageKeyLookup {
        guard store.useKeychain, !ownerID.isEmpty else { return .disabled }
        let account = Self.e2eeKeyPrefix + ownerID
        let found = DeviceIdentity.lookUpKeychain(service: Self.e2eeKeychainService, account: account)
        if let known = Self.classifyE2eeKeychainRead(found.data, status: found.status) { return known }
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard status == errSecSuccess else { return .unavailable(status) }
        let data = Data(bytes)
        let writeStatus = DeviceIdentity.writeKeychainDataStatus(data, service: Self.e2eeKeychainService, account: account)
        return Self.classifyE2eeKeychainWriteStatus(writeStatus, keyB64: data.base64EncodedString())
    }

    private func initHomeE2ee(ownerID: String, sendConnectedOps: Bool = true) {
        guard !ownerID.isEmpty else { return }
        if homeE2ee?.ownerID != ownerID || homeE2ee?.origin != api.frontURL {
            let storageKey: String
            switch e2eeStorageKeyB64(ownerID: ownerID) {
            case .ready(let key):
                storageKey = key
            case .disabled:
                homeE2ee = nil
                return
            case .locked:
                return
            case .unavailable(let status):
                if sendConnectedOps {
                    api.reportErrorAsync(whereTag: "ios_e2ee", message: "keychain_storage_key_unavailable(status=\(status))")
                }
                homeE2ee = nil
                return
            }
            E2eeStorage.setUnsealedStateAside(in: URL(fileURLWithPath: Self.e2eeStorageDirPath(), isDirectory: true), origin: api.frontURL, ownerID: ownerID, account: ownerID)
            do {
                homeE2ee = try E2eeEngine(
                    origin: api.frontURL,
                    ownerID: ownerID,
                    storageDir: Self.e2eeStorageDirPath(),
                    devicePrefix: "ios",
                    withVault: true,
                    storageKeyB64: storageKey
                )
                E2eeStorage.eraseUnsealedState(in: URL(fileURLWithPath: Self.e2eeStorageDirPath(), isDirectory: true), origin: api.frontURL, ownerID: ownerID)
            } catch {
                if sendConnectedOps {
                    api.reportError(whereTag: "ios_e2ee", error: error, context: "init_home_engine", state: Self.e2eeStatesOnPhone())
                }
                homeE2ee = nil
            }
        }
        guard sendConnectedOps, let engine = homeE2ee else { return }
        do {
            let ops = try engine.onConnected()
            for op in ops {
                homeSocket.sendE2ee(op.mapValues(\.value))
            }
            refreshE2eeVaultSnapshot()
        } catch {
            api.reportError(whereTag: "ios_e2ee", error: error, context: "home_on_connected")
        }
    }

    private func placeNeedsE2ee(serverURL: String, channels list: [Channel]? = nil) -> Bool {
        guard !serverURL.isEmpty else { return false }
        let targetChannels = list ?? channels
        if targetChannels.contains(where: { $0.encrypted == true }) { return true }
        if !store.pinnedEncryptedChannels(for: serverURL).isEmpty { return true }
        if outbox.items.contains(where: { $0.serverURL == serverURL && $0.encrypted }) { return true }
        if serverURL == activeServerURL && channelMessages.values.contains(where: { $0.contains(where: { $0.isEncrypted }) }) { return true }
        return false
    }

    private func initPlaceE2ee(serverURL: String, memberID: String, sendConnectedOps: Bool = true, force: Bool = false) {
        guard !serverURL.isEmpty, !memberID.isEmpty else { return }
        if !force && !placeNeedsE2ee(serverURL: serverURL) {
            if placeE2eeServerURL != serverURL || placeE2ee?.ownerID != memberID {
                placeE2ee = nil
                placeE2eeServerURL = ""
            }
            return
        }
        if placeE2eeServerURL != serverURL || placeE2ee?.ownerID != memberID {
            placeE2eeServerURL = serverURL
            let accountOwner = !myAccountID.isEmpty ? myAccountID : (store.accountID ?? "")
            let keyOwner = accountOwner.isEmpty ? memberID : accountOwner
            let storageKey: String
            switch e2eeStorageKeyB64(ownerID: keyOwner) {
            case .ready(let key):
                storageKey = key
            case .disabled:
                placeE2ee = nil
                return
            case .locked:
                placeE2eeServerURL = ""
                return
            case .unavailable(let status):
                if sendConnectedOps {
                    api.reportErrorAsync(whereTag: "ios_e2ee", message: "keychain_place_storage_key_unavailable(status=\(status))")
                }
                placeE2ee = nil
                return
            }
            E2eeStorage.setUnsealedStateAside(in: URL(fileURLWithPath: Self.e2eeStorageDirPath(), isDirectory: true), origin: serverURL, ownerID: memberID, account: accountOwner)
            do {
                placeE2ee = try E2eeEngine(
                    origin: serverURL,
                    ownerID: memberID,
                    storageDir: Self.e2eeStorageDirPath(),
                    devicePrefix: "ios",
                    withVault: false,
                    storageKeyB64: storageKey
                )
                E2eeStorage.eraseUnsealedState(in: URL(fileURLWithPath: Self.e2eeStorageDirPath(), isDirectory: true), origin: serverURL, ownerID: memberID)
            } catch {
                // If an earlier cold boot sealed this place's state under `memberID` before
                // `myAccountID` arrived (or vice versa), try every other existing Keychain
                // sealing key read-only so we recover the identity without ever overwriting it.
                var candidates: [String] = []
                if memberID != keyOwner { candidates.append(memberID) }
                if !accountOwner.isEmpty && accountOwner != keyOwner { candidates.append(accountOwner) }
                if let storedAccounts = DeviceIdentity.keychainAccounts(service: Self.e2eeKeychainService) {
                    for acct in storedAccounts where acct.hasPrefix(Self.e2eeKeyPrefix) {
                        let owner = String(acct.dropFirst(Self.e2eeKeyPrefix.count))
                        if !owner.isEmpty && owner != keyOwner && !candidates.contains(owner) {
                            candidates.append(owner)
                        }
                    }
                }
                var recovered: E2eeEngine?
                for fallbackOwner in candidates {
                    if let fallbackKey = readExistingE2eeStorageKeyB64(ownerID: fallbackOwner),
                       let engine = try? E2eeEngine(
                           origin: serverURL,
                           ownerID: memberID,
                           storageDir: Self.e2eeStorageDirPath(),
                           devicePrefix: "ios",
                           withVault: false,
                           storageKeyB64: fallbackKey
                       ) {
                        recovered = engine
                        break
                    }
                }
                if let recovered {
                    placeE2ee = recovered
                    E2eeStorage.eraseUnsealedState(in: URL(fileURLWithPath: Self.e2eeStorageDirPath(), isDirectory: true), origin: serverURL, ownerID: memberID)
                } else {
                    if sendConnectedOps {
                        api.reportError(whereTag: "ios_e2ee", error: error, context: "init_place_engine", state: Self.e2eeStatesOnPhone())
                    }
                    placeE2ee = nil
                }
            }
        }
        guard sendConnectedOps, let engine = placeE2ee else { return }
        do {
            let ops = try engine.onConnected()
            for op in ops {
                placeSocket.sendE2ee(op.mapValues(\.value), serverURL: serverURL)
            }
        } catch {
            api.reportError(whereTag: "ios_e2ee", error: error, context: "place_on_connected")
        }
    }

    private func refreshE2eeVaultSnapshot() {
        if let st = try? homeE2ee?.status(isDM: true, target: "") {
            e2eeVaultState = st.vaultState
            e2eeRecoveryKey = st.recoveryKey
        }
        e2eeRevision &+= 1
        settleLegacyVault()
    }

    internal func applyHomeE2eeOutcome(_ outcome: E2eeStepOutcome) {
        for op in outcome.outboundOps {
            homeSocket.sendE2ee(op.mapValues(\.value))
        }
        for ready in outcome.readySends {
            let env = ready.envelope.toDictionary()
            if let editID = ready.editMsgId {
                homeSocket.editEncryptedNote(with: ready.target, noteID: Int64(editID), envelope: env)
            } else {
                if let readyNonce = ready.nonce {
                    if cancelledOutboxNonces.remove(readyNonce) != nil { continue }
                    guard outbox.items.contains(where: { $0.nonce == readyNonce }) else { continue }
                }
                let nonce = ready.nonce ?? UUID().uuidString
                encryptedDispatchObserverForTesting?(true, ready.target, nonce, ready.envelope)
                let sent = homeSocket.sendEncryptedNote(
                    to: ready.target,
                    envelope: env,
                    files: ready.fileIds,
                    reply: ready.reply.map { Int64($0) },
                    nonce: nonce,
                    session: homeSession
                )
                if sent {
                    outbox.markSending(nonce: nonce)
                } else {
                    outbox.markQueued(nonce: nonce)
                }
                courier.noteEncryptedDispatched(nonce, sent: sent)
            }
        }
        for blocked in outcome.blockedErrors {
            api.reportErrorAsync(whereTag: "ios_e2ee", message: "home_blocked: \(blocked.code ?? "unknown")")
            showToast(localizeE2eeNotice(blocked.message))
            if let nonce = blocked.nonce { giveBack(nonce, code: blocked.code) }
        }
        outcome.ktAlertCodes.forEach { tellKtAlert($0, as: "kt_alert", isPlace: false) }
        if outcome.stateChanged {
            refreshE2eeVaultSnapshot()
            redecryptAllDmMessages()
        }
    }

    /// Place servers register an independent per-origin device key on first visit; when a Home
    /// store is active, Home is the single account sign-in authority so Place `new_device`
    /// notices never spam duplicate "signed in to your account" toasts. Tamper alerts always show.
    internal static func shouldToastKtAlert(_ code: String, isPlace: Bool, hasHomeE2ee: Bool) -> Bool {
        !(code == "new_device" && isPlace && hasHomeE2ee)
    }

    /// Another device signing in is told to the person, but it is no error to report.
    private func tellKtAlert(_ code: String, as what: String, isPlace: Bool) {
        if !Self.shouldToastKtAlert(code, isPlace: isPlace, hasHomeE2ee: homeE2ee != nil) {
            return
        }
        if code == "new_device" {
            securityAlertMessage = l10n.ktAlert(code)
            return
        }
        api.reportErrorAsync(whereTag: "ios_e2ee_kt", message: "\(what): \(code)")
        showToast(l10n.ktAlert(code))
    }

    public func openDevicesForSecurityAlert() {
        securityAlertMessage = nil
        selectedTab = .profile
        openDevicesFromAlert = true
    }

    public func dismissSecurityAlert() {
        securityAlertMessage = nil
    }

    internal func applyPlaceE2eeOutcome(_ outcome: E2eeStepOutcome) {
        for op in outcome.outboundOps {
            placeSocket.sendE2ee(op.mapValues(\.value), serverURL: placeE2eeServerURL)
        }
        for ready in outcome.readySends {
            let env = ready.envelope.toDictionary()
            if let editID = ready.editMsgId {
                placeSocket.sendEncryptedEdit(messageID: Int64(editID), envelope: env)
            } else {
                if let readyNonce = ready.nonce {
                    if cancelledOutboxNonces.remove(readyNonce) != nil { continue }
                    guard outbox.items.contains(where: { $0.nonce == readyNonce }) else { continue }
                }
                let nonce = ready.nonce ?? UUID().uuidString
                let targetServer = placeE2eeServerURL.isEmpty ? activeServerURL : placeE2eeServerURL
                encryptedDispatchObserverForTesting?(false, ready.target, nonce, ready.envelope)
                let sent = placeSocket.sendEncryptedSay(
                    serverURL: targetServer,
                    channel: ready.target,
                    envelope: env,
                    files: ready.fileIds,
                    reply: ready.reply.map { Int64($0) },
                    nonce: nonce
                )
                if sent {
                    outbox.markSending(nonce: nonce)
                } else {
                    outbox.markQueued(nonce: nonce)
                }
                courier.noteEncryptedDispatched(nonce, sent: sent)
            }
        }
        for blocked in outcome.blockedErrors {
            api.reportErrorAsync(whereTag: "ios_e2ee", message: "place_blocked: \(blocked.code ?? "unknown")")
            showToast(localizeE2eeNotice(blocked.message))
            if let nonce = blocked.nonce { giveBack(nonce, code: blocked.code) }
        }
        outcome.ktAlertCodes.forEach { tellKtAlert($0, as: "place_kt_alert", isPlace: true) }
        if outcome.stateChanged {
            e2eeRevision &+= 1
            redecryptAllChannelMessages()
        }
    }

    internal func localizeE2eeNotice(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let lower = trimmed.lowercased()
        if lower.contains("key transparency") || lower.contains("transparence des clés") || lower.contains("arbre de clés") {
            return l10n.t(
                "Vérification de sécurité des clés en cours. Vérifiez vos appareils si cette alerte persiste.",
                "Key security verification notice. Check your devices in privacy settings if this persists."
            )
        }
        if lower.contains("délai expiré") || lower.contains("timed out") {
            return l10n.t(
                "Chiffrement temporairement indisponible. Réessayez dans un instant.",
                "Encryption is temporarily unavailable. Please try again in a moment."
            )
        }
        if lower.contains("envoi bloqué") || lower.contains("send blocked") || lower.contains("bloqué") {
            return l10n.t(
                "Envoi bloqué en attendant la vérification du chiffrement.",
                "Message blocked while verifying encryption keys."
            )
        }
        return trimmed
    }

    internal func decryptChatItem(_ item: ChatItem, isDM: Bool, target: String, isLive: Bool = false, isEdit: Bool = false) -> ChatItem {
        guard item.isEncrypted, let env = item.e2eeEnvelope else {
            // Block server-injected plaintext in encrypted channels or live plaintext in active E2EE DMs.
            if !item.isSystem && !item.isCall {
                if !isDM && isChannelEncrypted(target) {
                    var copy = item
                    copy.text = l10n.t(
                        "Message non chiffré bloqué dans ce salon chiffré.",
                        "Unencrypted message blocked in this encrypted channel."
                    )
                    copy.files = []
                    return copy
                }
                if isDM && isLive && isDmE2eeEnabled(target) {
                    var copy = item
                    copy.text = l10n.t(
                        "Message non chiffré bloqué dans cette conversation chiffrée.",
                        "Unencrypted message blocked in this encrypted conversation."
                    )
                    copy.files = []
                    return copy
                }
            }
            return item
        }
        let engine = isDM ? homeE2ee : placeE2ee
        guard let engine else {
            var copy = item
            copy.e2eeUnreadableReason = "syncing"
            return copy
        }
        let rawEnv = env.mapValues(\.value)
        guard let res = try? engine.decryptEnvelope(
            isDM: isDM,
            target: target,
            senderID: item.authorID,
            envelope: rawEnv,
            msgID: item.id,
            isLive: isLive,
            isEdit: isEdit
        ) else {
            var copy = item
            copy.e2eeUnreadableReason = "pre_join_no_key"
            return copy
        }
        if let syncOp = res.syncOp {
            if isDM {
                if homeConnected { homeSocket.sendE2ee(syncOp.mapValues(\.value)) }
            } else {
                if serverConnected { placeSocket.sendE2ee(syncOp.mapValues(\.value), serverURL: placeE2eeServerURL) }
            }
        }
        var copy = item
        if res.ok {
            copy.text = res.text ?? ""
            copy.e2eeUnreadableReason = nil
            if !res.attachments.isEmpty {
                for att in res.attachments {
                    e2eeAttachmentDescriptors[att.id] = att
                }
                copy.files = res.attachments.map { FileRef(decrypted: $0) }
            }
        } else {
            copy.text = ""
            copy.e2eeUnreadableReason = res.unreadableReason ?? "syncing"
        }
        return copy
    }

    private func redecryptAllDmMessages() {
        var updated: [String: [ChatItem]] = [:]
        for (target, list) in dmMessages {
            updated[target] = list.map { decryptChatItem($0, isDM: true, target: target) }
        }
        dmMessages = updated
        decryptAllLastPreviews()
    }

    private func classifyDecryptedPreview(text rawText: String, attachmentMimes: [String]) -> (text: String, kind: String, fileCount: Int?) {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        if MessageLinks.gif(in: trimmed) != nil {
            return ("", "gif", nil)
        }
        let clean = trimmed
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.isEmpty {
            return (String(clean.prefix(140)), "text", nil)
        }
        if let first = attachmentMimes.first {
            let kind: String
            if first.hasPrefix("image/") { kind = "image" }
            else if first.hasPrefix("video/") { kind = "video" }
            else if first.hasPrefix("audio/") { kind = "audio" }
            else { kind = "file" }
            return ("", kind, attachmentMimes.count)
        }
        return ("", "text", nil)
    }

    private func flushPendingPreviewE2eeSyncOps() {
        guard homeConnected, !pendingPreviewE2eeSyncOps.isEmpty else { return }
        let ops = pendingPreviewE2eeSyncOps.values
        pendingPreviewE2eeSyncOps.removeAll()
        for op in ops {
            homeSocket.sendE2ee(op)
        }
    }

    internal func decryptLastPreview(for target: String, preview: LastNotePreview?) {
        guard let preview, let env = preview.e2ee else {
            decryptedLastPreviews.removeValue(forKey: target)
            return
        }
        guard let engine = homeE2ee else { return }
        let iv = (env["iv_b64"]?.value as? String) ?? ""
        if let existing = decryptedLastPreviews[target], existing.noteID == preview.id, existing.iv == iv {
            return
        }
        let rawEnv = env.mapValues(\.value)
        guard let res = try? engine.decryptEnvelope(
            isDM: true,
            target: target,
            senderID: preview.from,
            envelope: rawEnv,
            msgID: preview.id,
            isLive: false,
            isEdit: false
        ) else { return }
        if let syncOp = res.syncOp {
            let rawOp = syncOp.mapValues(\.value)
            if homeConnected {
                homeSocket.sendE2ee(rawOp)
            } else {
                let scope = (rawOp["scope"] as? String) ?? target
                pendingPreviewE2eeSyncOps[scope] = rawOp
            }
        }
        if res.ok {
            let classified = classifyDecryptedPreview(text: res.text ?? "", attachmentMimes: res.attachments.map(\.mime))
            decryptedLastPreviews[target] = (noteID: preview.id, iv: iv, text: classified.text, kind: classified.kind, fileCount: classified.fileCount)
        } else {
            decryptedLastPreviews.removeValue(forKey: target)
        }
    }

    internal func decryptAllLastPreviews() {
        guard let engine = homeE2ee else { return }
        var next = decryptedLastPreviews
        let activeTargets = Set(friends.map(\.id) + groups.map(\.id))
        for k in Array(next.keys) where !activeTargets.contains(k) {
            next.removeValue(forKey: k)
        }
        let pairs: [(String, LastNotePreview?)] =
            friends.map { ($0.id, $0.lastPreview) }
            + groups.map { ($0.id, $0.lastPreview) }
        for (target, preview) in pairs {
            guard let preview, let env = preview.e2ee else {
                next.removeValue(forKey: target)
                continue
            }
            let iv = (env["iv_b64"]?.value as? String) ?? ""
            if let existing = next[target], existing.noteID == preview.id, existing.iv == iv {
                continue
            }
            let rawEnv = env.mapValues(\.value)
            if let res = try? engine.decryptEnvelope(
                isDM: true,
                target: target,
                senderID: preview.from,
                envelope: rawEnv,
                msgID: preview.id,
                isLive: false,
                isEdit: false
            ) {
                if let syncOp = res.syncOp {
                    let rawOp = syncOp.mapValues(\.value)
                    if homeConnected {
                        homeSocket.sendE2ee(rawOp)
                    } else {
                        let scope = (rawOp["scope"] as? String) ?? target
                        pendingPreviewE2eeSyncOps[scope] = rawOp
                    }
                }
                if res.ok {
                    let classified = classifyDecryptedPreview(text: res.text ?? "", attachmentMimes: res.attachments.map(\.mime))
                    next[target] = (noteID: preview.id, iv: iv, text: classified.text, kind: classified.kind, fileCount: classified.fileCount)
                } else {
                    next.removeValue(forKey: target)
                }
            }
        }
        decryptedLastPreviews = next
    }

    private func previewFromNote(_ note: DirectNote, decryptedItem item: ChatItem) -> LastNotePreview {
        let trimmed = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let singleLine = trimmed
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let kind: String
        var textOut = ""
        var fileCount: Int? = nil
        if note.e2ee != nil {
            kind = "e2ee"
        } else if note.wizz == true {
            kind = "wizz"
        } else if note.call == true {
            kind = note.callMissed == true ? "call_missed" : "call"
        } else if note.system == true {
            kind = "system"
            textOut = String(singleLine.prefix(140))
        } else if MessageLinks.gif(in: trimmed) != nil {
            kind = "gif"
        } else if !singleLine.isEmpty {
            kind = "text"
            textOut = String(singleLine.prefix(140))
        } else if let first = item.files.first {
            fileCount = item.files.count
            if first.type.hasPrefix("image/") { kind = "image" }
            else if first.type.hasPrefix("video/") { kind = "video" }
            else if first.type.hasPrefix("audio/") { kind = "audio" }
            else { kind = "file" }
        } else {
            kind = "text"
        }
        let authorName = note.persona?.name?.isEmpty == false ? note.persona?.name : memberName(for: note.from)
        let envDict = (note.e2ee?.value as? [String: Any])?.mapValues(AnyCodable.init)
        return LastNotePreview(
            id: note.id,
            from: note.from,
            fromName: authorName,
            text: textOut,
            at: note.at,
            kind: kind,
            fileCount: fileCount,
            callDurationSec: note.callDurationSec,
            e2ee: envDict
        )
    }

    private func previewFromChatItem(_ item: ChatItem) -> LastNotePreview {
        let trimmed = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let singleLine = trimmed
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let kind: String
        var textOut = ""
        var fileCount: Int? = nil
        if item.isEncrypted || item.e2eeEnvelope != nil {
            kind = "e2ee"
        } else if item.isWizz {
            kind = "wizz"
        } else if item.isCall {
            kind = item.callMissed ? "call_missed" : "call"
        } else if item.isSystem {
            kind = "system"
            textOut = String(singleLine.prefix(140))
        } else if MessageLinks.gif(in: trimmed) != nil {
            kind = "gif"
        } else if !singleLine.isEmpty {
            kind = "text"
            textOut = String(singleLine.prefix(140))
        } else if let first = item.files.first {
            fileCount = item.files.count
            if first.type.hasPrefix("image/") { kind = "image" }
            else if first.type.hasPrefix("video/") { kind = "video" }
            else if first.type.hasPrefix("audio/") { kind = "audio" }
            else { kind = "file" }
        } else {
            kind = "text"
        }
        return LastNotePreview(
            id: item.id,
            from: item.authorID,
            fromName: item.persona?.name?.isEmpty == false ? item.persona?.name : item.authorName,
            text: textOut,
            at: item.at,
            kind: kind,
            fileCount: fileCount,
            callDurationSec: item.callDurationSec,
            e2ee: item.e2eeEnvelope
        )
    }

    public func isDmPinned(_ id: String) -> Bool { dmPrefs[id]?.pinned == true }
    public func isDmMuted(_ id: String) -> Bool { dmPrefs[id]?.isMutedNow() == true }

    public func toggleDmPin(_ id: String) {
        let nextPinned = !isDmPinned(id)
        var pref = dmPrefs[id] ?? DmPref(with: id)
        pref.pinned = nextPinned ? true : nil
        if nextPinned { pref.hidden = nil }
        if pref.isEmpty { dmPrefs.removeValue(forKey: id) } else { dmPrefs[id] = pref }
        homeSocket.setDmPref(with: id, pinned: nextPinned)
        persistHomeSnapshot()
    }

    public func toggleDmMute(_ id: String) {
        let nextMuted = !isDmMuted(id)
        var pref = dmPrefs[id] ?? DmPref(with: id)
        pref.muted = nextMuted ? true : nil
        pref.mutedUntil = nil
        if pref.isEmpty { dmPrefs.removeValue(forKey: id) } else { dmPrefs[id] = pref }
        homeSocket.setDmPref(with: id, muted: nextMuted, clearMutedUntil: !nextMuted)
        persistHomeSnapshot()
    }

    public func toggleDmRead(_ id: String) {
        let currentUnread = friends.first(where: { $0.id == id })?.unread
            ?? groups.first(where: { $0.id == id })?.unread
            ?? 0
        if currentUnread > 0 {
            if let idx = friends.firstIndex(where: { $0.id == id }) { friends[idx].unread = 0 }
            if let idx = groups.firstIndex(where: { $0.id == id }) { groups[idx].unread = 0 }
            homeSocket.markRead(with: id)
            push.clearNotifications(matchingKey: "dm:\(id)")
            if id.hasPrefix("g:") { push.clearNotifications(matchingKey: "group:\(id)") }
            updateAppBadge()
            persistHomeSnapshot()
        } else {
            homeSocket.markUnread(with: id)
        }
    }

    private func redecryptAllChannelMessages() {
        var updated: [String: [ChatItem]] = [:]
        for (chID, list) in channelMessages {
            updated[chID] = list.map { decryptChatItem($0, isDM: false, target: chID) }
        }
        channelMessages = updated
    }

    public func translateMessage(key: String, text: String, isEncrypted: Bool = false) async {
        if isEncrypted {
            showToast(translationSealed)
            return
        }
        if translations[key] != nil {
            translations.removeValue(forKey: key)
            return
        }
        let target = translateTarget
        do {
            let reply = try await api.translate(text: text, targetLang: target.code)
            // The language changed or the translation was turned off meanwhile: this answer is no longer the one asked for.
            guard translateOn, target == translateTarget else { return }
            if !reply.text.isEmpty {
                translations[key] = reply.text
            }
        } catch {
            showToast((error as? TranslateRefusal).map { translateRefused($0) } ?? error.localizedDescription)
        }
    }

    // MARK: - Voice Shortcuts

    public func joinVoiceChannel(_ channel: Channel) {
        if isInRoom(channel.id, at: activeServerURL) { return showVoiceStage = true }
        let localID = myMemberID.isEmpty ? myAccountID : myMemberID
        Task {
            await voice.join(
                isHome: false,
                serverURL: activeServerURL,
                serverName: serverInfo.name,
                targetID: channel.id,
                label: channel.name,
                localIdentity: localID,
                startMuted: channel.muteOnJoin == true,
                preferSpeaker: store.speakerDefault
            )
        }
    }

    public func startDMCall(targetID: String, title: String) {
        lookedRoom = nil
        let localID = myAccountID
        Task {
            await voice.join(
                isHome: true,
                serverURL: api.frontURL,
                serverName: "Rooftop",
                targetID: targetID,
                label: title,
                localIdentity: localID,
                startMuted: false,
                preferSpeaker: store.speakerDefault
            )
        }
    }

    public func acceptIncomingRing() {
        guard let ring = incomingRing else { return }
        incomingRing = nil
        startDMCall(targetID: ring.withID, title: ring.callerName)
    }

    public func declineIncomingRing() {
        guard let ring = incomingRing else { return }
        incomingRing = nil
        homeSocket.declineCall(with: ring.withID)
    }

    // MARK: - Profile, Drops & Feedback

    public func setPresence(status: PresenceStatus) {
        myStatus = status
        homeSocket.setPresence(status: status)
    }

    public func updateChatStyleView(_ view: ChatStyleView) {
        chatStyleView = view
        store.chatStyleView = view
        chooseLook(AccountPrefs(chatStyleView: view.rawValue))
    }

    public func activeUserProfile() -> UserProfile {
        if let existing = myProfiles.first(where: { $0.id == RooftopChatStyleEngine.defaultProfileID }) ?? myProfiles.first {
            return existing
        }
        return UserProfile(
            id: RooftopChatStyleEngine.defaultProfileID,
            isDefault: true,
            name: myDisplayName.isEmpty ? (myHandle ?? "Rooftop") : myDisplayName,
            avatar: myAvatar,
            mood: myMood.isEmpty ? nil : myMood,
            color: RooftopChatStyleEngine.bannerColor(myProfileColor ?? myColor),
            style: myStyle
        )
    }

    public func buildOutgoingPersona() -> MessagePersona? {
        let prof = activeUserProfile()
        let realHandle = (myHandle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let name = (prof.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveName = name.isEmpty ? realHandle : name
        guard !effectiveName.isEmpty else { return nil }
        let cleanedStyle = RooftopChatStyleEngine.cleanChatStyle(prof.style ?? myStyle)
        let color = RooftopChatStyleEngine.bannerColor(prof.color ?? myProfileColor)
        let customized = (!realHandle.isEmpty && effectiveName != realHandle)
            || cleanedStyle != nil
            || color != RooftopChatStyleEngine.bannerDefault
        guard customized else { return nil }
        return MessagePersona(
            id: prof.id ?? RooftopChatStyleEngine.defaultProfileID,
            name: effectiveName,
            handle: realHandle.isEmpty ? nil : realHandle,
            avatar: prof.avatar ?? myAvatar,
            color: color,
            style: cleanedStyle
        )
    }

    public func updateChatStyle(color: String? = nil, style: ChatStyle? = nil, clearStyle: Bool = false) {
        var current = activeUserProfile()
        let nextColor = color.map { RooftopChatStyleEngine.bannerColor($0) }
            ?? RooftopChatStyleEngine.bannerColor(current.color ?? myProfileColor)
        let nextStyle: ChatStyle?
        if clearStyle {
            nextStyle = nil
        } else if let style {
            nextStyle = RooftopChatStyleEngine.cleanChatStyle(style)
        } else {
            nextStyle = RooftopChatStyleEngine.cleanChatStyle(current.style ?? myStyle)
        }
        current.color = nextColor
        current.style = nextStyle
        myColor = nextColor
        myProfileColor = nextColor
        myStyle = nextStyle
        let rest = myProfiles.filter { $0.id != current.id }
        myProfiles = [current] + rest
        homeSocket.saveProfileStyle(
            id: current.id ?? RooftopChatStyleEngine.defaultProfileID,
            color: color != nil ? nextColor : nil,
            style: (!clearStyle && style != nil) ? nextStyle : nil,
            clearStyle: clearStyle || (style != nil && nextStyle == nil)
        )
    }

    public func openLootCrate(_ crate: LootCrate) {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        openedCrate = nil
        homeSocket.openLootCrate(id: crate.id)
    }

    public func toggleBadgeEquipped(_ badge: OwnedBadge) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        homeSocket.equipBadge(id: badge.id, equipped: !badge.equipped)
    }

    public var currentFeedbackViewName: String {
        if showVoiceStage, let sess = voice.session {
            return "voice:\(sess.isHome ? "dm" : "channel")"
        }
        if let chat = activeChat {
            switch chat {
            case .channel: return "chat:channel"
            case .direct(_, _, let isGroup): return isGroup ? "chat:group" : "chat:dm"
            }
        }
        switch selectedTab {
        case .home: return "home"
        case .servers: return "servers:\(selectedSpaceSlug)"
        case .messages: return "messages"
        case .profile: return "profile"
        }
    }

    public var currentScreenSizeLabel: String {
        let bounds = UIScreen.main.bounds
        let scale = Int(UIScreen.main.scale)
        return "\(Int(bounds.width))x\(Int(bounds.height))@\(scale)x"
    }

    public var feedbackDiagnosticsSummary: String {
        let sys = UIDevice.current.systemVersion
        let model = UIDevice.current.model
        let voiceState = voice.session.map { $0.connected ? "connected(\($0.e2eeStatus.rawValue))" : "connecting" } ?? "idle"
        return [
            "app=rooftop-ios-native",
            "version=\(RooftopConfig.appVersionString)",
            "os=iOS \(sys) device=\(model)",
            "screen=\(currentScreenSizeLabel) lang=\(lang.rawValue) font=\(Int((fontScale * 100).rounded()))%",
            "view=\(currentFeedbackViewName) homeWs=\(homeConnected ? "up" : "down") placeWs=\(serverConnected ? "up" : "down")",
            "voice=\(voiceState) push=\(push.authStatus.rawValue) callkit=\(CallKitManager.shared.callKitEnabled ? "on" : "off")",
        ].joined(separator: "\n")
    }

    public func openFeedbackWithSnapshot(reuseExisting: Bool = false) {
        if !reuseExisting || pendingFeedbackScreenshotData == nil {
            if let raw = captureCurrentWindowJPEGData() {
                pendingFeedbackScreenshotData = raw
                pendingFeedbackScreenshot = "data:image/jpeg;base64," + raw.base64EncodedString()
            }
        }
        // One window of feedback for the whole app, never over the page of a call: that one closes with the call.
        Task { [weak self] in
            await self?.checkForAppUpdate(minInterval: AppUpdatePolicy.feedbackCheckIntervalSeconds)
        }
        feedbackAfterVoiceStage = showVoiceStage
        if showVoiceStage { showVoiceStage = false } else { showFeedback = true }
    }

    // MARK: - Store Update Checks

    public var appUpdateStatus: AppUpdateStatus {
        AppUpdatePolicy.evaluate(
            currentVersion: AppUpdatePolicy.parseVersionInteger(RooftopConfig.appVersionString),
            channel: updateChannelOverrideForTesting ?? AppDistributionChannel.detect(),
            remote: remoteStoreVersion,
            now: updateNowForTesting ?? Date(),
            isInVoiceOrCall: voice.session != nil || incomingRing != nil,
            lastDismissedAt: updateBannerDismissedAt,
            firstSeenLatestVersion: store.updateFirstSeenVersion,
            firstSeenLatestAt: store.updateFirstSeenAt
        )
    }

    public func checkForAppUpdate(
        force: Bool = false,
        minInterval: TimeInterval = AppUpdatePolicy.checkIntervalSeconds
    ) async {
        let channel = updateChannelOverrideForTesting ?? AppDistributionChannel.detect()
        guard channel == .appStore else { return }
        let now = updateNowForTesting ?? Date()
        if !force, let last = store.updateLastCheckedAt, now.timeIntervalSince(last) < minInterval {
            return
        }
        store.updateLastCheckedAt = now
        guard let info = await AppUpdatePolicy.fetchLatest() else { return }
        let current = AppUpdatePolicy.parseVersionInteger(RooftopConfig.appVersionString)
        if info.latest > current {
            // Anchor the grace timer to the first time this install became outdated;
            // never reset `updateFirstSeenAt` when rapid releases advance `info.latest`.
            if store.updateFirstSeenAt == nil || store.updateFirstSeenVersion <= current {
                store.updateFirstSeenVersion = info.latest
                store.updateFirstSeenAt = now
            }
        } else if info.latest > 0 {
            store.updateFirstSeenVersion = 0
            store.updateFirstSeenAt = nil
        }
        remoteStoreVersion = info
    }

    public func dismissAppUpdateBanner() {
        let now = updateNowForTesting ?? Date()
        store.updateDismissedAt = now
        updateBannerDismissedAt = now
    }

    public func openAppStoreForUpdate() {
        AppUpdatePolicy.openAppStore()
    }

    private var feedbackAfterVoiceStage = false

    /// The page of the call is gone, not the call: what waited for its place opens.
    func voiceStageClosed() {
        if feedbackAfterVoiceStage {
            feedbackAfterVoiceStage = false
            showFeedback = true
        } else {
            checkPendingShareIntake()
        }
    }

    /// The call as it was before the dictation.
    private var dictationRoomSnapshot: ActiveVoiceSession?

    /// Isolates any active voice room while dictating feedback, restoring exact prior mute/deafen state on stop. The
    /// microphone only opens again in that same call: in another one, taken or moved to meanwhile, it stays as it is.
    public func setFeedbackDictationIsolated(_ active: Bool) async -> Bool {
        if active {
            guard let current = voice.session else { return false }
            if dictationRoomSnapshot == nil {
                dictationRoomSnapshot = current
            }
            if !current.deafened {
                await voice.setDeafened(true)
            } else if !current.muted {
                await voice.setMuted(true)
            }
            return true
        }
        guard let prev = dictationRoomSnapshot else { return false }
        dictationRoomSnapshot = nil
        // Moved to another room meanwhile, the call took our silence with it: one hears again there, still muted.
        if !prev.deafened, voice.session?.deafened == true {
            await voice.setDeafened(false)
        }
        if !prev.muted, prev.still(voice.session) != nil {
            await voice.setMuted(false)
        }
        return false
    }

    public func transcribeFeedbackAudio(wavData: Data, live: Bool) async -> (status: Int, body: Data) {
        await api.transcribeFeedbackAudio(wavData: wavData, lang: l10n.lang.rawValue, live: live)
    }

    private let feedbackQueue = FeedbackQueue()
    private var feedbackDelivery: Task<Void, Never>?
    private var feedbackRetry: Task<Void, Never>?
    private var feedbackAttempt = 0
    private var feedbackID = UUID().uuidString

    private func deliverFeedback(_ item: PendingFeedback) async throws {
        try await api.sendFeedback(id: item.id, text: item.text, shotsDataURLs: item.shots,
                                   videoDataURL: item.video, spoken: item.spoken, viewName: item.view,
                                   size: item.size, diagnostics: item.diagnostics)
    }

    private func retryFeedbackLater() {
        feedbackRetry?.cancel()
        let seconds = PendingFeedback.retrySeconds(feedbackAttempt)
        feedbackAttempt = min(feedbackAttempt + 1, 6)
        feedbackRetry = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: seconds * 1_000_000_000) } catch { return }
            self?.resumeFeedback()
        }
    }

    private func resumeFeedback() {
        let owner = accountInUse
        guard !owner.isEmpty, homeConnected, !isAppInBackground, feedbackDelivery == nil else { return }
        feedbackRetry?.cancel()
        feedbackDelivery = Task { @MainActor in
            defer { if !Task.isCancelled { feedbackDelivery = nil } }
            do {
                while !Task.isCancelled, homeConnected, !isAppInBackground,
                      owner == accountInUse {
                    guard let item = try await feedbackQueue.next(owner: owner) else { feedbackAttempt = 0; return }
                    guard !Task.isCancelled, owner == accountInUse else { return }
                    let message: String
                    do {
                        try await deliverFeedback(item)
                        message = l10n.t("Feedback envoyé, merci !", "Feedback sent, thank you!")
                    } catch {
                        guard !Task.isCancelled, owner == accountInUse else { return }
                        if PendingFeedback.retry(error) { retryFeedbackLater(); return }
                        message = error.localizedDescription
                    }
                    guard !Task.isCancelled, owner == accountInUse else { return }
                    try await feedbackQueue.remove(item)
                    feedbackAttempt = 0
                    showToast(message)
                }
            } catch {
                if !Task.isCancelled { retryFeedbackLater() }
            }
        }
    }

    public func submitFeedback(
        text: String,
        category: String = "",
        shotsData: [Data],
        videoDataURL: String? = nil,
        spoken: Bool = false,
        includeDiagnostics: Bool = true
    ) async throws {
        let shots = shotsData.prefix(6).map { "data:image/jpeg;base64," + $0.base64EncodedString() }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveText = trimmed.isEmpty ? (videoDataURL != nil ? "Video feedback" : "Screenshot feedback") : trimmed
        let body = category.isEmpty ? effectiveText : "[\(category)] \(effectiveText)"
        let item = PendingFeedback(owner: accountInUse, id: feedbackID, text: body, shots: shots,
                                   video: videoDataURL, spoken: spoken, view: currentFeedbackViewName,
                                   size: currentScreenSizeLabel, diagnostics: includeDiagnostics ? feedbackDiagnosticsSummary : "")
        var queued = false
        do {
            if network.currentPath.status == .unsatisfied { throw URLError(.notConnectedToInternet) }
            try await deliverFeedback(item)
        } catch {
            guard item.id == feedbackID, !item.owner.isEmpty, item.owner == accountInUse,
                  PendingFeedback.retry(error) else { throw error }
            try await feedbackQueue.save(item)
            queued = true
            retryFeedbackLater()
        }
        guard item.id == feedbackID, item.owner == accountInUse else { throw RooftopAPIError.authChanged }
        feedbackID = UUID().uuidString
        store.feedbackDraft = ""
        pendingFeedbackScreenshotData = nil
        pendingFeedbackScreenshot = nil
        showToast(queued ? l10n.feedbackQueued : l10n.t("Feedback envoyé, merci !", "Feedback sent, thank you!"))
    }

    public func loadAccountDevices() async {
        guard account.signedIn else { return }
        do {
            accountDevices = try await api.listDevices()
        } catch {
            api.reportError(whereTag: "ios_api_http", error: error, context: "list_devices")
        }
    }

    public func renameDevice(id: String, label: String) async {
        let clean = String(label.trimmingCharacters(in: .whitespacesAndNewlines).prefix(32))
        do {
            try await api.renameDevice(id: id, label: clean)
            if let i = accountDevices.firstIndex(where: { $0.id == id }) { accountDevices[i].label = clean }
        } catch {
            api.reportError(whereTag: "ios_api_http", error: error, context: "rename_device")
            showToast(l10n.t("La modification n'a pas pu être enregistrée.", "The change could not be saved."))
        }
    }

    public func revokeOtherDevices() async {
        do {
            try await api.revokeOtherDevices()
            homeSocket.kickOtherDevices()
            accountDevices.removeAll { $0.current != true }
            showToast(l10n.t("Appareils déconnectés", "Devices disconnected"))
        } catch {
            api.reportError(whereTag: "ios_api_http", error: error, context: "revoke_other_devices")
            showToast(error.localizedDescription)
        }
    }

    public func revokeDevice(id: String) async {
        do {
            try await api.revokeDevice(id: id)
            homeSocket.kickDevice(id: id)
            devices.removeAll { $0.id == id }
            accountDevices.removeAll { $0.id == id }
            showToast(l10n.t("Appareil déconnecté", "Device disconnected"))
        } catch {
            api.reportError(whereTag: "ios_api_http", error: error, context: "revoke_device")
            showToast(error.localizedDescription)
        }
    }

    public func roleColorHex(for member: Member?) -> String? {
        guard let member else { return nil }
        if let rids = member.roleIds, !rids.isEmpty {
            let set = Set(rids)
            if let topRole = roles.first(where: { set.contains($0.id) && !$0.color.isEmpty }) {
                return topRole.color
            }
        }
        return member.color
    }

    public func syncWidgetSnapshot() {
        guard account.signedIn else {
            WidgetSnapshotStore.clear()
            return
        }
        let online = friends
            .filter { $0.online && $0.effectiveStatus != "offline" }
            .prefix(6)
            .map { f in
                WidgetFriendSummary(
                    id: f.id,
                    name: f.displayName?.isEmpty == false ? f.displayName! : f.name,
                    status: f.effectiveStatus,
                    colorHex: f.color,
                    roomLabel: f.whereInfo?.room
                )
            }
        let live = catchup.items
            .filter { $0.liveCount > 0 }
            .prefix(4)
            .map { item in
                WidgetLiveRoomSummary(
                    serverSlug: item.serverSlug,
                    serverName: item.serverName,
                    channelId: item.channelId,
                    channelName: item.channelName,
                    memberNames: item.liveMembers.map(\.name)
                )
            }
        WidgetSnapshotStore.save(RooftopWidgetSnapshot(
            signedIn: true,
            myName: account.name ?? "",
            unreadCount: totalUnreadDMs + totalUnreadChannels,
            onlineFriends: Array(online),
            liveRooms: Array(live),
            updatedAt: Date()
        ))
    }

    public func showToast(_ text: String, retry: (() -> Void)? = nil) {
        toastTask?.cancel()
        toastMessage = text
        toastRetry = retry
        toastTask = Task { [weak self] in
            // Long enough to read it.
            try? await Task.sleep(nanoseconds: UInt64(max(retry == nil ? 2.8 : 10, Double(text.count) / 18) * 1_000_000_000))
            await MainActor.run {
                if self?.toastMessage == text { self?.toastMessage = nil }
            }
        }
    }

    func retryFromToast() {
        let retry = toastRetry
        toastMessage = nil
        toastRetry = nil
        retry?()
    }

    // MARK: - Helpers & Event Wiring

    public func memberName(for id: String) -> String {
        if id == myMemberID || id == myAccountID {
            return myHandle ?? "Me"
        }
        if let m = members.first(where: { $0.id == id }) { return m.name }
        if let f = friends.first(where: { $0.id == id }) { return f.name }
        if let gp = groups.lazy.flatMap(\.people).first(where: { $0.id == id }) { return gp.name }
        if let req = dmRequests.first(where: { $0.from == id }) { return req.name }
        if id == RooftopConfig.supportBotID { return "Support Rooftop" }
        // Nobody knows this account (they left the group): never its id.
        return l10n.t("Membre", "Member")
    }

    /// Resolve a chat message author's live avatar, display color, and official badge across DMs, groups,
    /// and server channels, matching Web `lineAuthor` parity (default-profile personas inherit the live
    /// account avatar; RP alt personas with non-default `id` never leak the real account avatar).
    public func resolveChatAuthor(
        authorID: String,
        persona: MessagePersona?,
        isHome: Bool,
        dmTargetID: String? = nil,
        webhook: WebhookMeta? = nil
    ) -> ResolvedChatAuthor {
        if let webhook {
            let whAvatar = webhook.avatar?.trimmingCharacters(in: .whitespacesAndNewlines)
            let whColor = webhook.color?.trimmingCharacters(in: .whitespacesAndNewlines)
            return ResolvedChatAuthor(
                avatarID: (whAvatar?.isEmpty == false) ? whAvatar : nil,
                colorHex: (whColor?.isEmpty == false) ? whColor : nil,
                isOfficial: false
            )
        }

        let liveAvatar: String?
        let liveColor: String?
        let liveOfficial: Bool

        if isHome {
            if (!myAccountID.isEmpty && authorID == myAccountID) || (!myMemberID.isEmpty && authorID == myMemberID) {
                liveAvatar = myAvatar
                liveColor = myProfileColor
                liveOfficial = false
            } else if let f = friends.first(where: { $0.id == authorID }) {
                liveAvatar = f.avatar
                liveColor = f.color
                liveOfficial = (f.official == true) || (f.id == RooftopConfig.supportBotID)
            } else if let dmTargetID,
                      let g = groups.first(where: { $0.id == dmTargetID }),
                      let gp = g.people.first(where: { $0.id == authorID }) {
                liveAvatar = gp.avatar
                liveColor = nil
                liveOfficial = (authorID == RooftopConfig.supportBotID)
            } else if let gp = groups.lazy.flatMap(\.people).first(where: { $0.id == authorID }) {
                liveAvatar = gp.avatar
                liveColor = nil
                liveOfficial = (authorID == RooftopConfig.supportBotID)
            } else if let req = dmRequests.first(where: { $0.from == authorID }) {
                liveAvatar = req.avatar
                liveColor = nil
                liveOfficial = (authorID == RooftopConfig.supportBotID)
            } else {
                liveAvatar = nil
                liveColor = nil
                liveOfficial = (authorID == RooftopConfig.supportBotID)
            }
        } else {
            let m = member(for: authorID)
            liveAvatar = m?.avatar
            liveColor = roleColorHex(for: m) ?? m?.color
            liveOfficial = false
        }

        let isDefaultOrPlain = (persona == nil) || (persona?.id == nil) || (persona?.id == "default")
        let personaAvatar = persona?.avatar?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedAvatar: String?
        if let pAv = personaAvatar, !pAv.isEmpty {
            resolvedAvatar = pAv
        } else if isDefaultOrPlain {
            resolvedAvatar = liveAvatar
        } else {
            resolvedAvatar = nil
        }

        let personaColor = persona?.color?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedColor = (personaColor?.isEmpty == false) ? personaColor : liveColor
        return ResolvedChatAuthor(
            avatarID: resolvedAvatar,
            colorHex: resolvedColor,
            isOfficial: liveOfficial && isDefaultOrPlain
        )
    }

    public func member(for id: String) -> Member? {
        members.first(where: { $0.id == id })
    }

    public func voiceMembers(in channelID: String) -> [Member] {
        members.filter { $0.voice?.channel == channelID }
    }

    private func clearLocalUnread(for targetID: String) {
        if let idx = friends.firstIndex(where: { $0.id == targetID }) {
            friends[idx].unread = 0
        }
        if let idx = groups.firstIndex(where: { $0.id == targetID }) {
            groups[idx].unread = 0
        }
    }

    func updateAppBadge() {
        // SOTA signal-to-noise rule: red numeric badges count DMs and server @mentions only (never ordinary chatter).
        let total = totalUnreadDMs + totalServerMentions
        push.setBadge(total)
        syncWidgetSnapshot()
    }

    public func registerPushIfReady() {
        PushManager.saveFrontURL(api.frontURL)
        guard homeConnected, let payload = push.registrationPayload() else { return }
        homeSocket.registerPushDevice(
            token: payload.token,
            keyBase64: payload.keyBase64,
            lang: lang.rawValue,
            showText: store.pushShowText,
            sandbox: payload.sandbox,
            voipToken: payload.voipToken
        )
    }

    private func wirePushCallbacks() {
        push.onTokenUpdated = { [weak self] token, keyB64, sandbox, voipToken in
            Task { @MainActor in
                guard let self, self.homeConnected else { return }
                PushManager.saveFrontURL(self.api.frontURL)
                self.homeSocket.registerPushDevice(
                    token: token,
                    keyBase64: keyB64,
                    lang: self.lang.rawValue,
                    showText: self.store.pushShowText,
                    sandbox: sandbox,
                    voipToken: voipToken
                )
            }
        }
        push.onOpenKey = { [weak self] key in
            Task { @MainActor in
                self?.openPushKey(key)
            }
        }
        push.onQuickReply = { [weak self] reply in
            Task { @MainActor in
                self?.courier.add(reply)
            }
        }
        push.onMarkRead = { [weak self] key in
            Task { @MainActor in
                self?.handlePushMarkRead(key: key)
            }
        }
        push.onFriendAction = { [weak self] userID, accept in
            Task { @MainActor in
                if accept {
                    self?.homeSocket.acceptFriend(id: userID)
                } else {
                    self?.homeSocket.removeFriend(id: userID)
                }
            }
        }
    }

    private func handlePushMarkRead(key: String) {
        if key.hasPrefix("dm:") {
            let id = String(key.dropFirst(3))
            homeSocket.markRead(with: id)
            clearLocalUnread(for: id)
            updateAppBadge()
        }
    }

    public struct PendingJumpTarget: Equatable {
        public let key: String
        public let messageID: Int64
        public init(key: String, messageID: Int64) {
            self.key = key
            self.messageID = messageID
        }
    }

    public enum ParsedPushRoute: Equatable {
        case dm(targetID: String)
        case call(targetID: String)
        case room(channelID: String, rawBase: String?, messageID: Int64? = nil)
        case friendVoice(rawBase: String, roomID: String)
        case friendRequests
        case whatsNew
        case messagesHome
    }

    public static func parsePushRoute(_ rawKey: String) -> ParsedPushRoute? {
        let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return nil }
        if key == "update" { return .whatsNew }
        if key == "test" || key == "fallback" { return .messagesHome }
        if key.hasPrefix("ask:") { return .friendRequests }
        if key.hasPrefix("dm:") {
            let id = String(key.dropFirst(3)).trimmingCharacters(in: .whitespacesAndNewlines)
            return id.isEmpty ? nil : .dm(targetID: id)
        }
        if key.hasPrefix("group:") {
            let id = String(key.dropFirst(6)).trimmingCharacters(in: .whitespacesAndNewlines)
            return id.isEmpty ? nil : .dm(targetID: id)
        }
        if key.hasPrefix("friend:") {
            let id = String(key.dropFirst(7)).trimmingCharacters(in: .whitespacesAndNewlines)
            return id.isEmpty ? .messagesHome : .dm(targetID: id)
        }
        if key.hasPrefix("call:") {
            let id = String(key.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
            return id.isEmpty ? nil : .call(targetID: id)
        }
        if key.hasPrefix("room:") || key.hasPrefix("msg:") {
            let rest = key.hasPrefix("room:") ? String(key.dropFirst(5)) : String(key.dropFirst(4))
            if let sep = rest.firstIndex(of: ":") {
                let chID = String(rest[..<sep]).trimmingCharacters(in: .whitespacesAndNewlines)
                let base = String(rest[rest.index(after: sep)...]).trimmingCharacters(in: .whitespacesAndNewlines)
                return chID.isEmpty ? nil : .room(channelID: chID, rawBase: base.isEmpty ? nil : base)
            }
            let chID = rest.trimmingCharacters(in: .whitespacesAndNewlines)
            return chID.isEmpty ? nil : .room(channelID: chID, rawBase: nil)
        }
        if key.hasPrefix("tag:") {
            // `tag:<channel>:<msg>:<base>` or collapsed `tag:<channel>:<base>`
            let rest = String(key.dropFirst(4))
            guard let firstSep = rest.firstIndex(of: ":") else { return nil }
            let chID = String(rest[..<firstSep]).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !chID.isEmpty else { return nil }
            let tail = String(rest[rest.index(after: firstSep)...])
            if tail.hasPrefix("http://") || tail.hasPrefix("https://") {
                return .room(channelID: chID, rawBase: tail.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            if let secondSep = tail.firstIndex(of: ":") {
                let msgPart = String(tail[..<secondSep]).trimmingCharacters(in: .whitespacesAndNewlines)
                let msgID = Int64(msgPart).flatMap { $0 > 0 ? $0 : nil }
                let base = String(tail[tail.index(after: secondSep)...]).trimmingCharacters(in: .whitespacesAndNewlines)
                return .room(channelID: chID, rawBase: base.isEmpty ? nil : base, messageID: msgID)
            }
            return .room(channelID: chID, rawBase: nil)
        }
        if key.hasPrefix("at:") {
            let chID = String(key.dropFirst(3)).split(separator: ":").first.map(String.init) ?? ""
            return chID.isEmpty ? nil : .room(channelID: chID, rawBase: nil)
        }
        if key.hasPrefix("friendvoice:") {
            let parts = String(key.dropFirst("friendvoice:".count)).split(separator: "|", omittingEmptySubsequences: false)
            if parts.count >= 3 {
                let base = String(parts[1]).trimmingCharacters(in: .whitespacesAndNewlines)
                let roomID = String(parts[2]).trimmingCharacters(in: .whitespacesAndNewlines)
                if !base.isEmpty && !roomID.isEmpty {
                    return .friendVoice(rawBase: base, roomID: roomID)
                }
            }
        }
        return nil
    }

    private var shownOrDefaultSlug: String {
        selectedSpaceSlug.isEmpty ? defaultServer() ?? AddServer.official : selectedSpaceSlug
    }

    private func resolvePushSpaceSlug(rawBase: String?) -> (slug: String, serverURL: String) {
        let clean = (rawBase ?? "").trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if clean.isEmpty {
            let fallbackSlug = shownOrDefaultSlug
            let fallbackURL = activeServerURL.isEmpty ? RooftopConfig.spaceBaseURL(slug: fallbackSlug, frontURL: api.frontURL) : activeServerURL
            return (fallbackSlug, fallbackURL)
        }
        if let hit = spaces.first(where: { sp in
            let spURL = RooftopConfig.spaceBaseURL(slug: sp.slug, frontURL: api.frontURL).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            return spURL.caseInsensitiveCompare(clean) == .orderedSame
                || sp.slug.caseInsensitiveCompare(clean) == .orderedSame
                || clean.lowercased().contains("://\(sp.slug.lowercased()).")
        }) {
            return (hit.slug, RooftopConfig.spaceBaseURL(slug: hit.slug, frontURL: api.frontURL))
        }
        if clean.contains("://") {
            if let regional = RooftopConfig.spaceSlug(from: clean, frontURL: api.frontURL),
               regional != "www", regional != "new" {
                return (regional, clean)
            }
            if let host = URL(string: clean)?.host?.lowercased() {
                let sub = host.split(separator: ".").first.map(String.init) ?? ""
                if !sub.isEmpty && sub != "www" && sub != "new" {
                    return (sub, clean)
                }
            }
        }
        let slug = clean.contains("/") ? shownOrDefaultSlug : clean.lowercased()
        let url = clean.contains("://") ? clean : RooftopConfig.spaceBaseURL(slug: slug, frontURL: api.frontURL)
        return (slug, url)
    }

    func openPushKey(_ key: String) {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if !homeConnected || !account.signedIn {
            push.pendingOpenKey = trimmed
            return
        }
        push.pendingOpenKey = nil
        guard let route = Self.parsePushRoute(trimmed) else { return }
        // Dismiss any modal overlays so the notification destination is immediately visible.
        showVoiceStage = false
        showFeedback = false
        showWhatsNew = false
        showE2eeVaultSheet = false

        switch route {
        case .dm(let id):
            let isGrp = groups.contains { $0.id == id } || id.hasPrefix("g:")
            let title = isGrp ? (groups.first(where: { $0.id == id })?.displayTitle ?? "Group") : memberName(for: id)
            let dest = ChatDestination.direct(targetID: id, title: title, isGroup: isGrp)
            selectedTab = .messages
            pendingChatNavigation = dest
            openChat(dest)
        case .call(let rawId):
            let id: String
            if rawId.contains("|") {
                id = rawId.split(separator: "|").map(String.init).first(where: { !$0.isEmpty && $0 != myAccountID }) ?? rawId
            } else {
                id = rawId
            }
            let isGrp = groups.contains { $0.id == id } || id.hasPrefix("g:")
            let title = isGrp ? (groups.first(where: { $0.id == id })?.displayTitle ?? "Group") : memberName(for: id)
            let dest = ChatDestination.direct(targetID: id, title: title, isGroup: isGrp)
            selectedTab = .messages
            pendingChatNavigation = dest
            openChat(dest)
        case .room(let chID, let rawBase, let msgID):
            let resolved = resolvePushSpaceSlug(rawBase: rawBase)
            selectedTab = .servers
            selectSpace(slug: resolved.slug)
            let chTitle = channels.first(where: { $0.id == chID || $0.textId == chID })?.name ?? chID
            let dest = ChatDestination.channel(serverURL: resolved.serverURL, channelID: chID, title: "#\(chTitle)")
            if let msgID, msgID > 0 {
                pendingJumpTarget = PendingJumpTarget(key: chID, messageID: msgID)
            }
            pendingChatNavigation = dest
            openChat(dest)
        case .friendVoice(let rawBase, let roomID):
            let resolved = resolvePushSpaceSlug(rawBase: rawBase)
            selectedTab = .servers
            enterServer(resolved.slug)
            let chTitle = channels.first(where: { $0.id == roomID })?.name ?? roomID
            let dest = ChatDestination.channel(serverURL: resolved.serverURL, channelID: roomID, title: "#\(chTitle)")
            pendingChatNavigation = dest
            openChat(dest)
        case .friendRequests, .messagesHome:
            selectedTab = .messages
            activeChat = nil
            pendingChatNavigation = nil
        case .whatsNew:
            showWhatsNew = true
        }
    }

    private func wireDiagnosticsAndErrorReporting() {
        let apiRef = self.api
        IosDiagnosticsReporter.shared.start(
            onReport: { [weak self] whereTag, msg in
                self?.api.reportErrorAsync(whereTag: whereTag, message: msg)
            },
            deliverReliably: { whereTag, msg in
                await apiRef.reportErrorDelivered(whereTag: whereTag, message: msg)
            }
        )
        push.onReportError = { [weak self] whereTag, msg in
            self?.api.reportErrorAsync(whereTag: whereTag, message: msg)
        }
        callKit.onReportError = { [weak self] whereTag, msg in
            self?.api.reportErrorAsync(whereTag: whereTag, message: msg)
            self?.api.reportAudioIncident(kind: whereTag, detail: msg, view: "voice")
        }
        voice.onReportError = { [weak self] whereTag, msg in
            self?.api.reportErrorAsync(whereTag: whereTag, message: msg)
        }
        voice.onReportAudioIncident = { [weak self] kind, detail, view in
            self?.api.reportAudioIncident(kind: kind, detail: detail, view: view)
        }
    }

    private static let nonFaultServerErrorCodes: Set<String> = [
        "friends", "blocked", "slow_down", "too_long", "not_found", "bad",
        "forbidden", "readonly", "banned", "banned_room", "private", "full",
        "invite_required", "kicked", "limit", "rate_limit", "taken",
        "private_room", "no_guests", "call_full", "no_media", "call_moved",
        "paused", "sound_limit", "request_pending", "request_text_only", "request_too_new",
    ]

    private func wireWatching() {
        watching.words = { [weak self] in self?.l10n ?? L10n(.en) }
        watching.send = { [weak self] op, channel, serverURL in
            self?.placeSocket.sendWatch(op, channel: channel, serverURL: serverURL) ?? false
        }
        watching.follow(voice, callKit)
    }

    private func wireVoiceCallbacks() {
        // From the start: one's entrance sound comes with the call, before its window opens.
        _ = soundbox
        voice.onSendPlaceVoice = { [weak self] serverURL, state in
            self?.placeSocket.sendVoice(state: state, serverURL: serverURL)
        }
        voice.onSendPlaceMls = { [weak self] serverURL, channel, payload in
            self?.placeSocket.sendMls(channel: channel, serverURL: serverURL, payload: payload) ?? false
        }
        voice.onSendPlaceVoiceActivity = { [weak self] serverURL in
            self?.placeSocket.sendVoiceActivity(serverURL: serverURL)
        }
        voice.onSendHomeVoice = { [weak self] target, muted, deafened, cam, screen, noClips in
            self?.homeSocket.setVoice(with: target, muted: muted, deafened: deafened, cam: cam, screen: screen, noClips: noClips)
        }
        voice.onSendHomeMls = { [weak self] target, payload in
            self?.homeSocket.sendMls(with: target, payload: payload) ?? false
        }
        voice.onRequestMedia = { [weak self] call in
            // Our seat first: the server may have given it away while the connection stood.
            self?.sayVoiceSeatAgain(call)
            if call.isHome {
                self?.homeSocket.requestMedia(with: call.targetID)
            } else {
                self?.placeSocket.sendRequestMedia(serverURL: call.serverURL)
            }
        }
        voice.onSessionEnded = { [weak self] in
            guard let self else { return }
            self.placeSocket.dropParkedVoiceConnection()
            self.showVoiceStage = false
            self.homeSocket.broadcastWhere(base: nil, room: nil)
            if self.isAppInBackground {
                self.scheduleBackgroundPark()
            }
        }
        voice.onCryptoUnavailable = { [weak self] in
            guard let self else { return }
            self.showToast(self.l10n.t(
                "Le chiffrement de l'appel n'a pas pu démarrer. Ferme et rouvre Rooftop, puis rejoins l'appel.",
                "Call encryption could not start. Close and reopen Rooftop, then join the call again."
            ))
        }
        callKit.onIncomingCallAnswered = { [weak self] callKey, callerName in
            Task { @MainActor in
                guard let self else { return }
                self.incomingRing = nil
                self.startDMCall(targetID: callKey, title: callerName)
                self.showVoiceStage = true
            }
        }
        callKit.onIncomingCallDeclined = { [weak self] callKey in
            Task { @MainActor in
                self?.incomingRing = nil
                self?.homeSocket.declineCall(with: callKey)
            }
        }
        callKit.onIncomingCallReportFailed = { [weak self] callKey, callerName in
            Task { @MainActor in
                guard let self, !callKey.isEmpty, callKey != "unknown", self.incomingRing == nil else { return }
                self.incomingRing = IncomingRing(withID: callKey, fromID: callKey, callerName: callerName)
            }
        }
    }

    /// Where we already are, said again: it never takes the call back from another device of ours.
    private func sayVoiceSeatAgain(_ call: ActiveVoiceSession) {
        let seat = call.told(noClips: !store.allowVoiceInClips)
        if call.isHome {
            homeSocket.sendAgain(seat)
        } else {
            placeSocket.sendVoice(state: seat, serverURL: call.serverURL, resume: true)
        }
    }

    private func startEventListeners() {
        homeListenerTask = Task { [weak self] in
            guard let self else { return }
            for await event in homeSocket.events {
                await MainActor.run { self.handleHomeEvent(event) }
            }
        }
        placeListenerTask = Task { [weak self] in
            guard let self else { return }
            for await event in placeSocket.events {
                await MainActor.run { self.handlePlaceEvent(event) }
            }
        }
    }

    internal func handleHomeEvent(_ event: HomeSocketEvent) {
        switch event {
        case .connected:
            homeConnected = true
        case .alive:
            // Not yet heard on this connection, the servers come with its welcome.
            if homeSession != nil { openHeldReturn() }
        case .disconnected:
            homeConnected = false
            dmsUpToDate = []
            activeDMAround.removeAll()
            pendingPlainDMOpenCount.removeAll()
            loadingNewerDMLastID.removeAll()
            homeSession = nil
            profileSaves.allSilent()
            spaceLayoutSync.disconnected()
            _ = outbox.resetSendingToQueued(serverURL: nil, isHome: true)
            courier.disconnected(home: true)
        case .revoked:
            Task { await signOut() }
        case .welcome(let w):
            dmsUpToDate = []
            ringedKeysSinceWelcome.removeAll()
            incomingRingReconcileTask?.cancel()
            incomingRingReconcileTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                guard !Task.isCancelled, let self, self.homeConnected else { return }
                self.callKit.reconcileIncomingCalls(activeKeys: self.ringedKeysSinceWelcome)
                if let ring = self.incomingRing, !self.ringedKeysSinceWelcome.contains(ring.withID) {
                    self.incomingRing = nil
                }
            }
            let wasUnknown = myAccountID.isEmpty
            myAccountID = w.me
            store.accountID = w.me
            resumeFeedback()
            if let cache = ensureLocalCache(accountID: w.me), draftByTarget.isEmpty, let cachedDrafts = cache.loadDrafts() {
                draftByTarget = cachedDrafts
            }
            if wasUnknown && placeE2ee == nil && !placeE2eeServerURL.isEmpty && !myMemberID.isEmpty {
                initPlaceE2ee(serverURL: placeE2eeServerURL, memberID: myMemberID)
                redecryptAllChannelMessages()
            }
            friends = w.friends
            incomingAsks = w.asks
            outgoingAsked = w.asked
            blockedUsers = w.blocked
            soundbox.told(w.sounds)
            dmPrivacy = w.dmPrivacy
            roomPrefs = Dictionary(w.roomPrefs.map { ($0.room, $0) }, uniquingKeysWith: { $1 })
            dmPrefs = Dictionary(w.dmPrefs.map { ($0.with, $0) }, uniquingKeysWith: { $1 })
            groups = w.groups
            let mineBefore = PlaceDeparture.Mine(spaces: spaces, hubLeft: hubLeft)
            spaces = w.spaces
            hubLeft = w.hubLeft
            spaceLayoutSync.welcome(account: w.me, sent: w.spaceLayout, order: w.spaceOrder)
            homeUploadToken = w.uploadToken
            // Back on a new connection during a private or group call: say where we are, or the server gives our seat away.
            if let call = voice.session, call.isHome {
                voice.seatAskedAgain()
                sayVoiceSeatAgain(call)
                voice.signallingBack()
            }
            if let s = w.status, let st = PresenceStatus(rawValue: s) { myStatus = st }
            myMood = w.mood ?? ""
            myMoodEmoji = w.moodEmoji ?? ""
            myAvatar = w.avatar
            devices = w.devices
            dmRequests = w.dmRequests
            inventory = w.inventory
            // Client-pinned E2EE anti-downgrade: UNION server `dmE2ee` into locally pinned targets
            // so a compromised server omitting `dmE2ee` on `welcome` can NEVER downgrade encrypted DMs.
            dmE2eeTargets.formUnion(w.dmE2ee)
            myProfiles = w.profiles
            if let firstProf = w.profiles.first {
                if let n = firstProf.name, !n.isEmpty { myDisplayName = n }
                myColor = firstProf.color ?? myColor
                let trimmed = firstProf.color?.trimmingCharacters(in: .whitespacesAndNewlines)
                myProfileColor = (trimmed?.isEmpty == false) ? trimmed : nil
                myStyle = RooftopChatStyleEngine.cleanChatStyle(firstProf.style)
            } else {
                myProfileColor = nil
                myStyle = nil
            }
            initHomeE2ee(ownerID: w.me)
            flushPendingPreviewE2eeSyncOps()
            redecryptAllDmMessages()
            homeSession = w.session
            persistHomeSnapshot()
            serversHeard(before: mineBefore)
            if case .direct(let openID, _, _) = activeChat {
                requestDMSync(targetID: openID)
            }
            flushOutbox(home: true)
            // A server that answered before we knew who we are.
            if wasUnknown { flushOutbox(home: false) }
            registerPushIfReady()
            // Reconcile Notification Center against authoritative read state on reconnect after suspension.
            var welcomeCleared: [String] = []
            for f in w.friends where f.unread == 0 {
                welcomeCleared.append("dm:\(f.id)")
            }
            for g in w.groups where g.unread == 0 {
                welcomeCleared.append("dm:\(g.id)")
                welcomeCleared.append("group:\(g.id)")
            }
            for sp in w.spaces where (sp.unread ?? 0) == 0 && (sp.mentions ?? 0) == 0 {
                welcomeCleared.append("space:\(sp.baseURL(frontURL: api.frontURL))")
            }
            if !welcomeCleared.isEmpty {
                push.clearNotifications(matchingKeys: welcomeCleared)
            }
            updateAppBadge()
            checkPendingShareIntake()
            // Replay any cold-start push notification tap once friends, groups, and spaces are loaded!
            if let queuedPushKey = push.pendingOpenKey, !queuedPushKey.isEmpty {
                push.pendingOpenKey = nil
                openPushKey(queuedPushKey)
            }
            if let queuedFriend = pendingFriendLinkPseudo {
                pendingFriendLinkPseudo = nil
                handleFriendDeepLink(queuedFriend)
            }
            if let invited = pendingInvitation {
                pendingInvitation = nil
                follow(invited)
            }
        case .profiles(let list):
            myProfiles = list
            if let firstProf = list.first(where: { $0.id == RooftopChatStyleEngine.defaultProfileID }) ?? list.first {
                if let n = firstProf.name, !n.isEmpty { myDisplayName = n }
                myAvatar = firstProf.avatar
                if let c = firstProf.color, !c.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    myColor = c
                    myProfileColor = c
                }
                myStyle = RooftopChatStyleEngine.cleanChatStyle(firstProf.style)
            }
            persistHomeSnapshot()
            profileKept()
        case .spaces(let list, let order, let left):
            let mineBefore = PlaceDeparture.Mine(spaces: spaces, hubLeft: hubLeft)
            let nextSlugs = Set(list.map { $0.slug.lowercased() })
            for prev in mineBefore.spaces where !nextSlugs.contains(prev.slug.lowercased()) {
                forgetCachedServer(prev.baseURL(frontURL: api.frontURL))
            }
            if left && !hubLeft {
                forgetCachedServer(RooftopConfig.spaceBaseURL(slug: AddServer.official, frontURL: api.frontURL))
            }
            spaces = serverConnected && !channelReads.isEmpty
                ? Self.reconcileSpacesWithActiveReads(spaces: list, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
                : list
            hubLeft = left
            serverWait.servers(at: Set(list.map { RooftopConfig.spaceBaseURL(slug: $0.slug, frontURL: api.frontURL) }))
            spaceLayoutSync.ordered(order)
            let clearedSpaces = list
                .filter { ($0.unread ?? 0) == 0 && ($0.mentions ?? 0) == 0 }
                .map { "space:\($0.baseURL(frontURL: api.frontURL))" }
            if !clearedSpaces.isEmpty {
                push.clearNotifications(matchingKeys: clearedSpaces)
            }
            persistHomeSnapshot()
            serversHeard(before: mineBefore)
            updateAppBadge()
        case .spaceLayout(let layout):
            spaceLayoutSync.received(layout)
        case .spaceActivity(let slug, _, let unread, let mentions):
            let isHere = serverConnected && slug.caseInsensitiveCompare(selectedSpaceSlug) == .orderedSame
            if !isHere || (unread == 0 && mentions == 0) {
                if let idx = spaces.firstIndex(where: { $0.slug.caseInsensitiveCompare(slug) == .orderedSame }) {
                    spaces[idx].unread = unread > 0 ? min(999, unread) : nil
                    spaces[idx].mentions = mentions > 0 ? min(999, mentions) : nil
                }
                if unread == 0 && mentions == 0 {
                    push.clearNotificationsForServer(baseURL: RooftopConfig.spaceBaseURL(slug: slug, frontURL: api.frontURL))
                }
                persistHomeSnapshot()
                updateAppBadge()
            }
        case .person(let role, let person):
            var mergedPerson = person
            if role == "friend" {
                dmRequests.removeAll { $0.from == person.id }
                incomingAsks.removeAll { $0.id == person.id }
                outgoingAsked.removeAll { $0.id == person.id }
                if let idx = friends.firstIndex(where: { $0.id == person.id }) {
                    // Presence-only spread omits lastPreview; preserve the held summary when lastAt matches.
                    if mergedPerson.lastPreview == nil && mergedPerson.lastAt == friends[idx].lastAt {
                        mergedPerson.lastPreview = friends[idx].lastPreview
                    }
                    friends[idx] = mergedPerson
                } else {
                    friends.append(mergedPerson)
                }
                if person.lastPreview != nil {
                    decryptLastPreview(for: mergedPerson.id, preview: mergedPerson.lastPreview)
                }
            } else if role == "ask" {
                if let idx = incomingAsks.firstIndex(where: { $0.id == person.id }) {
                    incomingAsks[idx] = person
                } else {
                    incomingAsks.append(person)
                }
            } else if role == "asked" {
                if let idx = outgoingAsked.firstIndex(where: { $0.id == person.id }) {
                    outgoingAsked[idx] = person
                } else {
                    outgoingAsked.append(person)
                }
            }
            persistHomeSnapshot()
            updateAppBadge()
        case .gone(let id):
            dmRequests.removeAll { $0.from == id && $0.mode != "history" }
            friends.removeAll { $0.id == id }
            incomingAsks.removeAll { $0.id == id }
            outgoingAsked.removeAll { $0.id == id }
            persistHomeSnapshot()
            // Preserve client-side `dmE2eeTargets` pin & watermark on unsigned server `gone`.
        case .group(let g, let open):
            if let idx = groups.firstIndex(where: { $0.id == g.id }) {
                groups[idx] = g
            } else {
                groups.append(g)
            }
            decryptLastPreview(for: g.id, preview: g.lastPreview)
            persistHomeSnapshot()
            if open {
                selectedTab = .messages
                openChat(.direct(targetID: g.id, title: g.displayTitle, isGroup: true))
            }
        case .ungroup(let id, _):
            groups.removeAll { $0.id == id }
            persistHomeSnapshot()
            // Preserve client-side `dmE2eeTargets` pin & watermark on unsigned server `ungroup`.
        case .note(let with, let note):
            let rawItem = note.toChatItem(authorName: memberName(for: note.from))
            let item = decryptChatItem(rawItem, isDM: true, target: with, isLive: true, isEdit: false)
            var list = dmMessages[with] ?? []
            if dmHasNewer[with] != true && !list.contains(where: { $0.id == item.id }) {
                list.append(item)
                dmMessages[with] = list
                if dmsUpToDate.contains(with) {
                    dmSyncedID[with] = max(dmSyncedID[with] ?? 0, item.id)
                    dmLastSyncedAt[with] = cacheNow()
                }
                persistDMMessages(targetID: with)
            }
            // Atomically settle the matching optimistic outbox entry in the same MainActor turn (zero 1-frame flicker).
            if let nonce = note.nonce, !nonce.isEmpty {
                settleSend(nonce, taken: true)
                settleHeld(nonce, taken: true, announce: true)
            }
            typists.sent(memberName(for: note.from), in: with)
            sayTypists()
            if item.isWizz && note.from != myAccountID {
                UINotificationFeedbackGenerator().notificationOccurred(.warning)
            }
            if translateOn && autoTranslateTargets.contains(with) && !rawItem.isEncrypted && !isDmE2eeEnabled(with) && note.from != myAccountID && !item.text.isEmpty {
                let key = "\(with):\(item.id)"
                if translations[key] == nil {
                    Task { await translateMessage(key: key, text: item.text) }
                }
            }
            if note.heard == nil {
                let livePreview = previewFromNote(note, decryptedItem: item)
                if let idx = friends.firstIndex(where: { $0.id == with }), note.at >= friends[idx].lastAt {
                    friends[idx].lastAt = note.at
                    friends[idx].lastPreview = livePreview
                }
                if let idx = groups.firstIndex(where: { $0.id == with }), note.at >= groups[idx].lastAt {
                    groups[idx].lastAt = note.at
                    groups[idx].lastPreview = livePreview
                }
                if note.e2ee != nil && item.e2eeUnreadableReason == nil {
                    let iv = ((note.e2ee?.value as? [String: Any])?["iv_b64"] as? String) ?? ""
                    let classified = classifyDecryptedPreview(text: item.text, attachmentMimes: item.files.map(\.type))
                    decryptedLastPreviews[with] = (noteID: note.id, iv: iv, text: classified.text, kind: classified.kind, fileCount: classified.fileCount)
                } else if note.e2ee == nil {
                    decryptedLastPreviews.removeValue(forKey: with)
                }
            }
            persistHomeSnapshot()
            if case .direct(let openID, _, _) = activeChat, openID == with {
                homeSocket.markRead(with: with)
            } else if note.from == myAccountID {
                if let idx = friends.firstIndex(where: { $0.id == with }) { friends[idx].unread = 0 }
                if let idx = groups.firstIndex(where: { $0.id == with }) { groups[idx].unread = 0 }
                push.clearNotifications(matchingKey: "dm:\(with)")
                if with.hasPrefix("g:") { push.clearNotifications(matchingKey: "group:\(with)") }
                updateAppBadge()
            } else if note.from != myAccountID && note.countsUnread {
                if let idx = friends.firstIndex(where: { $0.id == with }) { friends[idx].unread += 1 }
                if let idx = groups.firstIndex(where: { $0.id == with }) { groups[idx].unread += 1 }
                updateAppBadge()
            }
        case .notes(let with, let notes, let more, let before, let after, let newer, let around):
            let mapped = notes.map { n -> ChatItem in
                let raw = n.toChatItem(authorName: memberName(for: n.from))
                return decryptChatItem(raw, isDM: true, target: with)
            }
            if let around {
                if activeDMAround[with] == around { activeDMAround.removeValue(forKey: with) }
                loadingNewerDMLastID.removeValue(forKey: with)
                let sorted = mapped.sorted { $0.id < $1.id }
                let found = sorted.contains { $0.id == around }
                if found {
                    dmMessages[with] = sorted
                    dmHasMore[with] = more
                    dmHasNewer[with] = newer
                    loadedDMs.insert(with)
                    if !newer {
                        dmsUpToDate.insert(with)
                        if let maxID = sorted.last?.id, maxID > 0 { dmSyncedID[with] = maxID }
                        dmLastSyncedAt[with] = cacheNow()
                    } else {
                        // Clear high watermark so reconnect/reopen never requests a far-future delta across a gap.
                        dmsUpToDate.remove(with)
                        dmSyncedID.removeValue(forKey: with)
                        dmLastSyncedAt.removeValue(forKey: with)
                    }
                } else {
                    dmAroundMiss[with] = around
                    if (dmMessages[with] ?? []).isEmpty {
                        sendOpenDMRequest(targetID: with, after: nil)
                    }
                }
                return
            }
            if let before {
                if let existing = dmMessages[with],
                   let merged = Self.mergeOlderPageMessages(existing: existing, incoming: mapped, before: before) {
                    dmMessages[with] = merged
                    dmHasMore[with] = more
                    loadedDMs.insert(with)
                }
            } else if let after {
                loadingNewerDMLastID.removeValue(forKey: with)
                // Server hardcodes `more: true` on delta `after` replies; preserve prior `dmHasMore` when known.
                if dmHasMore[with] == nil {
                    dmHasMore[with] = more
                }
                loadedDMs.insert(with)
                if dmHasNewer[with] == true {
                    let existing = dmMessages[with] ?? []
                    // Only page forward contiguously from the held slice's tail; ignore stale far-future sync deltas.
                    guard existing.last?.id == after else { return }
                    let merged = Self.mergeDeltaMessages(existing: existing, incoming: mapped)
                    dmMessages[with] = merged
                    dmHasNewer[with] = newer
                    if !newer {
                        dmsUpToDate.insert(with)
                        let maxID = merged.last?.id ?? after; if maxID > 0 { dmSyncedID[with] = maxID }
                        dmLastSyncedAt[with] = cacheNow()
                        persistDMMessages(targetID: with)
                    }
                } else if newer {
                    // >50 notes missed: fall back to one latest-page fetch without clearing what is on screen.
                    sendOpenDMRequest(targetID: with, after: nil)
                } else {
                    let existing = dmMessages[with] ?? []
                    let merged = Self.mergeDeltaMessages(existing: existing, incoming: mapped)
                    if merged != existing || dmMessages[with] == nil {
                        dmMessages[with] = merged
                    }
                    dmsUpToDate.insert(with)
                    let maxID = merged.last?.id ?? after
                    if maxID > 0 {
                        dmSyncedID[with] = maxID
                    }
                    dmLastSyncedAt[with] = cacheNow()
                    persistDMMessages(targetID: with)
                }
            } else {
                let pendingPlain = pendingPlainDMOpenCount[with] ?? 0
                let hadPlainOpen = pendingPlain > 0
                if hadPlainOpen {
                    if pendingPlain <= 1 { pendingPlainDMOpenCount.removeValue(forKey: with) }
                    else { pendingPlainDMOpenCount[with] = pendingPlain - 1 }
                }
                if let pendingAround = activeDMAround[with] {
                    if !mapped.contains(where: { $0.id == pendingAround }) {
                        if hadPlainOpen {
                            // Stale earlier plain open: wait for the real `around` reply behind it,
                            // while seeding an empty DM so it never stays blank.
                            if (dmMessages[with] ?? []).isEmpty && !mapped.isEmpty {
                                dmMessages[with] = mapped.sorted { $0.id < $1.id }
                                dmHasMore[with] = more
                                loadedDMs.insert(with)
                            }
                            return
                        }
                        // No prior plain open in flight: older Home server ignored `around`.
                        // Accept latest page and let ChatView fall back to `loadOlder`.
                        activeDMAround.removeValue(forKey: with)
                    } else {
                        activeDMAround.removeValue(forKey: with)
                    }
                }
                dmHasNewer[with] = false
                let existing = dmMessages[with] ?? []
                let prevSyncedID = dmSyncedID[with]
                let merged = Self.mergeLatestPageMessages(existing: existing, incoming: mapped, more: more, syncedID: prevSyncedID)
                if merged != existing || dmMessages[with] == nil {
                    dmMessages[with] = merged
                }
                dmHasMore[with] = more
                dmsUpToDate.insert(with)
                loadedDMs.insert(with)
                if let maxID = merged.last?.id, maxID > 0 {
                    dmSyncedID[with] = maxID
                } else {
                    dmSyncedID.removeValue(forKey: with)
                }
                dmLastSyncedAt[with] = cacheNow()
                persistDMMessages(targetID: with)
            }
            if let newest = dmMessages[with]?.last {
                if let idx = friends.firstIndex(where: { $0.id == with }) {
                    if newest.at > friends[idx].lastAt { friends[idx].lastAt = newest.at }
                    if friends[idx].lastPreview == nil {
                        friends[idx].lastPreview = previewFromChatItem(newest)
                        decryptLastPreview(for: with, preview: friends[idx].lastPreview)
                    }
                }
                if let idx = groups.firstIndex(where: { $0.id == with }) {
                    if newest.at > groups[idx].lastAt { groups[idx].lastAt = newest.at }
                    if groups[idx].lastPreview == nil {
                        groups[idx].lastPreview = previewFromChatItem(newest)
                        decryptLastPreview(for: with, preview: groups[idx].lastPreview)
                    }
                }
            }
        case .edited(let with, let note):
            let raw = note.toChatItem(authorName: memberName(for: note.from))
            let dec = decryptChatItem(raw, isDM: true, target: with, isLive: true, isEdit: true)
            if var list = dmMessages[with], let idx = list.firstIndex(where: { $0.id == note.id }) {
                list[idx] = dec
                dmMessages[with] = list
                persistDMMessages(targetID: with)
            }
            let editedPreview = previewFromNote(note, decryptedItem: dec)
            if let idx = friends.firstIndex(where: { $0.id == with }), friends[idx].lastPreview?.id == note.id {
                friends[idx].lastPreview = editedPreview
                persistHomeSnapshot()
            }
            if let idx = groups.firstIndex(where: { $0.id == with }), groups[idx].lastPreview?.id == note.id {
                groups[idx].lastPreview = editedPreview
                persistHomeSnapshot()
            }
            if note.e2ee != nil && dec.e2eeUnreadableReason == nil && (decryptedLastPreviews[with]?.noteID == note.id || friends.first(where: { $0.id == with })?.lastPreview?.id == note.id || groups.first(where: { $0.id == with })?.lastPreview?.id == note.id) {
                let iv = ((note.e2ee?.value as? [String: Any])?["iv_b64"] as? String) ?? ""
                let classified = classifyDecryptedPreview(text: dec.text, attachmentMimes: dec.files.map(\.type))
                decryptedLastPreviews[with] = (noteID: note.id, iv: iv, text: classified.text, kind: classified.kind, fileCount: classified.fileCount)
            }
        case .unnoted(let with, let id, let serverLastAt, let hasPreview, let serverPreview):
            dmMessages[with]?.removeAll { $0.id == id }
            persistDMMessages(targetID: with)
            if hasPreview {
                if let idx = friends.firstIndex(where: { $0.id == with }) {
                    friends[idx].lastAt = serverLastAt ?? serverPreview?.at ?? 0
                    friends[idx].lastPreview = serverPreview
                }
                if let idx = groups.firstIndex(where: { $0.id == with }) {
                    groups[idx].lastAt = serverLastAt ?? serverPreview?.at ?? 0
                    groups[idx].lastPreview = serverPreview
                }
                decryptLastPreview(for: with, preview: serverPreview)
                persistHomeSnapshot()
            } else {
                // Backward-compatible fallback for older servers: clear/recompute if the deleted note was the active preview.
                let fallback = dmMessages[with]?.last.map { previewFromChatItem($0) }
                var changed = false
                if let idx = friends.firstIndex(where: { $0.id == with }), friends[idx].lastPreview?.id == id {
                    friends[idx].lastPreview = fallback
                    friends[idx].lastAt = fallback?.at ?? 0
                    changed = true
                }
                if let idx = groups.firstIndex(where: { $0.id == with }), groups[idx].lastPreview?.id == id {
                    groups[idx].lastPreview = fallback
                    groups[idx].lastAt = fallback?.at ?? 0
                    changed = true
                }
                if decryptedLastPreviews[with]?.noteID == id {
                    decryptedLastPreviews.removeValue(forKey: with)
                }
                if changed {
                    decryptLastPreview(for: with, preview: fallback)
                    persistHomeSnapshot()
                }
            }
        case .reactions(let with, let noteID, let rx):
            if var list = dmMessages[with], let idx = list.firstIndex(where: { $0.id == noteID }) {
                list[idx].reactions = rx
                dmMessages[with] = list
                persistDMMessages(targetID: with)
            }
        case .typing(let with, let from):
            guard from != myAccountID else { return }
            recordTyping(targetKey: with, name: memberName(for: from))
        case .read(let with, let unread):
            if let u = unread {
                if let idx = friends.firstIndex(where: { $0.id == with }) { friends[idx].unread = u }
                if let idx = groups.firstIndex(where: { $0.id == with }) { groups[idx].unread = u }
                if u == 0 {
                    push.clearNotifications(matchingKey: "dm:\(with)")
                    if with.hasPrefix("g:") { push.clearNotifications(matchingKey: "group:\(with)") }
                }
            }
            updateAppBadge()
            persistHomeSnapshot()
        case .call(let with, let people, let startedAt):
            voiceStarts.heardCall(with, people.isEmpty ? nil : startedAt)
            if people.isEmpty {
                activeDMCalls.removeValue(forKey: with)
            } else {
                activeDMCalls[with] = people
            }
        case .ring(let with, let from):
            ringedKeysSinceWelcome.insert(with)
            if (voice.session?.isHome == true && voice.session?.targetID == with)
                || callKit.isRecentlyAnsweredOrActive(callKey: with) {
                return
            }
            let caller = memberName(for: from)
            if !callKit.reportIncomingCall(callKey: with, callerName: caller, hasVideo: false) {
                incomingRing = IncomingRing(withID: with, fromID: from, callerName: caller)
            }
        case .unring(let with):
            callKit.endIncomingCall(callKey: with)
            if incomingRing?.withID == with { incomingRing = nil }
        case .media(let with, let url, let token, let suite):
            Task {
                await voice.handleMediaPass(isHome: true, serverURL: api.frontURL, targetID: with, livekitURL: url, token: token, e2eeSuite: suite)
            }
        case .mls(_, let raw):
            voice.handleMlsMessage(raw)
        case .e2ee(let raw):
            if let engine = homeE2ee {
                do {
                    let outcome = try engine.handleServerOp(raw.mapValues(\.value))
                    applyHomeE2eeOutcome(outcome)
                } catch {
                    api.reportError(whereTag: "ios_e2ee", error: error, context: "home_server_op")
                }
            }
        case .dmE2ee(let with, let enabled, let by, let deviceId, let ts, let sig):
            let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
            if enabled {
                dmE2eeLocalDisabled.remove(with)
                dmE2eeTargets.insert(with)
                if let t = ts, t > 0, abs(nowMs - t) <= 86_400_000,
                   let engine = homeE2ee, let dev = deviceId, let s = sig,
                   ((try? engine.verifyDmToggle(
                       target: with,
                       actorAccount: by,
                       actorDevice: dev,
                       enabled: true,
                       ts: UInt64(t),
                       sigB64: s
                   )) ?? false) {
                    store.recordDmE2eeToggleTs(with, ts: t)
                }
                if by == myAccountID, let engine = homeE2ee, let op = (try? engine.requestDeviceSync(isDM: true, target: with)) ?? nil {
                    homeSocket.sendE2ee(op.mapValues(\.value))
                }
            } else if by == myAccountID, dmE2eeLocalDisabled.remove(with) != nil {
                dmE2eeTargets.remove(with)
                if let t = ts, t > 0, abs(nowMs - t) <= 86_400_000 {
                    store.recordDmE2eeToggleTs(with, ts: t)
                }
            } else if dmE2eeTargets.contains(with) {
                // Fail-closed anti-downgrade and anti-replay: require a valid Ed25519
                // participant signature within 24h skew AND strictly newer than last toggle ts.
                let prevTs = store.lastDmE2eeToggleTs(for: with)
                let freshTs = ts.map { abs(nowMs - $0) <= 86_400_000 && $0 > prevTs } ?? false
                let verified: Bool
                if freshTs, let engine = homeE2ee, let dev = deviceId, let t = ts, t > 0, let s = sig {
                    verified = (try? engine.verifyDmToggle(
                        target: with,
                        actorAccount: by,
                        actorDevice: dev,
                        enabled: false,
                        ts: UInt64(t),
                        sigB64: s
                    )) ?? false
                } else {
                    verified = false
                }
                if verified {
                    dmE2eeTargets.remove(with)
                    if let t = ts {
                        store.recordDmE2eeToggleTs(with, ts: t)
                    }
                } else {
                    showToast(l10n.t(
                        "Alerte sécurité : tentative non signée ou rejouée de désactiver le chiffrement bloquée.",
                        "Security alert: unsigned or replayed attempt to disable encryption was blocked."
                    ))
                }
            }
            e2eeRevision &+= 1
        case .moved:
            Task { await voice.leave(notifyServer: false) }
        case .inventory(let inv):
            inventory = inv
        case .lootOpened(let crate, let inv):
            inventory = inv
            openedCrate = crate
        case .blocked(let list):
            blockedUsers = list
        case .privacy(let mode):
            dmPrivacy = mode
        case .mutuals(let person, let mutuals):
            dmMutuals[person] = mutuals
        case .roomPref(let pref):
            keepRoomPref(pref)
            persistHomeSnapshot()
        case .dmPref(let pref):
            if pref.isEmpty {
                dmPrefs.removeValue(forKey: pref.with)
            } else {
                dmPrefs[pref.with] = pref
            }
            persistHomeSnapshot()
        case .dmRequests(let reqs):
            dmRequests = reqs
            if let start = reqs.first(where: { $0.mode == "compose" }) {
                let chat = ChatDestination.direct(targetID: start.from, title: start.name, isGroup: false)
                selectedTab = .messages
                pendingChatNavigation = chat
                openChat(chat)
            }
            persistHomeSnapshot()
        case .devices(let list):
            devices = list
        case .selfUpdated(let status, let mood, let emoji, let avatar):
            if let status, let st = PresenceStatus(rawValue: status) { myStatus = st }
            if let mood { myMood = mood }
            if let emoji { myMoodEmoji = emoji }
            if let avatar { myAvatar = avatar }
            persistHomeSnapshot()
        case .wizz(_, let from):
            if from != myAccountID {
                triggerLocalWizzFeedback()
            }
        case .sound(let with, let from, let sound, let streamed):
            soundbox.received(sound, from: from, isHome: true, server: nil, target: with, streamed: streamed)
        case .sounds(let own):
            soundbox.told(own)
        case .dmPins(let with, let notes):
            dmPinnedMessages = notes.map { n in
                var raw = n.toChatItem(authorName: memberName(for: n.from))
                raw.pinned = true
                return decryptChatItem(raw, isDM: true, target: with)
            }
        case .dmPinned(let with, let noteID, let pinned):
            if var list = dmMessages[with], let idx = list.firstIndex(where: { $0.id == noteID }) {
                list[idx].pinned = pinned
                dmMessages[with] = list
                persistDMMessages(targetID: with)
            }
            if !pinned {
                dmPinnedMessages.removeAll { $0.id == noteID }
            } else if case .direct(let openID, _, _) = activeChat, openID == with {
                homeSocket.fetchDmPins(with: with)
            }
        case .dmSearchResults(let with, _, let notes):
            dmSearchResults = notes.map { n in
                let raw = n.toChatItem(authorName: memberName(for: n.from))
                return decryptChatItem(raw, isDM: true, target: with)
            }
        case .pushTested(let sent, let failed, let detail):
            showToast(detail ?? "Push test: \(sent) sent, \(failed) failed")
        case .reported:
            showToast(l10n.t("Signalement envoyé, merci.", "Report sent, thank you."))
        case .rateAsk(let ask, let ctx):
            handleRateAsk(ask: ask, ctx: ctx, isHome: true)
        case .error(let code, let nonce):
            if let nonce, nonce.hasPrefix(PersonBlocks.nonce) {
                blockRefused = nonce
                return
            }
            if code == "bad", profileSaves.answered(.refused) { return }
            if soundbox.refusedAtHome(code) { return }
            if !Self.nonFaultServerErrorCodes.contains(code.lowercased()) {
                api.reportErrorAsync(whereTag: "home_ws", message: "server_error:\(code)")
            }
            if case .direct(let id, _, _) = activeChat {
                loadedDMs.insert(id)
            }
            if voice.session?.isHome == true {
                endCallIfRefused(code: code)
            }
            showToast(VoiceRefusal.text(code: code, isHome: true, l10n: l10n) ?? code)
        case .sendAnswered(let answer):
            handleSendAnswer(answer)
        }
    }

    private func heardVoiceStarts(of serverURL: String, _ rooms: [Channel]) {
        voiceStarts.heardRooms(of: serverURL, rooms.reduce(into: [:]) { $0[$1.id] = $1.voiceStartedAt })
    }

    internal func handlePlaceEvent(_ event: PlaceSocketEvent) {
        // What was on its way when the account was left brings nothing back.
        if !accountInUse.isEmpty || onOwnServersOnly { watching.hear(event) }
        switch event {
        case .watch(let url, _, _), .watches(let url, _):
            // `watching` keeps it: the home says which rooms are live.
            if url == activeServerURL { objectWillChange.send() }
        case .status(let url, let connected, let detail):
            if !connected {
                _ = outbox.resetSendingToQueued(serverURL: url, isHome: false)
            }
            guard url == activeServerURL else { return }
            placeConnected(connected)
            if !connected {
                placeWelcomedURL = nil
                courier.disconnected(home: false)
            }
            serverStatusText = detail
        case .welcome(let w):
            if !w.replayed {
                roomSanctions.forget(serverURL: w.serverURL)
                if let call = voice.session, call.serverMuted || call.serverDeafened { applySanctions(serverURL: w.serverURL, channel: call.targetID) }
            }
            // Back on a new connection during a call: say where we are, also when another server is on screen.
            if let call = voice.session, !call.isHome, call.serverURL == w.serverURL {
                voice.seatAskedAgain()
                sayVoiceSeatAgain(call)
                voice.signallingBack()
            }
            // Told again from memory, the rooms may be old.
            if !w.replayed {
                heardVoiceStarts(of: w.serverURL, w.channels)
                voicePlaces[w.serverURL] = (myID: w.me, rooms: w.channels, info: w.info)
            }
            keepHandles(of: w.members, on: w.serverURL, anew: true)
            guard w.serverURL == activeServerURL else { return }
            myMemberID = w.me
            serverInfo = w.info
            serverInviteCode = w.invite
            serverCaps = w.caps
            channels = w.channels.sorted { $0.position < $1.position }
            store.pinEncryptedChannels(w.channels.filter { $0.encrypted == true }.map(\.id), for: w.serverURL)
            categories = w.categories.sorted { $0.position < $1.position }
            roles = w.roles.sorted { $0.position > $1.position }
            members = w.members
            activeServerEmojis = w.emojis
            serverUploadToken = w.uploadToken
            var pinMap: [String: Set<Int64>] = [:]
            for ch in w.channels {
                if let p = ch.pins, !p.isEmpty { pinMap[ch.id] = Set(p) }
            }
            channelPinnedIDs = pinMap
            initPlaceE2ee(serverURL: w.serverURL, memberID: w.me)
            redecryptAllChannelMessages()
            placeWelcomedURL = w.serverURL
            if let cs = customServer(forURL: w.serverURL) {
                let cleanName = w.info.name.trimmingCharacters(in: .whitespacesAndNewlines)
                let nextName = cleanName.isEmpty ? cs.name : cleanName
                let nextIcon = w.info.icon ?? cs.icon
                if nextName != cs.name || nextIcon != cs.icon {
                    var told = cs
                    told.name = nextName
                    told.icon = nextIcon
                    _ = upsertCustomServer(told)
                }
                if let prev = pendingSelfHostAdmin, LocalCacheStore.normalizeServerURL(prev.url) == LocalCacheStore.normalizeServerURL(w.serverURL) {
                    pendingSelfHostAdmin = nil
                }
                if let added = pendingSelfHostAddedURL, LocalCacheStore.normalizeServerURL(added) == LocalCacheStore.normalizeServerURL(w.serverURL) {
                    pendingSelfHostAddedURL = nil
                    showToast("\(l10n.t("Serveur ajouté", "Server added")): \(nextName)")
                }
            }
            checkServerRules()
            serverToldAnew()
            persistCurrentSpaceSnapshot()
            flushOutbox(home: false, replayed: w.replayed)
            if let pv = pendingVoiceJoin, pv.wait.enters(w.serverURL, during: voice.session?.startedAt) {
                pendingVoiceJoin = nil
                let chObj = w.channels.first(where: { $0.id == pv.channelID })
                Task {
                    await voice.join(
                        isHome: false,
                        serverURL: w.serverURL,
                        serverName: w.info.name.isEmpty ? pv.serverName : w.info.name,
                        targetID: pv.channelID,
                        label: chObj?.name ?? pv.label,
                        localIdentity: w.me,
                        startMuted: pv.forceMuted || VoiceWait.startsMuted(pv.channelID, w.channels),
                        preferSpeaker: store.speakerDefault
                    )
                    showVoiceStage = true
                }
            }
            if firstVoiceAt?.enters(w.serverURL, during: voice.session?.startedAt) == true { enterFirstVoice() }
            var requestedChannelID: String?
            if let po = pendingOpenChannel,
               LocalCacheStore.normalizeServerURL(po.serverURL) == LocalCacheStore.normalizeServerURL(w.serverURL) {
                pendingOpenChannel = nil
                let matched = channels.first(where: { $0.id == po.channelID || $0.textId == po.channelID })
                let resolvedID = matched?.textId ?? matched?.id ?? po.channelID
                if channels.onlyToJoin(resolvedID) == nil { requestChannelSync(serverURL: w.serverURL, channelID: resolvedID) }
                requestedChannelID = resolvedID
            }
            // Complete any pending notification/channel navigation now that this space's socket is live.
            if case .channel(let destURL, let rawChID, _) = activeChat,
               LocalCacheStore.normalizeServerURL(destURL) == LocalCacheStore.normalizeServerURL(w.serverURL) {
                if let room = channels.onlyToJoin(rawChID) {
                    look(at: room)
                } else {
                    let matched = channels.first(where: { $0.id == rawChID || $0.textId == rawChID })
                    let resolvedID = matched?.textId ?? matched?.id ?? rawChID
                    let resolvedTitle = matched.map { "#\($0.name)" } ?? "#\(rawChID)"
                    let resolvedDest = ChatDestination.channel(serverURL: w.serverURL, channelID: resolvedID, title: resolvedTitle)
                    activeChat = resolvedDest
                    pendingChatNavigation = resolvedDest
                    if requestedChannelID != resolvedID {
                        requestChannelSync(serverURL: w.serverURL, channelID: resolvedID)
                    }
                    push.clearNotifications(matchingKey: "room:\(resolvedID):")
                    push.clearNotifications(matchingKey: "tag:\(resolvedID):")
                }
            }
            followRoomVisit()
        case .roomUnlocked(let url, let channel):
            // The rooms came first, this one among them.
            if url == activeServerURL, roomVisit?.serverURL == url, roomVisit?.room == channel {
                roomVisit?.key = nil
                followRoomVisit()
            }
        case .info(let url, let info):
            voicePlaces[url]?.info = info
            guard url == activeServerURL else { return }
            serverInfo = info
            checkServerRules()
            serverToldAnew()
            persistCurrentSpaceSnapshot()
        case .caps(let url, let caps):
            if url == activeServerURL { serverCaps = caps }
        case .invite(let url, let invite):
            guard url == activeServerURL else { return }
            serverInviteCode = invite
            serverToldAnew()
            persistCurrentSpaceSnapshot()
        case .categories(let url, let list):
            guard url == activeServerURL else { return }
            categories = list.sorted { $0.position < $1.position }
            serverToldAnew()
            persistCurrentSpaceSnapshot()
        case .numbers(let url, let online, let total, let voiceCount):
            if url == activeServerURL {
                serverInfo.online = online
                serverInfo.members = total
                serverInfo.voice = voiceCount
            }
        case .channels(let url, let list, let cats):
            heardVoiceStarts(of: url, list)
            voicePlaces[url]?.rooms = list
            if url == activeServerURL {
                channels = list.sorted { $0.position < $1.position }
                store.pinEncryptedChannels(list.filter { $0.encrypted == true }.map(\.id), for: url)
                if placeNeedsE2ee(serverURL: url, channels: list) && (placeE2ee == nil || placeE2eeServerURL != url) && !myMemberID.isEmpty {
                    initPlaceE2ee(serverURL: url, memberID: myMemberID)
                }
                if let cats { categories = cats.sorted { $0.position < $1.position } }
                serverToldAnew()
                persistCurrentSpaceSnapshot()
            }
        case .roles(let url, let list):
            if url == activeServerURL {
                roles = list.sorted { $0.position > $1.position }
                serverToldAnew()
                persistCurrentSpaceSnapshot()
            }
        case .emojis(let url, let list):
            if url == activeServerURL {
                activeServerEmojis = list
                persistCurrentSpaceSnapshot()
            }
        case .member(let url, let m):
            keepHandles(of: [m], on: url, anew: false)
            guard url == activeServerURL else { return }
            if let idx = members.firstIndex(where: { $0.id == m.id }) {
                members[idx] = m
            } else {
                members.append(m)
            }
            serverToldAnew()
        case .message(let url, let msg):
            // Atomically settle the matching optimistic outbox entry in the same MainActor turn (zero 1-frame flicker).
            if let nonce = msg.nonce, !nonce.isEmpty {
                settleSend(nonce, taken: true)
                settleHeld(nonce, taken: true, announce: true)
            }
            guard url == activeServerURL else {
                syncWarmSpaceUnreadBadge(for: url)
                return
            }
            let rawItem = msg.toChatItem()
            let item = decryptChatItem(rawItem, isDM: false, target: msg.channel, isLive: true, isEdit: false)
            var list = channelMessages[msg.channel] ?? []
            if channelHasNewer[msg.channel] != true && !list.contains(where: { $0.id == item.id }) {
                list.append(item)
                channelMessages[msg.channel] = list
                let norm = LocalCacheStore.normalizeServerURL(url)
                if roomsUpToDate.contains(msg.channel) {
                    let prev = channelSyncedIDByServer[norm]?[msg.channel] ?? 0
                    channelSyncedIDByServer[norm, default: [:]][msg.channel] = max(prev, item.id)
                    channelLastSyncedAtByServer[norm, default: [:]][msg.channel] = cacheNow()
                }
                persistChannelMessages(serverURL: url, channelID: msg.channel)
            }
            typists.sent(memberName(for: msg.author), in: msg.channel)
            sayTypists()
            if item.isWizz && msg.author != myMemberID {
                UINotificationFeedbackGenerator().notificationOccurred(.warning)
            }
            if translateOn && autoTranslateTargets.contains(msg.channel) && !rawItem.isEncrypted && !isChannelEncrypted(msg.channel) && msg.author != myMemberID && !item.text.isEmpty {
                let key = "\(msg.channel):\(item.id)"
                if translations[key] == nil {
                    Task { await translateMessage(key: key, text: item.text) }
                }
            }
            if case .channel(_, let openCh, _) = activeChat, openCh == msg.channel {
                placeSocket.sendRead(channel: msg.channel, upTo: msg.id)
                push.clearNotifications(matchingKey: "room:\(msg.channel):")
                push.clearNotifications(matchingKey: "tag:\(msg.channel):")
            } else if msg.author != myMemberID && msg.countsUnread {
                let prev = channelReads[msg.channel] ?? ChannelRead(channel: msg.channel, upTo: 0, unread: 0, tagged: 0)
                channelReads[msg.channel] = ChannelRead(channel: msg.channel, upTo: prev.upTo, unread: prev.unread + 1, tagged: prev.tagged)
                spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
                updateAppBadge()
            }
        case .history(let url, let ch, let msgs, let more, let before, let after, let newer, let around):
            let norm = LocalCacheStore.normalizeServerURL(url)
            guard norm == LocalCacheStore.normalizeServerURL(activeServerURL) else { return }
            let pinnedSet = channelPinnedIDs[ch] ?? []
            let mapped = msgs.map { m -> ChatItem in
                var raw = m.toChatItem()
                if pinnedSet.contains(raw.id) { raw.pinned = true }
                return decryptChatItem(raw, isDM: false, target: ch)
            }
            if let around {
                if activeChannelAround[ch] == around { activeChannelAround.removeValue(forKey: ch) }
                loadingNewerChannelLastID.removeValue(forKey: ch)
                let sorted = mapped.sorted { $0.id < $1.id }
                let found = sorted.contains { $0.id == around }
                if found {
                    channelMessages[ch] = sorted
                    channelHasMore[ch] = more
                    channelHasNewer[ch] = newer
                    loadedChannels.insert(ch)
                    channelMessagesByServer[norm, default: [:]][ch] = sorted
                    channelHasMoreByServer[norm, default: [:]][ch] = more
                    loadedChannelsByServer[norm, default: []].insert(ch)
                    if !newer {
                        roomsUpToDate.insert(ch)
                        if let maxID = sorted.last?.id, maxID > 0 {
                            channelSyncedIDByServer[norm, default: [:]][ch] = maxID
                        }
                        channelLastSyncedAtByServer[norm, default: [:]][ch] = cacheNow()
                    } else {
                        // Clear high watermark so reconnect never merges a far-future delta across a gap.
                        roomsUpToDate.remove(ch)
                        channelSyncedIDByServer[norm]?.removeValue(forKey: ch)
                        channelLastSyncedAtByServer[norm]?.removeValue(forKey: ch)
                    }
                } else {
                    channelAroundMiss[ch] = around
                    if (channelMessages[ch] ?? []).isEmpty {
                        sendHistoryRequest(serverURL: url, channelID: ch, before: nil, after: nil)
                    }
                }
                return
            }
            if let before {
                if let existing = channelMessages[ch],
                   let merged = Self.mergeOlderPageMessages(existing: existing, incoming: mapped, before: before) {
                    channelMessages[ch] = merged
                    channelHasMore[ch] = more
                    loadedChannels.insert(ch)
                    channelMessagesByServer[norm, default: [:]][ch] = merged
                    channelHasMoreByServer[norm, default: [:]][ch] = more
                    loadedChannelsByServer[norm, default: []].insert(ch)
                }
            } else if let after {
                loadingNewerChannelLastID.removeValue(forKey: ch)
                // Server hardcodes `more: true` on `after` replies; preserve prior `channelHasMore` when known.
                if channelHasMore[ch] == nil {
                    channelHasMore[ch] = more
                    channelHasMoreByServer[norm, default: [:]][ch] = more
                }
                loadedChannels.insert(ch)
                loadedChannelsByServer[norm, default: []].insert(ch)
                if channelHasNewer[ch] == true {
                    let existing = channelMessages[ch] ?? []
                    // Only page forward contiguously from the held slice's tail; ignore stale far-future deltas.
                    guard existing.last?.id == after else { return }
                    let merged = Self.mergeDeltaMessages(existing: existing, incoming: mapped)
                    channelMessages[ch] = merged
                    channelMessagesByServer[norm, default: [:]][ch] = merged
                    channelHasNewer[ch] = newer
                    if !newer {
                        roomsUpToDate.insert(ch)
                        let maxID = merged.last?.id ?? after
                    if maxID > 0 {
                            channelSyncedIDByServer[norm, default: [:]][ch] = maxID
                        }
                        channelLastSyncedAtByServer[norm, default: [:]][ch] = cacheNow()
                        persistChannelMessages(serverURL: url, channelID: ch)
                    }
                } else if newer {
                    // >50 messages missed while offline: trigger one latest-page fetch without clearing screen.
                    sendHistoryRequest(serverURL: url, channelID: ch, before: nil, after: nil)
                } else {
                    let existing = channelMessages[ch] ?? []
                    let merged = Self.mergeDeltaMessages(existing: existing, incoming: mapped)
                    if merged != existing || channelMessages[ch] == nil {
                        channelMessages[ch] = merged
                    }
                    roomsUpToDate.insert(ch)
                    let maxID = merged.last?.id ?? after
                    if maxID > 0 {
                        channelSyncedIDByServer[norm, default: [:]][ch] = maxID
                    }
                    channelLastSyncedAtByServer[norm, default: [:]][ch] = cacheNow()
                    persistChannelMessages(serverURL: url, channelID: ch)
                }
            } else {
                if let pendingAround = activeChannelAround[ch], !mapped.contains(where: { $0.id == pendingAround }) {
                    return
                }
                channelHasNewer[ch] = false
                let existing = channelMessages[ch] ?? []
                let prevSyncedID = channelSyncedIDByServer[norm]?[ch]
                let merged = Self.mergeLatestPageMessages(existing: existing, incoming: mapped, more: more, syncedID: prevSyncedID)
                if merged != existing || channelMessages[ch] == nil {
                    channelMessages[ch] = merged
                }
                channelHasMore[ch] = more
                roomsUpToDate.insert(ch)
                loadedChannels.insert(ch)
                if let maxID = merged.last?.id, maxID > 0 {
                    channelSyncedIDByServer[norm, default: [:]][ch] = maxID
                } else {
                    channelSyncedIDByServer[norm]?.removeValue(forKey: ch)
                }
                channelLastSyncedAtByServer[norm, default: [:]][ch] = cacheNow()
                persistChannelMessages(serverURL: url, channelID: ch)
            }
            if before == nil && !(after != nil && newer), case .channel(_, let openCh, _) = activeChat, openCh == ch {
                let prev = channelReads[ch]
                let latest = channelMessages[ch]?.last?.id ?? mapped.last?.id ?? prev?.upTo ?? 0
                channelReads[ch] = ChannelRead(channel: ch, upTo: max(prev?.upTo ?? 0, latest), unread: 0, tagged: 0)
                spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
                placeSocket.sendRead(channel: ch, upTo: Self.maxSafeReadID)
                push.clearNotifications(matchingKey: "room:\(ch):")
                push.clearNotifications(matchingKey: "tag:\(ch):")
                updateAppBadge()
            }
        case .edited(let url, let ch, let msg):
            guard url == activeServerURL else { return }
            if var list = channelMessages[ch], let idx = list.firstIndex(where: { $0.id == msg.id }) {
                let prev = list[idx]
                var raw = msg.toChatItem()
                raw.pinned = prev.pinned
                if raw.webhook == nil { raw.webhook = prev.webhook }
                list[idx] = decryptChatItem(raw, isDM: false, target: ch, isLive: true, isEdit: true)
                channelMessages[ch] = list
                persistChannelMessages(serverURL: url, channelID: ch)
            }
        case .unsaid(let url, let ch, let id):
            guard url == activeServerURL else { return }
            channelMessages[ch]?.removeAll { $0.id == id }
            persistChannelMessages(serverURL: url, channelID: ch)
        case .reactions(let url, let ch, let msgID, let rx):
            guard url == activeServerURL else { return }
            if var list = channelMessages[ch], let idx = list.firstIndex(where: { $0.id == msgID }) {
                list[idx].reactions = rx
                channelMessages[ch] = list
                persistChannelMessages(serverURL: url, channelID: ch)
            }
        case .typing(let url, let ch, let memberID):
            guard url == activeServerURL, memberID != myMemberID else { return }
            recordTyping(targetKey: ch, name: memberName(for: memberID))
        case .reads(let url, let reads):
            guard url == activeServerURL else {
                syncWarmSpaceUnreadBadge(for: url)
                let cleanBase = url.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                let warmCleared = reads
                    .filter { $0.unread == 0 && $0.tagged == 0 }
                    .flatMap { ["room:\($0.channel):\(cleanBase)", "tag:\($0.channel):\(cleanBase)"] }
                if !warmCleared.isEmpty {
                    push.clearNotifications(matchingKeys: warmCleared)
                }
                return
            }
            var map: [String: ChannelRead] = [:]
            var resendOpen: String?
            for r in reads {
                if case .channel(_, let openCh, _) = activeChat, openCh == r.channel, (r.unread > 0 || r.tagged > 0) {
                    map[r.channel] = ChannelRead(channel: r.channel, upTo: r.upTo, unread: 0, tagged: 0)
                    resendOpen = r.channel
                } else {
                    map[r.channel] = r
                    if r.unread == 0 && r.tagged == 0 {
                        push.clearNotifications(matchingKey: "room:\(r.channel):")
                        push.clearNotifications(matchingKey: "tag:\(r.channel):")
                    }
                }
            }
            channelReads = map
            spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(map))
            if let ch = resendOpen { placeSocket.sendRead(channel: ch, upTo: Self.maxSafeReadID) }
            persistCurrentSpaceSnapshot()
            updateAppBadge()
        case .read(let url, let r):
            guard url == activeServerURL else {
                syncWarmSpaceUnreadBadge(for: url)
                if r.unread == 0 && r.tagged == 0 {
                    let cleanBase = url.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                    push.clearNotifications(matchingKeys: ["room:\(r.channel):\(cleanBase)", "tag:\(r.channel):\(cleanBase)"])
                }
                return
            }
            if case .channel(_, let openCh, _) = activeChat, openCh == r.channel, (r.unread > 0 || r.tagged > 0) {
                channelReads[r.channel] = ChannelRead(channel: r.channel, upTo: r.upTo, unread: 0, tagged: 0)
                placeSocket.sendRead(channel: r.channel, upTo: Self.maxSafeReadID)
            } else {
                channelReads[r.channel] = r
                if r.unread == 0 && r.tagged == 0 {
                    push.clearNotifications(matchingKey: "room:\(r.channel):")
                    push.clearNotifications(matchingKey: "tag:\(r.channel):")
                }
            }
            spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
            persistCurrentSpaceSnapshot()
            updateAppBadge()
        case .pins(let url, let ch, let msgs):
            if url == activeServerURL {
                let ids = Set(msgs.map(\.id))
                channelPinnedIDs[ch] = ids
                pinnedMessages = msgs.map { m in
                    var raw = m.toChatItem()
                    raw.pinned = true
                    return decryptChatItem(raw, isDM: false, target: ch)
                }
                if var list = channelMessages[ch] {
                    for i in list.indices {
                        list[i].pinned = ids.contains(list[i].id)
                    }
                    channelMessages[ch] = list
                    persistChannelMessages(serverURL: url, channelID: ch)
                }
                persistCurrentSpaceSnapshot()
            }
        case .found(let url, let query, let msgs, _):
            if let request = mentionsRequest, url == activeServerURL, request.base == url, request.query == query {
                recentMentions = msgs.filter { $0.author != myMemberID && !voice.silenced.contains($0.author) }
            } else if url == activeServerURL {
                searchResults = msgs.map { m in
                    let raw = m.toChatItem()
                    return decryptChatItem(raw, isDM: false, target: m.channel)
                }
            }
        case .media(let url, let ch, let lkURL, let token, let suite):
            Task {
                await voice.handleMediaPass(isHome: false, serverURL: url, targetID: ch, livekitURL: lkURL, token: token, e2eeSuite: suite)
            }
        case .mls(_, _, let raw):
            voice.handleMlsMessage(raw)
        case .e2ee(let url, let raw):
            guard url == activeServerURL else { return }
            if placeE2ee == nil && !myMemberID.isEmpty {
                initPlaceE2ee(serverURL: url, memberID: myMemberID, force: true)
            }
            if let engine = placeE2ee {
                do {
                    let outcome = try engine.handleServerOp(raw.mapValues(\.value))
                    applyPlaceE2eeOutcome(outcome)
                } catch {
                    api.reportError(whereTag: "ios_e2ee", error: error, context: "place_server_op")
                }
            }
        case .moved(let url, let ch, let afk):
            guard let call = voice.session, !call.isHome, call.serverURL == url else { return }
            let rooms = voicePlaces[url]?.rooms ?? []
            guard let muted = VoiceWait.mutedOnMove(
                from: call.targetID, to: ch, afk: afk, startsMuted: VoiceWait.startsMuted(ch, rooms), muted: call.muted || call.deafened
            ) else { return }
            Task {
                await voice.join(
                    isHome: false, serverURL: url, serverName: call.serverName, targetID: ch, label: rooms.first { $0.id == ch }?.name ?? ch,
                    localIdentity: url == activeServerURL ? myMemberID : voice.localIdentity,
                    startMuted: muted, deafened: call.deafened, preferSpeaker: callKit.wantSpeaker, moved: true
                )
            }
        case .roomMuted(let url, let ch):
            roomSanctions.mute(true, in: RoomSanctions.VoiceRoom(serverURL: url, channel: ch))
            applySanctions(serverURL: url, channel: ch)
        case .roomUnmuted(let url, let ch):
            roomSanctions.mute(false, in: RoomSanctions.VoiceRoom(serverURL: url, channel: ch))
            applySanctions(serverURL: url, channel: ch)
        case .roomDeafened(let url, let ch):
            roomSanctions.deafen(true, in: RoomSanctions.VoiceRoom(serverURL: url, channel: ch))
            applySanctions(serverURL: url, channel: ch)
        case .roomUndeafened(let url, let ch):
            roomSanctions.deafen(false, in: RoomSanctions.VoiceRoom(serverURL: url, channel: ch))
            applySanctions(serverURL: url, channel: ch)
        case .roomKicked(let url, let ch, let banned):
            let wasInRoom = isInVoiceRoom(RoomSanctions.VoiceRoom(serverURL: url, channel: ch))
            if wasInRoom {
                Task { await voice.leave(notifyServer: false) }
            }
            if wasInRoom || url == activeServerURL {
                showToast(banned ? l10n.t("Banni du salon", "Banned from room") : l10n.t("Expulsé du salon", "Kicked from room"))
            }
        case .sound(let url, let ch, let from, let sound, let streamed):
            soundbox.received(sound, from: from, isHome: false, server: url, target: ch, streamed: streamed)
        case .sanctioned(let url, let member):
            soundbox.cut(member, server: url)
        case .wizz(let url, _, let author):
            // Sent to our call, whichever server is on screen.
            if author != voicePlaces[url]?.myID { triggerLocalWizzFeedback() }
        case .reported(let url):
            guard url == activeServerURL else { return }
            showToast(l10n.t("Signalement envoyé, merci.", "Report sent, thank you."))
        case .rateAsk(let url, let ask, let ctx):
            handleRateAsk(ask: ask, ctx: ctx, isHome: false, serverURL: url)
        case .error(let url, let code, let named):
            if !Self.nonFaultServerErrorCodes.contains(code.lowercased()) {
                api.reportErrorAsync(whereTag: "place_ws", message: "server_error:\(code)")
            }
            if url == activeServerURL, case .channel(let srv, let chID, _) = activeChat, srv == url {
                loadedChannels.insert(chID)
                loadedChannelsByServer[LocalCacheStore.normalizeServerURL(url), default: []].insert(chID)
            }
            var affectedVoice = false
            if let session = voice.session, !session.isHome, session.serverURL == url {
                affectedVoice = true
                endCallIfRefused(code: code)
            }
            if !named, let visit = roomVisit, visit.serverURL == url, visit.refused(by: code) {
                roomVisit = nil
                return showToast(code == "bad"
                    ? l10n.t("Ce salon n'existe plus", "This room no longer exists")
                    : VoiceRefusal.text(code: code, isHome: false, l10n: l10n) ?? code)
            }
            if serverWait.refused(url, code, named: named) { return }
            if let words = soundbox.refusedInRoom(code, server: url) { return soundbox.say(words) }
            guard url == activeServerURL || affectedVoice else { return }
            showToast(VoiceRefusal.text(code: code, isHome: false, l10n: l10n) ?? code)
        case .sendAnswered(_, let answer):
            handleSendAnswer(answer)
        case .refused(let url, let reason):
            let isActive = LocalCacheStore.normalizeServerURL(url) == LocalCacheStore.normalizeServerURL(activeServerURL)
            let visit = roomVisit?.serverURL == url ? roomVisit : nil
            if visit != nil { roomVisit = nil }
            if firstVoiceAt?.serverURL == url { firstVoiceAt = nil }
            if pendingVoiceJoin?.wait.serverURL == url { pendingVoiceJoin = nil }
            let lower = reason.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if lower == "left" { return serverLeft(at: url) }
            if lower == PlaceRefusal.identity, customServer(forURL: url) != nil { return ownSessionEnded(at: url, visit: visit) }
            if lower.contains("password"), let cs = customServer(forURL: url) {
                if let added = pendingSelfHostAddedURL, LocalCacheStore.normalizeServerURL(added) == LocalCacheStore.normalizeServerURL(url) {
                    pendingSelfHostAddedURL = nil
                }
                var updated = savedCustomServers
                if let idx = updated.firstIndex(where: { LocalCacheStore.normalizeServerURL($0.url) == LocalCacheStore.normalizeServerURL(url) }) {
                    updated[idx].password = nil
                    savedCustomServers = updated
                    store.savedCustomServers = updated
                }
                guard isActive else {
                    placeSocket.evict(serverURL: url)
                    return
                }
                let msg = l10n.t("Mot de passe incorrect pour ce serveur.", "Incorrect password for this server.")
                turnedAway(at: url, lacksPassword: true, visit: visit, saying: msg)
                return
            }
            if !PlaceRefusal.isOrdinary(lower) {
                let hosted = RooftopConfig.isTrustedRooftopHost(url, frontURL: api.frontURL)
                api.reportErrorAsync(whereTag: "place_ws", message: "refused:\(reason) hosted=\(hosted)")
            }
            let detail = PlaceRefusal.text(lower, l10n: l10n) ?? l10n.t("Connexion refusée par le serveur.", "Connection refused by server.")
            if isActive {
                showToast(detail)
            } else {
                placeSocket.evict(serverURL: url)
                let norm = LocalCacheStore.normalizeServerURL(url)
                let name = customServer(forURL: url)?.name
                    ?? spaces.first(where: { LocalCacheStore.normalizeServerURL($0.baseURL(frontURL: api.frontURL)) == norm })?.name
                if let name, !name.isEmpty {
                    showToast("\(name): \(detail)")
                }
            }
        }
    }

    /// Reconciles rail unread and mention badges for a non-active warm pooled server from its live handle counters.
    private func syncWarmSpaceUnreadBadge(for serverURL: String) {
        let norm = LocalCacheStore.normalizeServerURL(serverURL)
        guard let sp = spaces.first(where: {
            LocalCacheStore.normalizeServerURL($0.baseURL(frontURL: api.frontURL)) == norm
        }) else { return }
        let readsMap = Dictionary(uniqueKeysWithValues: placeSocket.cachedReads(for: serverURL).map { ($0.channel, $0) })
        spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: sp.slug, reads: countedReads(readsMap))
        updateAppBadge()
    }

    /// Whether the call of now is in this room of a server, never a private or group call.
    private func isInVoiceRoom(_ room: RoomSanctions.VoiceRoom) -> Bool {
        guard let call = voice.session, !call.isHome else { return false }
        return RoomSanctions.VoiceRoom(serverURL: call.serverURL, channel: call.targetID) == room
    }

    private func applySanctions(serverURL: String, channel: String) {
        let room = RoomSanctions.VoiceRoom(serverURL: serverURL, channel: channel)
        Task {
            guard isInVoiceRoom(room) else { return }
            let held = roomSanctions.held(in: room)
            // Cut by a moderator during a dictation, the microphone does not open again at its end.
            if held.muted || held.deafened { dictationRoomSnapshot?.muted = true }
            await voice.applyServerModeration(muted: held.muted, deafened: held.deafened)
        }
    }

    /// The server turned us away from the call we were joining, or it went on on another device: leave it here too.
    private func endCallIfRefused(code: String) {
        guard VoiceRefusal.endsCall(code: code, joinAccepted: voice.joinAccepted) else { return }
        Task { await voice.leave(notifyServer: false) }
    }

    private func recordTyping(targetKey: String, name: String) {
        typists.heard(name, in: targetKey)
        sayTypists()
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64((Typists.lasts + 0.1) * 1_000_000_000))
            self?.sayTypists()
        }
    }

    private func sayTypists() {
        let names = typists.names()
        if names != typingByTarget { typingByTarget = names }
    }

    private func captureCurrentWindowJPEGData() -> Data? {
        guard let scene = UIApplication.shared.connectedScenes.first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene,
              let window = scene.windows.first(where: \.isKeyWindow) else {
            return nil
        }
        let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
        let img = renderer.image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        let maxW: CGFloat = 1080
        let scale = img.size.width > maxW ? maxW / img.size.width : 1
        let target = CGSize(width: max(1, (img.size.width * scale).rounded()), height: max(1, (img.size.height * scale).rounded()))
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let resized = UIGraphicsImageRenderer(size: target, format: fmt).image { _ in
            img.draw(in: CGRect(origin: .zero, size: target))
        }
        return resized.jpegData(compressionQuality: 0.78)
    }
}

private extension SpaceEntry {
    static func fallbackInfo(slug: String, spaces: [SpaceEntry]) -> ServerInfo {
        if let hit = spaces.first(where: { $0.slug == slug }) {
            return ServerInfo(name: hit.name, icon: hit.icon)
        }
        return ServerInfo(name: slug == "hub" ? "Rooftop" : slug)
    }
}
