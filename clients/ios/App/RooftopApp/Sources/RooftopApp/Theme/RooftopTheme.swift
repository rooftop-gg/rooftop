import SwiftUI

/// Official Rooftop palette identifiers matching `src/themes.ts` across Desktop, Web, and iOS.
public enum RooftopPaletteId: String, CaseIterable, Codable, Identifiable, Sendable {
    case obsidian
    case onyx
    case sumi
    case ruri
    case hinoki
    case paper

    public var id: String { rawValue }

    public var isLight: Bool {
        self == .paper
    }

    public var displayName: String {
        switch self {
        case .obsidian: return "Obsidian"
        case .onyx: return "Onyx (OLED)"
        case .sumi: return "Sumi"
        case .ruri: return "Ruri"
        case .hinoki: return "Hinoki"
        case .paper: return "Paper"
        }
    }
}

public enum RooftopThemeChoice: String, CaseIterable, Codable, Identifiable, Sendable {
    case system
    case obsidian
    case onyx
    case sumi
    case ruri
    case hinoki
    case paper

    public var id: String { rawValue }

    public func resolve(systemColorScheme: ColorScheme) -> RooftopPaletteId {
        switch self {
        case .system:
            return systemColorScheme == .light ? .paper : .obsidian
        case .obsidian: return .obsidian
        case .onyx: return .onyx
        case .sumi: return .sumi
        case .ruri: return .ruri
        case .hinoki: return .hinoki
        case .paper: return .paper
        }
    }
}

public struct RooftopPalette: Sendable {
    public let id: RooftopPaletteId
    public let isLight: Bool
    public let bg: Color
    public let surface: Color
    public let surfaceElevated: Color
    public let surfaceHighlight: Color
    public let border: Color
    public let textPrimary: Color
    public let textSecondary: Color
    public let textMuted: Color
    public let accent: Color
    /// A wash, under words and icons.
    public let accentSoft: Color
    /// Links and small buttons on the app's surfaces.
    public let accentText: Color
    public let success: Color
    public let warning: Color
    /// Fill, under white.
    public let danger: Color
    /// Words and icons on the app's surfaces.
    public let dangerText: Color

    public static func palette(for id: RooftopPaletteId) -> RooftopPalette {
        switch id {
        case .obsidian:
            return RooftopPalette(
                id: .obsidian,
                isLight: false,
                bg: Color(hex: 0x111216),
                surface: Color(hex: 0x18191F),
                surfaceElevated: Color(hex: 0x21222A),
                surfaceHighlight: Color(hex: 0x2A2C36),
                border: Color.white.opacity(0.08),
                textPrimary: Color(hex: 0xE8E9EF),
                textSecondary: Color(hex: 0xB8BAC7),
                textMuted: Color(hex: 0xA6A9B8),
                accent: Color(hex: 0x6554FA),
                accentSoft: Color(hex: 0x6554FA).opacity(0.18),
                accentText: Color(hex: 0xA499FF),
                success: Color(hex: 0x34E58C),
                warning: Color(hex: 0xFFB830),
                danger: Color(hex: 0xD63042),
                dangerText: Color(hex: 0xFF8F99)
            )
        case .onyx:
            return RooftopPalette(
                id: .onyx,
                isLight: false,
                bg: Color(hex: 0x000000),
                surface: Color(hex: 0x0A0A0D),
                surfaceElevated: Color(hex: 0x141419),
                surfaceHighlight: Color(hex: 0x1E1E26),
                border: Color.white.opacity(0.09),
                textPrimary: Color(hex: 0xF2F2F6),
                textSecondary: Color(hex: 0xC2C2CE),
                textMuted: Color(hex: 0x9C9CAE),
                accent: Color(hex: 0x6D5CFF),
                accentSoft: Color(hex: 0x6D5CFF).opacity(0.20),
                accentText: Color(hex: 0xA59BFF),
                success: Color(hex: 0x34E58C),
                warning: Color(hex: 0xFFB830),
                danger: Color(hex: 0xD63042),
                dangerText: Color(hex: 0xFF8590)
            )
        case .sumi:
            return RooftopPalette(
                id: .sumi,
                isLight: false,
                bg: Color(hex: 0x131516),
                surface: Color(hex: 0x1A1D1E),
                surfaceElevated: Color(hex: 0x222628),
                surfaceHighlight: Color(hex: 0x2C3133),
                border: Color.white.opacity(0.08),
                textPrimary: Color(hex: 0xF0F2EF),
                textSecondary: Color(hex: 0xC1C7C3),
                textMuted: Color(hex: 0xA2ACA7),
                accent: Color(hex: 0x487088),
                accentSoft: Color(hex: 0x487088).opacity(0.20),
                accentText: Color(hex: 0x8DB6CC),
                success: Color(hex: 0x48DC92),
                warning: Color(hex: 0xF5BE4F),
                danger: Color(hex: 0xD63042),
                dangerText: Color(hex: 0xFF8A94)
            )
        case .ruri:
            return RooftopPalette(
                id: .ruri,
                isLight: false,
                bg: Color(hex: 0x090E1D),
                surface: Color(hex: 0x10172C),
                surfaceElevated: Color(hex: 0x17213E),
                surfaceHighlight: Color(hex: 0x202E54),
                border: Color.white.opacity(0.09),
                textPrimary: Color(hex: 0xF2F5FC),
                textSecondary: Color(hex: 0xBDCBE8),
                textMuted: Color(hex: 0x94A8D1),
                accent: Color(hex: 0x3A64E0),
                accentSoft: Color(hex: 0x3A64E0).opacity(0.22),
                accentText: Color(hex: 0x8CB0FF),
                success: Color(hex: 0x4AE89B),
                warning: Color(hex: 0xFFC447),
                danger: Color(hex: 0xD63042),
                dangerText: Color(hex: 0xFF8D98)
            )
        case .hinoki:
            return RooftopPalette(
                id: .hinoki,
                isLight: false,
                bg: Color(hex: 0x13100D),
                surface: Color(hex: 0x1B1713),
                surfaceElevated: Color(hex: 0x251F1A),
                surfaceHighlight: Color(hex: 0x312922),
                border: Color.white.opacity(0.09),
                textPrimary: Color(hex: 0xF6F0E8),
                textSecondary: Color(hex: 0xCFC0AD),
                textMuted: Color(hex: 0xB19F8B),
                accent: Color(hex: 0xC7925B),
                accentSoft: Color(hex: 0xC7925B).opacity(0.22),
                accentText: Color(hex: 0xE0B280),
                success: Color(hex: 0x4AE095),
                warning: Color(hex: 0xFFC145),
                danger: Color(hex: 0xD63042),
                dangerText: Color(hex: 0xFF919B)
            )
        case .paper:
            return RooftopPalette(
                id: .paper,
                isLight: true,
                bg: Color(hex: 0xF4F2ED),
                surface: Color(hex: 0xFCFBF9),
                surfaceElevated: Color(hex: 0xECE9E2),
                surfaceHighlight: Color(hex: 0xE2DED5),
                border: Color.black.opacity(0.08),
                textPrimary: Color(hex: 0x18181B),
                textSecondary: Color(hex: 0x484852),
                textMuted: Color(hex: 0x585863),
                accent: Color(hex: 0x5645E8),
                accentSoft: Color(hex: 0x5645E8).opacity(0.14),
                accentText: Color(hex: 0x4635D2),
                success: Color(hex: 0x0A6638),
                warning: Color(hex: 0x824C00),
                danger: Color(hex: 0xC42739),
                dangerText: Color(hex: 0xA61B2B)
            )
        }
    }
}

private struct RooftopPaletteKey: EnvironmentKey {
    static let defaultValue: RooftopPalette = .palette(for: .obsidian)
}

public extension EnvironmentValues {
    var rooftopPalette: RooftopPalette {
        get { self[RooftopPaletteKey.self] }
        set { self[RooftopPaletteKey.self] = newValue }
    }
}

public extension Color {
    init(hex: UInt32, alpha: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }

    init?(hexString: String?) {
        guard let raw = hexString?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        let cleaned = raw.hasPrefix("#") ? String(raw.dropFirst()) : raw
        guard cleaned.count == 6, let val = UInt32(cleaned, radix: 16) else { return nil }
        self.init(hex: val)
    }

    /// Deterministic Rooftop avatar tint when a user has not chosen a custom profile color.
    static func rooftopAvatarColor(seed: String) -> Color {
        let palette: [UInt32] = [
            0x6554FA, 0x298ED6, 0x14B8A6, 0x22C55E,
            0xEAB308, 0xF97316, 0xEC4899, 0x9D4EDD,
        ]
        var hash: UInt64 = 5381
        for byte in seed.utf8 {
            hash = ((hash << 5) &+ hash) &+ UInt64(byte)
        }
        return Color(hex: palette[Int(hash % UInt64(palette.count))])
    }
}

// <glyph> written by tools/design-tokens.mjs
/// Canonical channel-icon and emoji sizes from shared/design/tokens.json.
public enum RooftopGlyph {
    public static let channelIcon: CGFloat = 15
    public static let channelHeaderIcon: CGFloat = 16
    public static let emojiReact: CGFloat = 15
    public static let emojiPicker: CGFloat = 28
}
// </glyph>
