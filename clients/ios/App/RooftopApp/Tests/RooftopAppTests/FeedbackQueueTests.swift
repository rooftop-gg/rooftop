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

    func testBadFileIsSetAsideAndDeliveryContinues() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let queue = FeedbackQueue(folder: folder)
        let damaged = report()
        try await queue.save(damaged)
        let file = folder.appendingPathComponent(damaged.id + ".queued")
        try Data("broken".utf8).write(to: file)
        let good = report()
        try await queue.save(good)
        let first = try await queue.next(owner: good.owner)
        XCTAssertEqual(first, good)
        try await queue.remove(good)
        let last = try await queue.next(owner: good.owner)
        XCTAssertNil(last)
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent(damaged.id + ".invalid").path))
    }

    func testPassRequiredAndBackoffBounded() throws {
        XCTAssertThrowsError(try PendingFeedback.pass(nil)) { XCTAssertTrue(PendingFeedback.retry($0)) }
        XCTAssertThrowsError(try PendingFeedback.pass(" "))
        XCTAssertEqual(try PendingFeedback.pass("valid"), "valid")
        XCTAssertEqual([0, 1, 2, 100].map(PendingFeedback.retrySeconds), [60, 120, 240, 3600])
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
