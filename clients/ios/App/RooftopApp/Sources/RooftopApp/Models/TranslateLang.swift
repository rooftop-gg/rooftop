import Foundation

/// A language the chat can be translated into.
public struct TranslateLang: Identifiable, Equatable, Sendable {
    public let code: String
    public let native: String
    public let english: String
    let aliases: [String]
    public var id: String { code }

    init(_ code: String, _ native: String, _ english: String, _ aliases: [String] = []) {
        self.code = code
        self.native = native
        self.english = english
        self.aliases = aliases
    }

    /// The ones the server takes, in the order of `shared/translate.ts` (`shared/translate-phones.test.ts` compares them).
    public static let all: [TranslateLang] = [
        .init("fr", "Français", "French"),
        .init("en", "English", "English", ["anglais"]),
        .init("es", "Español", "Spanish", ["espagnol"]),
        .init("pt", "Português", "Portuguese", ["portugais", "br"]),
        .init("de", "Deutsch", "German", ["allemand"]),
        .init("tr", "Türkçe", "Turkish", ["turc"]),
        .init("it", "Italiano", "Italian", ["italien"]),
        .init("nl", "Nederlands", "Dutch", ["neerlandais"]),
        .init("pl", "Polski", "Polish", ["polonais"]),
        .init("ru", "Русский", "Russian", ["russe"]),
        .init("uk", "Українська", "Ukrainian", ["ukrainien", "ua"]),
        .init("ar", "العربية", "Arabic", ["arabe"]),
        .init("ja", "日本語", "Japanese", ["japonais", "jp"]),
        .init("ko", "한국어", "Korean", ["coreen", "kr"]),
        .init("zh", "中文", "Chinese", ["chinois", "cn", "mandarin"]),
        .init("hi", "हिन्दी", "Hindi", ["in"]),
        .init("vi", "Tiếng Việt", "Vietnamese", ["vietnamien", "vn"]),
        .init("id", "Bahasa Indonesia", "Indonesian", ["indonesien"]),
    ]

    /// The language named by a code (`pt-PT`, `zh_TW`, `FR`), or nil when the server does not take it.
    public static func of(_ raw: String?) -> TranslateLang? {
        let primary = raw?.trimmingCharacters(in: .whitespaces).lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init)
        return all.first { $0.code == primary }
    }

    /// The language to translate into: the one chosen, else the app's own.
    public static func target(chosen: String?, app: RooftopLang) -> TranslateLang {
        of(chosen) ?? of(app.rawValue) ?? all[1]
    }

    private static func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en")).trimmingCharacters(in: .whitespaces)
    }

    /// By its own name, its French or English one, or its code; accents do not count.
    public static func search(_ query: String) -> [TranslateLang] {
        let asked = folded(query)
        if asked.isEmpty { return all }
        return all.filter { lang in ([lang.code, lang.native, lang.english] + lang.aliases).contains { folded($0).contains(asked) } }
    }
}
