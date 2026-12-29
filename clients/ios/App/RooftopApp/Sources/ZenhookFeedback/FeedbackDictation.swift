import Foundation

/// The dictation alone, for an app that keeps its own window and sends by itself. This file, Dictation.swift,
/// Microphone.swift and Speech.swift need nothing else of the module: such an app copies the four.
@MainActor
public final class FeedbackDictation: ObservableObject {
    public enum Problem: Sendable { case denied, unavailable }

    /// The whole text, live words included.
    @Published public private(set) var text = ""
    /// From the call to `start` until the microphone is off.
    @Published public private(set) var isListening = false
    @Published public private(set) var level = 0.0
    /// Every sentence said has its last words.
    @Published public private(set) var isSettled = true
    /// Some of the text was dictated.
    @Published public private(set) var spoken = false
    @Published public private(set) var problem: Problem?

    /// Posts a 16 kHz WAV and gives back the HTTP status and body, `{"text": …}`; 0 when the server could not be
    /// reached. `live`: the sentence is still being said.
    public typealias Ask = @Sendable (_ wav: Data, _ live: Bool) async -> (status: Int, body: Data)

    private let microphone: SoundSource
    private let consent: (_ inCall: Bool) async -> Bool
    private let onOff: () -> Void
    private let ask: Ask
    private let lane = Lane()
    private var draft = SpokenText()
    private var dictation: Dictation?
    private var listening: Task<Void, Never>?
    private var draining: Task<Void, Never>?
    private var finishing: Task<Void, Never>?
    private var attempt = 0
    /// Times the microphone was on whose last words are still awaited: a later start, even refused, does not hide them.
    private var awaited = 0 { didSet { isSettled = awaited == 0 } }

    /// `consent` is asked once the microphone is allowed, just before it starts: silence the app's own call there.
    /// `onOff` follows every `start`, once, when the microphone is off or did not open.
    public convenience init(consent: @escaping (_ inCall: Bool) async -> Bool, onOff: @escaping () -> Void, ask: @escaping Ask) {
        self.init(microphone: Microphone(), consent: consent, onOff: onOff, ask: ask)
    }

    init(microphone: SoundSource, consent: @escaping (Bool) async -> Bool, onOff: @escaping () -> Void, ask: @escaping Ask) {
        self.microphone = microphone; self.consent = consent; self.onOff = onOff; self.ask = ask
    }

    /// The person typed, or a draft came back.
    public func type(_ new: String) {
        guard new != text else { return }
        text = new
        draft.edit(new)
    }

    public func start() async {
        guard !isListening else { return }
        isListening = true
        problem = nil
        attempt += 1
        let mine = attempt
        let granted = await microphone.permission()
        guard mine == attempt else { return }
        let inCall = microphone.inCall
        let agreed = granted ? await consent(inCall) : false
        // The last sentence of the time before takes its place first.
        await draining?.value
        guard mine == attempt else { return }
        guard agreed, !microphone.inBackground, let (sound, rate) = try? microphone.start(shared: inCall) else {
            problem = .denied
            stop()
            return
        }
        let ask = ask
        let dictation = Dictation(draft, rate: rate, lane: lane) { samples, live in
            let (status, body) = await ask(Wav.encode(Wav.raised(samples), rate: rate), live)
            return Heard(status, body)
        }
        let here = draft
        dictation.onText = { [weak self] _ in self?.show(here) }
        dictation.onOff = { [weak self] in
            self?.problem = .unavailable
            self?.stop()
        }
        microphone.onLost = { [weak self] in self?.stop() }
        self.dictation = dictation
        awaited += 1
        dictation.wake(rate: rate)
        listening = Task { [weak self] in
            for await piece in sound {
                dictation.hear(piece)
                if self?.dictation === dictation { self?.level = dictation.level }
            }
        }
    }

    private func show(_ said: SpokenText) {
        // Of a text that was sent already.
        guard said === draft, said.text != text else { return }
        spoken = true
        text = said.text
    }

    /// Off before this returns. The words still on their way come later.
    public func stop() {
        guard isListening else { return }
        attempt += 1
        microphone.stop()
        isListening = false
        level = 0
        onOff()
        guard let dictation, let heard = listening else { return }
        self.dictation = nil
        listening = nil
        let here = draft, earlier = finishing
        let drained = Task { await heard.value; dictation.end() }
        draining = drained
        finishing = Task {
            await drained.value
            await dictation.finish()
            await earlier?.value
            show(here)
            awaited -= 1
        }
    }

    /// Turns the microphone off, waits for the last words, and gives the whole text.
    public func finish() async -> String {
        stop()
        await finishing?.value
        return text
    }

    /// It was sent, or it is no longer this person's: nothing said for it is written any more.
    public func clear() {
        stop()
        (draft, text, spoken, problem) = (SpokenText(), "", false, nil)
    }
}
