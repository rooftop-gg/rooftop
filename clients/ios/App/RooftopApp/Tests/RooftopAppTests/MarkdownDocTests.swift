import XCTest
@testable import RooftopApp

final class MarkdownDocTests: XCTestCase {
    func testDetectionAndHrefSafety() {
        XCTAssertTrue(MarkdownDoc.isMarkdownFile(name: "README.md", mime: "text/plain"))
        XCTAssertTrue(MarkdownDoc.isMarkdownFile(name: "guide.MARKDOWN", mime: ""))
        XCTAssertTrue(MarkdownDoc.isMarkdownFile(name: "notes.txt", mime: "text/markdown; charset=utf-8"))
        XCTAssertFalse(MarkdownDoc.isMarkdownFile(name: "notes.txt", mime: "text/plain"))
        XCTAssertFalse(MarkdownDoc.isMarkdownFile(name: "readme.md.txt", mime: "text/plain"))

        XCTAssertEqual(MarkdownDoc.safeHref("https://rooftop.gg"), "https://rooftop.gg")
        XCTAssertEqual(MarkdownDoc.safeHref("mailto:hello@rooftop.gg"), "mailto:hello@rooftop.gg")
        XCTAssertNil(MarkdownDoc.safeHref("javascript:alert(1)"))
        XCTAssertNil(MarkdownDoc.safeHref("data:text/html,<script>alert(1)</script>"))
        XCTAssertNil(MarkdownDoc.safeHref("file:///etc/passwd"))
    }

    func testParsesHeadingsJapaneseInlineCodeTasksTablesAndSanitizesXss() {
        let md = """
        # Rooftop Guide

        こんにちは **太字** と *斜体* と ~~取消~~ と `code`。

        ```swift
        let x = "**raw**"
        ```

        - [x] Done
        - [ ] Open

        | Col | Val |
        |---:|---:|
        | Web | **OK** |

        <script>alert(1)</script> [ok](https://rooftop.gg) [bad](javascript:alert(1)) ![pic](https://evil.test/a.png)
        """
        let blocks = MarkdownDoc.parse(md)
        XCTAssertEqual(blocks.count, 6)
        XCTAssertEqual(blocks[0], .heading(level: 1, children: [.text("Rooftop Guide")]))
        XCTAssertEqual(blocks[2], .code(lang: "swift", text: "let x = \"**raw**\""))
        if case .list(let ordered, let items) = blocks[3] {
            XCTAssertFalse(ordered)
            XCTAssertEqual(items.map(\.checked), [true, false])
        } else {
            XCTFail("expected list")
        }
        if case .table(let align, let headers, let rows) = blocks[4] {
            XCTAssertEqual(align, [.right, .right])
            XCTAssertEqual(headers.count, 2)
            XCTAssertEqual(rows.count, 1)
        } else {
            XCTFail("expected table")
        }
        if case .paragraph(let inlines) = blocks[5] {
            XCTAssertTrue(inlines.contains(.link(label: "ok", href: "https://rooftop.gg")))
            XCTAssertTrue(inlines.contains(.image(alt: "pic")))
            XCTAssertFalse(inlines.contains(where: {
                if case .link(_, let href) = $0 { return href.lowercased().hasPrefix("javascript:") }
                return false
            }))
        } else {
            XCTFail("expected paragraph")
        }
    }
}
