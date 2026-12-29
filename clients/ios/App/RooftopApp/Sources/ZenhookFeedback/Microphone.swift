import AVFoundation
import UIKit

/// Where the sound comes from; a test gives its own.
@MainActor
protocol SoundSource: AnyObject {
    /// The system took the microphone away: a phone call, another device, the background.
    var onLost: (() -> Void)? { get set }
    var isDeclared: Bool { get }
    var inCall: Bool { get }
    var inBackground: Bool { get }
    func permission() async -> Bool
    func start(shared: Bool) throws -> (sound: AsyncStream<[Float]>, rate: Double)
    func stop()
}

/// The microphone, and the host's audio session left as it was found.
@MainActor
final class Microphone: SoundSource {
    enum Failure: Error { case denied }

    private var engine: AVAudioEngine?
    private var feed: AsyncStream<[Float]>.Continuation?
    private var observers: [NSObjectProtocol] = []
    private var before: Before?
    var onLost: (() -> Void)?

    private struct Before {
        let category: AVAudioSession.Category, mode: AVAudioSession.Mode
        let options: AVAudioSession.CategoryOptions, policy: AVAudioSession.RouteSharingPolicy
        let deactivate: Bool
    }

    /// An app can only use the microphone when its Info.plist says why; asking without it ends the app.
    var isDeclared: Bool { Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil }

    /// The app is in a call of its own: its session records and plays with a voice mode.
    static func isCall(_ category: AVAudioSession.Category, _ mode: AVAudioSession.Mode) -> Bool {
        category == .playAndRecord && [.voiceChat, .videoChat, .gameChat].contains(mode)
    }
    var inCall: Bool { Self.isCall(AVAudioSession.sharedInstance().category, AVAudioSession.sharedInstance().mode) }

    var inBackground: Bool { UIApplication.shared.applicationState == .background }

    /// There is no way to ask whether the host's session was active. It was not
    /// when it never chose a category, or when another app was playing although the
    /// host's category would have silenced it. Otherwise it is left active: turning
    /// it off would cut the host's own sound.
    static func mayDeactivate(category: AVAudioSession.Category, options: AVAudioSession.CategoryOptions, otherAudio: Bool) -> Bool {
        let mixes = category == .ambient || options.contains(.mixWithOthers) || options.contains(.duckOthers)
        return category == .soloAmbient || (otherAudio && !mixes)
    }

    func permission() async -> Bool {
        await withCheckedContinuation { go in
            if #available(iOS 17.0, *) { AVAudioApplication.requestRecordPermission { go.resume(returning: $0) } }
            else { AVAudioSession.sharedInstance().requestRecordPermission { go.resume(returning: $0) } }
        }
    }

    /// `shared`: the host is in a call and agreed. Its session is used as it is.
    func start(shared: Bool) throws -> (sound: AsyncStream<[Float]>, rate: Double) {
        let session = AVAudioSession.sharedInstance()
        if !shared {
            before = Before(category: session.category, mode: session.mode, options: session.categoryOptions, policy: session.routeSharingPolicy,
                            deactivate: Self.mayDeactivate(category: session.category, options: session.categoryOptions, otherAudio: session.isOtherAudioPlaying))
        }
        do {
            if !shared {
                // Records without silencing the host's sound, or another app's.
                try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP])
                try session.setActive(true)
            }
            let engine = AVAudioEngine(), format = engine.inputNode.inputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw Failure.denied }
            let (sound, feed) = AsyncStream.makeStream(of: [Float].self)
            self.engine = engine
            self.feed = feed
            Self.tap(engine.inputNode, format, feed)
            engine.prepare()
            try engine.start()
            watch(engine)
            return (sound, format.sampleRate)
        } catch {
            stop()
            throw error
        }
    }

    // Runs on the audio thread, so it is made outside the main actor.
    private nonisolated static func tap(_ node: AVAudioInputNode, _ format: AVAudioFormat, _ feed: AsyncStream<[Float]>.Continuation) {
        node.installTap(onBus: 0, bufferSize: 2048, format: format) { buffer, _ in
            guard let first = buffer.floatChannelData?[0] else { return }
            feed.yield(Array(UnsafeBufferPointer(start: first, count: Int(buffer.frameLength))))
        }
    }

    private func watch(_ engine: AVAudioEngine) {
        let center = NotificationCenter.default
        func on(_ name: Notification.Name, _ object: Any?, when: @escaping (Notification) -> Bool = { _ in true }) {
            observers.append(center.addObserver(forName: name, object: object, queue: .main) { [weak self] note in
                guard when(note) else { return }
                MainActor.assumeIsolated { self?.onLost?() }
            })
        }
        on(UIApplication.didEnterBackgroundNotification, nil)
        on(AVAudioSession.interruptionNotification, nil) { $0.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue }
        on(AVAudioSession.mediaServicesWereResetNotification, nil)
        on(.AVAudioEngineConfigurationChange, engine) { ($0.object as? AVAudioEngine)?.isRunning == false }
    }

    func stop() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        engine = nil
        feed?.finish()
        feed = nil
        guard let before else { return }
        self.before = nil
        let session = AVAudioSession.sharedInstance()
        if before.deactivate { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
        try? session.setCategory(before.category, mode: before.mode, policy: before.policy, options: before.options)
    }
}
