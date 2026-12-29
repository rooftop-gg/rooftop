import XCTest
@testable import RooftopApp

final class VoiceSessionTests: XCTestCase {
    private func call(_ target: String = "v", at start: Double = 1) -> ActiveVoiceSession {
        ActiveVoiceSession(
            isHome: false, serverURL: "a", serverName: "A", targetID: target, label: "Salon", connected: true, muted: false,
            deafened: false, cameraEnabled: true, serverMuted: false, serverDeafened: false, e2eeStatus: .active, e2eeEpoch: 1,
            privacyCode: "", unverifiedPeers: [], startedAt: Date(timeIntervalSince1970: start)
        )
    }

    func testWhatWaitedKeepsTheMicrophoneCutMeanwhile() {
        var now = call()
        now.muted = true
        XCTAssertEqual(call().still(now), now)
    }

    func testACallLeftMeanwhileDoesNotComeBack() {
        XCTAssertNil(call().still(nil))
        XCTAssertNil(call().still(call("other")))
        XCTAssertNil(call().still(call(at: 2)))
    }
}
