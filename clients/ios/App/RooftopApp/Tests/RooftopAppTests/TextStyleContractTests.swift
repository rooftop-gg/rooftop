import XCTest
@testable import RooftopApp

/// Cross-platform contract verification for iOS SwiftUI against the canonical shared fixtures
/// (`shared/format.cases.json` and `shared/text-style-contract.json`).
final class TextStyleContractTests: XCTestCase {

    private func resolveSharedURL(_ fileName: String) throws -> URL {
        // Resolve from `ios/App/RooftopApp/Tests/RooftopAppTests/TextStyleContractTests.swift` up to repo root `shared/`
        let testFile = URL(fileURLWithPath: #filePath)
        let repoRoot = testFile
            .deletingLastPathComponent() // RooftopAppTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // RooftopApp
            .deletingLastPathComponent() // App
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // clients
            .deletingLastPathComponent() // repo root
        let url = repoRoot.appendingPathComponent("shared").appendingPathComponent(fileName)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path), "Missing shared fixture at \(url.path)")
        return url
    }

    func testMarkdownMatchesEverySharedFormatCase() throws {
        let data = try Data(contentsOf: resolveSharedURL("format.cases.json"))
        let cases = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [[String]])
        XCTAssertGreaterThanOrEqual(cases.count, 30)
        for (idx, pair) in cases.enumerated() {
            XCTAssertEqual(pair.count, 2)
            let input = pair[0]
            let expected = pair[1]
            let actual = RooftopMarkdown.markup(RooftopMarkdown.format(input))
            XCTAssertEqual(actual, expected, "Format case #\(idx) failed for input: \(input)")
        }
    }

    func testMarkdownCodeHighlightAndWordBlockEnds() {
        let tokens = RooftopMarkdown.highlightCode("const x = 42 // hi\nlet s: String = \"ok\"", lang: "ts")
        XCTAssertTrue(tokens.contains(where: { $0.kind == .keyword && $0.text == "const" }))
        XCTAssertTrue(tokens.contains(where: { $0.kind == .number && $0.text == "42" }))
        XCTAssertTrue(tokens.contains(where: { $0.kind == .comment && $0.text == "// hi" }))
        XCTAssertTrue(tokens.contains(where: { $0.kind == .type && $0.text == "String" }))
        XCTAssertTrue(tokens.contains(where: { $0.kind == .string && $0.text == "\"ok\"" }))

        let blocks = RooftopMarkdown.format("avant\n```js\nconst a = 1\n```\naprès")
        let (first, last) = RooftopMarkdown.wordBlockEnds(blocks)
        XCTAssertEqual(first, 0)
        XCTAssertEqual(last, 2)
    }

    func testChatStyleEngineMatchesSharedTextStyleContractJson() throws {
        let data = try Data(contentsOf: resolveSharedURL("text-style-contract.json"))
        let contract = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])

        // 1. Contrast constants
        let contrastCfg = try XCTUnwrap(contract["contrast"] as? [String: Any])
        XCTAssertEqual(contrastCfg["darkSurfaceRef"] as? String, RooftopChatStyleEngine.darkSurfaceRef)
        XCTAssertEqual(contrastCfg["lightSurfaceRef"] as? String, RooftopChatStyleEngine.lightSurfaceRef)
        XCTAssertEqual(contrastCfg["minContrast"] as? Double, RooftopChatStyleEngine.textMinContrast)
        XCTAssertEqual(contrastCfg["bannerDefault"] as? String, RooftopChatStyleEngine.bannerDefault)

        // 2. Fonts, colorModes, frames, quickColors, presets
        let fonts = try XCTUnwrap(contract["fonts"] as? [[String: Any]])
        XCTAssertEqual(fonts.count, ChatFont.allCases.count)
        for (idx, f) in fonts.enumerated() {
            let sw = ChatFont.allCases[idx]
            XCTAssertEqual(f["id"] as? String, sw.rawValue)
            XCTAssertEqual((f["scale"] as? NSNumber)?.doubleValue ?? -1, sw.scale, accuracy: 0.001)
            XCTAssertEqual((f["letterSpacingEm"] as? NSNumber)?.doubleValue ?? -1, sw.letterSpacingEm, accuracy: 0.001)
            XCTAssertEqual(f["uppercase"] as? Bool, false)
        }

        let modes = try XCTUnwrap(contract["colorModes"] as? [[String: Any]])
        XCTAssertEqual(modes.count, ChatColorMode.allCases.count)
        for (idx, m) in modes.enumerated() {
            let sw = ChatColorMode.allCases[idx]
            XCTAssertEqual(m["id"] as? String, sw.rawValue)
            XCTAssertEqual(m["needsColor2"] as? Bool, sw.needsColor2)
        }

        let frames = try XCTUnwrap(contract["frames"] as? [[String: Any]])
        XCTAssertEqual(frames.count, ChatFrame.allCases.count)
        for (idx, fr) in frames.enumerated() {
            let sw = ChatFrame.allCases[idx]
            XCTAssertEqual(fr["id"] as? String, sw.rawValue)
            XCTAssertEqual(fr["open"] as? String, sw.open)
            XCTAssertEqual(fr["close"] as? String, sw.close)
        }

        let quick = try XCTUnwrap(contract["quickColors"] as? [String])
        XCTAssertEqual(quick, RooftopChatStyleEngine.quickColors)

        let presets = try XCTUnwrap(contract["presets"] as? [[String: Any]])
        XCTAssertEqual(presets.count, RooftopChatStyleEngine.stylePresets.count)
        let decoder = JSONDecoder()
        for (idx, jp) in presets.enumerated() {
            let sw = RooftopChatStyleEngine.stylePresets[idx]
            XCTAssertEqual(jp["id"] as? String, sw.id)
            XCTAssertEqual(jp["color"] as? String, sw.color)
            XCTAssertEqual(jp["rewardGame"] as? String, sw.rewardGame)
            let expectedStyle: ChatStyle?
            if let stObj = jp["style"], !(stObj is NSNull) {
                let stData = try JSONSerialization.data(withJSONObject: stObj)
                expectedStyle = RooftopChatStyleEngine.cleanChatStyle(try decoder.decode(ChatStyle.self, from: stData))
            } else {
                expectedStyle = nil
            }
            XCTAssertEqual(RooftopChatStyleEngine.cleanChatStyle(sw.style), expectedStyle, "Preset style mismatch for \(sw.id)")
        }

        // 3. Golden vectors
        let golden = try XCTUnwrap(contract["golden"] as? [String: Any])

        for c in try XCTUnwrap(golden["effectiveStyleView"] as? [[String: Any]]) {
            let got = RooftopChatStyleEngine.effectiveStyleView(
                ChatStyleView.fromWire(c["reader"] as? String),
                channelPolicy: ChatStyleView.fromWire(c["channelPolicy"] as? String)
            )
            XCTAssertEqual(got, ChatStyleView.fromWire(c["expected"] as? String))
        }

        for c in try XCTUnwrap(golden["adaptTextColor"] as? [[String: Any]]) {
            let hex = try XCTUnwrap(c["hex"] as? String)
            XCTAssertEqual(RooftopChatStyleEngine.adaptTextColor(hex, isLight: false), c["dark"] as? String)
            XCTAssertEqual(RooftopChatStyleEngine.adaptTextColor(hex, isLight: true), c["light"] as? String)
        }

        for c in try XCTUnwrap(golden["adaptBgSurface"] as? [[String: Any]]) {
            let hex = try XCTUnwrap(c["hex"] as? String)
            for (isLight, key) in [(false, "dark"), (true, "light")] {
                let got = RooftopChatStyleEngine.adaptBgSurface(hex, isLight: isLight)
                let want = try XCTUnwrap(c[key] as? [String: Any])
                XCTAssertEqual(got.bg, want["bg"] as? String)
                XCTAssertEqual(got.border, want["border"] as? String)
                XCTAssertEqual(got.pillBg, want["pillBg"] as? String)
                XCTAssertEqual(got.pillText, want["pillText"] as? String)
            }
        }

        for c in try XCTUnwrap(golden["defaultSecondaryColor"] as? [[String: Any]]) {
            let hex = try XCTUnwrap(c["hex"] as? String)
            XCTAssertEqual(RooftopChatStyleEngine.defaultSecondaryColor(hex), c["expected"] as? String)
        }

        for c in try XCTUnwrap(golden["colorizeRun"] as? [[String: Any]]) {
            let text = try XCTUnwrap(c["text"] as? String)
            let mode = ChatColorMode.fromWire(c["mode"] as? String)
            let primary = try XCTUnwrap(c["primary"] as? String)
            let secondary = try XCTUnwrap(c["secondary"] as? String)
            let isLight = try XCTUnwrap(c["isLight"] as? Bool)
            let got = RooftopChatStyleEngine.colorizeRun(text, mode: mode, primary: primary, secondary: secondary, isLight: isLight)
            let want = try XCTUnwrap(c["expected"] as? [[String: Any]])
            XCTAssertEqual(got.count, want.count)
            for (g, w) in zip(got, want) {
                XCTAssertEqual(g.text, w["text"] as? String)
                XCTAssertEqual(g.color, w["color"] as? String)
            }
        }

        for c in try XCTUnwrap(golden["parseRpSegments"] as? [[String: Any]]) {
            let text = try XCTUnwrap(c["text"] as? String)
            let got = RooftopChatStyleEngine.parseRpSegments(text)
            let want = try XCTUnwrap(c["expected"] as? [[String: Any]])
            XCTAssertEqual(got.count, want.count)
            for (g, w) in zip(got, want) {
                XCTAssertEqual(g.kind.rawValue, w["kind"] as? String)
                XCTAssertEqual(g.text, w["text"] as? String)
            }
        }

        for c in try XCTUnwrap(golden["resolveStyleForView"] as? [[String: Any]]) {
            let name = try XCTUnwrap(c["name"] as? String)
            let style: ChatStyle?
            if let stObj = c["style"], !(stObj is NSNull) {
                let stData = try JSONSerialization.data(withJSONObject: stObj)
                style = try decoder.decode(ChatStyle.self, from: stData)
            } else {
                style = nil
            }
            let primary = c["primary"] as? String
            let view = ChatStyleView.fromWire(c["view"] as? String)
            let isLight = try XCTUnwrap(c["isLight"] as? Bool)
            let got = RooftopChatStyleEngine.resolveStyleForView(style, primaryHex: primary, view: view, isLight: isLight)
            let want = try XCTUnwrap(c["expected"] as? [String: Any])
            XCTAssertEqual(got.expressive, want["expressive"] as? Bool, "\(name) expressive")
            XCTAssertEqual(got.authorColor, want["authorColor"] as? String, "\(name) authorColor")
            XCTAssertEqual(got.font.rawValue, want["font"] as? String, "\(name) font")
            XCTAssertEqual(got.mode.rawValue, want["mode"] as? String, "\(name) mode")
            XCTAssertEqual(got.accent, want["accent"] as? String, "\(name) accent")
            XCTAssertEqual(got.bold, want["bold"] as? Bool, "\(name) bold")
            XCTAssertEqual(got.italic, want["italic"] as? Bool, "\(name) italic")
            XCTAssertEqual(got.underline, want["underline"] as? Bool, "\(name) underline")
            XCTAssertEqual(got.strike, want["strike"] as? Bool, "\(name) strike")
            XCTAssertEqual(got.frame.rawValue, want["frame"] as? String, "\(name) frame")
            XCTAssertEqual(got.frameOpen, want["frameOpen"] as? String, "\(name) frameOpen")
            XCTAssertEqual(got.frameClose, want["frameClose"] as? String, "\(name) frameClose")
            XCTAssertEqual(got.frameColor, want["frameColor"] as? String, "\(name) frameColor")
            XCTAssertEqual(got.pill != nil, !(want["pill"] is NSNull), "\(name) pill")
            XCTAssertEqual(got.rp, want["rp"] as? Bool, "\(name) rp")
        }
    }

    func testProtocolDecodesPersonaStyleAndChannelStylePolicy() throws {
        let msgJSON = """
        {"id":1,"channel":"c1","author":"u1","name":"Ayk","text":"**ok**","at":1000,"persona":{"id":"default","name":"Ayk","handle":"Ayk","color":"#EC4899","style":{"font":"msn","mode":"gradient","color2":"#8B5CF6","italic":true,"frame":"stars"}}}
        """
        let msg = try JSONDecoder().decode(ChannelMessage.self, from: Data(msgJSON.utf8))
        XCTAssertEqual(msg.persona?.style?.font, "msn")
        XCTAssertEqual(msg.persona?.style?.mode, "gradient")
        XCTAssertEqual(msg.persona?.style?.color2, "#8B5CF6")
        XCTAssertEqual(msg.persona?.style?.frame, "stars")

        let chJSON = """
        {"id":"c1","name":"Lobby","kind":"text","stylePolicy":"subtle","bg":"#171429"}
        """
        let ch = try JSONDecoder().decode(Channel.self, from: Data(chJSON.utf8))
        XCTAssertEqual(ch.stylePolicy, "subtle")
        XCTAssertEqual(ch.bg, "#171429")
    }

    func testComposerInlineStyleProducesGradientPillRpAndPreservesLength() {
        let surfaces = ["#181A20"]
        let gradResolved = RooftopChatStyleEngine.resolveStyleForView(
            ChatStyle(mode: "gradient", color2: "#EC4899", bold: true, underline: true, frame: "guillemets"),
            primaryHex: "#3B82F6",
            view: .full,
            isLight: false,
            surfaces: surfaces
        )
        let style = ComposerInlineStyle(
            resolved: gradResolved,
            surfaces: surfaces,
            isLight: false,
            t1: .white,
            t2: .lightGray,
            t3: .gray
        )
        let sample = "Bonjour café 😊 *regarde* (( hrp ))"
        let attr = style.attributedText(for: sample)
        XCTAssertEqual(attr.string, sample)
        var colors = Set<String>()
        attr.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: attr.length)) { value, _, _ in
            if let uiCol = value as? UIColor {
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                uiCol.getRed(&r, green: &g, blue: &b, alpha: &a)
                colors.insert("\(Int(r * 255))-\(Int(g * 255))-\(Int(b * 255))")
            }
        }
        XCTAssertGreaterThan(colors.count, 3, "expected multiple gradient + RP colors")

        let pillResolved = RooftopChatStyleEngine.resolveStyleForView(
            ChatStyle(mode: "pill"),
            primaryHex: "#14B8A6",
            view: .full,
            isLight: false,
            surfaces: surfaces
        )
        let pillStyle = ComposerInlineStyle(
            resolved: pillResolved,
            surfaces: surfaces,
            isLight: false,
            t1: .white,
            t2: .lightGray,
            t3: .gray
        )
        let pillAttr = pillStyle.attributedText(for: "salut")
        XCTAssertEqual(pillAttr.string, "salut")
        XCTAssertNotNil(pillAttr.attribute(.backgroundColor, at: 0, effectiveRange: nil))

        let altResolved = RooftopChatStyleEngine.resolveStyleForView(
            ChatStyle(mode: "alt_char", color2: "#F59E0B"),
            primaryHex: "#3B82F6",
            view: .full,
            isLight: false,
            surfaces: surfaces
        )
        let altStyle = ComposerInlineStyle(
            resolved: altResolved,
            surfaces: surfaces,
            isLight: false,
            t1: .white,
            t2: .lightGray,
            t3: .gray
        )
        let huge = String(repeating: "é", count: 1200)
        let hugeAttr = altStyle.attributedText(for: huge)
        XCTAssertEqual(hugeAttr.string, huge)
        var runCount = 0
        hugeAttr.enumerateAttributes(in: NSRange(location: 0, length: hugeAttr.length)) { _, _, _ in runCount += 1 }
        XCTAssertLessThanOrEqual(runCount, ComposerInlineStyle.maxInlinePerCharCount + 5)
    }


    @MainActor
    func testComposerDisablesSmartQuotesAndSmartDashes() {
        let tv = UITextView()
        PasteAwareTextView.applyInputTraits(to: tv)
        XCTAssertEqual(tv.smartQuotesType, .no)
        XCTAssertEqual(tv.smartDashesType, .no)
        XCTAssertEqual(tv.autocapitalizationType, .sentences)
        XCTAssertEqual(tv.autocorrectionType, .default)
    }
}
