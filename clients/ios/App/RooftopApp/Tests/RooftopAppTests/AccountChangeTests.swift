import XCTest
@testable import RooftopApp

@MainActor
final class AccountChangeTests: XCTestCase {
    func testSigningOutLeavesNothingOfTheProfileToTheNextAccount() async {
        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        let color = app.myColor
        app.myAccountID = "zoe"
        app.myDisplayName = "Zoe"
        app.myMood = "Au calme"
        app.myAvatar = "a1"
        app.myColor = "red"
        app.homeUploadToken = "token"

        await app.signOut()

        XCTAssertEqual(app.myAccountID, "")
        XCTAssertEqual(app.myDisplayName, "")
        XCTAssertEqual(app.myMood, "")
        XCTAssertNil(app.myAvatar)
        XCTAssertEqual(app.myColor, color)
        XCTAssertNil(app.homeUploadToken)
    }
}
