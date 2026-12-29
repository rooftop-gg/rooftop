import XCTest
@testable import RooftopApp

final class ReportReasonTests: XCTestCase {
    func testTheReasonsAreThoseTheServerTakesInTheOrderOfTheMenu() {
        XCTAssertEqual(ReportReason.allCases.map(\.rawValue), ["child", "hate", "sexual", "violence", "spam", "other"])
    }

    func testEveryReasonIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases {
            let labels = ReportReason.allCases.map { $0.label(L10n(lang)) }
            XCTAssertEqual(Set(labels).count, labels.count, lang.rawValue)
            guard lang != .en else { continue }
            for reason in ReportReason.allCases {
                XCTAssertNotEqual(reason.label(L10n(lang)), reason.label(L10n(.en)), "\(reason) \(lang.rawValue)")
            }
        }
    }
}
