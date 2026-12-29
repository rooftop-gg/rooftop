import XCTest
@testable import RooftopApp

final class MicrophoneTurnTests: XCTestCase {
    func testAnOpeningAloneIsNotRepeated() {
        var turn = MicrophoneTurn()
        XCTAssertTrue(turn.begins())
        XCTAssertFalse(turn.ended())
        XCTAssertTrue(turn.begins())
    }

    func testAskedAgainWhileItOpensItIsLookedAtOnceMore() {
        var turn = MicrophoneTurn()
        XCTAssertTrue(turn.begins())
        // Let go then pressed again, and another room taken: one more look is enough for all of them.
        XCTAssertFalse(turn.begins())
        XCTAssertFalse(turn.begins())
        XCTAssertTrue(turn.ended())
        XCTAssertTrue(turn.begins())
        XCTAssertFalse(turn.ended())
    }
}
