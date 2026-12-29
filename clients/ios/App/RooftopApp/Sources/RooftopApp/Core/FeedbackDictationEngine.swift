import Combine
import Foundation
import ZenhookFeedback

public enum FeedbackDictationStatus: Equatable, Sendable {
    case idle
    case listening
    case speaking
    case transcribing
    case denied
    case error
}

/// The feedback sheet's microphone: the shared dictation (`ZenhookFeedback`, copied as it comes), and the voice room,
/// silent both ways from the press on Dictate until the microphone is off.
@MainActor
public final class FeedbackDictationController: ObservableObject {
    /// Louder than this, someone speaks.
    static let speakingLevel = 0.075

    @Published public private(set) var status: FeedbackDictationStatus = .idle
    @Published public private(set) var level: Double = 0
    @Published public private(set) var roomPaused = false

    public var isActive: Bool { status == .listening || status == .speaking }
    public var spokenUsed: Bool { words?.spoken ?? false }

    private var words: FeedbackDictation?
    private var isolate: ((Bool) async -> Bool)?
    private var watching: Set<AnyCancellable> = []

    public init() {}

    /// Once, when the sheet opens, with the draft it opens on.
    public func open(
        draft: String,
        transcribe: @escaping FeedbackDictation.Ask,
        isolateVoiceRoom: @escaping (Bool) async -> Bool,
        onDraftUpdate: @escaping (String) -> Void,
        dictation: @MainActor (@escaping (Bool) async -> Bool, @escaping () -> Void, @escaping FeedbackDictation.Ask) -> FeedbackDictation = {
            FeedbackDictation(consent: $0, onOff: $1, ask: $2)
        }
    ) {
        guard words == nil else { return }
        isolate = isolateVoiceRoom
        let words = dictation(
            { [weak self] _ in
                self?.roomPaused = await isolateVoiceRoom(true)
                return true
            },
            { [weak self] in self?.giveRoomBack() },
            transcribe
        )
        words.type(draft)
        self.words = words
        // `objectWillChange` comes before the change: read on the next turn.
        words.objectWillChange.receive(on: RunLoop.main).sink { [weak self] in self?.show() }.store(in: &watching)
        words.$text.dropFirst().removeDuplicates().sink(receiveValue: onDraftUpdate).store(in: &watching)
    }

    /// The person typed or pasted: what they changed is never written over.
    public func type(_ text: String) { words?.type(text) }

    public func start() async { await words?.start() }

    /// Off at once; the last words still come.
    public func stop() { words?.stop() }

    /// Off, then the whole text once its last words are written.
    public func finish() async -> String { await words?.finish() ?? "" }

    /// It was sent.
    public func clear() { words?.clear() }

    private func show() {
        guard let words else { return }
        level = words.level
        if words.isListening {
            status = words.level > Self.speakingLevel ? .speaking : .listening
        } else if let problem = words.problem {
            status = problem == .denied ? .denied : .error
        } else {
            status = words.isSettled ? .idle : .transcribing
        }
    }

    private func giveRoomBack() {
        roomPaused = false
        if let isolate { Task { _ = await isolate(false) } }
    }
}
