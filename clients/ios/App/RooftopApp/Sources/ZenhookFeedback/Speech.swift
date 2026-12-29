import Foundation

/// What a sentence became.
enum Heard: Equatable, Sendable {
    case words(String), busy, off, failed

    /// A speech server's answer.
    init(_ status: Int, _ body: Data) {
        switch status {
        case 200..<300:
            let said = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            self = (said?["text"] as? String).map { .words($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? .failed
        case 429: self = .busy
        case 503: self = .off
        default: self = .failed
        }
    }
}

/// 16 kHz mono 16-bit WAV, what the speech server reads.
enum Wav {
    static let rate = 16_000

    /// A quiet voice made louder, six times at most, for the server to hear it. Near silence stays so.
    static func raised(_ samples: [Float]) -> [Float] {
        let peak = samples.reduce(0) { max($0, abs($1)) }
        guard peak > 0.004, peak < 0.55 else { return samples }
        let gain = min(6, 0.55 / peak)
        return samples.map { $0 * gain }
    }

    static func encode(_ samples: [Float], rate source: Double) -> Data {
        let k = source / Double(rate)
        let count = samples.isEmpty || k <= 0 ? 0 : Int(Double(samples.count) / k)
        var data = Data(capacity: 44 + count * 2)
        func put<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
        data.append(contentsOf: "RIFF".utf8); put(UInt32(36 + count * 2))
        data.append(contentsOf: "WAVEfmt ".utf8); put(UInt32(16)); put(UInt16(1)); put(UInt16(1))
        put(UInt32(rate)); put(UInt32(rate * 2)); put(UInt16(2)); put(UInt16(16))
        data.append(contentsOf: "data".utf8); put(UInt32(count * 2))
        for i in 0..<count {
            // The mean of the samples one of ours stands for: picking one of three folds hiss into the voice.
            let a = min(samples.count - 1, Int(Double(i) * k))
            let b = min(samples.count, max(a + 1, Int(Double(i + 1) * k)))
            var sum: Float = 0
            for j in a..<b { sum += samples[j] }
            put(Int16(max(-1, min(1, sum / Float(b - a))) * 32767))
        }
        return data
    }
}

/// Cuts what the microphone hears into sentences. Its clock is the sound itself,
/// so it says the same thing on a slow phone and in a test.
struct SentenceDetector {
    static let quiet = 0.7, longest = 15.0, before = 0.35
    /// How loud a voice starts, and goes on: nothing raises the sound before us, as a browser does.
    static let voice = 0.008, stillVoice = 0.005

    let rate: Double
    private let block: Int
    private var waiting: [Float] = []
    private var lead: [[Float]] = []
    private var heardAt = 0.0
    private(set) var noise = 0.004
    private(set) var clock = 0.0
    /// When the sentence being said began, on the same clock.
    private(set) var startedAt = 0.0
    private(set) var talking = false
    private(set) var sentence: [Float] = []
    private(set) var level = 0.0

    var seconds: Double { Double(sentence.count) / rate }

    init(rate: Double) {
        self.rate = rate
        block = max(1, Int(rate * 2048 / 48_000))
    }

    /// Takes sound in pieces of any size; gives back each sentence that ended in it.
    mutating func hear(_ samples: [Float]) -> [[Float]] {
        waiting += samples
        var ended: [[Float]] = [], at = 0
        while waiting.count - at >= block {
            if let one = step(Array(waiting[at..<at + block])) { ended.append(one) }
            at += block
        }
        waiting.removeFirst(at)
        return ended
    }

    private mutating func step(_ data: [Float]) -> [Float]? {
        clock += Double(data.count) / rate
        level = sqrt(data.reduce(0.0) { $0 + Double($1) * Double($1) } / Double(data.count))
        guard talking else {
            lead.append(data)
            if lead.count > Int((Self.before * rate / Double(block)).rounded(.up)) { lead.removeFirst() }
            if level > max(Self.voice, noise * 2.6) {
                talking = true
                heardAt = clock; startedAt = clock
                sentence = lead.flatMap { $0 }
                lead = []
            } else {
                noise = noise * 0.96 + level * 0.04
            }
            return nil
        }
        sentence += data
        if level > max(Self.stillVoice, noise * 1.8) { heardAt = clock }
        return clock - heardAt > Self.quiet || seconds > Self.longest ? end() : nil
    }

    private mutating func end() -> [Float] {
        defer { sentence = []; talking = false }
        return sentence
    }

    /// The microphone stops: the sentence being said, if there is one.
    mutating func flush() -> [Float]? {
        guard talking else { return nil }
        sentence += waiting
        waiting = []
        return end()
    }
}

/// The text while it is said: what is settled, the sentences whose last answer is
/// awaited, and the live words of the one being said. One for a whole draft: a sentence
/// that ends after the microphone was started again still finds its own place.
final class SpokenText {
    private struct Turn { let id: Int; var words: String; var settled = false }
    private var said: String
    private var ended: [Turn] = []
    private(set) var live = ""
    private(set) var turn = 0
    /// The sentence being said was edited: it is the person's, nothing more is written for it.
    private(set) var isTheirs = false

    init(_ text: String = "") { said = text }

    var text: String { Self.join(said, tail) }
    private var tail: String { Self.join(ended.reduce("") { Self.join($0, $1.words) }, live) }

    static func join(_ a: String, _ b: String) -> String {
        guard let last = a.last, !b.isEmpty else { return a + b }
        return last.isWhitespace ? a + b : a + " " + b
    }

    /// Words of the sentence being said. An answer for one already ended is dropped.
    func partial(_ words: String, turn: Int) {
        if turn == self.turn, !isTheirs, !words.isEmpty { live = words }
    }

    /// The sentence is over; its words stay on screen until the final ones come.
    /// nil when none are wanted.
    func endTurn() -> Int? {
        defer { turn += 1; live = ""; isTheirs = false }
        if isTheirs { return nil }
        ended.append(Turn(id: turn, words: live))
        return turn
    }

    /// nil when the server gave no answer: what was shown is kept.
    func final(_ words: String?, turn: Int) {
        guard let i = ended.firstIndex(where: { $0.id == turn }) else { return }
        if let words { ended[i].words = words }
        ended[i].settled = true
        while let first = ended.first, first.settled {
            said = Self.join(said, first.words)
            ended.removeFirst()
        }
    }

    /// The person typed. Spoken words left as they are go on changing; edited ones
    /// become theirs.
    func edit(_ text: String) {
        let tail = self.tail
        if text.hasSuffix(tail) {
            said = String(text.dropLast(tail.count))
            return
        }
        said = text
        ended.removeAll { !$0.words.isEmpty }
        isTheirs = isTheirs || !live.isEmpty
        live = ""
    }
}
