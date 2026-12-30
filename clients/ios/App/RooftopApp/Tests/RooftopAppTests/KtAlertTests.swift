import XCTest
@testable import RooftopApp

final class KtAlertTests: XCTestCase {
    private let alerts = #"["New device detected on your account in Key Transparency: ios-abc", "acc-1: device ios-abc key missing", "acc-1: E2EE (rate_limited)"]"#
    private let codes = ["new_device", "mismatch", "proof_refused"]

    private func outcome(_ json: String) throws -> E2eeStepOutcome {
        try JSONDecoder().decode(E2eeStepOutcome.self, from: Data(json.utf8))
    }

    func testAnAlertIsKnownByItsCodeOrByItsTextWhenTheLibraryIsOlder() throws {
        XCTAssertEqual(try outcome(#"{"kt_alerts": \#(alerts), "kt_codes": ["new_device", "mismatch", "proof_refused"]}"#).ktAlertCodes, codes)
        XCTAssertEqual(try outcome(#"{"kt_alerts": \#(alerts)}"#).ktAlertCodes, codes)
        XCTAssertEqual(try outcome("{}").ktAlertCodes, [])
    }

    func testABlockedSendIsStillReadWithoutItsCode() throws {
        let read = try outcome(#"{"blocked_errors": [{"target": "acc-1", "message": "Send blocked"}]}"#).blockedErrors
        XCTAssertEqual(read.count, 1)
        XCTAssertNil(read.first?.code)
    }

    func testEveryAlertIsSaidInEveryLanguage() {
        for code in codes {
            for lang in RooftopLang.allCases where lang != .en {
                XCTAssertNotEqual(L10n(lang).ktAlert(code), L10n(.en).ktAlert(code), "\(code) \(lang.rawValue)")
            }
        }
        XCTAssertEqual(L10n(.fr).ktAlert("new_device"), "Un nouvel appareil s'est connecté à ton compte. Si ce n'est pas toi, vérifie tes appareils.")
        // A code we do not know yet is the one that must not be missed.
        XCTAssertEqual(L10n(.en).ktAlert("something_new"), L10n(.en).ktAlert("mismatch"))
    }

    @MainActor
    func testPlaceNewDeviceSuppressedWhenHomeIsAuthoritativeButTamperAlertsAlwaysShow() {
        XCTAssertFalse(AppModel.shouldToastKtAlert("new_device", isPlace: true, hasHomeE2ee: true))
        XCTAssertTrue(AppModel.shouldToastKtAlert("new_device", isPlace: false, hasHomeE2ee: true))
        XCTAssertTrue(AppModel.shouldToastKtAlert("new_device", isPlace: true, hasHomeE2ee: false))
        XCTAssertTrue(AppModel.shouldToastKtAlert("mismatch", isPlace: true, hasHomeE2ee: true))
        XCTAssertTrue(AppModel.shouldToastKtAlert("proof_refused", isPlace: true, hasHomeE2ee: true))
    }
}
