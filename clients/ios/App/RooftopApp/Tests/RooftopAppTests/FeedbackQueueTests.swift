import Foundation
import XCTest
@testable import RooftopApp

final class FeedbackQueueTests: XCTestCase {
    private func report() -> PendingFeedback {
        PendingFeedback(owner: "a", id: UUID().uuidString, text: "report", shots: ["image"],
                        video: "video", spoken: true, view: "room", size: "size", diagnostics: "")
    }

    func testReopeningForAnotherAccountAndRemovingAfterDelivery() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let item = report()
        try await FeedbackQueue(folder: folder).save(item)
        let reopened = FeedbackQueue(folder: folder)
        let other = try await reopened.next(owner: "other")
        XCTAssertNil(other)
        let saved = try await reopened.next(owner: "a")
        XCTAssertEqual(saved, item)
        try await reopened.remove(item)
        let after = try await reopened.next(owner: "a")
        XCTAssertNil(after)
    }

    func testOverflowAndRetryPolicy() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let queue = FeedbackQueue(folder: folder, maxBytes: 10)
        do {
            try await queue.save(report())
            XCTFail("Expected the queue to reject the report")
        } catch { XCTAssertEqual((error as NSError).code, CocoaError.fileWriteOutOfSpace.rawValue) }
        XCTAssertTrue(PendingFeedback.retry(URLError(.notConnectedToInternet)))
        XCTAssertTrue(PendingFeedback.retry(RooftopAPIError.http(503, "")))
        XCTAssertFalse(PendingFeedback.retry(RooftopAPIError.http(413, "")))
    }
}
