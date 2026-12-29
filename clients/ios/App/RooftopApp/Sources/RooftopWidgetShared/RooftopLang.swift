import Foundation

/// Supported Rooftop UI languages matching `shared/lang/`, in the order of the other apps.
public enum RooftopLang: String, CaseIterable, Codable, Identifiable, Sendable {
    case fr
    case en
    case es
    case es419 = "es-419"
    case pt
    case ptPt = "pt-PT"
    case de
    case ja
    case zh = "zh-CN"
    case zhTw = "zh-TW"
    case ar

    public var id: String { rawValue }

    public var nativeName: String {
        switch self {
        case .fr: return "Français"
        case .en: return "English"
        case .es: return "Español (España)"
        case .es419: return "Español (Latinoamérica)"
        case .pt: return "Português (Brasil)"
        case .ptPt: return "Português (Portugal)"
        case .de: return "Deutsch"
        case .ja: return "日本語"
        case .zh: return "简体中文"
        case .zhTw: return "繁體中文"
        case .ar: return "العربية"
        }
    }

    public var isRTL: Bool { self == .ar }

    private static func isTraditionalChinese(_ code: String) -> Bool {
        ["zh-tw", "zh-hk", "zh-mo", "zh-hant"].contains { code.hasPrefix($0) }
    }

    /// Spanish of any country but Spain is Latin America's.
    private static func isLatinAmerican(_ code: String) -> Bool {
        code.hasPrefix("es-") && code != "es-es" && !code.hasPrefix("es-es-")
    }

    public static func fromDeviceLocale(_ preferred: String? = Locale.preferredLanguages.first) -> RooftopLang {
        parse(preferred) ?? .en
    }

    public static func parse(_ raw: String?) -> RooftopLang? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().replacingOccurrences(of: "_", with: "-"), !raw.isEmpty else {
            return nil
        }
        if raw.hasPrefix("fr") { return .fr }
        if raw.hasPrefix("en") { return .en }
        if isLatinAmerican(raw) { return .es419 }
        if raw.hasPrefix("es") { return .es }
        if raw.hasPrefix("de") { return .de }
        if raw.hasPrefix("pt-pt") { return .ptPt }
        if raw.hasPrefix("pt") { return .pt }
        if raw.hasPrefix("ja") { return .ja }
        if isTraditionalChinese(raw) { return .zhTw }
        if raw.hasPrefix("zh") { return .zh }
        if raw.hasPrefix("ar") { return .ar }
        return nil
    }
}
