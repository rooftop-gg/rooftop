import Foundation

/// Canonical cross-platform expressive writing style, WCAG AA contrast engine, and presets for iOS.
/// Mirrored 1:1 with `shared/profiles.ts`, `native/crates/rooftop-core/src/profiles.rs`,
/// `android/.../core/text/RooftopChatStyle.kt`, and verified against `shared/text-style-contract.json`.

public struct ChatStyle: Codable, Equatable, Sendable {
    public var font: String?
    public var mode: String?
    public var colors: [String]?
    public var color2: String?
    public var bold: Bool?
    public var italic: Bool?
    public var underline: Bool?
    public var strike: Bool?
    public var frame: String?
    public var prefix: String?
    public var suffix: String?
    public var signColor: Int?
    public var paused: Bool?

    public init(
        font: String? = nil,
        mode: String? = nil,
        colors: [String]? = nil,
        color2: String? = nil,
        bold: Bool? = nil,
        italic: Bool? = nil,
        underline: Bool? = nil,
        strike: Bool? = nil,
        frame: String? = nil,
        prefix: String? = nil,
        suffix: String? = nil,
        signColor: Int? = nil,
        paused: Bool? = nil
    ) {
        self.font = font
        self.mode = mode
        self.colors = colors
        self.color2 = color2
        self.bold = bold
        self.italic = italic
        self.underline = underline
        self.strike = strike
        self.frame = frame
        self.prefix = prefix
        self.suffix = suffix
        self.signColor = signColor
        self.paused = paused
    }

    public func toJSONDictionary() -> [String: Any] {
        var out: [String: Any] = [:]
        if let font { out["font"] = font }
        if let mode { out["mode"] = mode }
        if let colors, !colors.isEmpty { out["colors"] = colors }
        if let color2 { out["color2"] = color2 }
        if bold == true { out["bold"] = true }
        if italic == true { out["italic"] = true }
        if underline == true { out["underline"] = true }
        if strike == true { out["strike"] = true }
        if let frame { out["frame"] = frame }
        if let prefix { out["prefix"] = prefix }
        if let suffix { out["suffix"] = suffix }
        if let signColor { out["signColor"] = signColor }
        if paused == true { out["paused"] = true }
        return out
    }
}

public enum ChatFont: String, CaseIterable, Identifiable, Equatable, Sendable {
    case modern = "modern"
    case chronicle = "chronicle"
    case terminal = "terminal"
    case msn = "msn"
    case impact = "impact"

    public var id: String { rawValue }

    public var labelFr: String {
        switch self {
        case .modern: return "Moderne"
        case .chronicle: return "Chronique"
        case .terminal: return "Terminal"
        case .msn: return "MSN"
        case .impact: return "Impact"
        }
    }

    public var labelEn: String {
        switch self {
        case .modern: return "Modern"
        case .chronicle: return "Chronicle"
        case .terminal: return "Terminal"
        case .msn: return "MSN"
        case .impact: return "Impact"
        }
    }

    public var scale: Double {
        self == .terminal ? 0.94 : 1.0
    }

    public var letterSpacingEm: Double {
        switch self {
        case .msn: return 0.01
        case .impact: return 0.04
        default: return 0.0
        }
    }

    public static let editorFonts: [ChatFont] = [.modern, .chronicle, .terminal, .msn]

    public static func fromWire(_ raw: String?) -> ChatFont {
        guard let raw else { return .modern }
        return ChatFont(rawValue: raw) ?? .modern
    }
}

public enum ChatColorMode: String, CaseIterable, Identifiable, Equatable, Sendable {
    case plain = "plain"
    case solid = "solid"
    case altChar = "alt_char"
    case altWord = "alt_word"
    case gradient = "gradient"
    case pill = "pill"

    public var id: String { rawValue }

    public var labelFr: String {
        switch self {
        case .plain: return "Standard"
        case .solid: return "Uni"
        case .altChar: return "1 lettre / 2"
        case .altWord: return "1 mot / 2"
        case .gradient: return "Dégradé"
        case .pill: return "Surligné"
        }
    }

    public var labelEn: String {
        switch self {
        case .plain: return "Standard"
        case .solid: return "Solid"
        case .altChar: return "Alt letters"
        case .altWord: return "Alt words"
        case .gradient: return "Gradient"
        case .pill: return "Highlight"
        }
    }

    public var needsColor2: Bool {
        self == .altChar || self == .altWord || self == .gradient
    }

    public static let editorModes: [ChatColorMode] = [.solid, .gradient, .altWord]

    public static func fromWire(_ raw: String?) -> ChatColorMode {
        guard let raw else { return .plain }
        return ChatColorMode(rawValue: raw) ?? .plain
    }
}

public enum ChatFrame: String, CaseIterable, Identifiable, Equatable, Sendable {
    case none = "none"
    case guillemets = "guillemets"
    case stars = "stars"
    case brackets = "brackets"
    case slash = "slash"
    case quote = "quote"
    case bar = "bar"

    public var id: String { rawValue }

    public var open: String {
        switch self {
        case .none: return ""
        case .guillemets: return "« "
        case .stars: return "✦ "
        case .brackets: return "[ "
        case .slash: return "// "
        case .quote: return "» "
        case .bar: return ":: "
        }
    }

    public var close: String {
        switch self {
        case .none, .slash, .quote: return ""
        case .guillemets: return " »"
        case .stars: return " ✦"
        case .brackets: return " ]"
        case .bar: return " ::"
        }
    }

    public var labelFr: String {
        self == .none ? "Aucune" : "\(open)abc\(close)".trimmingCharacters(in: .whitespaces)
    }

    public var labelEn: String {
        self == .none ? "None" : "\(open)abc\(close)".trimmingCharacters(in: .whitespaces)
    }

    public static func fromWire(_ raw: String?) -> ChatFrame {
        guard let raw else { return .none }
        return ChatFrame(rawValue: raw) ?? .none
    }
}

public enum ChatStyleView: String, CaseIterable, Identifiable, Equatable, Sendable {
    case full = "full"
    case subtle = "subtle"
    case sober = "sober"

    public var id: String { rawValue }

    public var rank: Int {
        switch self {
        case .sober: return 0
        case .subtle: return 1
        case .full: return 2
        }
    }

    public var labelFr: String {
        switch self {
        case .full: return "Complet"
        case .subtle: return "Subtil"
        case .sober: return "Sobre"
        }
    }

    public var labelEn: String {
        switch self {
        case .full: return "Full"
        case .subtle: return "Subtle"
        case .sober: return "Sober"
        }
    }

    public static func fromWire(_ raw: String?) -> ChatStyleView {
        switch raw {
        case "sober": return .sober
        case "subtle": return .subtle
        default: return .full
        }
    }
}

public struct StylePreset: Identifiable, Equatable, Sendable {
    public let id: String
    public let fr: String
    public let en: String
    public let color: String?
    public let style: ChatStyle?
    public let rewardGame: String?

    public init(id: String, fr: String, en: String, color: String? = nil, style: ChatStyle? = nil, rewardGame: String? = nil) {
        self.id = id
        self.fr = fr
        self.en = en
        self.color = color
        self.style = style
        self.rewardGame = rewardGame
    }
}

public struct AdaptedBgSurface: Equatable, Sendable {
    public let bg: String
    public let border: String
    public let pillBg: String
    public let pillText: String
}

public enum RpKind: String, Equatable, Sendable {
    case normal
    case action
    case ooc
}

public struct RpSegment: Equatable, Sendable {
    public let kind: RpKind
    public let text: String
}

public struct StyledRun: Equatable, Sendable {
    public let text: String
    public let color: String?
}

public struct ResolvedMessageStyle: Equatable, Sendable {
    public let view: ChatStyleView
    public let expressive: Bool
    public let authorColor: String?
    public let font: ChatFont
    public let mode: ChatColorMode
    public let primary: String
    public let secondary: String
    public let accent: String
    public let bold: Bool
    public let italic: Bool
    public let underline: Bool
    public let strike: Bool
    public let frame: ChatFrame
    public let frameOpen: String
    public let frameClose: String
    public let frameColor: String
    public let pill: AdaptedBgSurface?
    public let rp: Bool
}

public enum RooftopChatStyleEngine {
    public static let defaultProfileID = "default"
    public static let bannerDefault = "#5643F0"
    public static let darkSurfaceRef = "#131317"
    public static let lightSurfaceRef = "#F4F2ED"
    public static let textMinContrast: Double = 4.5

    /// 12 canonical quick swatches matching `shared/text-style-contract.json::quickColors`.
    public static let quickColors: [String] = [
        "#C72844", "#E85D3F", "#D98422", "#C9A227",
        "#7CB518", "#18A866", "#14B8A6", "#1D8FD8",
        "#3B5BDB", "#5643F0", "#9D4EDD", "#D9468F",
    ]

    public static let oldBanners: [String: String] = [
        "violet": "#5643F0", "emerald": "#18A866", "amber": "#D98422", "ruby": "#C72844",
        "cyan": "#1D8FD8", "obsidian": "#24242E", "rose": "#D9468F", "teal": "#14B8A6",
        "sunset": "#E85D3F", "indigo": "#3B5BDB", "plum": "#9D4EDD", "gold": "#C9A227",
    ]

    /// 9 curated 1-click presets mirrored 1:1 with `shared/profiles.ts::STYLE_PRESETS`.
    public static let stylePresets: [StylePreset] = [
        StylePreset(id: "clean", fr: "Sobre", en: "Clean", color: nil, style: nil),
        StylePreset(
            id: "mirc",
            fr: "mIRC 2002",
            en: "mIRC 2002",
            color: "#14B8A6",
            style: ChatStyle(mode: "alt_word", color2: "#3B82F6", bold: true, frame: "bar")
        ),
        StylePreset(
            id: "msn",
            fr: "MSN Plus!",
            en: "MSN Plus!",
            color: "#EC4899",
            style: ChatStyle(font: "msn", mode: "gradient", color2: "#8B5CF6", italic: true, frame: "stars")
        ),
        StylePreset(
            id: "altchar",
            fr: "1 lettre / 2",
            en: "Alt letters",
            color: "#F59E0B",
            style: ChatStyle(mode: "alt_char", color2: "#A78BFA", underline: true)
        ),
        StylePreset(
            id: "chronicle",
            fr: "RP Chronique",
            en: "RP Chronicle",
            color: "#EAB308",
            style: ChatStyle(font: "chronicle", mode: "solid", frame: "guillemets")
        ),
        StylePreset(
            id: "terminal",
            fr: "Terminal //",
            en: "Terminal //",
            color: "#10B981",
            style: ChatStyle(font: "terminal", mode: "gradient", color2: "#38BDF8", frame: "slash")
        ),
        StylePreset(
            id: "pill",
            fr: "Surligné",
            en: "Highlight",
            color: nil,
            style: ChatStyle(mode: "pill", bold: true)
        ),
        StylePreset(
            id: "o4b",
            fr: "Out 4 Blood",
            en: "Out 4 Blood",
            color: "#E5DFD3",
            style: ChatStyle(mode: "gradient", color2: "#DC2626", bold: true, frame: "slash"),
            rewardGame: "out-4-blood"
        ),
        StylePreset(
            id: "werewolf",
            fr: "Werewolf",
            en: "Werewolf",
            color: "#C7D2FE",
            style: ChatStyle(mode: "gradient", color2: "#6366F1", bold: true, frame: "stars"),
            rewardGame: "werewolf"
        ),
    ]

    public static func cleanHex(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        let scalars = Array(trimmed.unicodeScalars)
        guard scalars.count == 7, scalars[0] == "#" else { return nil }
        for k in 1..<7 {
            let v = scalars[k].value
            let isHex = (v >= 48 && v <= 57) || (v >= 65 && v <= 70) || (v >= 97 && v <= 102)
            if !isHex { return nil }
        }
        return trimmed.uppercased()
    }

    public static func bannerColor(_ raw: String?) -> String {
        if let hex = cleanHex(raw) { return hex }
        if let raw, let legacy = oldBanners[raw] { return legacy }
        return bannerDefault
    }

    /// The banner's two colours, made from one: hue kept, the bottom darkened until white can be read on it
    /// (`bannerGradient`, `shared/banners.ts`).
    static func bannerGradient(_ raw: String?) -> (mid: String, bottom: String) {
        let (h, s, l) = rgbHsl(hexRgb(bannerColor(raw)))
        let mid = hslRgb((h, s, min(max(l, 0.18), 0.72)))
        let dark = hexRgb("#0A0A0C")
        func mix(_ t: Double) -> String {
            rgbHex((mid.0 + (dark.0 - mid.0) * t, mid.1 + (dark.1 - mid.1) * t, mid.2 + (dark.2 - mid.2) * t))
        }
        var step = 0
        var bottom = mix(0.7)
        while contrast("#FFFFFF", bottom) < 4.5 && step < 15 {
            step += 1
            bottom = mix(min(1, 0.7 + Double(step) * 0.02))
        }
        return (rgbHex(mid), bottom)
    }

    /// The colour at a place on the rainbow bar, 0 (left) to 1 (right).
    static func hueColor(_ place: Double) -> String { rgbHex(hslRgb((max(0, min(1, place)) * 360, 0.68, 0.5))) }
    /// Where a colour sits on the rainbow bar, 0 to 1.
    static func huePlace(_ raw: String?) -> Double { rgbHsl(hexRgb(bannerColor(raw))).0 / 360 }

    public static func cleanChatStyle(_ raw: ChatStyle?) -> ChatStyle? {
        guard let raw else { return nil }
        let font: String? = raw.font.flatMap { ChatFont(rawValue: $0) }.flatMap { $0 == .modern ? nil : $0.rawValue }
        let mode: String? = raw.mode.flatMap { ChatColorMode(rawValue: $0) }.flatMap { $0 == .plain ? nil : $0.rawValue }
        let colors = cleanStyleColors(raw.colors)
        let color2 = cleanHex(raw.color2)
        let bold: Bool? = raw.bold == true ? true : nil
        let italic: Bool? = raw.italic == true ? true : nil
        let underline: Bool? = raw.underline == true ? true : nil
        let strike: Bool? = raw.strike == true ? true : nil
        let frame: String? = raw.frame.flatMap { ChatFrame(rawValue: $0) }.flatMap { $0 == .none ? nil : $0.rawValue }
        let prefix = cleanStyleSign(raw.prefix)
        let suffix = cleanStyleSign(raw.suffix)
        let signColor = raw.signColor.flatMap { ($0 >= 0 && $0 < styleMaxColors) ? $0 : nil }
        let paused: Bool? = raw.paused == true ? true : nil
        if font == nil && mode == nil && colors == nil && color2 == nil && bold == nil && italic == nil &&
            underline == nil && strike == nil && frame == nil && prefix == nil && suffix == nil && signColor == nil && paused == nil {
            return nil
        }
        return ChatStyle(
            font: font, mode: mode, colors: colors, color2: color2, bold: bold, italic: italic,
            underline: underline, strike: strike, frame: frame, prefix: prefix, suffix: suffix,
            signColor: signColor, paused: paused
        )
    }

    public static func hasExpressiveStyle(_ style: ChatStyle?) -> Bool {
        guard let s = style, s.paused != true else { return false }
        return (s.font != nil && s.font != ChatFont.modern.rawValue)
            || (s.mode != nil && s.mode != ChatColorMode.plain.rawValue)
            || s.bold == true
            || s.italic == true
            || s.underline == true
            || s.strike == true
            || (s.frame != nil && s.frame != ChatFrame.none.rawValue)
            || (s.prefix?.isEmpty == false)
            || (s.suffix?.isEmpty == false)
    }

    public static func effectiveStyleView(_ reader: ChatStyleView, channelPolicy: ChatStyleView = .full) -> ChatStyleView {
        reader.rank <= channelPolicy.rank ? reader : channelPolicy
    }

    private static func hexRgb(_ hex: String) -> (Double, Double, Double) {
        let s = String(hex.dropFirst())
        let val = UInt32(s, radix: 16) ?? 0x5643F0
        let r = Double((val >> 16) & 0xFF) / 255.0
        let g = Double((val >> 8) & 0xFF) / 255.0
        let b = Double(val & 0xFF) / 255.0
        return (r, g, b)
    }

    private static func roundByte(_ v: Double) -> Int {
        let clamped = max(0.0, min(1.0, v))
        return Int(floor(clamped * 255.0 + 0.5))
    }

    private static func rgbHex(_ c: (Double, Double, Double)) -> String {
        String(format: "#%02X%02X%02X", roundByte(c.0), roundByte(c.1), roundByte(c.2))
    }

    private static func rgbHsl(_ c: (Double, Double, Double)) -> (Double, Double, Double) {
        let (r, g, b) = c
        let mx = max(r, max(g, b))
        let mn = min(r, min(g, b))
        let l = (mx + mn) / 2.0
        if mx == mn { return (0.0, 0.0, l) }
        let d = mx - mn
        let s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn)
        let h: Double
        if mx == r {
            h = (g - b) / d + (g < b ? 6.0 : 0.0)
        } else if mx == g {
            h = (b - r) / d + 2.0
        } else {
            h = (r - g) / d + 4.0
        }
        return (h * 60.0, s, l)
    }

    private static func hslRgb(_ hsl: (Double, Double, Double)) -> (Double, Double, Double) {
        let (h, s, l) = hsl
        let a = s * min(l, 1.0 - l)
        func f(_ n: Double) -> Double {
            let k = (n + h / 30.0).truncatingRemainder(dividingBy: 12.0)
            return l - a * max(-1.0, min(min(k - 3.0, 9.0 - k), 1.0))
        }
        return (f(0.0), f(8.0), f(4.0))
    }

    private static func luminance(_ c: (Double, Double, Double)) -> Double {
        func lin(_ v: Double) -> Double {
            v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * lin(c.0) + 0.7152 * lin(c.1) + 0.0722 * lin(c.2)
    }

    public static func contrast(_ a: String, _ b: String) -> Double {
        let x = luminance(hexRgb(bannerColor(a)))
        let y = luminance(hexRgb(bannerColor(b)))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    public static func lerpHex(_ a: String, _ b: String, _ t: Double) -> String {
        let ca = hexRgb(bannerColor(a))
        let cb = hexRgb(bannerColor(b))
        let u = max(0.0, min(1.0, t))
        return rgbHex((
            ca.0 + (cb.0 - ca.0) * u,
            ca.1 + (cb.1 - ca.1) * u,
            ca.2 + (cb.2 - ca.2) * u
        ))
    }

    public static func adaptTextColor(
        _ rawHex: String?,
        isLight: Bool,
        surfaces: [String] = [],
        minRatio: Double = textMinContrast
    ) -> String {
        let hex = bannerColor(rawHex)
        let listed = surfaces.compactMap { cleanHex($0) }
        let bgs = listed.isEmpty ? [isLight ? lightSurfaceRef : darkSurfaceRef] : listed
        func readable(_ cand: String) -> Bool {
            bgs.allSatisfy { contrast(cand, $0) >= minRatio }
        }
        if readable(hex) { return hex }
        let (h, s0, l0) = rgbHsl(hexRgb(hex))
        let s = min(1.0, s0)
        if isLight {
            for step in 1...48 {
                let l = max(0.06, l0 - Double(step) * 0.02)
                let cand = rgbHex(hslRgb((h, s, l)))
                if readable(cand) { return cand }
            }
            return "#14141A"
        }
        for step in 1...48 {
            let l = min(0.95, l0 + Double(step) * 0.02)
            let cand = rgbHex(hslRgb((h, s, l)))
            if readable(cand) { return cand }
        }
        return "#F7F7FA"
    }

    public static func chatTextSurfaces(s0: String, s1: String, s2: String, accent: String, roomBg: String? = nil) -> [String] {
        var bases = [s0, s1]
        if let roomBg, let cleaned = cleanHex(roomBg) { bases.append(cleaned) }
        var out: [String] = []
        for b in bases {
            out.append(b)
            out.append(lerpHex(b, s2, Double(0xB0) / 255.0))
            for amber in ["#F59E0B", "#D97706"] {
                out.append(lerpHex(b, amber, 0.06))
                out.append(lerpHex(b, amber, 0.12))
            }
        }
        out.append(s2)
        out.append(lerpHex(s2, accent, 0.13))
        out.append(lerpHex(s2, accent, 0.25))
        return out
    }

    public static func adaptBgSurface(_ rawHex: String?, isLight: Bool) -> AdaptedBgSurface {
        let hex = cleanHex(rawHex) ?? bannerDefault
        let (h, s0, _) = rgbHsl(hexRgb(hex))
        let s = min(0.55, max(0.14, s0 * 0.72))
        if isLight {
            let bg = rgbHex(hslRgb((h, min(0.52, s), 0.94)))
            let border = rgbHex(hslRgb((h, min(0.50, s), 0.80)))
            let pillBg = rgbHex(hslRgb((h, min(0.55, s), 0.89)))
            let pillText = adaptTextColor(hex, isLight: true, surfaces: [pillBg], minRatio: textMinContrast)
            return AdaptedBgSurface(bg: bg, border: border, pillBg: pillBg, pillText: pillText)
        }
        let bg = rgbHex(hslRgb((h, s, 0.11)))
        let border = rgbHex(hslRgb((h, min(0.65, s * 1.15), 0.28)))
        let pillBg = rgbHex(hslRgb((h, min(0.62, s * 1.10), 0.17)))
        let pillText = adaptTextColor(hex, isLight: false, surfaces: [pillBg], minRatio: textMinContrast)
        return AdaptedBgSurface(bg: bg, border: border, pillBg: pillBg, pillText: pillText)
    }

    public static func defaultSecondaryColor(_ primaryHex: String) -> String {
        let (h, s, l) = rgbHsl(hexRgb(bannerColor(primaryHex)))
        let h2 = (h + 52.0).truncatingRemainder(dividingBy: 360.0)
        return rgbHex(hslRgb((h2, max(0.55, s), min(0.68, max(0.45, l)))))
    }

    public static func parseRpSegments(_ text: String) -> [RpSegment] {
        guard !text.isEmpty else { return [] }
        let scalars = Array(text.unicodeScalars)
        let n = scalars.count
        var out: [RpSegment] = []
        var normalStart = 0

        func sliceStr(_ a: Int, _ b: Int) -> String {
            String(String.UnicodeScalarView(scalars[a..<b]))
        }
        func flushNormal(upTo end: Int) {
            if end > normalStart {
                out.append(RpSegment(kind: .normal, text: sliceStr(normalStart, end)))
            }
        }

        var i = 0
        while i < n {
            // `(( ... ))` without nested parens or newline
            if i + 3 < n && scalars[i] == "(" && scalars[i + 1] == "(" {
                var j = i + 2
                var valid = false
                while j + 1 < n {
                    let c = scalars[j]
                    if c == ")" && scalars[j + 1] == ")" {
                        valid = j > i + 2
                        break
                    }
                    if c == "(" || c == ")" || c == "\n" { break }
                    j += 1
                }
                if valid {
                    let inner = sliceStr(i + 2, j)
                    if !inner.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        flushNormal(upTo: i)
                        out.append(RpSegment(kind: .ooc, text: sliceStr(i, j + 2)))
                        i = j + 2
                        normalStart = i
                        continue
                    }
                }
            }
            // `*...*` without `*` or newline
            if scalars[i] == "*" {
                var j = i + 1
                var valid = false
                while j < n {
                    let c = scalars[j]
                    if c == "*" {
                        valid = j > i + 1
                        break
                    }
                    if c == "\n" { break }
                    j += 1
                }
                if valid {
                    let inner = sliceStr(i + 1, j)
                    if !inner.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        flushNormal(upTo: i)
                        out.append(RpSegment(kind: .action, text: sliceStr(i, j + 1)))
                        i = j + 1
                        normalStart = i
                        continue
                    }
                }
            }
            i += 1
        }
        flushNormal(upTo: n)
        return out
    }

    public static let styleMaxColors = 3
    public static let styleMaxSaved = 3
    public static let signSymbols: [String] = [
        "✦", "✧", "»", "«", "~", "•", "|", "/", "[", "]", "‹", "›", "★", "◆", "◈", "→",
    ]
    private static let signMirrorMap: [String: String] = [
        "«": "»", "»": "«", "[": "]", "]": "[", "(": ")", ")": "(",
        "{": "}", "}": "{", "‹": "›", "›": "‹", "<": ">", ">": "<",
        "/": "\\", "\\": "/", "→": "←", "←": "→",
    ]

    public static func mirrorStyleSign(_ sign: String) -> String {
        signMirrorMap[sign] ?? sign
    }

    private static func isForbiddenSignScalar(_ s: UnicodeScalar) -> Bool {
        let u = s.value
        return CharacterSet.controlCharacters.contains(s)
            || s == "@" || s == "#"
            || (0x200B...0x200F).contains(u) || (0x202A...0x202E).contains(u)
            || (0x2060...0x206F).contains(u) || u == 0xFEFF
            || (0x1F000...0x1FAFF).contains(u) || (0x231A...0x231B).contains(u)
            || (0x23E9...0x23FA).contains(u) || u == 0x26A1
            || (0x2700...0x2704).contains(u) || (0xFE0E...0xFE0F).contains(u)
    }

    public static func cleanStyleSign(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let nfc = raw.precomposedStringWithCanonicalMapping
        let filteredScalars = nfc.unicodeScalars.filter { !isForbiddenSignScalar($0) }
        let trimmed = String(String.UnicodeScalarView(filteredScalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return nil }
        let s = String(first)
        let nfdMarks = s.decomposedStringWithCanonicalMapping.unicodeScalars.filter { $0.properties.isGraphemeExtend }.count
        if nfdMarks > 2 || s.utf8.count > 8 { return nil }
        return s
    }

    public static func cleanStyleColors(_ raw: [String]?) -> [String]? {
        guard let raw, !raw.isEmpty else { return nil }
        let out = Array(raw.compactMap { cleanHex($0) }.prefix(styleMaxColors))
        return out.isEmpty ? nil : out
    }

    public static func resolveStylePalette(_ rawStyle: ChatStyle?, primaryHex: String?) -> [String] {
        let cleaned = cleanChatStyle(rawStyle)
        if let cols = cleaned?.colors, !cols.isEmpty { return cols }
        let p = bannerColor(primaryHex)
        if let c2 = cleaned?.color2 { return [p, bannerColor(c2)] }
        return [p]
    }

    public static func hasSavedStyle(_ style: ChatStyle?) -> Bool {
        guard let style else { return false }
        return (style.font != nil && style.font != ChatFont.modern.rawValue)
            || (style.mode != nil && style.mode != ChatColorMode.plain.rawValue)
            || (style.colors?.isEmpty == false)
            || style.bold == true
            || style.italic == true
            || style.underline == true
            || style.strike == true
            || (style.frame != nil && style.frame != ChatFrame.none.rawValue)
            || (style.prefix?.isEmpty == false)
            || (style.suffix?.isEmpty == false)
    }

    public static func lerpPalette(_ colors: [String], _ t: Double) -> String {
        guard !colors.isEmpty else { return bannerDefault }
        if colors.count == 1 { return colors[0] }
        let u = max(0.0, min(1.0, t))
        let scaled = u * Double(colors.count - 1)
        let idx = min(colors.count - 2, Int(floor(scaled)))
        return lerpHex(colors[idx], colors[idx + 1], scaled - Double(idx))
    }

    public static func colorizeRun(
        _ text: String,
        mode: ChatColorMode,
        primary: String,
        secondary: String,
        isLight: Bool,
        surfaces: [String] = [],
        palette: [String]? = nil
    ) -> [StyledRun] {
        guard !text.isEmpty else { return [] }
        if mode == .plain { return [StyledRun(text: text, color: nil)] }
        let rawPal = (palette?.isEmpty == false) ? palette! : [primary, secondary]
        let adapted = rawPal.map { adaptTextColor($0, isLight: isLight, surfaces: surfaces) }
        let c1 = adapted[0]
        if mode == .solid || mode == .pill || adapted.count == 1 { return [StyledRun(text: text, color: c1)] }

        let scalars = Array(text.unicodeScalars)
        func isWS(_ s: UnicodeScalar) -> Bool { CharacterSet.whitespacesAndNewlines.contains(s) }

        if mode == .altWord {
            var out: [StyledRun] = []
            var i = 0
            var wi = 0
            while i < scalars.count {
                let ws = isWS(scalars[i])
                var j = i + 1
                while j < scalars.count && isWS(scalars[j]) == ws { j += 1 }
                let tok = String(String.UnicodeScalarView(scalars[i..<j]))
                if ws {
                    out.append(StyledRun(text: tok, color: nil))
                } else {
                    out.append(StyledRun(text: tok, color: adapted[wi % adapted.count]))
                    wi += 1
                }
                i = j
            }
            return out
        }

        if mode == .altChar {
            var ci = 0
            return scalars.map { sc in
                let ch = String(sc)
                if isWS(sc) { return StyledRun(text: ch, color: nil) }
                let col = adapted[ci % adapted.count]
                ci += 1
                return StyledRun(text: ch, color: col)
            }
        }

        // gradient (2 or 3 stops)
        let visible = scalars.filter { !isWS($0) }.count
        let denom = Double(max(1, visible - 1))
        var vi = 0
        return scalars.map { sc in
            let ch = String(sc)
            if isWS(sc) { return StyledRun(text: ch, color: nil) }
            let col = adaptTextColor(lerpPalette(adapted, Double(vi) / denom), isLight: isLight, surfaces: surfaces)
            vi += 1
            return StyledRun(text: ch, color: col)
        }
    }

    public static func resolveStyleForView(
        _ rawStyle: ChatStyle?,
        primaryHex: String?,
        view: ChatStyleView,
        isLight: Bool,
        surfaces: [String] = []
    ) -> ResolvedMessageStyle {
        let authorHex = bannerColor(primaryHex)
        let authorAccent = adaptTextColor(authorHex, isLight: isLight, surfaces: surfaces)
        let cleaned = cleanChatStyle(rawStyle)
        let palette = resolveStylePalette(cleaned, primaryHex: primaryHex)
        let primary = palette.first ?? authorHex
        let accent = adaptTextColor(primary, isLight: isLight, surfaces: surfaces)
        let expressive = view != .sober && hasExpressiveStyle(cleaned)
        let secondary = (palette.count > 1 ? palette[1] : nil) ?? cleaned?.color2.map { bannerColor($0) } ?? defaultSecondaryColor(primary)
        let hasPrimary = primaryHex?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        let authorColor: String? = (view != .sober && hasPrimary) ? authorAccent : nil

        guard expressive, let st = cleaned else {
            return ResolvedMessageStyle(
                view: view,
                expressive: false,
                authorColor: authorColor,
                font: .modern,
                mode: .plain,
                primary: primary,
                secondary: secondary,
                accent: accent,
                bold: false,
                italic: false,
                underline: false,
                strike: false,
                frame: .none,
                frameOpen: "",
                frameClose: "",
                frameColor: accent,
                pill: nil,
                rp: false
            )
        }

        let rawMode = ChatColorMode.fromWire(st.mode)
        let mode: ChatColorMode = (view == .subtle) ? (rawMode == .plain ? .plain : .solid) : rawMode
        let font: ChatFont = (view == .full) ? ChatFont.fromWire(st.font) : .modern
        let frame: ChatFrame = (view == .full) ? ChatFrame.fromWire(st.frame) : .none
        let hasCustomSigns = view == .full && ((st.prefix?.isEmpty == false) || (st.suffix?.isEmpty == false))
        let frameOpen = hasCustomSigns ? (st.prefix.map { "\($0) " } ?? "") : frame.open
        let frameClose = hasCustomSigns ? (st.suffix.map { " \($0)" } ?? "") : frame.close
        let pill: AdaptedBgSurface? = (view == .full && mode == .pill) ? adaptBgSurface(primary, isLight: isLight) : nil
        let signHex = st.signColor.flatMap { $0 >= 0 && $0 < palette.count ? palette[$0] : nil }
        let frameColor = pill?.pillText ?? signHex.map { adaptTextColor($0, isLight: isLight, surfaces: surfaces) } ?? accent

        return ResolvedMessageStyle(
            view: view,
            expressive: true,
            authorColor: authorColor,
            font: font,
            mode: mode,
            primary: primary,
            secondary: secondary,
            accent: accent,
            bold: st.bold == true,
            italic: st.italic == true,
            underline: st.underline == true,
            strike: st.strike == true,
            frame: frame,
            frameOpen: frameOpen,
            frameClose: frameClose,
            frameColor: frameColor,
            pill: pill,
            rp: true
        )
    }
}
