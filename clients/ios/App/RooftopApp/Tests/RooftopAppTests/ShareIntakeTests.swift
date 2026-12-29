import XCTest
@testable import RooftopApp

final class ShareIntakeTests: XCTestCase {
    func testRecipientSheetWaitsForAccountAndWelcome() {
        for booting in [true, false] {
            for signedIn in [true, false] {
                for ready in [true, false] {
                    for busy in [true, false] {
                        let show = ShareIntake.readyToPresent(
                            bootstrapping: booting, signedIn: signedIn, recipientsReady: ready, sheetBusy: busy
                        )
                        XCTAssertEqual(show, [booting, signedIn, ready, busy] == [false, true, true, false])
                    }
                }
            }
        }
    }

    func testColdStartTextAndSuggestionAreConsumedOnce() throws {
        let suite = "share-test-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(["texts": ["  ", " https://example.org  "], "suggestedTarget": "g:friends"], forKey: "share-target-data")
        let payload = try XCTUnwrap(ShareIntake.consume(from: defaults))
        XCTAssertEqual(payload.texts, ["https://example.org"])
        XCTAssertEqual(payload.suggestedTarget, "g:friends")
        XCTAssertNil(ShareIntake.consume(from: defaults))
    }

    func testSharedFilesRejectLinksAndUnrelatedPaths() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let folder = root.appendingPathComponent("shared")
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }
        let outside = root.appendingPathComponent("private")
        try Data("private".utf8).write(to: outside)
        let link = folder.appendingPathComponent("link")
        try fm.createSymbolicLink(at: link, withDestinationURL: outside)
        XCTAssertFalse(ShareIntake.isSharedFile(outside, in: folder))
        XCTAssertFalse(ShareIntake.isSharedFile(link, in: folder))
        XCTAssertFalse(ShareIntake.isSharedFile(folder, in: root))
    }

    func testFileOnlyAndMissingFileDoNotProduceAnEmptySheet() throws {
        let suite = "share-test-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let contents = Data("example".utf8)
        try contents.write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let entry = ["uri": file.absoluteString, "name": "example.txt", "mimeType": "text/plain"]
        defaults.set(["files": [entry]], forKey: "share-target-data")
        let payload = try XCTUnwrap(ShareIntake.consume(from: defaults, folder: file.deletingLastPathComponent()))
        XCTAssertEqual(payload.files.first?.url, file)
        XCTAssertEqual(payload.files.first?.size, Int64(contents.count))
        try FileManager.default.removeItem(at: file)
        defaults.set(["files": [entry]], forKey: "share-target-data")
        XCTAssertNil(ShareIntake.consume(from: defaults, folder: file.deletingLastPathComponent()))
    }
}
