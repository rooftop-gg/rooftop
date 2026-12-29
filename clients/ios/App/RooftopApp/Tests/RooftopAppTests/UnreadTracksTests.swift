import XCTest
@testable import RooftopApp

/// The call asks for new keys when someone is said unreadable for 9 s in a row (`voice_call.rs`).
@MainActor
final class UnreadTracksTests: XCTestCase {
    /// What is said of Bob, whose microphone cannot be read at 0 s, looked at each second for 20 s.
    private func said(_ look: @escaping (TimeInterval) -> UnreadTracks.Look) -> [(at: TimeInterval, ok: Bool)] {
        var now: TimeInterval = 0
        var said: [(at: TimeInterval, ok: Bool)] = []
        let tracks = UnreadTracks(look: { _, _ in look(now) }, heard: { _, ok in said.append((now, ok)) })
        defer { tracks.close() }
        tracks.changed("bob", "mic", readable: false, at: 0)
        for second in 0...20 {
            now = TimeInterval(second)
            tracks.lookAgain(at: now)
        }
        return said
    }

    func testSomeoneWhoGoesQuietOnAWordThatCameBeforeItsKeyIsNotUnreadable() {
        let said = said { _ in .arrived(4_000) }
        XCTAssertEqual(said.map(\.ok), [false, true])
        XCTAssertLessThan(said.last?.at ?? 20, 4)
    }

    func testATrackThatStopsIsNotUnreadable() {
        let said = said { $0 < 2 ? .arrived(UInt64($0)) : .gone }
        XCTAssertEqual(said.map(\.ok), [false, true])
        XCTAssertLessThan(said.last?.at ?? 20, 4)
    }

    func testAVoiceThatGoesOnArrivingStaysUnreadableAlsoAfterASilence() {
        XCTAssertEqual(said { .arrived(UInt64($0) * 6_000) }.map(\.ok), [false])
        XCTAssertEqual(said { .arrived(UInt64(max(0, $0 - 8)) * 6_000) }.map(\.ok), [false, true, false])
    }

    func testWhenNothingTellsWhetherMoreArrivesItStaysUnreadable() {
        XCTAssertEqual(said { _ in .unknown }.map(\.ok), [false])
    }

    func testOneTrackThatReadsWellDoesNotHideAnotherThatDoesNot() {
        var last: Bool?
        let tracks = UnreadTracks(look: { _, _ in .unknown }, heard: { last = $1 })
        defer { tracks.close() }
        tracks.changed("bob", "mic", readable: false)
        tracks.changed("bob", "screen", readable: false)
        tracks.changed("bob", "mic", readable: true)
        XCTAssertEqual(last, false)
        tracks.changed("bob", "screen", readable: true)
        XCTAssertEqual(last, true)
    }
}
