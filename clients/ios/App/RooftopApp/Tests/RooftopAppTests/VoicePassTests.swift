import XCTest
@testable import RooftopApp

@MainActor
final class VoicePassTests: XCTestCase {
    private func token(_ claims: String) -> String {
        "e30." + Base64URL.encode(Data(claims.utf8)) + ".sig"
    }

    func testOurNameInTheCallComesFromThePass() {
        XCTAssertEqual(VoiceEngine.extractLiveKitIdentity(from: token(#"{"sub":"m1","video":{"room":"r"}}"#)), "m1")
        XCTAssertNil(VoiceEngine.extractLiveKitIdentity(from: token(#"{"sub":""}"#)))
        XCTAssertNil(VoiceEngine.extractLiveKitIdentity(from: "nothing"))
    }
}
