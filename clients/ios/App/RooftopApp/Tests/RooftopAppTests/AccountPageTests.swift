import XCTest
@testable import RooftopApp

final class AccountPageTests: XCTestCase {
    func testWhoMayWriteIsSentAndReadAsTheServerDoes() async {
        let sent = HomeSocket.dmPrivacyMessage(.servers)
        XCTAssertEqual(sent["t"] as? String, "set_privacy")
        XCTAssertEqual(sent["dmPrivacy"] as? String, "servers")

        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let socket = HomeSocket(api: RooftopAPI(store: SessionStore(defaults: defaults, useKeychain: false)))
        var events = socket.events.makeAsyncIterator()
        _ = socket.handleFrame(Data(#"{"t":"privacy","dmPrivacy":"friends","friendPrivacy":"everyone"}"#.utf8))
        guard case .privacy(let mode)? = await events.next() else { return XCTFail("no privacy event") }
        XCTAssertEqual(mode, .friends)
    }

    func testADeviceShowsTheNameGivenToItOrWhatItIs() throws {
        let raw = Data(#"[{"id":"a","label":"Salon","kind":"web","os":"Linux"},{"id":"b","label":"","kind":"web","os":"macOS","browser":"Safari"},{"id":"c","kind":"macos","os":"macOS"},{"id":"d","kind":"web"}]"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode([AccountDevice].self, from: raw).map(\.title), ["Salon", "Safari · macOS", "macOS", "Rooftop"])
    }

    func testThePageIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in ["Account", "Sign-in, privacy, devices", "Who can send you a direct message?", "Sign out others", "Community rules", "Danger zone"] {
                XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)")
            }
        }
    }
}
