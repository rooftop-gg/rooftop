import XCTest
@testable import RooftopApp
@testable import RooftopWidgetShared

/// The « Appearance and language » page: its words, the eleven languages, and the one the chat is translated into.
final class AppearanceLanguageTests: XCTestCase {
    func testElevenLanguagesInTheOrderOfTheOtherApps() {
        XCTAssertEqual(RooftopLang.allCases.map(\.rawValue), ["fr", "en", "es", "es-419", "pt", "pt-PT", "de", "ja", "zh-CN", "zh-TW", "ar"])
        XCTAssertEqual(Set(RooftopLang.allCases.map(\.nativeName)).count, 11)
    }

    func testLatinAmericaAndPortugalAreTheirOwnLanguages() {
        for code in ["es-419", "es-MX", "es_AR", "ES-co"] { XCTAssertEqual(RooftopLang.parse(code), .es419, code) }
        for code in ["es", "es-ES", "es_ES"] { XCTAssertEqual(RooftopLang.parse(code), .es, code) }
        for code in ["pt-PT", "pt_pt"] { XCTAssertEqual(RooftopLang.parse(code), .ptPt, code) }
        for code in ["pt", "pt-BR"] { XCTAssertEqual(RooftopLang.parse(code), .pt, code) }
        XCTAssertEqual(RooftopLang.fromDeviceLocale("es-MX"), .es419)
        XCTAssertEqual(RooftopLang.fromDeviceLocale("pt-PT"), .ptPt)
        XCTAssertEqual(RooftopLang.fromDeviceLocale("sv-SE"), .en)
        for lang in RooftopLang.allCases { XCTAssertEqual(RooftopLang.parse(lang.rawValue), lang) }
        XCTAssertEqual(L10n(.es).addFriend, "Añadir amigo")
        XCTAssertEqual(L10n(.es419).addFriend, "Agregar amigo")
        XCTAssertEqual(L10n(.pt).t("Enregistré", "Saved"), "Salvo")
        XCTAssertEqual(L10n(.ptPt).t("Enregistré", "Saved"), "Guardado")
        XCTAssertEqual(L10n(.es419).tabHome, L10n(.es).tabHome)
    }

    func testThePageIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            let words = L10n(lang)
            for en in ["Appearance & language", "Message style", "Language & translation", "App language", "Chat translation", "In rooms and direct messages",
                       "Translation language", "Automatic", "The app's language: {0}", "Search a language…", "No language found"] {
                XCTAssertNotEqual(words.t("", en), en, "\(en) in \(lang.rawValue)")
            }
            XCTAssertTrue(words.t("", "The app's language: {0}").contains("{0}"), lang.rawValue)
        }
    }

    func testWithoutAChoiceTheChatIsTranslatedIntoTheAppsLanguage() {
        XCTAssertEqual(TranslateLang.target(chosen: nil, app: .ptPt).code, "pt")
        XCTAssertEqual(TranslateLang.target(chosen: nil, app: .zhTw).code, "zh")
        XCTAssertEqual(TranslateLang.target(chosen: "ja", app: .fr).code, "ja")
        XCTAssertEqual(TranslateLang.target(chosen: "sv", app: .fr).code, "fr")
    }

    func testALanguageIsFoundByItsNamesOrItsCode() {
        for asked in ["日本", "japonais", "Japanese", "ja"] { XCTAssertTrue(TranslateLang.search(asked).contains { $0.code == "ja" }, asked) }
        XCTAssertEqual(TranslateLang.search("francais").map(\.code), ["fr"])
        XCTAssertEqual(TranslateLang.search(" ").count, TranslateLang.all.count)
        XCTAssertTrue(TranslateLang.search("zzz").isEmpty)
    }

    func testTheChoiceIsKept() {
        let suite = "gg.rooftop.look-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = SessionStore(defaults: defaults, useKeychain: false)
        XCTAssertNil(store.translateLang)
        XCTAssertTrue(store.translateOn)
        store.translateLang = "de"
        store.translateOn = false
        XCTAssertEqual(SessionStore(defaults: defaults, useKeychain: false).translateLang, "de")
        XCTAssertFalse(SessionStore(defaults: defaults, useKeychain: false).translateOn)
        store.translateLang = nil
        XCTAssertNil(store.translateLang)
    }
}
