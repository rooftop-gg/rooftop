import XCTest
@testable import RooftopApp

/// A voice room asked for on a server that has not answered yet.
final class VoiceWaitTests: XCTestCase {
    func testARoomIsNeverEnteredLateNorAfterAnotherChoice() {
        let start = Date(timeIntervalSince1970: 1_000)
        let call = Date(timeIntervalSince1970: 500)
        let den = "https://den.rooftop.gg"
        let wait = VoiceWait(serverURL: den, during: call, at: start)
        XCTAssertTrue(wait.enters(den, during: call, now: start.addingTimeInterval(19)))
        XCTAssertFalse(wait.enters(den, during: call, now: start.addingTimeInterval(20)))
        XCTAssertFalse(wait.enters("https://pub.rooftop.gg", during: call, now: start))
        XCTAssertFalse(wait.enters(den, during: nil, now: start))
        XCTAssertFalse(wait.enters(den, during: start, now: start))
    }

    func testMovedByAModeratorOurOwnMuteIsKept() {
        func muted(to next: String = "b", afk: Bool = false, startsMuted: Bool = false, muted: Bool = false) -> Bool? {
            VoiceWait.mutedOnMove(from: "a", to: next, afk: afk, startsMuted: startsMuted, muted: muted)
        }
        XCTAssertEqual(muted(), false)
        XCTAssertEqual(muted(muted: true), true)
        XCTAssertEqual(muted(startsMuted: true), true)
        XCTAssertEqual(muted(afk: true), true)
        XCTAssertNil(muted(to: "a", muted: true))
    }

    func testTheMicrophoneStaysOffInARoomNotKnown() throws {
        let rooms = try JSONDecoder().decode([Channel].self, from: Data(#"[{"id":"quiet","name":"Quiet","kind":"voice","muteOnJoin":true},{"id":"open","name":"Open","kind":"voice"}]"#.utf8))
        XCTAssertTrue(VoiceWait.startsMuted("quiet", rooms))
        XCTAssertFalse(VoiceWait.startsMuted("open", rooms))
        XCTAssertTrue(VoiceWait.startsMuted("elsewhere", rooms))
    }
}
