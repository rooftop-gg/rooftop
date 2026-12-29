import XCTest
@testable import RooftopApp

final class DeepLinkSecurityTests: XCTestCase {
    func testSpaceSlugValidationRejectsHostInjection() {
        XCTAssertTrue(RooftopConfig.isValidSpaceSlug("hub"))
        XCTAssertTrue(RooftopConfig.isValidSpaceSlug("raid-2026"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug(""))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("https://evil.example"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("evil.example/"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("evil.example?"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("evil.example@hub"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("../hub"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("-bad"))
        XCTAssertFalse(RooftopConfig.isValidSpaceSlug("bad-"))
    }

    func testSpaceBaseURLNeverReturnsInjectedAttackerURL() {
        XCTAssertEqual(
            RooftopConfig.spaceBaseURL(slug: "https://evil.example", frontURL: "https://new.rooftop.gg"),
            RooftopConfig.hubURL
        )
        XCTAssertEqual(
            RooftopConfig.spaceBaseURL(slug: "evil.example/", frontURL: "https://new.rooftop.gg"),
            RooftopConfig.hubURL
        )
        XCTAssertEqual(
            RooftopConfig.spaceBaseURL(slug: "guild-1", frontURL: "https://new.rooftop.gg"),
            "https://guild-1.rooftop.gg"
        )
    }

    func testTrustedRooftopHostRejectsAttackerHostsAndCleartext() {
        XCTAssertTrue(RooftopConfig.isTrustedRooftopHost("https://hub.rooftop.gg"))
        XCTAssertTrue(RooftopConfig.isTrustedRooftopHost("https://guild.rooftop.gg"))
        XCTAssertFalse(RooftopConfig.isTrustedRooftopHost("https://evil.example/.rooftop.gg"))
        XCTAssertFalse(RooftopConfig.isTrustedRooftopHost("https://rooftop.gg.evil.example"))
        XCTAssertFalse(RooftopConfig.isTrustedRooftopHost("http://hub.rooftop.gg"))
        XCTAssertTrue(RooftopConfig.isTrustedRooftopHost("http://127.0.0.1:4301", frontURL: "http://127.0.0.1:4301"))
        XCTAssertTrue(RooftopConfig.isTrustedRooftopHost("http://hub.localhost:47331", frontURL: "http://new.localhost:47331"))
        XCTAssertFalse(RooftopConfig.isTrustedRooftopHost("http://hub.localhost:47331", frontURL: "https://new.rooftop.gg"))
        XCTAssertFalse(RooftopConfig.isTrustedRooftopHost("https://localhost.evil.example", frontURL: "http://new.localhost:47331"))
        XCTAssertFalse(RooftopConfig.isTrustedRooftopHost("http://evil.example", frontURL: "http://new.localhost:47331"))
    }
}
