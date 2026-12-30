import Security
import XCTest
@testable import RooftopApp

@MainActor
final class E2eeKeychainTests: XCTestCase {
    func testClassifyWriteStatusTreatsLockedKeychainAsLockedWithoutError() {
        XCTAssertEqual(
            AppModel.classifyE2eeKeychainWriteStatus(errSecSuccess, keyB64: "abc"),
            .ready("abc")
        )
        XCTAssertEqual(
            AppModel.classifyE2eeKeychainWriteStatus(errSecInteractionNotAllowed, keyB64: "abc"),
            .locked
        )
        XCTAssertEqual(
            AppModel.classifyE2eeKeychainWriteStatus(errSecMissingEntitlement, keyB64: "abc"),
            .unavailable(errSecMissingEntitlement)
        )
    }

    func testAKeyIsMadeOnlyWhenTheKeychainSaysThereIsNone() {
        let key = Data(repeating: 7, count: 32)
        XCTAssertNil(AppModel.classifyE2eeKeychainRead(nil, status: errSecItemNotFound))
        XCTAssertEqual(AppModel.classifyE2eeKeychainRead(key, status: errSecSuccess), .ready(key.base64EncodedString()))
        XCTAssertEqual(AppModel.classifyE2eeKeychainRead(nil, status: errSecInteractionNotAllowed), .locked)
        XCTAssertEqual(AppModel.classifyE2eeKeychainRead(nil, status: errSecNotAvailable), .unavailable(errSecNotAvailable))
        XCTAssertEqual(AppModel.classifyE2eeKeychainRead(nil, status: errSecMissingEntitlement), .unavailable(errSecMissingEntitlement))
        XCTAssertEqual(AppModel.classifyE2eeKeychainRead(Data([1]), status: errSecSuccess), .unavailable(errSecDecode))
    }

    func testDisabledKeychainStoreReturnsDisabledInsteadOfUnavailable() {
        let suite = "gg.rooftop.tests.e2ee.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppModel(
            store: SessionStore(defaults: defaults, useKeychain: false),
            identity: .generateEphemeral()
        )
        XCTAssertEqual(app.e2eeStorageKeyB64(ownerID: "user-1"), .disabled)
        XCTAssertEqual(app.e2eeStorageKeyB64(ownerID: ""), .disabled)
    }
}
