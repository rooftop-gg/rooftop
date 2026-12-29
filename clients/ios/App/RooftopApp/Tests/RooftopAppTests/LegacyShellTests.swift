import WebKit
import XCTest
@testable import RooftopApp

@MainActor
final class LegacyShellTests: XCTestCase {
    func testTheSessionAndTheKeyAreTakenOver() {
        let said = #"{"cookies":"{\"rooftop.session_token\":\"abc.d%3D\",\"empty\":\"\"}","vaults":[{"name":"rooftop-e2ee-state-v1:https://new.rooftop.gg:u1","recoveryKey":"KEY"}],"error":null}"#
        let left = LegacyShellState.parse(said)
        XCTAssertEqual(left?.cookie, "rooftop.session_token=abc.d%3D")
        XCTAssertEqual(left?.recoveryKey(origin: "https://NEW.rooftop.gg", ownerID: "u1"), "KEY")
        XCTAssertNil(left?.recoveryKey(origin: "https://new.rooftop.gg", ownerID: "u2"))
    }

    func testHalfAnAnswerConcludesNothing() {
        XCTAssertNil(LegacyShellState.parse(#"{"cookies":null,"vaults":[],"error":"InvalidStateError"}"#))
        XCTAssertNil(LegacyShellState.parse("not json"))
        XCTAssertEqual(LegacyShellState.parse(#"{"cookies":null,"vaults":[],"error":null}"#), LegacyShellState(cookie: nil, recoveryKeys: [:]))
    }

    func testAHeaderIsNeverSplitInTwo() {
        XCTAssertNil(LegacyShellState.parse(#"{"cookies":"{\"a\":\"b\\r\\nX: y\"}","vaults":[],"error":null}"#)?.cookie)
    }
}
