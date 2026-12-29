import LiveKit
import XCTest
@testable import RooftopApp

final class VoiceRefusalTests: XCTestCase {
    func testARefusalEndsOnlyTheCallBeingJoined() {
        for code in ["private_room", "no_guests", "banned_room", "forbidden", "full", "friends"] {
            XCTAssertTrue(VoiceRefusal.endsCall(code: code, joinAccepted: false), code)
            XCTAssertFalse(VoiceRefusal.endsCall(code: code, joinAccepted: true), code)
        }
        // Asked back after a cut, the seat may be gone: these end a call that was already on.
        for code in ["call_moved", "call_full", "no_media"] {
            XCTAssertTrue(VoiceRefusal.endsCall(code: code, joinAccepted: true), code)
        }
        XCTAssertFalse(VoiceRefusal.endsCall(code: "slow_down", joinAccepted: false))
    }

    func testEveryRefusalIsSaidInEveryLanguage() {
        for code in ["private_room", "no_guests", "banned_room", "forbidden", "call_full", "no_media", "call_moved"] {
            let english = VoiceRefusal.text(code: code, isHome: false, l10n: L10n(.en))
            XCTAssertNotNil(english, code)
            for lang in RooftopLang.allCases where lang != .en {
                XCTAssertNotEqual(VoiceRefusal.text(code: code, isHome: false, l10n: L10n(lang)), english, "\(code) \(lang.rawValue)")
            }
        }
        for code in ["full", "friends", "no_media"] {
            let english = VoiceRefusal.text(code: code, isHome: true, l10n: L10n(.en))
            XCTAssertNotNil(english, code)
            for lang in RooftopLang.allCases where lang != .en {
                XCTAssertNotEqual(VoiceRefusal.text(code: code, isHome: true, l10n: L10n(lang)), english, "\(code) \(lang.rawValue)")
            }
        }
    }

    /// The server that comes back knows nothing of the call: a screen left out here was still sent, and nobody was told to look at it.
    func testAfterACutTheScreenAndTheCameraAreSaidAgain() {
        var call = ActiveVoiceSession(
            isHome: true, serverURL: "", serverName: "", targetID: "anna", label: "Anna", connected: true, muted: true, deafened: false, cameraEnabled: true,
            serverMuted: false, serverDeafened: false, e2eeStatus: .active, e2eeEpoch: 1, privacyCode: "", unverifiedPeers: [], startedAt: Date()
        )
        XCTAssertEqual(HomeSocket.again(call.told())["screen"] as? Bool, false)
        call.screenOn = true
        XCTAssertEqual(call.told(), VoiceState(channel: "anna", muted: true, deafened: false, cam: true, screen: true))
        XCTAssertEqual(HomeSocket.again(call.told())["screen"] as? Bool, true)
        XCTAssertEqual(HomeSocket.again(call.told())["cam"] as? Bool, true)
        XCTAssertEqual(HomeSocket.again(call.told())["resume"] as? Bool, true)
        XCTAssertEqual(HomeSocket.again(call.told(noClips: true))["noClips"] as? Bool, true)
    }

    func testACallWithoutSoundAsksForItAgainWhateverClosedItExceptARoomThatIsGone() {
        for lost in [nil, LiveKitErrorType.network, .timedOut, .serverPingTimedOut, .serverShutdown, .joinFailure, .cancelled, .duplicateIdentity, .participantRemoved] {
            XCTAssertFalse(VoiceEngine.mediaEndsCall(lost))
        }
        XCTAssertTrue(VoiceEngine.mediaEndsCall(.roomDeleted))
    }
}
