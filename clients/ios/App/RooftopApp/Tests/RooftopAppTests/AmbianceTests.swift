import XCTest
@testable import RooftopApp

/// The ambiances: the names shared with the other apps, their theme, and what is kept with the account.
final class AmbianceTests: XCTestCase {
    func testTheSameChoicesAsTheOtherApps() {
        XCTAssertEqual(RooftopAmbiance.allCases.map(\.rawValue), ["none", "nuit", "crepuscule", "pluie", "matin"])
        XCTAssertEqual(RooftopAmbiance.allCases.map(\.theme), [nil, .obsidian, .hinoki, .ruri, .paper])
        for one in RooftopAmbiance.allCases { XCTAssertEqual(RooftopAmbiance.parse(" \(one.rawValue.uppercased()) "), one) }
        XCTAssertEqual(["night", "dusk", "rain", "morning"].map(RooftopAmbiance.parse), [.nuit, .crepuscule, .pluie, .matin])
        for unknown in [nil, "", "custom", "aurore"] { XCTAssertNil(RooftopAmbiance.parse(unknown)) }
    }

    func testTheSceneFillsTheScreen() {
        let picture = CGSize(width: 800, height: 450)
        for screen in [CGSize(width: 390, height: 844), CGSize(width: 844, height: 390), CGSize(width: 1024, height: 1366)] {
            let place = RooftopAmbiance.frame(of: picture, filling: screen)
            XCTAssertLessThanOrEqual(place.minX, 0.001)
            XCTAssertLessThanOrEqual(place.minY, 0.001)
            XCTAssertGreaterThanOrEqual(place.maxX, screen.width - 0.001)
            XCTAssertGreaterThanOrEqual(place.maxY, screen.height - 0.001)
        }
        XCTAssertEqual(RooftopAmbiance.frame(of: .zero, filling: picture), .zero)
    }

    func testAThemeOfTheOtherSideCoversItMore() {
        for one in RooftopAmbiance.allCases where one != .off {
            let own = one.veil(onLight: one == .matin), other = one.veil(onLight: one != .matin)
            XCTAssertLessThan(own[0].opacity, other[0].opacity)
            for veil in [own, other] { XCTAssertEqual(veil.map(\.opacity), veil.map(\.opacity).sorted()) }
        }
    }

    func testAChoiceIsKeptBesideTheOthers() {
        let before = AccountPrefs(theme: "ruri", fontSize: 16, chatStyleView: "sober", ambiance: "pluie")
        XCTAssertEqual(before.changed(by: AccountPrefs(ambiance: "none")), AccountPrefs(theme: "ruri", fontSize: 16, chatStyleView: "sober", ambiance: "none"))
        XCTAssertEqual(before.changed(by: AccountPrefs()), before)
        // The accent chosen on another device stays.
        XCTAssertEqual(AccountPrefs(accent: "cobalt").changed(by: AccountPrefs(theme: "ruri")), AccountPrefs(theme: "ruri", accent: "cobalt"))
        XCTAssertEqual(AccountPrefs(accent: "cobalt").changed(by: AccountPrefs(accent: "none")).accent, "none")
    }

    @MainActor
    func testTheChoiceIsKeptOnThePhoneAndBringsItsTheme() {
        let suite = "gg.rooftop.ambiance-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        XCTAssertEqual(app.ambiance, .off)
        app.updateAmbiance(.pluie)
        XCTAssertEqual(app.themeChoice, .ruri)
        app.updateTheme(.onyx)
        XCTAssertEqual(SessionStore(defaults: defaults, useKeychain: false).ambiance, .pluie)
        app.updateAmbiance(.off)
        XCTAssertEqual(app.themeChoice, .onyx)
    }

    @MainActor
    func testEachSceneIsInTheAppAndReadSmall() async {
        for one in RooftopAmbiance.allCases {
            let image = await AmbiancePictures.read(one, side: 240, blur: 2)
            XCTAssertEqual(image == nil, one == .off, one.rawValue)
            XCTAssertLessThanOrEqual(image?.size.width ?? 0, 240)
        }
    }

    func testTheWordsAreSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in ["Ambiances", "Night", "Dusk", "Rain", "Morning", "Hidden while “Reduce Transparency” is on in iPhone settings."] {
                XCTAssertNotEqual(L10n(lang).t("", en), en, "\(en) in \(lang.rawValue)")
            }
            XCTAssertNotEqual(L10n(lang).ambianceNone, "None", lang.rawValue)
        }
    }
}
