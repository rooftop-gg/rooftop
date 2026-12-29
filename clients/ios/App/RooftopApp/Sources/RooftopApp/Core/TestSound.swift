#if DEBUG
import AVFoundation
import LiveKit

/// Debug builds only, when tests/phones.mjs asks: a simulator on a Mac without a microphone has nothing to say in a
/// call, so the app makes a note itself and sends it as its sound. What it hears, once decrypted, goes to a file the
/// test reads: sound whose keys are wrong comes out silent, so a peak proves the whole way.
final class TestSound: NSObject, AudioRenderer, @unchecked Sendable {
    static let shared = TestSound()
    static var wanted: Bool { ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_SOUND"] == "1" }

    private var note: Task<Void, Never>?
    private let lock = NSLock()
    private var peak: Float = 0
    private var last = Date()

    func start() {
        guard Self.wanted, note == nil else { return }
        try? AudioManager.shared.setManualRenderingMode(true)
        note = Task.detached {
            let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
            var phase = 0.0
            while !Task.isCancelled {
                let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4_800)!
                buffer.frameLength = 4_800
                for i in 0..<4_800 {
                    buffer.floatChannelData![0][i] = Float(sin(phase)) * 0.3
                    phase += 2 * .pi * 440 / 48_000
                }
                AudioManager.shared.mixer.capture(appAudio: buffer)
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
    }

    func render(pcmBuffer: AVAudioPCMBuffer) {
        var loudest: Float = 0
        let count = Int(pcmBuffer.frameLength)
        if let samples = pcmBuffer.floatChannelData?[0] {
            for i in 0..<count { loudest = max(loudest, abs(samples[i])) }
        } else if let samples = pcmBuffer.int16ChannelData?[0] {
            for i in 0..<count { loudest = max(loudest, abs(Float(samples[i])) / 32_768) }
        }
        lock.lock()
        defer { lock.unlock() }
        peak = max(peak, loudest)
        guard Date().timeIntervalSince(last) >= 1 else { return }
        let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("heard.txt")
        try? "\(Int(peak * 32_768))".write(to: file, atomically: true, encoding: .utf8)
        peak = 0
        last = Date()
    }
}
#endif
