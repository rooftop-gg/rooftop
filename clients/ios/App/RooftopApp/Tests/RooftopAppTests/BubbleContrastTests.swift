import SwiftUI
import UIKit
import XCTest
@testable import RooftopApp

/// Words are read at 4.5 or more, in every theme, on the page and on both bubbles.
final class BubbleContrastTests: XCTestCase {
    private typealias Ink = (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat)

    private func ink(_ color: Color) -> Ink {
        var out: Ink = (0, 0, 0, 0)
        _ = UIColor(color).getRed(&out.r, green: &out.g, blue: &out.b, alpha: &out.a)
        return out
    }

    private func over(_ top: Color, _ ground: Ink) -> Ink {
        let t = ink(top)
        func mix(_ x: CGFloat, _ y: CGFloat) -> CGFloat { x * t.a + y * (1 - t.a) }
        return (mix(t.r, ground.r), mix(t.g, ground.g), mix(t.b, ground.b), 1)
    }

    private func light(_ c: Ink) -> CGFloat {
        func one(_ v: CGFloat) -> CGFloat { v <= 0.04045 ? v / 12.92 : CGFloat(pow((Double(v) + 0.055) / 1.055, 2.4)) }
        return 0.2126 * one(c.r) + 0.7152 * one(c.g) + 0.0722 * one(c.b)
    }

    private func contrast(_ words: Color, on ground: Ink) -> CGFloat {
        let (x, y) = (light(ink(words)) + 0.05, light(ground) + 0.05)
        return max(x, y) / min(x, y)
    }

    func testLinksMentionsAndReactionsAreReadableEverywhere() {
        for id in RooftopPaletteId.allCases {
            let page = RooftopPalette.palette(for: id)
            let theirs = ink(page.surfaceElevated)
            let grounds: [(String, Ink, RooftopPalette)] = [
                ("page", ink(page.bg), page), ("composer", ink(page.surface), page),
                ("theirs", theirs, page.onBubble(.theirs)), ("mine", over(page.bubbleTint, theirs), page.onBubble(.mine)),
            ]
            for (name, ground, palette) in grounds {
                let washed = over(palette.accentSoft, ground)
                let read: [(String, CGFloat)] = [
                    ("words", contrast(palette.textPrimary, on: ground)), ("hour", contrast(palette.textMuted, on: ground)),
                    ("link", contrast(palette.accentText, on: ground)), ("mention, my reaction", contrast(palette.accentText, on: washed)),
                ]
                for (what, much) in read { XCTAssertTrue(much >= 4.5, "\(id) \(name) \(what) \(much)") }
            }
        }
    }
}
