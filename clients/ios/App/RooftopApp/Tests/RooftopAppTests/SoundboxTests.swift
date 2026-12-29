import XCTest
@testable import RooftopApp

final class SoundboxTests: XCTestCase {
    private let file = String(repeating: "a1", count: 16)

    func testASoundIsReadAsSentAndNothingElse() {
        XCTAssertEqual(PlayedSound(json: ["box": "airhorn"]), .box("airhorn"))
        XCTAssertEqual(PlayedSound(json: ["file": file, "name": "Hop"]), .file(file, name: "Hop"))
        XCTAssertNil(PlayedSound(json: ["box": "unknown"]))
        XCTAssertNil(PlayedSound(json: ["file": "../../etc"]))
        XCTAssertNil(PlayedSound(json: nil))
        let sent = PlayedSound.file(file, name: "Hop")
        XCTAssertEqual(PlayedSound(json: sent.json), sent)
    }

    func testKeysAndFavorites() {
        XCTAssertEqual(Soundbox.key("airhorn"), "box:airhorn")
        XCTAssertEqual(Soundbox.key("file:" + file.uppercased()), "file:" + file)
        XCTAssertNil(Soundbox.key(""))
        XCTAssertNil(Soundbox.key("box:unknown"))
        XCTAssertEqual(Soundbox.toggled(["box:boo", "boo"], "airhorn"), ["box:boo", "box:airhorn"])
        XCTAssertEqual(Soundbox.toggled(["box:boo"], "boo"), [])
        let full = (0..<Soundbox.favoritesMax).map { "file:" + String(format: "%032x", $0) }
        let more = Soundbox.toggled(full, "boo")
        XCTAssertEqual(more.count, Soundbox.favoritesMax)
        XCTAssertEqual(more.first, full[1])
        XCTAssertEqual(more.last, "box:boo")
        // A sound since removed is no longer played.
        XCTAssertNil(Soundbox.sound("file:" + file, own: []))
        XCTAssertEqual(Soundbox.sound("file:" + file, own: [OwnSound(file: file, name: "Hop", emoji: nil)]), .file(file, name: "Hop"))
    }

    func testWhoMayPlayAndHowOften() {
        let now = Date()
        XCTAssertTrue(Soundbox.mayPlay(nil, held: false, now: now))
        XCTAssertFalse(Soundbox.mayPlay(nil, held: true, now: now))
        XCTAssertFalse(Soundbox.mayPlay(.init(talk: false), held: false, now: now))
        XCTAssertFalse(Soundbox.mayPlay(.init(pausedUntil: now.addingTimeInterval(5)), held: false, now: now))
        XCTAssertTrue(Soundbox.mayPlay(.init(pausedUntil: now.addingTimeInterval(-5)), held: false, now: now))
        XCTAssertTrue(Soundbox.mayAgain(last: nil, now: now))
        XCTAssertFalse(Soundbox.mayAgain(last: now.addingTimeInterval(-0.4), now: now))
        XCTAssertTrue(Soundbox.mayAgain(last: now.addingTimeInterval(-0.6), now: now))
    }

    func testSoundsAreLevelledWithoutClipping() {
        XCTAssertEqual(Soundbox.gain([0.25, -0.25]), 0.5, accuracy: 0.001)
        XCTAssertEqual(Soundbox.gain([0.02, -0.02]), 3, accuracy: 0.001)
        XCTAssertEqual(Soundbox.gain([0, 0]), 1)
        let quietWithAPeak = [Float](repeating: 0.02, count: 999) + [0.9]
        XCTAssertEqual(Soundbox.gain(quietWithAPeak) * 0.9, 0.95, accuracy: 0.001)
        XCTAssertEqual(Soundbox.pcm([2, -2], gain: 1), [32_767, -32_767])
        XCTAssertEqual(Soundbox.pcm([1, 1, 1], gain: 1, fade: 2), [32_767, 32_767, 16_384])
    }

    func testSamplesThatAreNoNumberAreSilence() {
        let broken: [Float] = [.nan, .infinity, -.infinity, 0.25, -0.25]
        XCTAssertEqual(Soundbox.gain(broken), 0.5, accuracy: 0.001)
        XCTAssertEqual(Array(Soundbox.pcm(broken, gain: 1).prefix(3)), [0, 0, 0])
        XCTAssertEqual(Soundbox.gain([.nan, .infinity]), 1)
    }

    private func bytes(_ count: Int) -> AsyncStream<UInt8> {
        AsyncStream { stream in
            for _ in 0..<count { stream.yield(1) }
            stream.finish()
        }
    }

    func testASoundTooLargeIsGivenUpOnTheWay() async throws {
        let whole = try await SoundLoads.gathered(bytes(10), max: 10)
        XCTAssertEqual(whole.count, 10)
        // It never ends: only giving up on the way comes back.
        let endless = AsyncStream<UInt8> { stream in for _ in 0..<11 { stream.yield(1) } }
        var refused = false
        do { _ = try await SoundLoads.gathered(endless, max: 10) } catch is SoundLoads.TooLarge { refused = true }
        XCTAssertTrue(refused)
    }

    @MainActor
    func testAFewSoundsLoadAtOnceAndEachOnce() async throws {
        let loads = SoundLoads()
        let (gate, open) = AsyncStream<Void>.makeStream()
        let first = Task { try await loads.load("0", mine: false) { for await _ in gate {}; return Data([7]) } }
        let others = (1..<SoundLoads.atOnce).map { at in
            Task { try await loads.load("\(at)", mine: false) { try await Task.sleep(nanoseconds: 300_000_000); return Data() } }
        }
        try await Task.sleep(nanoseconds: 50_000_000)
        let tooMany = try await loads.load("more", mine: false) { Data() }
        XCTAssertNil(tooMany)
        let same = Task { try await loads.load("0", mine: false) { Data([8]) } }
        try await Task.sleep(nanoseconds: 50_000_000)
        open.finish()
        let (one, two) = (try await first.value, try await same.value)
        XCTAssertEqual(one, Data([7]))
        XCTAssertEqual(two, Data([7]))
        for other in others { _ = try await other.value }
        let after = try await loads.load("more", mine: false) { Data([9]) }
        XCTAssertEqual(after, Data([9]))
    }

    @MainActor
    func testOnesOwnSoundPassesSlowOnesAndALateOneIsNotPlayed() async throws {
        var now: TimeInterval = 0
        let loads = SoundLoads(now: { now })
        let (gate, open) = AsyncStream<Void>.makeStream()
        let slow = Task { try await loads.load("0", mine: false) { for await _ in gate {}; return Data([7]) } }
        let others = (1..<SoundLoads.atOnce).map { at in
            Task { try await loads.load("\(at)", mine: false) { try await Task.sleep(nanoseconds: 200_000_000); return Data() } }
        }
        try await Task.sleep(nanoseconds: 50_000_000)
        let own = try await loads.load("own", mine: true) { Data([1]) }
        XCTAssertEqual(own, Data([1]))
        for other in others { _ = try await other.value }
        now = 2
        let since = Task { try await loads.load("0", mine: false) { Data() } }
        try await Task.sleep(nanoseconds: 50_000_000)
        now = 3.5
        open.finish()
        let (late, inTime) = (try await slow.value, try await since.value)
        XCTAssertNil(late)
        XCTAssertEqual(inTime, Data([7]))
    }

    func testAnEmojiIsKeptWholeOrNotAtAll() {
        for one in ["👨‍👩‍👧‍👦", "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}", "🇫🇷", "👋🏽", "1\u{FE0F}\u{20E3}", "❤️"] {
            XCTAssertEqual(Soundbox.emoji(" \(one) "), one)
            let many = Soundbox.emoji(String(repeating: one, count: 20))
            XCTAssertTrue((1...Soundbox.emojiMax).contains(many.utf16.count))
            XCTAssertEqual(many, String(repeating: one, count: many.utf16.count / one.utf16.count))
        }
        XCTAssertEqual(Soundbox.emoji("  "), "")
        XCTAssertEqual(Soundbox.emoji(":a_long_name_of_one_of_a_server:"), ":a_long_name_of_one_of_a_server:")
    }

    func testWhoIsHeard() {
        XCTAssertTrue(Soundbox.hears(volume: 1, muted: false, blocked: false))
        XCTAssertFalse(Soundbox.hears(volume: 1, muted: false, blocked: true))
        XCTAssertFalse(Soundbox.hears(volume: 1, muted: true, blocked: false))
        XCTAssertFalse(Soundbox.hears(volume: 0, muted: false, blocked: false))
    }

    func testComingInMutedStaysQuietWithAnotherServerOnScreen() {
        let now = Date()
        var last = Soundbox.LastRoom()
        XCTAssertFalse(Soundbox.mayEnter(last.seen(server: "a", id: "1", now: nil), held: false, now: now))
        _ = last.seen(server: "a", id: "1", now: .init(mutedOnJoin: true))
        XCTAssertFalse(Soundbox.mayEnter(last.seen(server: "a", id: "1", now: nil), held: false, now: now))
        XCTAssertNil(last.seen(server: "b", id: "1", now: nil))
        _ = last.seen(server: "a", id: "1", now: .init())
        XCTAssertTrue(Soundbox.mayEnter(last.seen(server: "a", id: "1", now: nil), held: false, now: now))
        XCTAssertFalse(Soundbox.mayEnter(.init(), held: true, now: now))
    }

    func testTheNameComesFromTheFile() {
        XCTAssertEqual(Soundbox.name(ofFile: "my_best-sound.mp3"), "my best sound")
        XCTAssertEqual(Soundbox.name(ofFile: String(repeating: "x", count: 40) + ".wav").count, Soundbox.nameMax)
    }

    func testEveryRooftopSoundIsInTheApp() {
        for sound in Soundbox.starters {
            XCTAssertNotNil(SoundboxPlayer.starterFile(sound.id), sound.id)
        }
    }
}
