import XCTest
@testable import RooftopApp

/// The same cases as `shared/voice-timer.test.ts`.
final class VoiceTimerTests: XCTestCase {
    private func at(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }

    func testReadsAsOnTheWebAndNeverBelowZero() {
        XCTAssertEqual(VoiceTimer.text(since: at(1_000), now: at(1_900)), "00:00")
        XCTAssertEqual(VoiceTimer.text(since: at(1_000), now: at(3_600_000)), "59:59")
        XCTAssertEqual(VoiceTimer.text(since: at(1_000), now: at(3_601_000)), "1:00:00")
        XCTAssertEqual(VoiceTimer.text(since: at(90_000), now: at(1_000)), "00:00")
    }

    func testEachRoomAndCallKeepsTheStartItsServerSaid() {
        var starts = VoiceStarts()
        starts.heardRooms(of: "a", ["v": 7_000])
        starts.heardRooms(of: "b", ["v": 1_000])
        starts.heardCall("ada", 8_000)
        XCTAssertEqual(starts.start(isHome: false, serverURL: "a", targetID: "v"), at(7_000))
        XCTAssertEqual(starts.start(isHome: true, serverURL: "a", targetID: "ada"), at(8_000))
        starts.heardRooms(of: "a", [:])
        starts.heardCall("ada", nil)
        XCTAssertNil(starts.start(isHome: false, serverURL: "a", targetID: "v"))
        XCTAssertNil(starts.start(isHome: true, serverURL: "a", targetID: "ada"))
    }

    func testARoomSaysSinceWhenSomeoneTalksThere() throws {
        let room = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"v","name":"v","kind":"voice","voiceStartedAt":1766750000000}"#.utf8))
        XCTAssertEqual(room.voiceStartedAt, 1_766_750_000_000)
    }
}
