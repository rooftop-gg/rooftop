import CoreText
import SwiftUI
import UIKit

/// Rooftop's own typeface, the one of the web, the desktop and Android, for the app, its widgets and its share sheet. The sizes are the system's: a text set by style
/// follows the text size chosen in the iPhone's settings. Icons keep the system's font, which draws them.
public enum RooftopFont {
    public enum Face: String, CaseIterable {
        case regular = "Barlow-Regular", medium = "Barlow-Medium", semibold = "Barlow-SemiBold", bold = "Barlow-Bold"

        public init(_ weight: Font.Weight) {
            switch weight {
            case .medium: self = .medium
            case .semibold: self = .semibold
            case .bold, .heavy, .black: self = .bold
            default: self = .regular
            }
        }
    }

    /// Once, before the first text: the files travel in this package, which an Info.plist cannot name.
    public static let ready: Bool = {
        let files = Face.allCases.compactMap { Bundle.module.url(forResource: $0.rawValue, withExtension: "ttf") }
        // The widgets have them already, named in their Info.plist: the system asks for that.
        if UIFont(name: Face.regular.rawValue, size: 12) == nil {
            for file in files { CTFontManagerRegisterFontsForURL(file as CFURL, .process, nil) }
        }
        return files.count == Face.allCases.count
    }()

    /// The system's own size for each style, at its default setting.
    public static func size(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: return 34
        case .title: return 28
        case .title2: return 22
        case .title3: return 20
        case .callout: return 16
        case .subheadline: return 15
        case .footnote: return 13
        case .caption: return 12
        case .caption2: return 11
        default: return 17
        }
    }

    public static func uiFont(_ face: Face, size: CGFloat, style: UIFont.TextStyle? = nil) -> UIFont {
        _ = ready
        let font = UIFont(name: face.rawValue, size: size) ?? .systemFont(ofSize: size)
        return style.map { UIFontMetrics(forTextStyle: $0).scaledFont(for: font) } ?? font
    }

    /// The words the system draws for us: titles of screens, tabs, segments. Their bars and glass stay the system's.
    @MainActor
    public static func dressSystemBars() {
        UINavigationBar.appearance().titleTextAttributes = [.font: uiFont(.semibold, size: 17)]
        UINavigationBar.appearance().largeTitleTextAttributes = [.font: uiFont(.bold, size: 34, style: .largeTitle)]
        UITabBarItem.appearance().setTitleTextAttributes([.font: uiFont(.semibold, size: 11)], for: .normal)
        UISegmentedControl.appearance().setTitleTextAttributes([.font: uiFont(.medium, size: 14)], for: .normal)
    }
}

extension Font {
    /// A text of the app, at the size of a system style, growing with the reader's setting.
    public static func ui(_ style: Font.TextStyle, _ weight: Font.Weight? = nil) -> Font {
        _ = RooftopFont.ready
        let face = RooftopFont.Face(weight ?? (style == .headline ? .semibold : .regular))
        return .custom(face.rawValue, size: RooftopFont.size(style), relativeTo: style)
    }

    /// A text whose size never moves: a badge, a number in a circle, a message that has its own setting.
    public static func ui(size: CGFloat, weight: Font.Weight = .regular, italic: Bool = false) -> Font {
        let font = RooftopFont.uiFont(.init(weight), size: size)
        guard italic else { return Font(font) }
        // Barlow travels without its italics: leaned, as Android does.
        let leaned = font.fontDescriptor.withMatrix(CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0))
        return Font(UIFont(descriptor: leaned, size: size))
    }

    /// A symbol of the system (`Image(systemName:)`), which only the system's font can draw.
    public static func icon(_ style: Font.TextStyle, _ weight: Font.Weight = .regular) -> Font { .system(style).weight(weight) }
    public static func icon(size: CGFloat, weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
}
