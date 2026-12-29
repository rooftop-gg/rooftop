import XCTest
@testable import RooftopApp

final class ReleaseNotesTests: XCTestCase {
    private func note(_ on: String) throws -> ReleaseNoteEntry {
        let json = #"{"version":"3000","date":"2026-12-23",\#(on)"fr":{"new":["a","b"]},"en":{"new":["a","b"]}}"#
        return try JSONDecoder().decode(ReleaseNoteEntry.self, from: Data(json.utf8))
    }

    func testALineAboutAnotherAppIsNotShown() throws {
        XCTAssertEqual(try note(#""on":{"new":["android","web ios"]},"#).forThisApp()?.en.new, ["b"])
        XCTAssertEqual(try note(#""on":{"new":["phones","desktop"]},"#).forThisApp()?.fr.new, ["a"])
        XCTAssertNil(try note(#""on":{"new":["linux","web"]},"#).forThisApp())
        XCTAssertEqual(try note("").forThisApp()?.en.new, ["a", "b"])
    }

    func testAVersionThisPhoneDoesNotHaveIsNotShown() throws {
        XCTAssertTrue(try note("").isHere("3000"))
        XCTAssertTrue(try note("").isHere("3132"))
        XCTAssertFalse(try note("").isHere("2996"))
    }

    func testI18nLocalesFilterPerPlatformAndSilentBuildsNeverAutoOpen() throws {
        let json = #"""
        [
          {
            "version": "3520",
            "date": "2026-12-26",
            "on": { "new": ["ios"] },
            "fr": { "new": ["Futur."] },
            "en": { "new": ["Future."] }
          },
          {
            "version": "3500",
            "date": "2026-12-25",
            "on": { "new": ["android"] },
            "fr": { "new": ["Android seul."] },
            "en": { "new": ["Android only."] }
          },
          {
            "version": "3499",
            "date": "2026-12-25",
            "on": { "new": ["phones", "desktop"] },
            "fr": { "new": ["Caméra native.", "Autre."] },
            "en": { "new": ["Native camera.", "Other."] },
            "i18n": {
              "ja": { "new": ["ネイティブカメラ。", "その他。"] },
              "es": { "new": ["Cámara nativa.", "Otro."] }
            }
          }
        ]
        """#
        let decoded = ReleaseNotesCatalog.decodeEntries(from: Data(json.utf8), appVersion: "3505")
        XCTAssertEqual(decoded.count, 1)
        XCTAssertEqual(decoded[0].version, "3499")
        XCTAssertEqual(decoded[0].localized(for: .ja).new, ["ネイティブカメラ。"])
        XCTAssertEqual(decoded[0].localized(for: .es419).new, ["Cámara nativa."])
        XCTAssertEqual(decoded[0].localized(for: .de).new, ["Native camera."])

        // Silent iOS jump 3500 -> 3505 (no iOS notes > 3500) must NOT trigger auto-popup.
        XCTAssertFalse(ReleaseNotesCatalog.hasUnseenNotes(decoded, since: "3500", upTo: "3505"))
        // Real iOS upgrade 3376 -> 3505 includes 3499 -> MUST trigger once.
        XCTAssertTrue(ReleaseNotesCatalog.hasUnseenNotes(decoded, since: "3376", upTo: "3505"))
    }
}
