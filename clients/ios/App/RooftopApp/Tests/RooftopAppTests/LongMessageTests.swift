import XCTest
@testable import RooftopApp

/// The cases of `shared/dm-ui.test.ts`.
final class LongMessageTests: XCTestCase {
    func testALongMessageFoldsAsOnTheWeb() {
        XCTAssertNil(LongMessage.foldedLines(""))
        XCTAssertNil(LongMessage.foldedLines("Salut, chaud pour un vocal ?"))
        XCTAssertNil(LongMessage.foldedLines((1...14).map { "Point \($0)" }.joined(separator: "\n")))
        XCTAssertEqual(LongMessage.foldedLines((1...20).map { "Item \($0) avec détails complets" }.joined(separator: "\n")), 20)
        XCTAssertEqual(LongMessage.foldedLines(String(repeating: "🔥", count: 851)), 15)
        XCTAssertNil(LongMessage.foldedLines(String(repeating: "🔥", count: 850)))
    }

    func testAMessageDrawnAgainIsNotCountedAgain() {
        let count = LineCount()
        let long = String(repeating: "🔥", count: 851)
        for _ in 0 ..< 50 { XCTAssertEqual(count.of(long), 15) }
        XCTAssertEqual(count.counted, 1)
        XCTAssertNil(count.of("corrigé"))
        XCTAssertEqual(count.counted, 2)
    }
}
