import Foundation

/// The scene behind the screens: the same four, under the same names, as on the web and the desktop
/// (`shared/ambiances.ts`) and on Android (`AMBIANCE_IDS`).
public enum RooftopAmbiance: String, CaseIterable, Identifiable, Sendable {
    case off = "none"
    case nuit
    case crepuscule
    case pluie
    case matin

    public var id: String { rawValue }

    /// Nil for a word this app does not know: the choice of before then stays.
    static func parse(_ raw: String?) -> RooftopAmbiance? {
        switch raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "none": return .off
        case "nuit", "night": return .nuit
        case "crepuscule", "dusk": return .crepuscule
        case "pluie", "rain": return .pluie
        case "matin", "morning": return .matin
        default: return nil
        }
    }

    /// The theme that comes with it when it is chosen, as on the web and the desktop.
    var theme: RooftopThemeChoice? {
        switch self {
        case .off: return nil
        case .nuit: return .obsidian
        case .crepuscule: return .hinoki
        case .pluie: return .ruri
        case .matin: return .paper
        }
    }

    /// How much of the theme's own ground covers the scene, from top to bottom. On a phone the words run over its whole
    /// width: the least readable word of each theme keeps 4.5:1 over the brightest or darkest point of each scene.
    func veil(onLight: Bool) -> [(at: Double, opacity: Double)] {
        let matched = (self == .matin) == onLight
        return matched ? [(0, 0.80), (0.46, 0.88), (1, 0.95)] : [(0, 0.86), (0.46, 0.90), (1, 0.95)]
    }

    /// Where the picture goes to fill the screen: two thirds of the way to its right side, as in the web on a phone.
    static func frame(of picture: CGSize, filling screen: CGSize) -> CGRect {
        guard picture.width > 0, picture.height > 0 else { return .zero }
        let scale = max(screen.width / picture.width, screen.height / picture.height)
        let width = picture.width * scale, height = picture.height * scale
        return CGRect(x: (screen.width - width) * 0.66, y: (screen.height - height) / 2, width: width, height: height)
    }
}
