import AVFoundation
@preconcurrency import CallKit
import Foundation
import UIKit

public enum NativeAudioRouteKind: String, Sendable {
    case speaker
    case earpiece
    case bluetooth
    case wired

    public var systemImage: String {
        switch self {
        case .speaker: return "speaker.wave.3.fill"
        case .earpiece: return "iphone.gen3"
        case .bluetooth: return "airpodspro"
        case .wired: return "headphones"
        }
    }
}

/// Native iOS CallKit + AVAudioSession + Audio Route coordinator (zero Capacitor dependency).
/// Preserves CN/MIIT CallKit fallback, programmatic mute deduplication, GSM hold/unhold recovery,
/// and ambient audio restoration when idle so Rooftop never interrupts Spotify/Apple Music outside calls.
@MainActor
public final class CallKitManager: NSObject, ObservableObject {
    public static let shared = CallKitManager()

    @Published public private(set) var currentRoute: NativeAudioRouteKind = .earpiece
    @Published public private(set) var wantSpeaker: Bool = true
    @Published public private(set) var isCallActive: Bool = false
    @Published public private(set) var isHeld: Bool = false

    public var onSystemMuteChanged: ((Bool) -> Void)?
    public var onSystemLeaveRequested: (() -> Void)?
    public var onSystemHoldChanged: ((Bool) -> Void)?
    public var onAudioActivated: (() -> Void)?
    /// Fired when CallKit takes/releases exclusive AVAudioSession ownership so LiveKit's AudioSessionEngineObserver
    /// never fights CallKit over `.playback`/`.playAndRecord` or `setActive(true)` during call setup.
    public var onManualAudioSessionControlChanged: ((Bool) -> Void)?
    /// Fired when LiveKit's audio engine should pause (`.none`) while waiting for CallKit `didActivate`,
    /// then resume (`.default`) once the audio session is active (prevents CoreAudio 0 Hz / VPIO crashes on iPadOS).
    public var onAudioEngineAvailabilityChanged: ((Bool) -> Void)?
    public var onReportError: ((String, String) -> Void)?
    public var onIncomingCallAnswered: ((_ callKey: String, _ callerName: String) -> Void)?
    public var onIncomingCallDeclined: ((_ callKey: String) -> Void)?
    /// Fired if CallKit asynchronously rejects `reportNewIncomingCall` so UI can fall back to the in-app ring banner.
    public var onIncomingCallReportFailed: ((_ callKey: String, _ callerName: String) -> Void)?

    private var provider: CXProvider?
    private let callController = CXCallController()
    public let callKitEnabled = !CallKitManager.isCallKitRestrictedRegion()

    /// True once the call's AVAudioSession is safe for WebRTC capture/playout (either CallKit fired `didActivate`,
    /// or we are running on the direct non-CallKit fallback path).
    public private(set) var isAudioReady: Bool = true

    /// Monotonic token incremented on every newly started or answered call so an async `leave()` from
    /// an earlier call ("End & Accept" or room hop) can never terminate the newly active call.
    public private(set) var callGeneration: UInt64 = 0

    private var activeCallUUID: UUID?
    private var activeCallKey: String?
    private var callKitStartedUUID: UUID?
    private var incomingCalls: [UUID: (key: String, callerName: String)] = [:]
    private var incomingRingTimeouts: [UUID: Task<Void, Never>] = [:]
    private var recentlyAnsweredCallKeys: [String: Date] = [:]
    private var activeDisplayName = "Rooftop"
    private var activeMuted = false
    private var activeVideo = false
    private var callKitOwnsAudioSession = false
    private var pendingAudioActivation = false
    private var callKitActivateWatchdog: Task<Void, Never>?
    private var interruptionRecoveryTask: Task<Void, Never>?

    private static let incomingRingTimeoutNs: UInt64 = 45_000_000_000
    private static let recentlyAnsweredTTL: TimeInterval = 20.0
    private static let interruptionRecoveryDelayNs: UInt64 = 1_200_000_000

    /// True whenever the app is not actively in the foreground (both `.background` and `.inactive`
    /// can hit CoreAudio `'!pla'` when activating `AVAudioSession` outside CallKit).
    private var isBackgroundRestricted: Bool {
        UIApplication.shared.applicationState != .active
    }

    private var programmaticEndActionIDs = Set<UUID>()
    private var programmaticEndCallUUIDs = Set<UUID>()
    private var pendingProgrammaticMutes: [(id: UUID, callUUID: UUID, muted: Bool, at: Date)] = []

    private var routeObserver: NSObjectProtocol?
    private var interruptionObserver: NSObjectProtocol?
    private var activeAppObserver: NSObjectProtocol?

    private override init() {
        super.init()
        if callKitEnabled {
            let config = CXProviderConfiguration()
            config.maximumCallGroups = 1
            config.maximumCallsPerCallGroup = 1
            config.supportsVideo = true
            config.includesCallsInRecents = false
            config.supportedHandleTypes = [.generic]
            let cx = CXProvider(configuration: config)
            cx.setDelegate(self, queue: .main)
            provider = cx
            callController.callObserver.setDelegate(self, queue: .main)
        }

        let center = NotificationCenter.default
        routeObserver = center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.refreshRoute() }
        }
        interruptionObserver = center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let typeRaw = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
            Task { @MainActor in self?.handleInterruption(typeRaw: typeRaw) }
        }
        activeAppObserver = center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.handleAppDidBecomeActive() }
        }
        refreshRoute()
    }

    public static var isPadDevice: Bool {
        UIDevice.current.userInterfaceIdiom == .pad
    }

    /// Pure helper for AVAudioSession category options during a VoIP call.
    /// Always includes `.defaultToSpeaker` on iPad (which has no earpiece receiver) or when speaker is preferred.
    public static func voipCategoryOptions(wantSpeaker: Bool, isPad: Bool) -> AVAudioSession.CategoryOptions {
        var opts: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
        if wantSpeaker || isPad {
            opts.insert(.defaultToSpeaker)
        }
        return opts
    }

    /// Pure helper for output port override: never force earpiece (`.none`) on iPad.
    public static func voipOutputPortOverride(wantSpeaker: Bool, isPad: Bool) -> AVAudioSession.PortOverride {
        (wantSpeaker || isPad) ? .speaker : .none
    }

    /// Preferred WebRTC sample rate (48 kHz) and IO buffer (20 ms) to prevent CoreAudio 0 Hz / invalid format assertions
    /// during CallKit + LiveKit Voice Processing I/O startup on iPadOS.
    public static let preferredVoipSampleRate: Double = 48_000.0
    public static let preferredVoipIOBufferDuration: TimeInterval = 0.02

    public static func configureAmbientAudioOnLaunch() {
        try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [.mixWithOthers])
    }

    public static func isCallKitRestrictedRegion() -> Bool {
        let code = Locale.current.region?.identifier.uppercased() ?? ""
        return code == "CN" || code == "CHN"
    }

    /// Never abandon CallKit ownership while backgrounded: iOS forbids direct `AVAudioSession.setActive(true)`
    /// outside CallKit in background (`NSOSStatusErrorDomain` 561015905 / `!pla`, or 561017449 / `!pri`).
    public nonisolated static func shouldAbandonCallKitWatchdog(isBackground: Bool) -> Bool {
        !isBackground
    }

    /// True when `AVAudioSession.setActive(true)` failed strictly because iOS forbids background audio activation
    /// (`cannotStartPlaying` = 561015905 / `'!pla'`, `insufficientPriority` = 561017449 / `'!pri'` when the phone or another
    /// app holds the sound) and we should retry once active.
    public nonisolated static func isBackgroundAudioActivationBlocked(_ error: Error, isBackground: Bool) -> Bool {
        guard isBackground else { return false }
        let nsErr = error as NSError
        return nsErr.code == AVAudioSession.ErrorCode.cannotStartPlaying.rawValue
            || nsErr.code == AVAudioSession.ErrorCode.insufficientPriority.rawValue
    }

    /// True when CallKit's `didDeactivate` should pause LiveKit's audio engine (only when CallKit still owns
    /// the active call's audio session; a call that fell back to direct audio must reactivate instead).
    public nonisolated static func shouldPauseAudioEngineOnCallKitDeactivate(
        isCallActive: Bool,
        callKitOwnsAudioSession: Bool
    ) -> Bool {
        isCallActive && callKitOwnsAudioSession
    }

    /// True when `reportNewIncomingCall` returned `callUUIDAlreadyExists` (safe duplicate PushKit fulfillment).
    public nonisolated static func isDuplicateIncomingCallUUIDError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        return nsErr.domain == CXErrorDomainIncomingCall
            && nsErr.code == CXErrorCodeIncomingCallError.callUUIDAlreadyExists.rawValue
    }

    /// True when iOS CallKit intentionally suppressed an incoming ring because of the user's
    /// system privacy/Focus settings (Do Not Disturb = 3, Block List = 4, Restricted Sharing = 5,
    /// App Lock / Protected = 6, Sensitive Participants = 7) — normal OS filtering, never an app error.
    public nonisolated static func isExpectedIncomingCallFilterError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        guard nsErr.domain == CXErrorDomainIncomingCall else { return false }
        switch nsErr.code {
        case CXErrorCodeIncomingCallError.filteredByDoNotDisturb.rawValue,
             CXErrorCodeIncomingCallError.filteredByBlockList.rawValue,
             CXErrorCodeIncomingCallError.filteredDuringRestrictedSharingMode.rawValue,
             CXErrorCodeIncomingCallError.callIsProtected.rawValue,
             CXErrorCodeIncomingCallError.filteredBySensitiveParticipants.rawValue:
            return true
        default:
            return false
        }
    }

    /// Outcome for an async error returned by `CXProvider.reportNewIncomingCall`.
    public enum IncomingCallReportOutcome: Equatable, Sendable {
        case ignoreDuplicateUUID
        case ignoreExpectedFilter
        case reportFailure
    }

    /// Classifies an error from `CXProvider.reportNewIncomingCall` so expected OS privacy/Focus
    /// filters (codes 3..7) and safe duplicate PushKit fulfillments never emit error telemetry
    /// or override Focus/DND with a fallback in-app ring banner.
    public nonisolated static func classifyIncomingCallReportError(
        _ error: Error,
        isDuplicateAttempt: Bool
    ) -> IncomingCallReportOutcome {
        if isDuplicateAttempt && isDuplicateIncomingCallUUIDError(error) {
            return .ignoreDuplicateUUID
        }
        if isExpectedIncomingCallFilterError(error) {
            return .ignoreExpectedFilter
        }
        return .reportFailure
    }

    /// Policy when an `AVAudioSession` interruption ends during an active call.
    public enum InterruptionEndRecovery: Equatable, Sendable {
        case unhold
        case activateDirectly
        case scheduleForegroundRecovery
    }

    public nonisolated static func interruptionEndRecovery(
        isHeld: Bool,
        callKitOwnsAudioSession: Bool
    ) -> InterruptionEndRecovery {
        if isHeld { return .unhold }
        return callKitOwnsAudioSession ? .scheduleForegroundRecovery : .activateDirectly
    }

    /// True if `callKey` is the currently active answered call or was answered moments ago (suppresses late WS `.ring` replays).
    public func isRecentlyAnsweredOrActive(callKey: String, now: Date = Date()) -> Bool {
        guard !callKey.isEmpty else { return false }
        recentlyAnsweredCallKeys = recentlyAnsweredCallKeys.filter { now.timeIntervalSince($0.value) < Self.recentlyAnsweredTTL }
        if isCallActive && activeCallKey == callKey { return true }
        return recentlyAnsweredCallKeys[callKey] != nil
    }

    private func makeIncomingCallUpdate(callerName: String, hasVideo: Bool) -> CXCallUpdate {
        let update = CXCallUpdate()
        update.localizedCallerName = callerName
        update.remoteHandle = CXHandle(type: .generic, value: callerName)
        update.hasVideo = hasVideo
        update.supportsHolding = true
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        return update
    }

    private func removeIncomingTracking(for uuid: UUID) -> (key: String, callerName: String)? {
        incomingRingTimeouts.removeValue(forKey: uuid)?.cancel()
        return incomingCalls.removeValue(forKey: uuid)
    }

    private func scheduleIncomingRingTimeout(for uuid: UUID) {
        incomingRingTimeouts[uuid]?.cancel()
        incomingRingTimeouts[uuid] = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: Self.incomingRingTimeoutNs)
            guard !Task.isCancelled, let self else { return }
            self.incomingRingTimeouts.removeValue(forKey: uuid)
            if self.incomingCalls.removeValue(forKey: uuid) != nil {
                self.provider?.reportCall(with: uuid, endedAt: Date(), reason: .unanswered)
            }
        }
    }

    /// Report an incoming 1:1 or group DM call through native iOS CallKit (full-screen Lock Screen ring,
    /// Dynamic Island, AirPods tap-to-answer, CarPlay). Safe for PushKit VoIP synchronous fulfillment.
    /// Returns `true` if CallKit accepted the incoming ring, or `false` (e.g. CN/MIIT region) so UI falls back to banner.
    @discardableResult
    public func reportIncomingCall(
        callKey: String,
        callerName: String,
        hasVideo: Bool = false,
        fromVoipPush: Bool = false,
        completion: (() -> Void)? = nil
    ) -> Bool {
        guard callKitEnabled, let cx = provider else {
            completion?()
            return false
        }
        // Reap incoming entries CallKit already marked ended before deduplicating so a fresh ring is never blocked.
        let endedObserverUUIDs = Set(callController.callObserver.calls.filter(\.hasEnded).map(\.uuid))
        for endedUUID in incomingCalls.keys where endedObserverUUIDs.contains(endedUUID) {
            _ = removeIncomingTracking(for: endedUUID)
        }
        let cleanName = callerName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Rooftop" : callerName
        let update = makeIncomingCallUpdate(callerName: cleanName, hasVideo: hasVideo)

        // Avoid duplicate CallKit rings for the same conversation key, while STILL fulfilling Apple's strict
        // iOS 13+ PushKit requirement (every VoIP push MUST call `reportNewIncomingCall`).
        if !callKey.isEmpty, let existing = incomingCalls.first(where: { $0.value.key == callKey }) {
            if fromVoipPush {
                cx.reportNewIncomingCall(with: existing.key, update: update) { [weak self] error in
                    Task { @MainActor in
                        if let error,
                           Self.classifyIncomingCallReportError(error, isDuplicateAttempt: true) == .reportFailure {
                            self?.onReportError?("ios_callkit", RooftopErrorScrubber.describeError(error, context: "report_incoming_dup"))
                        }
                        completion?()
                    }
                }
            } else {
                completion?()
            }
            return true
        }

        // If this call was already answered or is currently active: ignore WS `.ring` replays; for a late
        // VoIP push, report and immediately end as `.answeredElsewhere` so PushKit never terminates the app.
        if !callKey.isEmpty && isRecentlyAnsweredOrActive(callKey: callKey) {
            if fromVoipPush {
                let ephemeralUUID = UUID()
                cx.reportNewIncomingCall(with: ephemeralUUID, update: update) { error in
                    Task { @MainActor in
                        if error == nil {
                            cx.reportCall(with: ephemeralUUID, endedAt: Date(), reason: .answeredElsewhere)
                        }
                        completion?()
                    }
                }
            } else {
                completion?()
            }
            return true
        }

        let uuid = UUID()
        incomingCalls[uuid] = (key: callKey, callerName: cleanName)
        scheduleIncomingRingTimeout(for: uuid)

        // CallKit's « unknown » says nothing by itself: what was going on is told with it.
        let state = "push=\(fromVoipPush) bg=\(isBackgroundRestricted) in_call=\(isCallActive) other_call=\(hasOtherActiveCall(excluding: activeCallUUID))"
        cx.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            Task { @MainActor in
                if let error {
                    _ = self?.removeIncomingTracking(for: uuid)
                    if Self.classifyIncomingCallReportError(error, isDuplicateAttempt: false) == .reportFailure {
                        self?.onReportError?("ios_callkit", RooftopErrorScrubber.describeError(error, context: "report_incoming", state: state))
                        self?.onIncomingCallReportFailed?(callKey, cleanName)
                    }
                }
                completion?()
            }
        }
        return true
    }

    /// Dismiss an unanswered incoming CallKit ring when the caller hangs up (`unring`) or another device answers.
    public func endIncomingCall(callKey: String, reason: CXCallEndedReason = .remoteEnded) {
        let matches = incomingCalls.filter { $0.value.key == callKey }.map(\.key)
        for uuid in matches {
            _ = removeIncomingTracking(for: uuid)
            provider?.reportCall(with: uuid, endedAt: Date(), reason: reason)
        }
    }

    /// Reconcile lingering incoming CallKit rings after Home WS `.welcome`: any ring the server did not
    /// replay ended before the socket connected and must be dismissed so no zombie UUID remains.
    public func reconcileIncomingCalls(activeKeys: Set<String>) {
        let staleUUIDs = incomingCalls.filter { !activeKeys.contains($0.value.key) }.map(\.key)
        for uuid in staleUUIDs {
            _ = removeIncomingTracking(for: uuid)
            provider?.reportCall(with: uuid, endedAt: Date(), reason: .unanswered)
        }
    }

    @discardableResult
    public func startOrUpdateCall(server: String?, label: String?, muted: Bool, video: Bool, preferSpeaker: Bool = true) -> UInt64 {
        let displayName = Self.formatDisplayName(label: label, server: server)
        if !isCallActive {
            callGeneration &+= 1
            isCallActive = true
            wantSpeaker = preferSpeaker
            activeDisplayName = displayName
            activeMuted = muted
            activeVideo = video
            isHeld = false

            if callKitEnabled, provider != nil {
                // Clear any lingering Rooftop CallKit UUID from a prior torn-down call so we never
                // collide with our own `maximumCallGroups = 1` limit (`requestTransaction` error 7).
                for lingering in callController.callObserver.calls where !lingering.hasEnded && lingering.uuid != activeCallUUID {
                    if lingering.uuid == callKitStartedUUID || incomingCalls[lingering.uuid] != nil {
                        _ = removeIncomingTracking(for: lingering.uuid)
                        provider?.reportCall(with: lingering.uuid, endedAt: Date(), reason: .unanswered)
                    }
                }
                let uuid = UUID()
                activeCallUUID = uuid
                callKitStartedUUID = nil
                callKitOwnsAudioSession = true
                isAudioReady = false
                // Pause LiveKit's automatic AVAudioSession/engine activation until CallKit fires `didActivate`,
                // eliminating the CallKit vs LiveKit AudioSessionEngineObserver race that crashes iPadOS CoreAudio.
                onManualAudioSessionControlChanged?(true)
                onAudioEngineAvailabilityChanged?(false)
                configureVoipSession(activate: false)
                scheduleCallKitActivationWatchdog(for: uuid)
                let handle = CXHandle(type: .generic, value: displayName)
                let startAction = CXStartCallAction(call: uuid, handle: handle)
                startAction.isVideo = video
                startAction.contactIdentifier = displayName
                callController.request(CXTransaction(action: startAction)) { [weak self] error in
                    Task { @MainActor in
                        guard let self else { return }
                        if let error {
                            let nsErr = error as NSError
                            let isExpectedGroupLimit = nsErr.domain == CXErrorDomainRequestTransaction
                                && nsErr.code == CXErrorCodeRequestTransactionError.maximumCallGroupsReached.rawValue
                            if !isExpectedGroupLimit {
                                self.onReportError?("ios_callkit", RooftopErrorScrubber.describeError(error, context: "start_call"))
                            }
                            if self.isCallActive && self.activeCallUUID == uuid {
                                self.fallbackFromCallKitAudioOwnership(for: uuid)
                            }
                            return
                        }
                        guard self.isCallActive && self.activeCallUUID == uuid else {
                            self.requestProgrammaticEnd(uuid: uuid)
                            return
                        }
                        self.callKitStartedUUID = uuid
                        guard let cx = self.provider else { return }
                        let now = Date()
                        cx.reportOutgoingCall(with: uuid, startedConnectingAt: now)
                        cx.reportOutgoingCall(with: uuid, connectedAt: now)
                        let update = CXCallUpdate()
                        update.localizedCallerName = self.activeDisplayName
                        update.remoteHandle = CXHandle(type: .generic, value: self.activeDisplayName)
                        update.hasVideo = self.activeVideo
                        update.supportsHolding = true
                        update.supportsGrouping = false
                        update.supportsUngrouping = false
                        update.supportsDTMF = false
                        cx.reportCall(with: uuid, updated: update)
                        if self.activeMuted {
                            self.requestProgrammaticMute(uuid: uuid, muted: true)
                        }
                    }
                }
            } else {
                callKitOwnsAudioSession = false
                onManualAudioSessionControlChanged?(false)
                configureVoipSession(activate: true)
                let ready = !pendingAudioActivation
                isAudioReady = ready
                onAudioEngineAvailabilityChanged?(ready)
            }
            return callGeneration
        }

        let metaChanged = activeDisplayName != displayName || activeVideo != video
        let muteChanged = activeMuted != muted
        activeDisplayName = displayName
        activeVideo = video
        activeMuted = muted

        if let uuid = activeCallUUID, callKitStartedUUID == uuid, let cx = provider {
            if metaChanged {
                let update = CXCallUpdate()
                update.localizedCallerName = displayName
                update.remoteHandle = CXHandle(type: .generic, value: displayName)
                update.hasVideo = video
                cx.reportCall(with: uuid, updated: update)
            }
            if muteChanged {
                requestProgrammaticMute(uuid: uuid, muted: muted)
            }
        }
        return callGeneration
    }

    public func endCall(ifGeneration expectedGeneration: UInt64? = nil) {
        if let expectedGeneration, expectedGeneration != callGeneration {
            return
        }
        let uuid = activeCallUUID
        let endedKey = activeCallKey
        callKitActivateWatchdog?.cancel()
        callKitActivateWatchdog = nil
        interruptionRecoveryTask?.cancel()
        interruptionRecoveryTask = nil
        isCallActive = false
        activeCallUUID = nil
        activeCallKey = nil
        if let endedKey {
            recentlyAnsweredCallKeys.removeValue(forKey: endedKey)
        }
        callKitStartedUUID = nil
        isHeld = false
        activeMuted = false
        activeVideo = false
        callKitOwnsAudioSession = false
        pendingAudioActivation = false
        isAudioReady = true
        onManualAudioSessionControlChanged?(false)
        onAudioEngineAvailabilityChanged?(true)

        if let uuid, callKitEnabled {
            requestProgrammaticEnd(uuid: uuid)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                self?.restoreAmbientIfIdle()
            }
        } else {
            restoreAmbientIfIdle()
        }
    }

    /// Ensure AVAudioSession is in `.playAndRecord` (never stuck on launch `.ambient`) before enabling mic capture.
    public func ensureAudioSessionReadyForMicrophone() {
        let session = AVAudioSession.sharedInstance()
        let isPad = Self.isPadDevice
        if session.category != .playAndRecord {
            do {
                try session.setCategory(.playAndRecord, mode: .voiceChat, options: Self.voipCategoryOptions(wantSpeaker: wantSpeaker, isPad: isPad))
                try? session.setPreferredSampleRate(Self.preferredVoipSampleRate)
                try? session.setPreferredIOBufferDuration(Self.preferredVoipIOBufferDuration)
            } catch {
                onReportError?("ios_audio_session", RooftopErrorScrubber.describeError(error, context: "ensure_mic_category"))
            }
        }
        if !callKitOwnsAudioSession {
            let isBg = isBackgroundRestricted
            do {
                try session.setActive(true)
                pendingAudioActivation = false
            } catch {
                if Self.isBackgroundAudioActivationBlocked(error, isBackground: isBg) {
                    pendingAudioActivation = true
                    isAudioReady = false
                    onAudioEngineAvailabilityChanged?(false)
                    return
                }
                onReportError?("ios_audio_session", RooftopErrorScrubber.describeError(error, context: "ensure_mic_active"))
            }
            try? session.overrideOutputAudioPort(Self.voipOutputPortOverride(wantSpeaker: wantSpeaker, isPad: isPad))
            refreshRoute()
        }
    }

    public func setSpeaker(_ on: Bool) {
        let isPad = Self.isPadDevice
        wantSpeaker = isPad ? true : on
        let session = AVAudioSession.sharedInstance()
        if !callKitOwnsAudioSession {
            try? session.setCategory(.playAndRecord, mode: .voiceChat, options: Self.voipCategoryOptions(wantSpeaker: wantSpeaker, isPad: isPad))
            try? session.setPreferredSampleRate(Self.preferredVoipSampleRate)
            try? session.setPreferredIOBufferDuration(Self.preferredVoipIOBufferDuration)
            try? session.setActive(true)
        }
        try? session.overrideOutputAudioPort(Self.voipOutputPortOverride(wantSpeaker: wantSpeaker, isPad: isPad))
        refreshRoute()
    }

    public func toggleSpeaker() {
        setSpeaker(currentRoute != .speaker)
    }

    public func refreshRoute() {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        for out in outputs {
            switch out.portType {
            case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE:
                currentRoute = .bluetooth
                return
            case .headphones, .headsetMic, .usbAudio, .lineOut:
                currentRoute = .wired
                return
            case .builtInSpeaker:
                currentRoute = .speaker
                return
            default:
                continue
            }
        }
        currentRoute = Self.isPadDevice ? .speaker : .earpiece
    }

    private func scheduleCallKitActivationWatchdog(for uuid: UUID) {
        callKitActivateWatchdog?.cancel()
        callKitActivateWatchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 3_500_000_000)
            guard !Task.isCancelled, let self,
                  self.isCallActive, self.activeCallUUID == uuid,
                  self.callKitOwnsAudioSession, !self.isAudioReady else { return }
            let isBg = self.isBackgroundRestricted
            if !Self.shouldAbandonCallKitWatchdog(isBackground: isBg) {
                self.pendingAudioActivation = true
                return
            }
            self.fallbackFromCallKitAudioOwnership(for: uuid)
        }
    }

    private func fallbackFromCallKitAudioOwnership(for uuid: UUID) {
        callKitActivateWatchdog?.cancel()
        callKitActivateWatchdog = nil
        // Close the abandoned CallKit UUID cleanly so it never lingers as a zombie call blocking future rings.
        if callKitEnabled, let cx = provider {
            cx.reportCall(with: uuid, endedAt: Date(), reason: .failed)
        }
        if activeCallUUID == uuid {
            activeCallUUID = nil
            callKitStartedUUID = nil
        }
        callKitOwnsAudioSession = false
        onManualAudioSessionControlChanged?(false)
        configureVoipSession(activate: true)
        if pendingAudioActivation {
            // Activation blocked in background/inactive (`!pla`): keep mic/engine paused until foreground retry.
            isAudioReady = false
            onAudioEngineAvailabilityChanged?(false)
        } else {
            isAudioReady = true
            onAudioEngineAvailabilityChanged?(true)
        }
    }

    private func configureVoipSession(activate: Bool) {
        let session = AVAudioSession.sharedInstance()
        let isPad = Self.isPadDevice
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: Self.voipCategoryOptions(wantSpeaker: wantSpeaker, isPad: isPad))
            try? session.setPreferredSampleRate(Self.preferredVoipSampleRate)
            try? session.setPreferredIOBufferDuration(Self.preferredVoipIOBufferDuration)
        } catch {
            onReportError?("ios_audio_session", RooftopErrorScrubber.describeError(error, context: "voip_category"))
        }
        if activate {
            let isBg = isBackgroundRestricted
            do {
                try session.setActive(true)
                pendingAudioActivation = false
            } catch {
                if Self.isBackgroundAudioActivationBlocked(error, isBackground: isBg) {
                    pendingAudioActivation = true
                    if isCallActive && !callKitOwnsAudioSession {
                        isAudioReady = false
                        onAudioEngineAvailabilityChanged?(false)
                    }
                    return
                } else {
                    onReportError?("ios_audio_session", RooftopErrorScrubber.describeError(error, context: "voip_active", state: "bg=\(isBg) other_call=\(hasOtherActiveCall(excluding: activeCallUUID))"))
                }
            }
            try? session.overrideOutputAudioPort(Self.voipOutputPortOverride(wantSpeaker: wantSpeaker, isPad: isPad))
            refreshRoute()
            if isCallActive && !pendingAudioActivation {
                if !isAudioReady {
                    isAudioReady = true
                    onAudioEngineAvailabilityChanged?(true)
                }
                onAudioActivated?()
            }
        }
    }

    private func restoreAmbientIfIdle() {
        guard !isCallActive && activeCallUUID == nil else { return }
        let session = AVAudioSession.sharedInstance()
        try? session.overrideOutputAudioPort(.none)
        // The microphone chosen for a call is that call's alone.
        try? session.setPreferredInput(nil)
        try? session.setCategory(.ambient, mode: .default, options: [.mixWithOthers])
        try? session.setActive(false, options: [.notifyOthersOnDeactivation])
        refreshRoute()
    }

    private func requestProgrammaticEnd(uuid: UUID) {
        let action = CXEndCallAction(call: uuid)
        let actionID = action.uuid
        programmaticEndActionIDs.insert(actionID)
        programmaticEndCallUUIDs.insert(uuid)
        callController.request(CXTransaction(action: action)) { [weak self] error in
            if error != nil {
                Task { @MainActor in
                    self?.programmaticEndActionIDs.remove(actionID)
                    self?.programmaticEndCallUUIDs.remove(uuid)
                    self?.provider?.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
                    self?.restoreAmbientIfIdle()
                }
            }
        }
    }

    private func requestProgrammaticMute(uuid: UUID, muted: Bool) {
        let now = Date()
        pendingProgrammaticMutes.removeAll { now.timeIntervalSince($0.at) > 10 }
        let action = CXSetMutedCallAction(call: uuid, muted: muted)
        let actionID = action.uuid
        pendingProgrammaticMutes.append((actionID, uuid, muted, now))
        callController.request(CXTransaction(action: action)) { [weak self] error in
            if error != nil {
                Task { @MainActor in
                    self?.pendingProgrammaticMutes.removeAll { $0.id == actionID }
                }
            }
        }
    }

    private func hasOtherActiveCall(excluding ownUUID: UUID?) -> Bool {
        callController.callObserver.calls.contains { call in
            if let ownUUID, call.uuid == ownUUID { return false }
            return !call.hasEnded
        }
    }

    private func handleAppDidBecomeActive() {
        autoUnholdIfIdle()
        if isCallActive && pendingAudioActivation {
            if let uuid = activeCallUUID, callKitOwnsAudioSession, !isAudioReady {
                fallbackFromCallKitAudioOwnership(for: uuid)
            } else if !callKitOwnsAudioSession {
                configureVoipSession(activate: true)
            }
        }
    }

    private func autoUnholdIfIdle() {
        guard isCallActive, isHeld else { return }
        if let uuid = activeCallUUID, callKitEnabled {
            guard !hasOtherActiveCall(excluding: uuid) else { return }
            let action = CXSetHeldCallAction(call: uuid, onHold: false)
            callController.request(CXTransaction(action: action)) { _ in }
        } else if !hasOtherActiveCall(excluding: nil) {
            isHeld = false
            configureVoipSession(activate: true)
            onSystemHoldChanged?(false)
        }
    }

    private func handleInterruption(typeRaw: UInt?) {
        guard isCallActive, let typeRaw, let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else { return }
        if activeCallUUID == nil {
            if type == .began && !isHeld {
                isHeld = true
                onSystemHoldChanged?(true)
            } else if type == .ended {
                configureVoipSession(activate: true)
                if isHeld {
                    isHeld = false
                    onSystemHoldChanged?(false)
                }
            }
        } else if type == .ended {
            switch Self.interruptionEndRecovery(isHeld: isHeld, callKitOwnsAudioSession: callKitOwnsAudioSession) {
            case .unhold:
                autoUnholdIfIdle()
            case .activateDirectly:
                configureVoipSession(activate: true)
            case .scheduleForegroundRecovery:
                // CallKit normally calls `provider(_:didActivate:)` after Siri or an alarm ends. If iOS
                // omits that callback in the foreground, reactivate after a short delay so audio recovers.
                let expectedGen = callGeneration
                interruptionRecoveryTask?.cancel()
                interruptionRecoveryTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: Self.interruptionRecoveryDelayNs)
                    guard !Task.isCancelled, let self,
                          self.isCallActive,
                          self.callGeneration == expectedGen,
                          !self.isAudioReady,
                          !self.isHeld else { return }
                    if self.isBackgroundRestricted {
                        self.pendingAudioActivation = true
                    } else {
                        self.configureVoipSession(activate: true)
                    }
                }
            }
        }
    }

    private static func formatDisplayName(label: String?, server: String?) -> String {
        let l = (label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let s = (server ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !l.isEmpty, !s.isEmpty, l.caseInsensitiveCompare(s) != .orderedSame, s.caseInsensitiveCompare("Rooftop") != .orderedSame {
            return "\(l) · \(s)"
        }
        return !l.isEmpty ? l : (!s.isEmpty ? s : "Rooftop")
    }
}

extension CallKitManager: CXCallObserverDelegate {
    nonisolated public func callObserver(_ callObserver: CXCallObserver, callChanged call: CXCall) {
        let ended = call.hasEnded
        let callID = call.uuid
        Task { @MainActor in
            guard self.isCallActive, self.isHeld, callID != self.activeCallUUID, ended else { return }
            self.autoUnholdIfIdle()
        }
    }
}

extension CallKitManager: CXProviderDelegate {
    nonisolated public func providerDidReset(_ provider: CXProvider) {
        Task { @MainActor in
            let hadCall = self.isCallActive || self.activeCallUUID != nil
            self.callKitActivateWatchdog?.cancel()
            self.callKitActivateWatchdog = nil
            self.interruptionRecoveryTask?.cancel()
            self.interruptionRecoveryTask = nil
            self.isCallActive = false
            self.activeCallUUID = nil
            self.activeCallKey = nil
            self.callKitStartedUUID = nil
            for task in self.incomingRingTimeouts.values { task.cancel() }
            self.incomingRingTimeouts.removeAll()
            self.incomingCalls.removeAll()
            self.recentlyAnsweredCallKeys.removeAll()
            self.isHeld = false
            self.callKitOwnsAudioSession = false
            self.isAudioReady = true
            self.onManualAudioSessionControlChanged?(false)
            self.onAudioEngineAvailabilityChanged?(true)
            self.restoreAmbientIfIdle()
            if hadCall { self.onSystemLeaveRequested?() }
        }
    }

    nonisolated public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        Task { @MainActor in
            guard let info = self.removeIncomingTracking(for: action.callUUID) else {
                action.fail()
                return
            }
            self.callGeneration &+= 1
            self.isCallActive = true
            self.activeCallUUID = action.callUUID
            self.activeCallKey = info.key
            if !info.key.isEmpty {
                self.recentlyAnsweredCallKeys[info.key] = Date()
            }
            self.callKitStartedUUID = action.callUUID
            self.activeDisplayName = info.callerName
            self.activeMuted = false
            self.activeVideo = false
            self.isHeld = false
            self.callKitOwnsAudioSession = true
            self.isAudioReady = false
            self.onManualAudioSessionControlChanged?(true)
            self.onAudioEngineAvailabilityChanged?(false)
            self.configureVoipSession(activate: false)
            self.scheduleCallKitActivationWatchdog(for: action.callUUID)
            action.fulfill()
            self.onIncomingCallAnswered?(info.key, info.callerName)
        }
    }

    nonisolated public func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        Task { @MainActor in
            self.configureVoipSession(activate: false)
            action.fulfill()
        }
    }

    nonisolated public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        Task { @MainActor in
            if let incoming = self.removeIncomingTracking(for: action.callUUID) {
                action.fulfill()
                self.onIncomingCallDeclined?(incoming.key)
                return
            }
            let wasProg = self.programmaticEndActionIDs.remove(action.uuid) != nil
                || self.programmaticEndCallUUIDs.remove(action.callUUID) != nil
            let matches = self.activeCallUUID == action.callUUID
            if matches {
                self.callKitActivateWatchdog?.cancel()
                self.callKitActivateWatchdog = nil
                self.interruptionRecoveryTask?.cancel()
                self.interruptionRecoveryTask = nil
                if let endedKey = self.activeCallKey {
                    self.recentlyAnsweredCallKeys.removeValue(forKey: endedKey)
                }
                self.activeCallUUID = nil
                self.activeCallKey = nil
                self.callKitStartedUUID = nil
                self.isCallActive = false
                self.isHeld = false
                self.callKitOwnsAudioSession = false
                self.pendingProgrammaticMutes.removeAll()
            }
            action.fulfill()
            if !wasProg && matches {
                self.onSystemLeaveRequested?()
            }
        }
    }

    nonisolated public func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        Task { @MainActor in
            let now = Date()
            self.pendingProgrammaticMutes.removeAll { now.timeIntervalSince($0.at) > 10 }
            var wasProg = false
            if let idx = self.pendingProgrammaticMutes.firstIndex(where: { $0.id == action.uuid }) {
                self.pendingProgrammaticMutes.remove(at: idx)
                wasProg = true
            } else if let idx = self.pendingProgrammaticMutes.firstIndex(where: { $0.callUUID == action.callUUID && $0.muted == action.isMuted }) {
                self.pendingProgrammaticMutes.remove(at: idx)
                wasProg = true
            }
            let isActive = self.isCallActive && self.activeCallUUID == action.callUUID
            let matchesCurrent = self.activeMuted == action.isMuted
            if isActive && !wasProg {
                self.activeMuted = action.isMuted
            }
            action.fulfill()
            if !wasProg && isActive && !matchesCurrent {
                self.onSystemMuteChanged?(action.isMuted)
            }
        }
    }

    nonisolated public func provider(_ provider: CXProvider, perform action: CXSetHeldCallAction) {
        Task { @MainActor in
            let isActive = self.isCallActive && self.activeCallUUID == action.callUUID
            let changed = isActive && self.isHeld != action.isOnHold
            if isActive { self.isHeld = action.isOnHold }
            action.fulfill()
            if changed { self.onSystemHoldChanged?(action.isOnHold) }
        }
    }

    nonisolated public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        Task { @MainActor in
            guard self.isCallActive else { return }
            self.callKitActivateWatchdog?.cancel()
            self.callKitActivateWatchdog = nil
            self.interruptionRecoveryTask?.cancel()
            self.interruptionRecoveryTask = nil
            let isPad = Self.isPadDevice
            try? audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: Self.voipCategoryOptions(wantSpeaker: self.wantSpeaker, isPad: isPad))
            try? audioSession.setPreferredSampleRate(Self.preferredVoipSampleRate)
            try? audioSession.setPreferredIOBufferDuration(Self.preferredVoipIOBufferDuration)
            try? audioSession.overrideOutputAudioPort(Self.voipOutputPortOverride(wantSpeaker: self.wantSpeaker, isPad: isPad))
            self.pendingAudioActivation = false
            self.isAudioReady = true
            self.refreshRoute()
            self.onAudioEngineAvailabilityChanged?(true)
            self.onAudioActivated?()
        }
    }

    nonisolated public func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        Task { @MainActor in
            if self.isCallActive {
                if Self.shouldPauseAudioEngineOnCallKitDeactivate(isCallActive: self.isCallActive, callKitOwnsAudioSession: self.callKitOwnsAudioSession) {
                    self.isAudioReady = false
                    self.onAudioEngineAvailabilityChanged?(false)
                } else {
                    // A prior CallKit call deactivated late while our active call already owns audio directly:
                    // reactivate immediately instead of silencing the new call.
                    self.configureVoipSession(activate: true)
                }
            } else {
                self.isAudioReady = true
                self.onManualAudioSessionControlChanged?(false)
                self.onAudioEngineAvailabilityChanged?(true)
                self.restoreAmbientIfIdle()
            }
        }
    }
}
