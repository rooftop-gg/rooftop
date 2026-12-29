import CoreVideo
import Foundation
import LiveKit

/// The only way for our microphone, camera and screen into a room: `SealedSteps` says when they open, this holds them shut.
///
/// A track muted before it is published would not do: the library waits for a sound that a muted track never gives, and
/// a muted camera sends no picture, while the encryption is only said to work once a first one went through it. So a hush
/// and a black picture are sent instead.
final class SealedLine: NSObject, @unchecked Sendable {
    typealias Source = SealedSteps.Source

    private let lock = NSLock()
    private var steps = SealedSteps()
    private var watched: Set<Source> = []
    private weak var room: Room?
    /// The way is back: what is wanted has to be opened again.
    private let back: @MainActor () async -> Void
    /// Whether the phone gives us its microphone: until then nothing goes through, and nothing is wrong.
    private let hears: @MainActor () -> Bool
    /// What to say of a source that stays shut, and nil once it no longer does.
    private let tell: @MainActor (SealedLine, Source, SealedWait.Said?) async -> Void
    @MainActor private var resting: Task<Void, Never>?
    @MainActor private var rested = true

    init(_ room: Room, back: @escaping @MainActor () async -> Void, hears: @escaping @MainActor () -> Bool,
         tell: @escaping @MainActor (SealedLine, Source, SealedWait.Said?) async -> Void) {
        self.room = room
        self.back = back
        self.hears = hears
        self.tell = tell
        super.init()
        room.add(delegate: self)
        Hush.shared.follow(self)
    }

    @discardableResult
    private func take<T>(_ step: (inout SealedSteps) -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return step(&steps)
    }

    func opens(_ source: Source) -> Bool { take { $0.opens(source) } }

    /// The last wish for `source`, whatever is still under way.
    func wants(_ source: Source) -> Bool { take { $0.wanted(source) } }

    /// Its room is left: hushed and black from now on, even what is still opening, without waiting for the room to close.
    func letGo() { take { steps in Source.allCases.forEach { steps.wants($0, false) } } }

    /// False while the way is cut, or found again but not cleared yet.
    var carries: Bool { take { !$0.cut } }

    func encrypts(_ on: Bool) {
        if on { take { $0.inClear = false } }
        room?.e2eeManager?.enableE2EE(enabled: on)
        if !on { take { $0.inClear = true } }
    }

    @MainActor
    func microphone(_ on: Bool) async throws {
        try await set(.microphone, on) { try await $0.setMicrophone(enabled: true) }
    }

    @MainActor
    func camera(_ wish: CameraWish?) async throws {
        try await set(.camera, wish != nil) { me in
            if let wish { try await me.putCamera(wish, self) }
            return me.firstCameraPublication as? LocalTrackPublication
        }
    }

    /// Asks the system what to show, then sends it, black until its encryption works. Nil when it was stopped, or the way
    /// cut, before it could leave.
    @MainActor
    func showScreen() async throws -> LocalVideoTrack? {
        #if canImport(ScreenCaptureKit) && !targetEnvironment(macCatalyst)
        guard #available(iOS 27.0, *) else { return nil }
        let track = await LocalVideoTrack.createIOSScreenShareTrack()
        let cover = CameraCover(self, .screen, over: nil)
        track.processor = cover
        // The library holds it weakly, and lets the picture through as it is once it is gone.
        objc_setAssociatedObject(track, &CameraCover.key, cover, .OBJC_ASSOCIATION_RETAIN)
        do {
            // Answered before its turn to be published: waiting in it would hold the microphone and the camera back too.
            try await track.start()
            try await set(.screen, true) { try await $0.publish(videoTrack: track) }
        } catch {
            await drop(.screen)
            try? await track.stop()
            throw error
        }
        guard take({ $0.wanted(.screen) }), sent(.screen).contains(where: { $0.track === track }) else {
            await drop(.screen)
            try? await track.stop()
            return nil
        }
        return track
        #else
        return nil
        #endif
    }

    /// Shut at once, whatever is under way. The last wish wins.
    @MainActor
    private func set(_ source: Source, _ wish: Bool, open: @MainActor (LocalParticipant) async throws -> LocalTrackPublication?) async throws {
        take { $0.wants(source, wish) }
        var on = wish
        while let me = room?.localParticipant {
            if !on {
                await close(source)
            } else if take({ $0.begins(source) }) {
                do {
                    let held = try await open(me)
                    await withdraw(source, take { $0.ended(source, held?.sid.stringValue) })
                } catch {
                    await withdraw(source, take { $0.ended(source, nil) })
                    throw error
                }
                // All starting over meanwhile: still open, it would be sent again by the library too.
                if !take({ $0.anew }) { watch(source) } else if source == .screen { await drop(source) } else { await rest(source) }
            }
            let now = take { $0.wanted(source) }
            guard now != on else { return }
            on = now
        }
    }

    /// Mutes every track of `source` there is. Never the screen: muted, its capture ends, and the system would have to ask
    /// again what to show. It goes black instead, and the library sends it again by itself after a full cut.
    @MainActor
    private func rest(_ source: Source) async {
        guard source != .screen else { return }
        for held in sent(source) { try? await held.mute() }
    }

    /// Shut at once. The camera and the screen then leave the room, as on the web: one that only rests stays on the others'
    /// screens, black. While the way is cut it rests, and leaves once it is found. The microphone only rests: it opens again
    /// faster.
    @MainActor
    private func close(_ source: Source) async {
        await rest(source)
        guard source != .microphone, take({ $0.closes(source) }) else { return }
        for held in sent(source) where (try? await room?.localParticipant.unpublish(publication: held)) != nil {
            take { $0.unpublished(source, held.sid.stringValue) }
        }
        take { $0.ended(source, nil) }
    }

    /// One of them already taken back is no longer there.
    @MainActor
    private func withdraw(_ source: Source, _ ids: Set<String>) async {
        for held in sent(source) where ids.contains(held.sid.stringValue) {
            try? await room?.localParticipant.unpublish(publication: held)
        }
    }

    /// Takes `source` back whole: the next time starts over.
    @MainActor
    func drop(_ source: Source) async {
        take { $0.wants(source, false) }
        for held in sent(source) { try? await room?.localParticipant.unpublish(publication: held) }
    }

    private func sent(_ source: Source) -> [LocalTrackPublication] {
        (room?.localParticipant.trackPublications.values).map { $0.compactMap { $0 as? LocalTrackPublication }.filter { Self.source($0) == source } } ?? []
    }

    private static func source(_ publication: TrackPublication) -> Source? {
        switch publication.source {
        case .microphone: return .microphone
        case .camera: return .camera
        case .screenShareVideo: return .screen
        default: return nil
        }
    }

    @MainActor
    private func watch(_ source: Source) {
        guard watched.insert(source).inserted else { return }
        Task { [weak self] in
            var wait = SealedWait()
            while true {
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard let self else { return }
                guard self.room != nil, self.take({ $0.wanted(source) && !$0.opens(source) }) else {
                    self.watched.remove(source)
                    return await self.tell(self, source, nil)
                }
                guard source != .microphone || self.hears() else { continue }
                let leaves = await self.leaves(source)
                switch wait.tick(leaves: leaves, cut: !self.carries) {
                case .never:
                    self.watched.remove(source)
                    return await self.tell(self, source, .never)
                case .slow: await self.tell(self, source, .slow)
                case nil: break
                }
            }
        }
    }

    /// Whether something of `source` goes out to the server. The library counts it only when asked to, once a second. One
    /// whose encryption refuses lets nothing out, and says so.
    @MainActor
    private func leaves(_ source: Source) async -> Bool {
        if take({ $0.refused(source) }) { return true }
        // A screen that the library could not send again after a full cut is over, and nothing else says it.
        if source == .screen, sent(source).isEmpty { return true }
        for track in sent(source).compactMap(\.track) {
            guard let counted = track.statistics else {
                await track.set(reportStatistics: true)
                continue
            }
            if counted.outboundRtpStream.contains(where: { ($0.bytesSent ?? 0) > 0 }) { return true }
        }
        return false
    }

    // MARK: - The way cut, and found again

    /// Before a full reconnection sends everything again by itself, out of its own queue: it leaves alone what is muted.
    @MainActor
    private func restAll() {
        rested = false
        let before = resting
        resting = Task {
            await before?.value
            for source in Source.allCases { await rest(source) }
            rested = true
        }
    }

    @MainActor
    private func wayBack(all: Bool, _ loss: Int) async {
        if all {
            let late = !rested
            await resting?.value
            // Muted too late: the library may be sending it again right now, and gives up after five seconds.
            if late { try? await Task.sleep(nanoseconds: 6_000_000_000) }
            // It takes back what was there before the cut one by one: nothing is published before that.
            for _ in 0..<100 where !Set(Source.allCases.flatMap(sent).map(\.sid.stringValue)).isDisjoint(with: take { $0.gone }) {
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        guard room != nil, take({ $0.found(loss) }) else { return }
        for source in Source.allCases where !take({ $0.wanted(source) }) { await close(source) }
        // Sent again by the library, and not by `back`: whether its encryption comes is still to be seen.
        if take({ $0.wanted(.screen) }) { watch(.screen) }
        await back()
    }
}

extension SealedLine: RoomDelegate {
    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {
        guard let source = Self.source(publication), take({ $0.published(source, publication.sid.stringValue) }) else { return }
        Task { try? await participant.unpublish(publication: publication) }
    }

    func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) {
        guard let source = Self.source(publication) else { return }
        take { $0.unpublished(source, publication.sid.stringValue) }
    }

    func room(_ room: Room, trackPublication: TrackPublication, didUpdateE2EEState state: E2EEState) {
        guard trackPublication is LocalTrackPublication, let source = Self.source(trackPublication), state != .new else { return }
        take { $0.sealed(source, trackPublication.sid.stringValue, state == .ok || state == .key_ratcheted) }
    }

    func room(_ room: Room, didStartReconnectWithMode reconnectMode: ReconnectMode) {
        take { $0.lost(all: false) }
    }

    func room(_ room: Room, didUpdateReconnectMode reconnectMode: ReconnectMode) {
        guard reconnectMode == .full else { return }
        take { $0.lost(all: true) }
        Task { @MainActor in restAll() }
    }

    func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode) {
        // What was published while the way was cut went with it.
        let loss = take { $0.lost(all: reconnectMode == .full) }
        let all = take { $0.anew }
        Task { @MainActor in await wayBack(all: all, loss) }
    }
}

/// Stands on the way of our microphone, for every call: a faint hiss instead of what it hears, until the line opens. Not
/// a pure silence, for which the encoder ends up sending nothing at all.
private final class Hush: NSObject, AudioCustomProcessingDelegate, @unchecked Sendable {
    static let shared = Hush()
    private let lock = NSLock()
    private weak var line: SealedLine?
    private var seed: UInt32 = 1

    func follow(_ next: SealedLine) {
        lock.lock()
        line = next
        lock.unlock()
        if AudioManager.shared.capturePostProcessingDelegate !== self { AudioManager.shared.capturePostProcessingDelegate = self }
    }

    func audioProcessingInitialize(sampleRate sampleRateHz: Int, channels: Int) {}
    func audioProcessingRelease() {}

    func audioProcessingProcess(audioBuffer: LKAudioBuffer) {
        lock.lock()
        let now = line
        lock.unlock()
        guard now?.opens(.microphone) != true else { return }
        for channel in 0..<audioBuffer.channels {
            let samples = audioBuffer.rawBuffer(forChannel: channel)
            for i in 0..<audioBuffer.frames {
                seed = seed &* 1_664_525 &+ 1_013_904_223
                // On the scale of 16-bit samples.
                samples[i] = seed >> 31 == 0 ? 2 : -2
            }
        }
    }
}

/// Black instead of what the camera sees, or of what the screen shows, until the line opens.
final class CameraCover: NSObject, VideoProcessor, @unchecked Sendable {
    /// What else is done to the picture.
    let over: VideoProcessor?
    /// What keeps it with its track.
    nonisolated(unsafe) static var key: UInt8 = 0
    private weak var line: SealedLine?
    private let source: SealedSteps.Source
    private var black: CVPixelBuffer?

    init(_ line: SealedLine, _ source: SealedSteps.Source = .camera, over: VideoProcessor?) {
        self.line = line
        self.source = source
        self.over = over
    }

    func process(frame: VideoFrame) -> VideoFrame? {
        if line?.opens(source) == true { return over.map { $0.process(frame: frame) } ?? frame }
        let (width, height) = (Int(frame.dimensions.width), Int(frame.dimensions.height))
        if black.map({ CVPixelBufferGetWidth($0) != width || CVPixelBufferGetHeight($0) != height }) ?? true { black = Self.black(width, height) }
        return black.map { VideoFrame(dimensions: frame.dimensions, rotation: frame.rotation, timeStampNs: frame.timeStampNs, buffer: CVPixelVideoBuffer(pixelBuffer: $0)) }
    }

    private static func black(_ width: Int, _ height: Int) -> CVPixelBuffer? {
        var made: CVPixelBuffer?
        let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
        CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, options, &made)
        guard let made else { return nil }
        CVPixelBufferLockBaseAddress(made, [])
        defer { CVPixelBufferUnlockBaseAddress(made, []) }
        for (plane, value) in [Int32(0), 128].enumerated() {
            guard let base = CVPixelBufferGetBaseAddressOfPlane(made, plane) else { return nil }
            memset(base, value, CVPixelBufferGetBytesPerRowOfPlane(made, plane) * CVPixelBufferGetHeightOfPlane(made, plane))
        }
        return made
    }
}
