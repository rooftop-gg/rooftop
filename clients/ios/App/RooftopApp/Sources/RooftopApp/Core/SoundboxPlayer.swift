import AVFoundation
import Foundation

/// Plays the soundbox over a call.
///
/// It never touches the audio session: CallKit gave it to the call, LiveKit runs on it, and a player that starts within it
/// is only one more voice, out of the same speaker. Started before CallKit gives the sound, or while the call is on hold,
/// a player would activate the session by itself: `mayPlay` is asked first, each time.
@MainActor
final class SoundboxPlayer: NSObject {
    enum Trouble: Error { case unreadable, silent }

    private static let atOnce = 8
    private static let keptMax = 48

    /// Sounds ready to play, levelled, by their key, the oldest first.
    private var ready: [(key: String, wav: Data)] = []
    private var playing: [(player: AVAudioPlayer, from: String)] = []
    /// Asked and not started yet, with who plays them.
    private var asked: [UUID: String] = [:]

    private let loads = SoundLoads()
    private let fetch: @Sendable (URL) async throws -> Data
    private let failed: (Error) -> Void

    init(fetch: @escaping @Sendable (URL) async throws -> Data, failed: @escaping (Error) -> Void) {
        self.fetch = fetch
        self.failed = failed
    }

    func play(_ sound: PlayedSound, volume: Double, from sender: String, mine: Bool, mayPlay: @escaping () -> Bool) {
        guard volume > 0 else { return }
        let turn = UUID()
        asked[turn] = sender
        Task {
            defer { asked[turn] = nil }
            let wav: Data
            do {
                guard let made = try await self.wav(of: sound, mine: mine) else { return }
                wav = made
            } catch { return failed(error) }
            // One's entrance sound comes with the call, a little before CallKit gives the sound.
            for _ in 0..<30 where asked[turn] != nil && !mayPlay() { try? await Task.sleep(nanoseconds: 100_000_000) }
            guard asked[turn] != nil, mayPlay() else { return }
            do {
                let player = try AVAudioPlayer(data: wav)
                player.volume = Float(min(volume, 1))
                player.delegate = self
                guard player.play() else { return }
                playing.append((player, sender))
                if playing.count > Self.atOnce { playing.removeFirst().player.stop() }
            } catch { failed(error) }
        }
    }

    /// Who is heard, or about to be.
    var senders: Set<String> { Set(playing.map(\.from)).union(asked.values) }

    func stop(from sender: String) {
        asked = asked.filter { $0.value != sender }
        for one in playing where one.from == sender { one.player.stop() }
        playing.removeAll { $0.from == sender }
    }

    func stopAll() {
        asked = [:]
        for one in playing { one.player.stop() }
        playing = []
    }

    /// nil when it is not worth playing any more (`SoundLoads`).
    private func wav(of sound: PlayedSound, mine: Bool) async throws -> Data? {
        if let kept = ready.first(where: { $0.key == sound.key }) { return kept.wav }
        switch sound {
        case .box(let id):
            guard let url = Self.starterFile(id) else { throw Trouble.unreadable }
            let made = try await Task.detached(priority: .userInitiated) { try Self.levelled(url) }.value
            keep(sound.key, made)
            return made
        case .file(let id, _):
            guard let url = RooftopConfig.fileURL(fileID: id, serverBase: nil, isHome: true) else { throw Trouble.unreadable }
            let fetch = self.fetch
            let key = sound.key
            return try await loads.load(key, mine: mine) {
                let data = try await fetch(url)
                let made = try await Task.detached(priority: .userInitiated) {
                    let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).wav")
                    defer { try? FileManager.default.removeItem(at: file) }
                    try data.write(to: file)
                    return try Self.levelled(file)
                }.value
                // Kept even when it comes too late: the next time it is there.
                await self.keep(key, made)
                return made
            }
        }
    }

    private func keep(_ key: String, _ wav: Data) {
        ready.removeAll { $0.key == key }
        ready.append((key, wav))
        if ready.count > Self.keptMax { ready.removeFirst() }
    }

    nonisolated static func starterFile(_ id: String) -> URL? { Bundle.module.url(forResource: "box-\(id)", withExtension: "mp3") }

    // MARK: Reading a file

    private nonisolated static let rate = 48_000.0

    /// As it is heard: at the loudness of the others. A little over five seconds, whatever the file holds.
    private nonisolated static func levelled(_ url: URL) throws -> Data {
        let samples = try read(url, seconds: Soundbox.seconds + 1, above: nil)
        guard !samples.isEmpty else { throw Trouble.unreadable }
        return WizzFeedback.makeWavData(pcm: Soundbox.pcm(samples, gain: Soundbox.gain(samples)), sampleRate: Int(rate))
    }

    /// A sound of one's own from any audio file the phone reads: five seconds at most from its first real moment, one
    /// channel at 48 kHz, levelled, ending on nothing.
    nonisolated static func make(from url: URL) throws -> Data {
        var samples = try read(url, seconds: Soundbox.seconds, above: 0.003)
        if samples.isEmpty { samples = try read(url, seconds: Soundbox.seconds, above: 0.0015) }
        guard Double(samples.count) >= rate / 10 else { throw Trouble.silent }
        let pcm = Soundbox.pcm(samples, gain: Soundbox.gain(samples, within: 0...Float.greatestFiniteMagnitude), fade: Int(rate / 50))
        return WizzFeedback.makeWavData(pcm: pcm, sampleRate: Int(rate))
    }

    /// The channels of a file as one, `above`: from the first moment one of them is that loud. Read piece by piece: a long
    /// recording is never whole in memory.
    private nonisolated static func read(_ url: URL, seconds: Double, above: Float?) throws -> [Float] {
        let file: AVAudioFile
        do { file = try AVAudioFile(forReading: url) } catch { throw Trouble.unreadable }
        let format = file.processingFormat
        let channels = Int(format.channelCount)
        guard channels > 0, format.sampleRate > 0, let piece = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_384) else { throw Trouble.unreadable }
        let wanted = Int(seconds * format.sampleRate)
        var out: [Float] = []
        while out.count < wanted, file.framePosition < file.length {
            // The length of an MP3 is a guess: past its end, what was read is the sound.
            do { try file.read(into: piece) } catch {
                if out.isEmpty { throw Trouble.unreadable }
                break
            }
            let count = Int(piece.frameLength)
            guard count > 0, let heard = piece.floatChannelData else { break }
            var from = 0
            if let above, out.isEmpty {
                guard let first = (0..<count).first(where: { at in (0..<channels).contains { abs(Soundbox.sound(heard[$0][at])) >= above } }) else { continue }
                from = first
            }
            for at in from..<count {
                var sum: Float = 0
                for channel in 0..<channels { sum += Soundbox.sound(heard[channel][at]) }
                out.append(sum / Float(channels))
            }
        }
        let samples = try resampled(Array(out.prefix(wanted)), from: format.sampleRate)
        return Array(samples.prefix(Int(seconds * rate)))
    }

    private nonisolated static func resampled(_ samples: [Float], from before: Double) throws -> [Float] {
        guard before != rate, !samples.isEmpty else { return samples }
        guard let old = AVAudioFormat(standardFormatWithSampleRate: before, channels: 1),
              let new = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let converter = AVAudioConverter(from: old, to: new),
              let input = AVAudioPCMBuffer(pcmFormat: old, frameCapacity: AVAudioFrameCount(samples.count)),
              let output = AVAudioPCMBuffer(pcmFormat: new, frameCapacity: AVAudioFrameCount(Double(samples.count) * rate / before) + 1_024),
              let into = input.floatChannelData?[0] else { throw Trouble.unreadable }
        for (at, sample) in samples.enumerated() { into[at] = sample }
        input.frameLength = AVAudioFrameCount(samples.count)
        let source = Once(input)
        var trouble: NSError?
        let status = converter.convert(to: output, error: &trouble) { _, state in
            let next = source.take()
            state.pointee = next == nil ? .endOfStream : .haveData
            return next
        }
        guard status != .error, let made = output.floatChannelData?[0] else { throw Trouble.unreadable }
        return Array(UnsafeBufferPointer(start: made, count: Int(output.frameLength)))
    }

    /// What the converter reads, given once.
    private final class Once: @unchecked Sendable {
        private var buffer: AVAudioPCMBuffer?
        init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }
        func take() -> AVAudioPCMBuffer? {
            defer { buffer = nil }
            return buffer
        }
    }
}

extension SoundboxPlayer: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let done = ObjectIdentifier(player)
        Task { @MainActor in self.playing.removeAll { ObjectIdentifier($0.player) == done } }
    }
}
