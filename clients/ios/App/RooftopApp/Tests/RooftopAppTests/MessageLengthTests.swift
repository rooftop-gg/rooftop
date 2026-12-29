import XCTest
@testable import RooftopApp

final class MessageLengthTests: XCTestCase {
    func testTheLimitIsTheOneOfTheServer() {
        XCTAssertFalse(MessageLength.isOver(String(repeating: "a", count: 4000)))
        XCTAssertTrue(MessageLength.isOver(String(repeating: "a", count: 4001)))
        XCTAssertFalse(MessageLength.isOver(String(repeating: "é", count: 4000)))
    }

    func testAnEmojiCountsAsTheServerCountsIt() {
        XCTAssertEqual(MessageLength.count("👍"), 2)
        XCTAssertEqual(MessageLength.count("👨‍👩‍👧"), 8)
        XCTAssertFalse(MessageLength.isOver(String(repeating: "👍", count: 2000)))
        XCTAssertTrue(MessageLength.isOver(String(repeating: "👍", count: 2001)))
    }

    func testSpacesAroundAreNotSent() {
        XCTAssertFalse(MessageLength.isOver(String(repeating: "a", count: 4000) + "\n\n"))
    }
}
