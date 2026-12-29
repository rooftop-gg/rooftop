import SwiftUI
import UIKit
import XCTest
@testable import RooftopApp

final class MentionAutocompleteTests: XCTestCase {
    func testActiveQueryRequiresWordBoundaryAndRejectsEmails() {
        XCTAssertNil(MentionAutocomplete.activeQuery(in: ""))
        XCTAssertNil(MentionAutocomplete.activeQuery(in: "hello world"))
        XCTAssertNil(MentionAutocomplete.activeQuery(in: "contact@rooftop.gg"))
        XCTAssertNil(MentionAutocomplete.activeQuery(in: "mail me at alex@example.com"))
        XCTAssertNil(MentionAutocomplete.activeQuery(in: "@heri "))
        XCTAssertNil(MentionAutocomplete.activeQuery(in: "@@double"))

        let bare = MentionAutocomplete.activeQuery(in: "@")
        XCTAssertEqual(bare?.query, "")

        let afterSpace = MentionAutocomplete.activeQuery(in: "salut @he")
        XCTAssertEqual(afterSpace?.query, "he")

        let afterNewline = MentionAutocomplete.activeQuery(in: "ligne 1\n@cap")
        XCTAssertEqual(afterNewline?.query, "cap")
    }

    func testRankPrioritizesPrefixThenHandleThenContainsAndOnlineFirst() {
        let pool = [
            MentionCandidate(id: "1", name: "Alexandre", handle: "ayk", online: false),
            MentionCandidate(id: "2", name: "Heri", handle: "heri_dev", online: true),
            MentionCandidate(id: "3", name: "Shéri", handle: "sheri", online: true),
            MentionCandidate(id: "4", name: "Capponuts", handle: "hericane", online: true),
            MentionCandidate(id: "5", name: "Hélène", handle: "helene", online: false),
            MentionCandidate(id: "2", name: "Heri Duplicate", handle: "dup", online: false),
        ]

        // Empty query puts online members first, sorted alphabetically, deduplicated by id.
        let all = MentionAutocomplete.rank(query: "", candidates: pool, maxCount: 8)
        XCTAssertEqual(all.map(\.id), ["4", "2", "3", "1", "5"])

        // Query "heri" ranks: prefix name ("Heri") > prefix handle ("hericane") > contains name with diacritic ("Shéri").
        let heriMatches = MentionAutocomplete.rank(query: "heri", candidates: pool, maxCount: 8)
        XCTAssertEqual(heriMatches.map(\.id), ["2", "4", "3"])

        // Respects maxCount cap.
        let capped = MentionAutocomplete.rank(query: "", candidates: pool, maxCount: 2)
        XCTAssertEqual(capped.count, 2)
    }

    func testApplyReplacesActiveTokenAndPreservesLeadingText() {
        let target = MentionCandidate(id: "u1", name: "Heri", online: true)
        XCTAssertEqual(MentionAutocomplete.apply(target, to: "@he"), "@Heri ")
        XCTAssertEqual(MentionAutocomplete.apply(target, to: "yo @h"), "yo @Heri ")
        XCTAssertEqual(MentionAutocomplete.apply(target, to: "ligne 1\n@"), "ligne 1\n@Heri ")
        // No active token -> untouched.
        XCTAssertEqual(MentionAutocomplete.apply(target, to: "alex@example.com"), "alex@example.com")
    }

    @MainActor
    func testPopupPreferredHeightAndRenderingAcrossWidths() throws {
        XCTAssertEqual(MentionSuggestionsPopup.preferredHeight(for: 0), 0)
        XCTAssertEqual(MentionSuggestionsPopup.preferredHeight(for: 3), 132)
        XCTAssertEqual(MentionSuggestionsPopup.preferredHeight(for: 5), 220)
        XCTAssertEqual(MentionSuggestionsPopup.preferredHeight(for: 8), 220)

        let sample = [
            MentionCandidate(id: "1", name: "Heri", handle: "heri", colorHex: "#8B5CF6", online: true, status: "online"),
            MentionCandidate(id: "2", name: "Capponuts", handle: "cappo", colorHex: "#38BDF8", online: true, status: "online"),
            MentionCandidate(id: "3", name: "Ayk", handle: "ayk", colorHex: "#22C55E", online: true, status: "online"),
            MentionCandidate(id: "4", name: "UnPseudoTresLongPourTesterLaTroncature", handle: "long_handle_test", online: false),
            MentionCandidate(id: "5", name: "Ludus", handle: "ludus", online: false),
        ]
        let palette = RooftopPalette.palette(for: .obsidian)
        for width in [CGFloat(320), CGFloat(393), CGFloat(430)] {
            let view = VStack(spacing: 0) {
                Spacer(minLength: 16)
                MentionSuggestionsPopup(suggestions: sample, serverBase: nil, onSelect: { _ in })
                HStack(spacing: 8) {
                    Text("@he")
                        .font(.ui(.body))
                        .foregroundColor(palette.textPrimary)
                    Spacer()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(palette.surface)
            }
            .frame(width: width, height: 320)
            .background(palette.bg)
            .environment(\.rooftopPalette, palette)

            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            renderer.proposedSize = ProposedViewSize(width: width, height: 320)
            let image = try XCTUnwrap(renderer.uiImage)
            XCTAssertEqual(Int(image.size.width), Int(width))
            XCTAssertEqual(Int(image.size.height), 320)
            let png = try XCTUnwrap(image.pngData())
            XCTAssertGreaterThan(png.count, 4000, "rendered popup must contain real drawn rows, not a blank frame")
            if let dir = ProcessInfo.processInfo.environment["ROOFTOP_SNAPSHOT_DIR"], !dir.isEmpty {
                let out = URL(fileURLWithPath: dir).appendingPathComponent("mention-popup-\(Int(width)).png")
                try png.write(to: out)
            }
        }
    }
}
