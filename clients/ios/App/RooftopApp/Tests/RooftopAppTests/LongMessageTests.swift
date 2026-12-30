import SwiftUI
import UIKit
import XCTest
@testable import RooftopApp

/// The cases of `shared/dm-ui.test.ts`.
final class LongMessageTests: XCTestCase {
    func testALongMessageFoldsAsOnTheWeb() {
        XCTAssertNil(LongMessage.foldedLines(""))
        XCTAssertNil(LongMessage.foldedLines("Salut, chaud pour un vocal ?"))
        XCTAssertNil(LongMessage.foldedLines((1...14).map { "Point \($0)" }.joined(separator: "\n")))
        XCTAssertEqual(LongMessage.foldedLines((1...20).map { "Item \($0) avec détails complets" }.joined(separator: "\n")), 20)
        XCTAssertEqual(LongMessage.foldedLines(String(repeating: "🔥", count: 851)), 15)
        XCTAssertNil(LongMessage.foldedLines(String(repeating: "🔥", count: 850)))
    }

    func testAMessageDrawnAgainIsNotCountedAgain() {
        let count = LineCount()
        let long = String(repeating: "🔥", count: 851)
        for _ in 0 ..< 50 { XCTAssertEqual(count.of(long), 15) }
        XCTAssertEqual(count.counted, 1)
        XCTAssertNil(count.of("corrigé"))
        XCTAssertEqual(count.counted, 2)
    }

    /// Regression test (`t_847f18a1`): a quoted Support Rooftop reply (`> quote\n\nreply`)
    /// must not let the quote accent bar claim infinite vertical space and squeeze/truncate the reply below.
    @MainActor
    func testQuotedSupportReplyMeasuresFullHeightWithoutStretching() {
        let quoteOnly = "> J’ai 21 notifications sur rooftop mais quand j’ouvre l’app j’ai rien de highlighter ya un sujet de gestion des notifs"
        let replyOnly = "C'est corrigé dans la version 3655 sur iOS (et 3669 sur Android) : le badge ne compte plus les salons ou serveurs muets ou masqués et se resynchronise à l'ouverture de l'app. Merci pour le signalement.\n\nAyk"
        let combined = "\(quoteOnly)\n\n\(replyOnly)"

        func measuredHeight(_ raw: String) -> CGFloat {
            let host = UIHostingController(rootView: RooftopMessageTextView(raw: raw))
            let target = CGSize(width: 280, height: UIView.layoutFittingCompressedSize.height)
            return host.sizeThatFits(in: target).height
        }

        let hQuote = measuredHeight(quoteOnly)
        let hReply = measuredHeight(replyOnly)
        let hCombined = measuredHeight(combined)

        XCTAssertGreaterThan(hQuote, 30, "Multi-line quote should wrap across lines")
        XCTAssertLessThan(hQuote, 140, "Quote bar must not expand vertically beyond its text")
        XCTAssertGreaterThanOrEqual(
            hCombined,
            hQuote + hReply - 4,
            "Combined quote + reply must reserve full height for both blocks without truncating the reply"
        )
        XCTAssertLessThan(
            hCombined,
            hQuote + hReply + 40,
            "Combined quote + reply must not leave a stretched empty gap below the quote"
        )
    }
}
