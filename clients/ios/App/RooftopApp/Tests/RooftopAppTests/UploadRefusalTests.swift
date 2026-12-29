import XCTest
@testable import RooftopApp

final class UploadRefusalTests: XCTestCase {
    private func refusal(_ status: Int, _ body: String) -> UploadRefusal? { .init(status: status, body: Data(body.utf8)) }

    func testTheServersCodeSaysWhy() {
        XCTAssertEqual(refusal(503, #"{"error":"x","code":"scan_unavailable"}"#), .unchecked)
        XCTAssertEqual(refusal(422, #"{"error":"x","code":"malware"}"#), .malware)
        XCTAssertEqual(refusal(422, #"{"error":"x","code":"active_content"}"#), .active)
        XCTAssertEqual(refusal(422, #"{"error":"x","code":"archive_threat"}"#), .locked)
        XCTAssertEqual(refusal(422, #"{"error":"x","code":"later_code"}"#), .blocked)
        XCTAssertEqual(refusal(415, "{}"), .badType)
        XCTAssertEqual(refusal(413, ""), .tooLarge)
        // A server from before the codes, and a busy one.
        XCTAssertEqual(refusal(503, #"{"error":"antivirus unavailable"}"#), .unchecked)
        XCTAssertNil(refusal(503, #"{"error":"server busy, retry shortly"}"#))
    }

    func testEveryRefusalIsSaidInEveryLanguageWithoutJargon() {
        for one in UploadRefusal.allCases {
            let english = one.text(L10n(.en))
            for lang in RooftopLang.allCases {
                let words = one.text(L10n(lang))
                XCTAssertNil(words.range(of: "antivirus|clamd|HTTP", options: [.regularExpression, .caseInsensitive]), "\(one) \(lang.rawValue)")
                if lang != .en { XCTAssertNotEqual(words, english, "\(one) \(lang.rawValue)") }
            }
        }
    }
}
