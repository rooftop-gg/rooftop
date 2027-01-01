import XCTest
@testable import RooftopApp

final class CallRatingTests: XCTestCase {
    func testLowScoreIncludesUniqueReasonsAndBoundedText() {
        let longText = String(repeating: "x", count: 1200)
        let msg = CallRatingProtocol.ratePayload(
            ask: "ask-7",
            score: 1,
            reasons: [.sound, .crash, .sound],
            text: "  \(longText)  "
        )
        XCTAssertEqual(msg["t"] as? String, "rate")
        XCTAssertEqual(msg["ask"] as? String, "ask-7")
        XCTAssertEqual(msg["score"] as? Int, 1)
        XCTAssertEqual(msg["reasons"] as? [String], ["sound", "crash"])
        XCTAssertEqual((msg["text"] as? String)?.count, CallRatingProtocol.textMaxLength)
    }

    func testHighScoreOmitsReasonsAndClampsScore() {
        let msg = CallRatingProtocol.ratePayload(
            ask: "ask-9",
            score: 99,
            reasons: [.sound],
            text: "   "
        )
        XCTAssertEqual(msg["score"] as? Int, 5)
        XCTAssertNil(msg["reasons"])
        XCTAssertNil(msg["text"])
    }

    func testSkipPayloadMatchesProtocol() {
        let msg = CallRatingProtocol.skipPayload(ask: "ask-skip")
        XCTAssertEqual(msg["t"] as? String, "rate_skip")
        XCTAssertEqual(msg["ask"] as? String, "ask-skip")
    }
}
