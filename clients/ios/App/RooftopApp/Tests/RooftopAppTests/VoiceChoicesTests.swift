import XCTest
@testable import RooftopApp

final class VoiceChoicesTests: XCTestCase {
    func testTheGeneralVolumeGoesOverTheOneOfEachPerson() {
        var choices = VoiceChoices()
        // Someone muted, or one's own sound cut, stays so.
        XCTAssertEqual(choices.loudness(0), 0)
        choices.volume = 0.5
        XCTAssertEqual(choices.loudness(2), 1)
        choices.volume = 0
        XCTAssertEqual(choices.loudness(2), 0)
    }

    func testWhatIsChosenIsKeptAndWhatIsNewIsAsItComes() throws {
        var choices = VoiceChoices()
        choices.volume = 0.25
        XCTAssertEqual(try JSONDecoder().decode(VoiceChoices.self, from: JSONEncoder().encode(choices)), choices)
        XCTAssertEqual(try JSONDecoder().decode(VoiceChoices.self, from: Data("{}".utf8)), VoiceChoices())
    }

    func testHeldToTalkOneIsHeardOnlyWhilePressingAndNeverOnceCut() {
        var choices = VoiceChoices()
        XCTAssertTrue(choices.opensMicrophone(cut: false, held: false))
        choices.holdToTalk = true
        XCTAssertFalse(choices.opensMicrophone(cut: false, held: false))
        XCTAssertTrue(choices.opensMicrophone(cut: false, held: true))
        XCTAssertFalse(choices.opensMicrophone(cut: true, held: true))
    }

    func testTheToolsAreSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr && lang != .de {
            XCTAssertNotEqual(L10n(lang).t("Outils", "Tools"), "Tools", lang.rawValue)
        }
    }

    func testAFingerWellOutOfTheButtonLetsItGo() {
        func holds(_ x: Double, _ y: Double) -> Bool { VoiceChoices.stillHolds(x: x, y: y, width: 300, height: 56) }
        XCTAssertTrue(holds(150, 28))
        XCTAssertTrue(holds(-10, 80))
        XCTAssertFalse(holds(150, -60))
        XCTAssertFalse(holds(150, 120))
        XCTAssertFalse(holds(360, 28))
    }
}
