import XCTest
@testable import RooftopApp
@testable import ZenhookFeedback

/// Someone who speaks when told to.
@MainActor
private final class Voice: SoundSource {
    var onLost: (() -> Void)?
    var isDeclared = true, inCall = false, inBackground = false, opens = true
    private var feed: AsyncStream<[Float]>.Continuation?
    func permission() async -> Bool { true }
    func start(shared: Bool) throws -> (sound: AsyncStream<[Float]>, rate: Double) {
        if !opens { throw URLError(.unknown) }
        let (sound, feed) = AsyncStream.makeStream(of: [Float].self)
        self.feed = feed
        return (sound, 16_000)
    }
    func stop() { feed?.finish(); feed = nil }
    func say(_ seconds: Double) { feed?.yield([Float](repeating: 0.2, count: Int(seconds * 16_000))) }
}

/// The sheet's side of the dictation: the voice room, the draft and Send. How sentences are cut is the module's.
@MainActor
final class FeedbackDictationTests: XCTestCase {
    private var room: [Bool] = []
    private var draft = ""

    private func sheet(_ voice: Voice) -> FeedbackDictationController {
        let sheet = FeedbackDictationController()
        sheet.open(
            draft: "Bonjour,",
            transcribe: { _, live in (200, Data((live ? #"{"text":"le son"}"# : #"{"text":"le son coupe"}"#).utf8)) },
            isolateVoiceRoom: { [weak self] on in self?.room.append(on); return on },
            onDraftUpdate: { [weak self] in self?.draft = $0 },
            dictation: { FeedbackDictation(microphone: voice, consent: $0, onOff: $1, ask: $2) }
        )
        return sheet
    }

    private func until(_ what: String, _ ready: () -> Bool) async throws {
        for _ in 0..<500 where !ready() { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(ready(), what)
    }

    func testWordsShowWhileSpeakingAndSendWaitsForTheLastOnes() async throws {
        let voice = Voice(), sheet = sheet(voice)
        await sheet.start()
        XCTAssertEqual(room, [true])
        XCTAssertTrue(sheet.roomPaused)
        voice.say(1); voice.say(1)
        try await until("live words") { self.draft == "Bonjour, le son" }
        try await until("speaking") { sheet.status == .speaking }

        let whole = await sheet.finish()
        XCTAssertEqual(whole, "Bonjour, le son coupe")
        XCTAssertEqual(draft, whole)
        XCTAssertTrue(sheet.spokenUsed)
        XCTAssertFalse(sheet.roomPaused)
        try await until("idle") { sheet.status == .idle }
        try await until("the room is given back once") { self.room == [true, false] }
    }

    func testAMicrophoneThatDoesNotOpenGivesTheRoomBackAndSaysSo() async throws {
        let voice = Voice(), sheet = sheet(voice)
        voice.opens = false
        await sheet.start()
        try await until("said") { sheet.status == .denied }
        try await until("the room is given back") { self.room == [true, false] }
        XCTAssertFalse(sheet.roomPaused)
    }

    func testTypingOverTheWordsKeepsWhatWasTyped() async throws {
        let voice = Voice(), sheet = sheet(voice)
        await sheet.start()
        voice.say(1); voice.say(1)
        try await until("live words") { self.draft == "Bonjour, le son" }
        sheet.type("Autre chose")
        let whole = await sheet.finish()
        XCTAssertEqual(whole, "Autre chose")
    }
}
