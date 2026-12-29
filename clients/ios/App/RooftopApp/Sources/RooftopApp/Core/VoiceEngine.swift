import AVFoundation
import Combine
import Foundation
import LiveKit

public enum VoiceE2eeStatus: String, Sendable {
    case off
    case negotiating
    case active
    case warning
}

public struct ActiveVoiceSession: Equatable, Sendable {
    public let isHome: Bool
    public let serverURL: String
    public let serverName: String
    public let targetID: String // channelId for Place, friend/group id for Home
    public let label: String
    public var connected: Bool
    public var muted: Bool
    public var deafened: Bool
    public var cameraEnabled: Bool
    /// Our screen is shown to the others. Set once it really is.
    public var screenOn = false
    public var serverMuted: Bool
    public var serverDeafened: Bool
    public var e2eeStatus: VoiceE2eeStatus
    public var e2eeEpoch: UInt64
    public var privacyCode: String
    public var unverifiedPeers: [String]
    public let startedAt: Date

    /// This same call as it is `now`, what changed meanwhile kept. Nil once it is over, or when another took its place:
    /// what waited must leave it alone.
    func still(_ now: ActiveVoiceSession?) -> ActiveVoiceSession? {
        guard let now, now.startedAt == startedAt, now.targetID == targetID, now.serverURL == serverURL else { return nil }
        return now
    }

    /// What the server is told of us, when something changes and again after a cut: written here alone, so neither forgets the camera, screen, or clip consent.
    public func told(noClips: Bool = false) -> VoiceState {
        VoiceState(channel: targetID, muted: muted, deafened: deafened, cam: cameraEnabled, screen: screenOn, noClips: noClips ? true : nil)
    }
}

public struct VoiceVideoTile: Identifiable {
    public let id: String
    public let participantID: String
    public let displayName: String
    public let isScreenShare: Bool
    public let hasScreenAudio: Bool
    public let track: VideoTrack
}

/// How one hears someone (voice and screen-share audio independently), for oneself alone.
struct Hearing: Codable, Equatable, Sendable {
    /// From 0 to 2: « 0 % » to « 200 % ».
    var volume = 1.0
    var muted = false
    /// From 0 to 2: « 0 % » to « 200 % » for this person's shared screen audio.
    var screenVolume = 1.0
    var screenMuted = false

    init(volume: Double = 1.0, muted: Bool = false, screenVolume: Double = 1.0, screenMuted: Bool = false) {
        self.volume = volume
        self.muted = muted
        self.screenVolume = screenVolume
        self.screenMuted = screenMuted
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        volume = try c.decodeIfPresent(Double.self, forKey: .volume) ?? 1.0
        muted = try c.decodeIfPresent(Bool.self, forKey: .muted) ?? false
        screenVolume = try c.decodeIfPresent(Double.self, forKey: .screenVolume) ?? 1.0
        screenMuted = try c.decodeIfPresent(Bool.self, forKey: .screenMuted) ?? false
    }

    func withVoice(volume: Double? = nil, muted: Bool? = nil) -> Hearing {
        Hearing(
            volume: volume ?? self.volume,
            muted: muted ?? self.muted,
            screenVolume: screenVolume,
            screenMuted: screenMuted
        )
    }

    func withScreen(volume: Double? = nil, muted: Bool? = nil) -> Hearing {
        Hearing(
            volume: self.volume,
            muted: self.muted,
            screenVolume: volume ?? screenVolume,
            screenMuted: muted ?? screenMuted
        )
    }

    static func gain(_ mine: Hearing, silenced: Bool, deafened: Bool) -> Double {
        deafened || silenced || mine.muted ? 0 : min(max(mine.volume, 0), 2)
    }

    static func screenGain(_ mine: Hearing, silenced: Bool, deafened: Bool) -> Double {
        deafened || silenced || mine.screenMuted ? 0 : min(max(mine.screenVolume, 0), 2)
    }
}

/// Native iOS Voice & Video Engine powered by LiveKit Swift SDK + CallKit + `rooftop-crypto` X-Wing OpenMLS SFrame E2EE.
@MainActor
public final class VoiceEngine: NSObject, ObservableObject {
    @Published public private(set) var session: ActiveVoiceSession?
    @Published public private(set) var speakingParticipantIDs: Set<String> = []
    @Published public private(set) var connectedParticipantIDs: Set<String> = []
    @Published public private(set) var videoTiles: [VoiceVideoTile] = []
    /// Display names of remote peers currently recording this call (from LiveKit `"rec"` signals).
    @Published public private(set) var recordingPeers: [String] = []
    /// The volume and the mute chosen for each person: it outlives the call and the app.
    @Published private(set) var hearing: [String: Hearing]
    /// Whom one blocked, by their ids in a call: not heard, and what was chosen above is left as it is.
    @Published var silenced: Set<String> = [] {
        didSet { if silenced != oldValue { applyHearing() } }
    }
    @Published public private(set) var lastError: String?
    /// The quality chosen for our camera, kept from one call to the next.
    @Published private(set) var cameraQuality: CameraQuality
    /// What one set for every call.
    @Published private(set) var choices: VoiceChoices
    /// The button to talk is held.
    @Published private(set) var talking = false
    private var releaseTask: Task<Void, Never>?
    private let cameraTurns = CameraTurns()
    private var frontCamera = true
    /// Our own picture before the camera is on. It goes nowhere: only this screen shows it.
    @Published private(set) var preview: LocalVideoTrack?
    private lazy var previewTurns = PreviewTurns<LocalVideoTrack>(shown: { [weak self] in self?.preview = $0 })

    public var onSendPlaceVoice: ((_ serverURL: String, _ state: VoiceState?) -> Void)?
    public var onSendPlaceMls: ((_ serverURL: String, _ channel: String, _ payload: [String: Any]) -> Bool)?
    public var onSendPlaceVoiceActivity: ((_ serverURL: String) -> Void)?
    public var onSendHomeVoice: ((_ target: String?, _ muted: Bool, _ deafened: Bool, _ cam: Bool, _ screen: Bool, _ noClips: Bool) -> Void)?
    public var onSendHomeMls: ((_ target: String, _ payload: [String: Any]) -> Bool)?
    /// The sound of a call that goes on is gone: a new pass is asked for.
    public var onRequestMedia: ((_ call: ActiveVoiceSession) -> Void)?
    public var onSessionEnded: (() -> Void)?
    /// The call was left because its encryption could not start.
    public var onCryptoUnavailable: (() -> Void)?
    public var onReportError: ((_ whereTag: String, _ message: String) -> Void)?
    public var onReportAudioIncident: ((_ kind: String, _ detail: String, _ view: String) -> Void)?

    /// Whether the server gave us our seat: its `media` pass came. Before that, a refusal ends the call.
    public private(set) var joinAccepted = false

    /// Back from a cut, our seat is asked for again: it is ours only once the server's pass comes.
    public func seatAskedAgain() { joinAccepted = false }

    /// Our seat was asked for again on the new connection: the encryption says again what the cut may have lost.
    public func signallingBack() { crypto?.signallingBack() }

    private var room: Room? {
        didSet {
            guard room == nil else { return }
            line?.letGo()
            line = nil
            screenAsked?.cancel()
        }
    }
    /// What lets our microphone, camera and screen into `room`, never before their encryption works.
    private var line: SealedLine?
    /// The system is asking what to show, or the screen is on its way to the room.
    private var screenAsked: Task<LocalVideoTrack?, Error>?
    /// The screen could not be shown: said by the call's page until the next try.
    @Published public var screenRefused = false
    private var mediaAgainTask: Task<Void, Never>?
    /// How long a call waits for its sound to come back, as on the web.
    private static let mediaHold: TimeInterval = 120
    /// Which room of which media server `room` is in, as whom: a pass for the same one leaves it alone.
    private var heldPlace: String?
    /// The last pass wins over those still being entered.
    private var passes = 0
    /// Monotonic call-session generation so a suspended `leave()` never tears down a newly joined call.
    private var sessionGeneration: UInt64 = 0
    private var activeCallKitGeneration: UInt64?
    private var crypto: VoiceCallCrypto?
    private var unread: UnreadTracks?
    private var peerRecorders: [String: (name: String, expiresAt: Date)] = [:]
    private static let recPeerTTL: TimeInterval = 150
    /// The server of this call asked for encryption: from then on it never goes without.
    private var mlsRequired = false
    /// Whether our microphone and camera may leave now: never before the keys, or the certainty that there are none.
    private var mayPublish: Bool { crypto?.status.map { $0.locked || $0.clear } ?? false }
    /// Ends the wait for the first keys: in clear on an old server, else by leaving.
    private var firstKeysTask: Task<Void, Never>?
    private var micTurn = MicrophoneTurn()
    /// Counts the times the sound was cut or opened, by the person or a moderator: an earlier wish that had to wait gives way to the last.
    private var wishes = 0
    /// Said when the encryption of our microphone or camera never came.
    static let notSealed = "Encryption keys could not be verified."
    /// Said while they cannot leave yet: they open by themselves.
    static let slow = "Slow connection"
    private var voiceActivityTask: Task<Void, Never>?
    /// Our name in the call, the one the others see us under.
    private(set) var localIdentity = ""

    private let callKit = CallKitManager.shared

    private let store: SessionStore

    init(store: SessionStore) {
        self.store = store
        hearing = store.hearing
        cameraQuality = store.cameraQuality
        choices = store.voiceChoices
        super.init()
        callKit.onSystemMuteChanged = { [weak self] muted in
            Task { @MainActor in
                await self?.setMuted(muted, fromCallKit: true)
            }
        }
        callKit.onSystemLeaveRequested = { [weak self] in
            Task { @MainActor in
                await self?.leave()
            }
        }
        callKit.onManualAudioSessionControlChanged = { manual in
            #if DEBUG
            if TestSound.wanted { return }
            #endif
            AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = !manual
        }
        callKit.onAudioEngineAvailabilityChanged = { [weak self] available in
            // Also when CallKit never gave the sound and we took it ourselves: nothing else would open the microphone.
            defer { if available { Task { @MainActor in await self?.openWaitingMicrophone() } } }
            #if DEBUG
            if TestSound.wanted { return }
            #endif
            try? AudioManager.shared.setEngineAvailability(available ? .default : .none)
        }
        callKit.onAudioActivated = { [weak self] in
            Task { @MainActor in
                await self?.openWaitingMicrophone()
            }
        }
    }

    /// Begin joining a voice room (Place) or DM/group call (Home). Server responds with `media` pass.
    public func join(
        isHome: Bool,
        serverURL: String,
        serverName: String,
        targetID: String,
        label: String,
        localIdentity: String,
        startMuted: Bool = false,
        deafened: Bool = false,
        preferSpeaker: Bool = true,
        moved: Bool = false
    ) async {
        sessionGeneration &+= 1
        let myGen = sessionGeneration
        if session != nil {
            // Taken elsewhere by the server, it is still one call: it already knows, and the connection is the same.
            await leave(notifyServer: !moved, ends: !moved)
        }
        guard sessionGeneration == myGen else { return }
        self.localIdentity = localIdentity
        lastError = nil
        joinAccepted = false
        screenRefused = false
        mlsRequired = false
        frontCamera = true

        // Request microphone permission up front BEFORE CallKit / WebRTC touch CoreAudio:
        // prevents iPadOS TCC + AVAudioEngine startup crashes on first voice join, and joins muted if denied.
        var effectiveStartMuted = startMuted
        #if DEBUG
        let skipMicPrompt = TestSound.wanted
        #else
        let skipMicPrompt = false
        #endif
        if !effectiveStartMuted && !skipMicPrompt {
            let hasMicPerm = await Self.ensureMicrophonePermission()
            if !hasMicPerm {
                effectiveStartMuted = true
                lastError = "Microphone permission required to unmute."
            }
        }

        guard sessionGeneration == myGen else { return }
        let newSession = ActiveVoiceSession(
            isHome: isHome,
            serverURL: serverURL,
            serverName: serverName,
            targetID: targetID,
            label: label,
            connected: false,
            muted: effectiveStartMuted,
            deafened: deafened,
            cameraEnabled: false,
            serverMuted: false,
            serverDeafened: false,
            e2eeStatus: .negotiating,
            e2eeEpoch: 0,
            privacyCode: "",
            unverifiedPeers: [],
            startedAt: Date()
        )
        session = newSession
        syncLiveActivity()
        AudioManager.shared.isSpeakerOutputPreferred = preferSpeaker || CallKitManager.isPadDevice
        activeCallKitGeneration = callKit.startOrUpdateCall(
            server: serverName,
            label: label,
            muted: effectiveStartMuted,
            video: false,
            preferSpeaker: preferSpeaker || CallKitManager.isPadDevice
        )

        if isHome {
            onSendHomeVoice?(targetID, effectiveStartMuted, deafened, false, false, !store.allowVoiceInClips)
        } else {
            onSendPlaceVoice?(serverURL, VoiceState(channel: targetID, muted: effectiveStartMuted, deafened: deafened, cam: false, noClips: store.allowVoiceInClips ? nil : true))
        }
    }

    /// Connect to LiveKit SFU once `media` arrives from the Place or Home signaling socket.
    public func handleMediaPass(
        isHome: Bool,
        serverURL: String,
        targetID: String,
        livekitURL: String,
        token: String,
        e2eeSuite: String?
    ) async {
        guard let current = session,
              current.isHome == isHome,
              current.targetID == targetID else {
            return
        }
        joinAccepted = true
        if e2eeSuite != nil { mlsRequired = true }

        // Extract room name from JWT `video.room` claim so MLS group scope matches desktop/web byte-for-byte.
        let jwtRoomName = Self.extractLiveKitRoomName(from: token) ?? targetID
        let place = "\(livekitURL) \(jwtRoomName) \(Self.extractLiveKitIdentity(from: token) ?? localIdentity)"
        passes += 1
        let mine = passes
        if let before = room {
            if place == heldPlace, await stillCarries(before) {
                guard mine == passes, room === before else { return }
                // Our connection to the server dropped, not the call: it never stopped, and nothing of it is started over.
                crypto?.goOn()
                refreshRoomParticipants()
                return
            }
            guard mine == passes, session?.targetID == targetID else { return }
            room = nil
            await before.disconnect()
            guard mine == passes, session?.targetID == targetID else { return }
        }

        let scope = RooftopConfig.voiceMlsScope(serverOrigin: serverURL, roomName: jwtRoomName)

        // Open the OpenMLS X-Wing session first: a call whose encryption cannot start is left, never joined in clear.
        closeCrypto()
        // The name the server gave us in this call, which its MLS messages use.
        localIdentity = Self.extractLiveKitIdentity(from: token) ?? localIdentity
        guard !localIdentity.isEmpty, e2eeSuite == nil || e2eeSuite == RooftopConfig.voiceMlsSuite else {
            await leaveWithoutCrypto("identity_known=\(!localIdentity.isEmpty) suite=\(e2eeSuite ?? "none")")
            return
        }
        // Prepare per-participant HKDF LiveKit SFrame KeyProvider.
        let kpOptions = KeyProviderOptions(
            sharedKey: false,
            ratchetSalt: Data(RooftopConfig.sframeRatchetSalt.utf8),
            // Every key comes from the group, none is derived from the one before. Looking for derived keys, the decoder
            // ends by putting the key it began with back in place, over the new one that came meanwhile.
            ratchetWindowSize: 0,
            failureTolerance: -1,
            keyRingSize: Int32(RooftopConfig.sframeKeyRingSize),
            keyDerivationAlgorithm: .hkdf
        )
        let kp = BaseKeyProvider(options: kpOptions)
        let opened: VoiceCallCrypto
        do {
            opened = try VoiceCallCrypto(identity: localIdentity, scope: scope, required: mlsRequired, keys: kp, host: cryptoHost())
        } catch {
            await leaveWithoutCrypto(RooftopErrorScrubber.describeError(error, context: "open_call"))
            return
        }

        let roomOptions = RoomOptions(
            adaptiveStream: true,
            dynacast: true,
            e2eeOptions: E2EEOptions(keyProvider: kp, encryptionType: .gcm)
        )
        #if DEBUG
        TestSound.shared.start()
        #endif

        let lkRoom = Room(delegate: self, roomOptions: roomOptions)
        room = lkRoom
        line = SealedLine(
            lkRoom,
            back: { [weak self] in
                await self?.settleMicrophone()
                await self?.openWaitingCamera()
            },
            hears: { [weak self] in self?.callKit.isAudioReady == true },
            tell: { [weak self] line, source, said in await self?.staysShut(line, source, said) }
        )

        heldPlace = place
        crypto = opened
        unread = UnreadTracks(
            look: { [weak lkRoom] who, sid in Self.look(at: sid, of: who, in: lkRoom) },
            heard: { [weak opened] who, ok in opened?.heard(who, ok: ok) }
        )
        opened.start()
        waitForFirstKeys()

        do {
            // The web's pace (`src/runtime/voice/pace.ts`): left to itself, the library waits up to 7 s between two tries.
            let options = ConnectOptions(reconnectAttempts: 30, reconnectMaxDelay: 2)
            try await lkRoom.connect(url: livekitURL, token: token, connectOptions: options)
            guard room === lkRoom, var active = session, active.targetID == targetID else {
                await lkRoom.disconnect()
                return
            }
            active.connected = true
            session = active
            // What was said of the sound we had lost is over.
            lastError = nil
            line?.encrypts(crypto?.status?.clear != true)
            refreshRoomParticipants()
            await openWaitingMicrophone()
            await openWaitingCamera()
            syncLiveActivity()
            startVoiceActivityHeartbeat()
        } catch {
            // Replaced by a newer pass, or left: not a failure.
            guard room === lkRoom else { return }
            lastError = error.localizedDescription
            if !RooftopErrorScrubber.isTransientNetwork(error) {
                let desc = RooftopErrorScrubber.describeError(error, context: "in_call=true isHome=\(isHome)")
                onReportError?("livekit_connect", desc)
                onReportAudioIncident?("livekit_connect", desc, isHome ? "dm_call" : "voice_room")
            }
            mediaLost(lkRoom)
        }
    }

    /// Whether `held` still has its way to the sound. One that is finding it again is given a moment: starting over takes longer.
    private func stillCarries(_ held: Room) async -> Bool {
        for _ in 0..<80 where held.connectionState == .reconnecting || held.connectionState == .connecting {
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        return held.connectionState == .connected
    }

    /// The call stays, shown as connecting. A new pass is asked for until one opens; after two minutes the call ends.
    /// Without our seat (our connection to the server is cut too), the message that gives it back comes with a pass.
    private func mediaLost(_ lost: Room) {
        guard room === lost, var active = session else { return }
        room = nil
        active.connected = false
        // The system's capture ended with the room: showing the screen again is the person's choice.
        active.screenOn = false
        session = active
        speakingParticipantIDs.removeAll()
        videoTiles.removeAll()
        // The next pass starts the encryption anew.
        closeCrypto()
        guard mediaAgainTask == nil else { return }
        mediaAgainTask = Task { @MainActor [weak self] in
            let until = Date().addingTimeInterval(Self.mediaHold)
            var pause: UInt64 = 1_200_000_000
            while true {
                try? await Task.sleep(nanoseconds: pause)
                pause = 2_500_000_000
                guard !Task.isCancelled, let self, let call = self.session else { return }
                if call.connected { break }
                // A pass came and its room is being entered.
                if self.room != nil { continue }
                if Date() > until {
                    self.lastError = "Media connection lost"
                    // In its own task: leaving cancels this one.
                    Task { await self.leave() }
                    return
                }
                if self.joinAccepted { self.onRequestMedia?(call) }
            }
            self?.mediaAgainTask = nil
        }
    }

    /// Toggle or set local microphone mute reliably across LiveKit, CallKit, AVAudioSession, and Rooftop signaling.
    public func setMuted(_ muted: Bool, fromCallKit: Bool = false) async {
        guard var current = session else { return }
        if !muted && (current.serverMuted || current.serverDeafened) {
            return
        }
        wishes += 1
        let mine = wishes
        if !muted {
            // Ensure iOS microphone permission is granted before attempting to unmute (iOS 16+ safe).
            let hasMicPerm = await Self.ensureMicrophonePermission()
            guard let latest = current.still(session) else { return }
            guard hasMicPerm else {
                lastError = "Microphone permission required to unmute."
                return
            }
            // Cut again meanwhile, by the person or by a moderator.
            guard mine == wishes, !latest.serverMuted, !latest.serverDeafened else { return }
            current = latest
            callKit.ensureAudioSessionReadyForMicrophone()
        }

        let prevDeafened = current.deafened
        current.muted = muted
        if !muted && current.deafened {
            current.deafened = false
        }
        session = current
        if prevDeafened != current.deafened { applyHearing() }

        let shouldEnableMic = wantsMicrophone
        if let line {
            do {
                // Without the sound CallKit gives, it opens once given (`openWaitingMicrophone`).
                if !shouldEnableMic || (mayPublish && callKit.isAudioReady) {
                    try await line.microphone(shouldEnableMic)
                }
                lastError = nil
            } catch {
                // Retry once after explicitly re-activating VoIP playAndRecord audio session (recovers from
                // CallKit / ambient / background interruption transitions on iOS).
                if shouldEnableMic {
                    // Muted again or left meanwhile: nothing to open any more.
                    guard self.line === line, wantsMicrophone else { return }
                    callKit.ensureAudioSessionReadyForMicrophone()
                    try? AVAudioSession.sharedInstance().setActive(true)
                    do {
                        try await line.microphone(true)
                        lastError = nil
                    } catch {
                        // Cut meanwhile: that cut holds.
                        guard self.line === line, wantsMicrophone, var now = current.still(session) else { return }
                        now.muted = true
                        now.deafened = prevDeafened
                        session = now
                        applyHearing()
                        lastError = error.localizedDescription
                        let desc = RooftopErrorScrubber.describeError(error, context: "in_call=true set_mic_enabled=true")
                        onReportError?("audio_mic", desc)
                        onReportAudioIncident?("mic_open_failed", desc, current.isHome ? "dm_call" : "voice_room")
                        pushVoiceStateToServer(now)
                        // Shown muted, it is: what it managed to send before failing is shut too.
                        try? await line.microphone(false)
                        return
                    }
                } else {
                    lastError = error.localizedDescription
                }
            }
        }
        guard let now = current.still(session) else { return }
        current = now
        if !fromCallKit {
            callKit.startOrUpdateCall(
                server: current.serverName,
                label: current.label,
                muted: current.muted,
                video: current.cameraEnabled,
                preferSpeaker: callKit.wantSpeaker
            )
        }
        pushVoiceStateToServer(current)
        syncLiveActivity()
    }

    public func toggleMute() async {
        guard let current = session else { return }
        await setMuted(!current.muted)
    }

    public func setDeafened(_ deafened: Bool) async {
        guard var current = session else { return }
        if !deafened && current.serverDeafened { return }
        wishes += 1
        current.deafened = deafened
        if deafened {
            current.muted = true
        }
        session = current
        applyHearing()
        if let line {
            let enableMic = wantsMicrophone
            if !enableMic || (mayPublish && callKit.isAudioReady) {
                try? await line.microphone(enableMic)
            }
        }
        guard let now = current.still(session) else { return }
        current = now
        callKit.startOrUpdateCall(
            server: current.serverName,
            label: current.label,
            muted: current.muted,
            video: current.cameraEnabled,
            preferSpeaker: callKit.wantSpeaker
        )
        pushVoiceStateToServer(current)
        syncLiveActivity()
    }

    public func toggleDeafen() async {
        guard let current = session else { return }
        await setDeafened(!current.deafened)
    }

    /// True when LiveKit can immediately publish/unpublish the camera without throwing `Invalid state(Publisher is nil)`.
    /// If the user enables the camera while still connecting or waiting for MLS keys, `openWaitingCamera()` opens it once ready.
    public nonisolated static func canApplyCameraToggleNow(
        nextEnabled: Bool,
        mayPublish: Bool,
        isConnected: Bool
    ) -> Bool {
        isConnected && (!nextEnabled || mayPublish)
    }

    public func toggleCamera() async {
        guard var current = session else { return }
        let next = !current.cameraEnabled
        current.cameraEnabled = next
        session = current
        // Turned on before the room connects or before the keys arrive, openWaitingCamera() opens it once ready.
        // Turned off, it closes at once, a cut of the network or not.
        if let lk = room, !next || Self.canApplyCameraToggleNow(
            nextEnabled: next,
            mayPublish: mayPublish,
            isConnected: lk.connectionState == .connected
        ) {
            await openCamera(lk, "set_camera=\(next)")
        }
        // What changed while the camera opened is kept, and a call left meanwhile stays left.
        guard let now = current.still(session) else { return }
        callKit.startOrUpdateCall(
            server: now.serverName,
            label: now.label,
            muted: now.muted,
            video: now.cameraEnabled,
            preferSpeaker: callKit.wantSpeaker
        )
        pushVoiceStateToServer(now)
    }

    /// The microphone of someone who is not muted, once all it needs is there: the room, the keys, and the sound that
    /// CallKit gives (capture started before that keeps it shut, or crashes on iPad). Each of the three calls this.
    /// Asked while it opens (the button let go then pressed again, another room), it looks once more at what is wanted by then.
    private func openWaitingMicrophone() async {
        while micTurn.begins() {
            await openMicrophoneIfWanted()
            guard micTurn.ended() else { return }
        }
    }

    private func openMicrophoneIfWanted() async {
        // One that is still on but already told to shut has to be opened again.
        guard wantsMicrophone, mayPublish, callKit.isAudioReady, let lk = room, let line, lk.connectionState == .connected,
              !(lk.localParticipant.isMicrophoneEnabled() && line.wants(.microphone)) else { return }
        callKit.ensureAudioSessionReadyForMicrophone()
        guard callKit.isAudioReady else { return }
        do {
            do {
                try await line.microphone(true)
            } catch {
                // Another app or the ring may still hold the sound: once more on a session taken again.
                try? await Task.sleep(nanoseconds: 400_000_000)
                guard room === lk, wantsMicrophone else { return }
                callKit.ensureAudioSessionReadyForMicrophone()
                try? AVAudioSession.sharedInstance().setActive(true)
                try await line.microphone(true)
            }
            // Muted while it was opening.
            if room === lk, !wantsMicrophone { try? await line.microphone(false) }
        } catch {
            guard room === lk, var current = session, lk.connectionState == .connected else { return }
            // Never shown as heard while nobody hears: muted, and said.
            current.muted = true
            session = current
            lastError = error.localizedDescription
            pushVoiceStateToServer(current)
            syncLiveActivity()
            let desc = RooftopErrorScrubber.describeError(error, context: "in_call=true at_join=true")
            onReportError?("audio_mic", desc)
            onReportAudioIncident?("mic_open_failed", desc, current.isHome ? "dm_call" : "voice_room")
            // Shown muted, it is: what it managed to send before failing is shut too.
            try? await line.microphone(false)
        }
    }

    /// Never shown as heard or seen without its encryption: shut, and said. Turned on again, it is sent anew.
    private func staysShut(_ shut: SealedLine, _ source: SealedSteps.Source, _ said: SealedWait.Said?) async {
        guard line === shut, var current = session else { return }
        guard said == .never else {
            if said == .slow { lastError = Self.slow } else if lastError == Self.slow { lastError = nil }
            return
        }
        switch source {
        case .microphone: current.muted = true
        case .camera: current.cameraEnabled = false
        case .screen: current.screenOn = false
        }
        session = current
        lastError = Self.notSealed
        onReportError?("voice_seal", "source=\(source)")
        callKit.startOrUpdateCall(
            server: current.serverName,
            label: current.label,
            muted: current.muted,
            video: current.cameraEnabled,
            preferSpeaker: callKit.wantSpeaker
        )
        pushVoiceStateToServer(current)
        syncLiveActivity()
        await shut.drop(source)
        refreshVideoTiles()
    }

    private var wantsMicrophone: Bool {
        guard let session else { return false }
        return choices.opensMicrophone(cut: session.muted || session.deafened || session.serverMuted || session.serverDeafened, held: talking)
    }

    /// The microphone as it is wanted now. The last wish wins, however fast the button is pressed and let go.
    private func settleMicrophone() async {
        if !wantsMicrophone { try? await line?.microphone(false) }
        await openWaitingMicrophone()
    }

    /// The button to talk is pressed, or let go.
    func talk(_ held: Bool) {
        releaseTask?.cancel()
        releaseTask = Task {
            if !held {
                try? await Task.sleep(nanoseconds: VoiceChoices.releaseNanoseconds)
            }
            // Let go, pressed again, or the call left before this ran.
            guard !Task.isCancelled else { return }
            guard talking != held else { return }
            talking = held
            // Pressed again meanwhile, this one still has to finish what it began.
            Task { await settleMicrophone() }
        }
    }

    /// The camera as it was chosen while the call had no keys, was not connected yet, or was finding its way again.
    private func openWaitingCamera() async {
        guard mayPublish, session?.cameraEnabled == true, let lk = room, carries(lk) else { return }
        await openCamera(lk, "open_waiting_camera")
    }

    /// Another quality for our camera: one already on takes it at once.
    func setCameraQuality(_ next: CameraQuality) async {
        guard next != cameraQuality else { return }
        cameraQuality = next
        store.cameraQuality = next
        guard mayPublish, session?.cameraEnabled == true, let lk = room else { return }
        await openCamera(lk, "camera_quality=\(next.rawValue)")
    }

    /// Shows our own picture, or closes it: the camera is then off. False when it could not open.
    @discardableResult
    func showPreview(_ on: Bool) async -> Bool {
        let wanted = on && session?.cameraEnabled == false
        do {
            try await previewTurns.show(wanted ? CameraWish(quality: cameraQuality, front: frontCamera, blur: choices.blur) : nil)
            return true
        } catch {
            onReportError?("voice_camera", RooftopErrorScrubber.describeError(error, context: "preview"))
            return false
        }
    }

    /// A short cut leaves the room « connected ».
    private func carries(_ lk: Room) -> Bool { lk.connectionState == .connected && line?.carries == true }

    /// The camera as it is wanted now: on or off, at which quality and from which side.
    private func settleCamera(_ lk: Room) async throws {
        // Off at once, even while it is opening.
        if session?.cameraEnabled != true { try? await line?.camera(nil) }
        try await cameraTurns.settle(
            lk,
            wanted: {
                guard room === lk, mayPublish, session?.cameraEnabled == true else { return nil }
                return CameraWish(quality: cameraQuality, front: frontCamera, blur: choices.blur)
            },
            open: { carries(lk) },
            put: { wish in
                // One camera at a time: the preview gives its place.
                if wish != nil { try? await previewTurns.show(nil) }
                try await line?.camera(wish)
            }
        )
        refreshVideoTiles()
    }

    /// One that cannot open is said off, here and to the others.
    private func openCamera(_ lk: Room, _ context: String) async {
        do {
            try await settleCamera(lk)
        } catch {
            guard room === lk else { return }
            lastError = error.localizedDescription
            onReportError?("voice_camera", RooftopErrorScrubber.describeError(error, context: context))
            guard var current = session else { return }
            current.cameraEnabled = false
            session = current
            pushVoiceStateToServer(current)
        }
    }

    /// Whether this iPhone can show its screen: Apple's capture from inside an app came with iOS 27.
    public static var canShowScreen: Bool {
        #if canImport(ScreenCaptureKit) && !targetEnvironment(macCatalyst)
        if #available(iOS 27.0, *) { return !ProcessInfo.processInfo.isiOSAppOnMac }
        #endif
        return false
    }

    /// The system asks what to show, each time. Never before the keys, and black for the others until the screen itself is
    /// encrypted (`SealedLine`).
    public func toggleScreen() async {
        guard let call = session, let lk = room, call.connected else { return }
        screenRefused = false
        if call.screenOn || screenAsked != nil {
            screenAsked?.cancel()
            await stopScreen(lk)
            screenEnded(lk)
            return
        }
        let sources = lk.localParticipant.permissions.canPublishSources
        guard mayPublish, carries(lk), let line, sources.isEmpty || sources.contains(Track.Source.screenShareVideo.rawValue) else {
            screenRefused = true
            return
        }
        let asked = Task { @MainActor in try await line.showScreen() }
        screenAsked = asked
        defer { screenAsked = nil }
        do {
            let shown = try await asked.value
            guard room === lk, var active = session else { return await line.drop(.screen) }
            guard let track = shown else {
                // Stopped by us, or its encryption never came (`staysShut`): said already. Else the way was cut meanwhile.
                if !asked.isCancelled { screenRefused = true }
                return
            }
            // Stopped from the system's own indicator, the capture ends without telling the room.
            track.capturer.add(delegate: self)
            guard track.capturer.captureState == .started else { return captureEnded() }
            active.screenOn = true
            session = active
            pushVoiceStateToServer(active)
        } catch {
            // Closing the system's window is an answer, not a failure.
            guard !asked.isCancelled, (error as? LiveKitError)?.type != .cancelled, room === lk else { return }
            screenRefused = true
            onReportError?("voice_screen", RooftopErrorScrubber.describeError(error, context: "start"))
        }
    }

    /// Black at once, then gone, even while the way is cut: the capture itself has to end.
    private func stopScreen(_ lk: Room) async {
        await line?.drop(.screen)
        // One the library was sending again meanwhile goes too.
        _ = try? await lk.localParticipant.setScreenShare(enabled: false)
    }

    private func screenEnded(_ lk: Room) {
        guard room === lk, var active = session, active.screenOn else { return }
        active.screenOn = false
        session = active
        pushVoiceStateToServer(active)
    }

    fileprivate func captureEnded() {
        guard let lk = room, session != nil else { return }
        Task {
            await stopScreen(lk)
            screenEnded(lk)
        }
    }

    /// Flips between front and rear iPhone cameras while video is active (matches Android `flipCamera`).
    public func flipCamera() async {
        guard session?.cameraEnabled == true else { return }
        frontCamera.toggle()
        guard mayPublish, let lk = room else { return }
        await openCamera(lk, "flip_camera")
    }

    func hears(_ id: String) -> Hearing { hearing[id] ?? Hearing() }

    /// Changes how one hears someone (voice and/or shared screen), at once and for the calls to come.
    func hear(_ id: String, _ now: Hearing) {
        let next = Hearing(
            volume: min(max(now.volume, 0), 2),
            muted: now.muted,
            screenVolume: min(max(now.screenVolume, 0), 2),
            screenMuted: now.screenMuted
        )
        hearing[id] = next == Hearing() ? nil : next
        store.hearing = hearing
        applyHearing()
    }

    func setScreenVolume(_ id: String, volume: Double) {
        let clamped = min(max(volume, 0), 2)
        hear(id, hears(id).withScreen(volume: clamped, muted: clamped == 0 ? true : false))
    }

    func toggleScreenMute(_ id: String) {
        let cur = hears(id)
        let nextMuted = !cur.screenMuted
        let nextVol = !nextMuted && cur.screenVolume == 0 ? 1.0 : cur.screenVolume
        hear(id, cur.withScreen(volume: nextVol, muted: nextMuted))
    }

    /// Signed out: the next account starts with everybody at 100 %.
    func forgetHearing() {
        hearing = [:]
        store.hearing = [:]
        silenced = []
    }

    func gain(for id: String) -> Double {
        choices.loudness(Hearing.gain(hears(id), silenced: silenced.contains(id), deafened: session.map { $0.deafened || $0.serverDeafened } ?? false))
    }

    /// Changes one of the choices made for every call: it holds at once in this one.
    func choose(_ change: (inout VoiceChoices) -> Void) {
        var next = choices
        change(&next)
        guard next != choices else { return }
        let before = choices
        choices = next
        store.voiceChoices = next
        applyHearing()
        if before.blur != next.blur { Task { await openWaitingCamera() } }
        if before.holdToTalk != next.holdToTalk { Task { await settleMicrophone() } }
    }

    func screenGain(for id: String) -> Double {
        Hearing.screenGain(hears(id), silenced: silenced.contains(id), deafened: session.map { $0.deafened || $0.serverDeafened } ?? false)
    }

    public func applyServerModeration(muted: Bool? = nil, deafened: Bool? = nil) async {
        guard var current = session else { return }
        if let muted {
            current.serverMuted = muted
            if muted { current.muted = true }
        }
        if let deafened {
            current.serverDeafened = deafened
            if deafened {
                current.deafened = true
                current.muted = true
            }
        }
        session = current
        if muted == true || deafened == true { wishes += 1 }
        applyHearing()
        if current.muted || current.serverMuted || current.serverDeafened {
            try? await line?.microphone(false)
        }
    }

    public func leave(notifyServer: Bool = true, ends: Bool = true) async {
        let prev = session
        let leavingGen = sessionGeneration
        let leavingCallKitGen = activeCallKitGeneration
        activeCallKitGeneration = nil
        voiceActivityTask?.cancel()
        voiceActivityTask = nil
        mediaAgainTask?.cancel()
        mediaAgainTask = nil
        session = nil
        releaseTask?.cancel()
        talking = false
        speakingParticipantIDs.removeAll()
        connectedParticipantIDs.removeAll()
        videoTiles.removeAll()
        peerRecorders.removeAll()
        recordingPeers = []
        closeCrypto()
        syncLiveActivity()
        Task { await showPreview(false) }

        if let lk = room {
            room = nil
            await lk.disconnect()
        }
        let superseded = sessionGeneration != leavingGen || session != nil
        if let leavingCallKitGen {
            callKit.endCall(ifGeneration: leavingCallKitGen)
        } else if !superseded {
            callKit.endCall()
        }

        if notifyServer, let prev {
            if prev.isHome {
                if !(session?.isHome == true) {
                    onSendHomeVoice?(nil, false, false, false, false, false)
                }
            } else if !(session?.isHome == false && session?.serverURL == prev.serverURL) {
                onSendPlaceVoice?(prev.serverURL, nil)
            }
        }
        if ends, !superseded { onSessionEnded?() }
    }

    // MARK: - Encryption (the logic is in `VoiceCallCrypto`)

    public func handleMlsMessage(_ raw: [String: AnyCodable]) { crypto?.server(raw) }

    private func cryptoHost() -> VoiceCallCrypto.Host {
        VoiceCallCrypto.Host(
            send: { [weak self] op in self?.sendMlsOp(op) ?? false },
            encrypt: { [weak self] on in self?.line?.encrypts(on) },
            changed: { [weak self] now in self?.cryptoChanged(now) },
            report: { [weak self] why in self?.onReportError?("voice_mls", why) }
        )
    }

    private func cryptoChanged(_ now: VoiceCallStatus) {
        guard var current = session else { return }
        current.e2eeStatus = VoiceE2eeStatus(rawValue: now.state.status) ?? .negotiating
        current.e2eeEpoch = now.state.epoch
        current.privacyCode = now.state.privacyCode
        current.unverifiedPeers = now.state.unverifiedPeers
        if current != session { session = current }
        guard now.locked || now.clear else { return }
        firstKeysTask?.cancel()
        Task { @MainActor [weak self] in
            await self?.openWaitingMicrophone()
            await self?.openWaitingCamera()
        }
    }

    /// An old server says nothing of encryption: after 1.5 s the call goes on in clear, as on every other app. Where
    /// encryption is required, a call whose keys never came while the server was there to give them is left at 30 s.
    private func waitForFirstKeys() {
        firstKeysTask = Task { @MainActor [weak self, mlsRequired] in
            guard mlsRequired else {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if !Task.isCancelled { self?.crypto?.noAnswer() }
                return
            }
            var waited = 0
            while waited < 30 {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self else { return }
                if self.joinAccepted, self.session?.connected == true { waited += 1 }
            }
            // In its own task: leaving cancels this one.
            Task { [weak self] in await self?.leaveWithoutCrypto("handshake_timeout seen_state=\(self?.crypto?.status?.seen ?? false)") }
        }
    }

    private func leaveWithoutCrypto(_ why: String) async {
        onReportError?("voice_mls", "crypto_unavailable: \(why)")
        await leave()
        onCryptoUnavailable?()
    }

    private func closeCrypto() {
        firstKeysTask?.cancel()
        firstKeysTask = nil
        unread?.close()
        unread = nil
        crypto?.close()
        crypto = nil
    }

    private func sendMlsOp(_ payload: [String: Any]) -> Bool {
        guard let current = session else { return false }
        return current.isHome
            ? onSendHomeMls?(current.targetID, payload) ?? false
            : onSendPlaceMls?(current.serverURL, current.targetID, payload) ?? false
    }

    // MARK: - Helpers

    /// Re-sends our current voice state (e.g. after toggling recording/clip consent mid-call).
    public func resyncVoiceState() {
        guard let current = session else { return }
        pushVoiceStateToServer(current)
    }

    private func pushVoiceStateToServer(_ current: ActiveVoiceSession) {
        if current.isHome {
            onSendHomeVoice?(current.targetID, current.muted, current.deafened, current.cameraEnabled, current.screenOn, !store.allowVoiceInClips)
        } else {
            onSendPlaceVoice?(current.serverURL, current.told(noClips: !store.allowVoiceInClips))
        }
    }

    internal func handleRecSignal(from senderID: String, fallbackName: String, data: Data, now: Date = Date()) {
        guard !senderID.isEmpty,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let on = obj["on"] as? Bool else {
            return
        }
        if on {
            let rawName = (obj["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let label = rawName.isEmpty ? (fallbackName.isEmpty ? senderID : fallbackName) : rawName
            peerRecorders[senderID] = (name: label, expiresAt: now.addingTimeInterval(Self.recPeerTTL))
        } else {
            peerRecorders.removeValue(forKey: senderID)
        }
        publishRecordingPeers(now: now)
    }

    private func publishRecordingPeers(now: Date = Date(), presentIDs: Set<String>? = nil) {
        peerRecorders = peerRecorders.filter { id, entry in
            entry.expiresAt > now && (presentIDs == nil || presentIDs!.contains(id))
        }
        let sorted = Array(Set(peerRecorders.values.map(\.name))).sorted()
        if recordingPeers != sorted {
            recordingPeers = sorted
        }
    }

    private func applyHearing() {
        guard let lk = room else { return }
        for participant in lk.remoteParticipants.values {
            let pid = participant.identity?.stringValue ?? ""
            let voiceGain = gain(for: pid)
            let shareGain = screenGain(for: pid)
            for pub in participant.audioTracks {
                let target = pub.source == .screenShareAudio ? shareGain : voiceGain
                (pub.track as? RemoteAudioTrack)?.volume = target
            }
        }
    }

    private func syncLiveActivity() {
        VoiceLiveActivityManager.shared.sync(
            session: session,
            participantCount: max(1, connectedParticipantIDs.count),
            speakingCount: speakingParticipantIDs.count
        )
    }

    private func startVoiceActivityHeartbeat() {
        voiceActivityTask?.cancel()
        voiceActivityTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                await MainActor.run {
                    guard let self, let current = self.session, !current.isHome, !current.muted else { return }
                    self.onSendPlaceVoiceActivity?(current.serverURL)
                }
            }
        }
    }

    private func refreshRoomParticipants() {
        guard let lk = room else { return }
        var ids = Set<String>()
        if let localID = lk.localParticipant.identity?.stringValue {
            ids.insert(localID)
        }
        for p in lk.remoteParticipants.values {
            if let id = p.identity?.stringValue { ids.insert(id) }
        }
        connectedParticipantIDs = ids
        publishRecordingPeers(presentIDs: ids)
        if lk.connectionState == .connected { crypto?.peers(ids) }
        refreshVideoTiles()
        syncLiveActivity()
    }

    private func refreshVideoTiles() {
        guard let lk = room else {
            videoTiles = []
            return
        }
        var tiles: [VoiceVideoTile] = []
        if let localCam = lk.localParticipant.firstCameraVideoTrack {
            let lid = lk.localParticipant.identity?.stringValue ?? localIdentity
            tiles.append(VoiceVideoTile(
                id: "local-cam",
                participantID: lid,
                displayName: lk.localParticipant.name ?? "You",
                isScreenShare: false,
                hasScreenAudio: false,
                track: localCam
            ))
        }
        for p in lk.remoteParticipants.values {
            let pid = p.identity?.stringValue ?? p.sid?.stringValue ?? UUID().uuidString
            let name = p.name ?? pid
            let hasShareSound = p.audioTracks.contains { $0.source == .screenShareAudio && !$0.isMuted && $0.track != nil }
            for pub in p.videoTracks {
                guard let track = pub.track as? VideoTrack, !pub.isMuted else { continue }
                let isScreen = pub.source == .screenShareVideo
                tiles.append(VoiceVideoTile(
                    id: "\(pid)-\(pub.sid.stringValue)",
                    participantID: pid,
                    displayName: name,
                    isScreenShare: isScreen,
                    hasScreenAudio: isScreen && hasShareSound,
                    track: track
                ))
            }
        }
        videoTiles = tiles
    }

    private static func ensureMicrophonePermission() async -> Bool {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted:
                return true
            case .denied:
                return false
            case .undetermined:
                return await AVAudioApplication.requestRecordPermission()
            @unknown default:
                return true
            }
        } else {
            let session = AVAudioSession.sharedInstance()
            switch session.recordPermission {
            case .granted:
                return true
            case .denied:
                return false
            case .undetermined:
                return await withCheckedContinuation { cont in
                    session.requestRecordPermission { granted in
                        cont.resume(returning: granted)
                    }
                }
            @unknown default:
                return true
            }
        }
    }

    private static func liveKitClaims(from jwt: String) -> [String: Any]? {
        let parts = jwt.split(separator: ".")
        guard parts.count >= 2, let payloadData = Base64URL.decode(String(parts[1])) else { return nil }
        return try? JSONSerialization.jsonObject(with: payloadData) as? [String: Any]
    }

    static func extractLiveKitIdentity(from jwt: String) -> String? {
        guard let id = liveKitClaims(from: jwt)?["sub"] as? String, !id.isEmpty else { return nil }
        return id
    }

    private static func extractLiveKitRoomName(from jwt: String) -> String? {
        guard let json = liveKitClaims(from: jwt),
              let video = json["video"] as? [String: Any],
              let roomName = video["room"] as? String,
              !roomName.isEmpty else {
            return nil
        }
        return roomName
    }
}

extension VoiceEngine: VideoCapturerDelegate {
    nonisolated public func capturer(_ capturer: VideoCapturer, didUpdate state: VideoCapturer.CapturerState) {
        guard state == .stopped else { return }
        Task { @MainActor in
            if self.session?.screenOn == true { self.captureEnded() }
        }
    }
}

extension VoiceEngine: RoomDelegate {
    nonisolated public func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        let over = Self.mediaEndsCall(error?.type)
        Task { @MainActor in
            // One we closed ourselves is no longer ours by now.
            if !over { self.mediaLost(room) } else if self.room === room { await self.leave() }
        }
    }

    /// Whether the sound that ended for `why` ends the call too: only when its room is gone. Whatever else closed it, the
    /// server says whether we still have our seat when we ask for a new pass, and the call never stays on screen without sound.
    nonisolated static func mediaEndsCall(_ why: LiveKitErrorType?) -> Bool { why == .roomDeleted }

    nonisolated public func room(_ room: Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState) {
        let ok: Bool
        switch state {
        case .ok, .key_ratcheted: ok = true
        case .missing_key, .decryption_failed: ok = false
        default: return
        }
        let sid = trackPublication.sid
        Task { @MainActor in
            guard self.room === room,
                  let who = room.remoteParticipants.values.first(where: { $0.trackPublications[sid] != nil })?.identity else { return }
            self.unread?.changed(who.stringValue, sid.stringValue, readable: ok)
        }
    }

    /// Whether more arrives of a track that could not be read. The library counts what a track receives, once a second,
    /// only when asked to: until its first count there is no telling.
    private static func look(at sid: String, of who: String, in room: Room?) -> UnreadTracks.Look {
        let person = room?.remoteParticipants.values.first { $0.identity?.stringValue == who }
        guard let track = person?.trackPublications.values.first(where: { $0.sid.stringValue == sid })?.track else { return .gone }
        let received = (track.statistics?.inboundRtpStream ?? []).compactMap(\.bytesReceived)
        guard !received.isEmpty else {
            Task { await track.set(reportStatistics: true) }
            return .unknown
        }
        return .arrived(received.reduce(0, +))
    }

    nonisolated public func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        Task { @MainActor in self.refreshRoomParticipants() }
    }

    nonisolated public func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        Task { @MainActor in self.refreshRoomParticipants() }
    }

    nonisolated public func room(_ room: Room, didUpdateSpeakingParticipants participants: [Participant]) {
        let ids = Set(participants.compactMap { $0.identity?.stringValue })
        Task { @MainActor in self.speakingParticipantIDs = ids }
    }

    nonisolated public func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        Task { @MainActor in
            if let audio = publication.track as? RemoteAudioTrack {
                #if DEBUG
                if TestSound.wanted { audio.add(audioRenderer: TestSound.shared) }
                #endif
                let pid = participant.identity?.stringValue ?? ""
                audio.volume = publication.source == .screenShareAudio ? self.screenGain(for: pid) : self.gain(for: pid)
            }
            self.refreshVideoTiles()
        }
    }

    nonisolated public func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        guard topic == "rec" else { return }
        let senderID = participant?.identity?.stringValue ?? ""
        let fallbackName = participant?.name ?? senderID
        Task { @MainActor in
            guard self.room === room else { return }
            self.handleRecSignal(from: senderID, fallbackName: fallbackName, data: data)
        }
    }

    nonisolated public func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        Task { @MainActor in self.refreshVideoTiles() }
    }

    nonisolated public func room(_ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool) {
        Task { @MainActor in self.refreshVideoTiles() }
    }
}
