import XCTest
@testable import RooftopApp

final class PlaceRefusalTests: XCTestCase {
    func testEveryRefusalIsSaidInEveryLanguage() {
        let codes = ["identity", "left", "removed", "banned", "invite", "name", "code", "passkey", "password", "gone", "protocol", PlaceRefusal.session]
        for code in codes {
            let english = PlaceRefusal.text(code, l10n: L10n(.en))
            XCTAssertNotNil(english, code)
            for lang in RooftopLang.allCases where lang != .en {
                XCTAssertNotEqual(PlaceRefusal.text(code, l10n: L10n(lang)), english, "\(code) \(lang.rawValue)")
            }
        }
        XCTAssertNil(PlaceRefusal.text("tomorrow", l10n: L10n(.en)))
    }

    func testOnlyWhatNobodyChoseIsReported() {
        for code in ["left", "invite", "removed", "banned", PlaceRefusal.session] { XCTAssertTrue(PlaceRefusal.isOrdinary(code), code) }
        for code in ["identity", "protocol", "tomorrow"] { XCTAssertFalse(PlaceRefusal.isOrdinary(code), code) }
    }

    func testAPassTurnedAwayIsAskedAgainLessAndLessOftenThenNoMore() {
        var passes = PlaceRefusal.NewPasses()
        let waits = (0..<3).compactMap { _ in passes.next() }.map { ComeBack.milliseconds(tries: $0, chance: 0.5) }
        XCTAssertEqual(waits, [1000, 4000, 15_000])
        XCTAssertNil(passes.next())
        XCTAssertNil(passes.next())
        passes.over()
        XCTAssertNotNil(passes.next())
    }

    func testOnlyARefusalOfWhoWeAreAsksForANewPass() {
        XCTAssertTrue(PlaceRefusal.isIdentity(Data(#"{"t":"refused","reason":"identity"}"#.utf8)))
        XCTAssertFalse(PlaceRefusal.isIdentity(Data(#"{"t":"refused","reason":"left"}"#.utf8)))
        XCTAssertFalse(PlaceRefusal.isIdentity(Data(#"{"t":"message","reason":"identity"}"#.utf8)))
        XCTAssertFalse(PlaceRefusal.isIdentity(Data("no".utf8)))
    }
}
