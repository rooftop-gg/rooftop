import Foundation

/// The server hears two sentences at once from one person and refuses the third: it waits here instead.
@MainActor
final class Lane {
    private var free = 2
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func take() -> Bool {
        guard free > 0 else { return false }
        free -= 1
        return true
    }
    func enter() async {
        if !take() { await withCheckedContinuation { waiting.append($0) } }
    }
    func leave() {
        if waiting.isEmpty { free += 1 } else { waiting.removeFirst().resume() }
    }
}

/// The streaming loop: sound in, words out. It knows nothing of the microphone.
@MainActor
final class Dictation {
    typealias Ask = @Sendable (_ samples: [Float], _ live: Bool) async -> Heard
    static let gap = 0.3, enough = 0.5, tries = 4

    let spoken: SpokenText
    private let lane: Lane
    private var detector: SentenceDetector
    private let ask: Ask
    private let pause: @Sendable () async -> Void
    private let now: () -> Double
    private var busy = false
    private var stopped = false
    private var ended = false
    private var isOff = false
    private var askedAt = 0.0
    private var took = 0.0
    private var finals: [Task<Void, Never>] = []

    var onText: ((String) -> Void)?
    var onOff: (() -> Void)?
    var level: Double { min(1, detector.level * 9) }

    init(_ spoken: SpokenText, rate: Double, lane: Lane? = nil, ask: @escaping Ask,
         pause: @escaping @Sendable () async -> Void = { try? await Task.sleep(nanoseconds: 600_000_000) },
         now: @escaping () -> Double = { Date.timeIntervalSinceReferenceDate }) {
        self.spoken = spoken
        self.lane = lane ?? Lane()
        detector = SentenceDetector(rate: rate)
        self.ask = ask; self.pause = pause; self.now = now
    }

    /// Half a second of silence wakes a speech server that went to sleep, before the first words.
    func wake(rate: Double) {
        guard lane.take() else { return }
        Task {
            let heard = await ask([Float](repeating: 0, count: Int(rate / 2)), true)
            lane.leave()
            if heard == .off { turnOff() }
        }
    }

    func hear(_ samples: [Float]) {
        guard !stopped else { return }
        for sentence in detector.hear(samples) { settle(sentence) }
        // At most every 300 ms, and a slow server is asked less.
        guard detector.talking, !busy, !spoken.isTheirs, detector.seconds > Self.enough,
              detector.clock - max(askedAt, detector.startedAt) > max(Self.gap, 1.5 * took), lane.take() else { return }
        busy = true
        askedAt = detector.clock
        let turn = spoken.turn, sound = detector.sentence, asked = now()
        Task {
            let heard = await ask(sound, true)
            lane.leave()
            busy = false
            took = now() - asked
            // Stopped meanwhile: the finished sentence speaks for itself.
            guard !stopped else { return }
            switch heard {
            case .words(let words):
                spoken.partial(words, turn: turn)
                onText?(spoken.text)
            case .off: turnOff()
            case .busy, .failed: break
            }
        }
    }

    private func settle(_ sentence: [Float]) {
        guard let turn = spoken.endTurn() else { return }
        finals.append(Task {
            var heard = await askInTurn(sentence)
            // A finished sentence is the feedback itself: a busy server is asked again.
            for _ in 0..<Self.tries where heard == .busy {
                await pause()
                heard = await askInTurn(sentence)
            }
            if case .words(let words) = heard { spoken.final(words, turn: turn) } else { spoken.final(nil, turn: turn) }
            onText?(spoken.text)
            if heard == .off { turnOff() }
        })
    }

    private func askInTurn(_ sentence: [Float]) async -> Heard {
        await lane.enter()
        defer { lane.leave() }
        return await ask(sentence, false)
    }

    private func turnOff() {
        stopped = true
        guard !isOff else { return }
        isOff = true
        onOff?()
    }

    /// Ends the sentence being said; its answer comes later.
    func end() {
        guard !ended else { return }
        ended = true
        if !stopped, let last = detector.flush() { settle(last) }
        else if let turn = spoken.endTurn() { spoken.final(nil, turn: turn) }
        stopped = true
    }

    /// Ends, and waits for every answer still on its way.
    func finish() async {
        end()
        for one in finals { await one.value }
        finals = []
    }
}
