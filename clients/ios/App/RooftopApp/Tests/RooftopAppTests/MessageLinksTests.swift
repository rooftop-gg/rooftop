import XCTest
@testable import RooftopApp

final class MessageLinksTests: XCTestCase {
    private let video = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    private let wiki = "https://en.wikipedia.org/wiki/Warcraft_(film)"

    private func found(_ text: String) -> [String] {
        MessageLinks.find(in: text).map { $0.url.absoluteString }
    }

    /// The links of a message as it is shown, in order.
    private func tappable(_ text: String) throws -> [String] {
        var attr = try AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        MessageLinks.apply(to: &attr)
        return attr.runs.compactMap { $0.link?.absoluteString }
    }

    func testBareAndMarkdownLinksAreFound() {
        XCTAssertEqual(found("vu \(video), ok"), [video])
        XCTAssertEqual(found("www.example.com/a."), ["https://www.example.com/a"])
        XCTAssertEqual(found("[Ma vidéo](\(video))!"), [video])
        XCTAssertEqual(found("[\(video)](\(wiki))"), [video, wiki])
        XCTAssertEqual(found("[a](https://a.com/x),[b](https://b.com/y)"), ["https://a.com/x", "https://b.com/y"])
        for text in [wiki, "(\(wiki)).", "[film](\(wiki))"] {
            XCTAssertEqual(found(text), [wiki], text)
        }
    }

    func testOnlyWebLinks() {
        XCTAssertEqual(found("javascript:alert(1) ftp://a.com foo.www.bar https://localhost"), [])
    }

    func testEveryWayToWriteALinkIsTappable() throws {
        XCTAssertEqual(try tappable("vu \(video), ok"), [video])
        XCTAssertEqual(try tappable("[Ma vidéo](\(video))"), [video])
        XCTAssertEqual(try tappable("[\(video)](\(video))"), [video])
        XCTAssertEqual(try tappable("**\(video)**"), [video])
        // Apple's reader may link `www.` by itself, with http.
        let www = try tappable("www.example.com")
        XCTAssertEqual(www.count, 1)
        XCTAssertTrue(www[0].hasSuffix("://www.example.com"), www[0])
    }

    func testOtherKindsOfLinksAreNotTappable() throws {
        XCTAssertEqual(try tappable("[a](javascript:alert) [b](tel:112) [c](rooftop://x)"), [])
        XCTAssertEqual(try tappable("`\(video)`"), [])
    }

    func testWhichLinkGetsACard() {
        XCTAssertEqual(MessageLinks.cardURL(in: "[\(video)](\(video))", encrypted: false)?.absoluteString, video)
        XCTAssertEqual(MessageLinks.cardURL(in: "<https://a.com/x> puis https://b.com/y", encrypted: false)?.absoluteString, "https://b.com/y")
        for text in ["bonjour", "[t](<\(video)>)", "[\(video)](<\(video)>)", "||\(video)||", "https://rooftop.gg/i/ma-place#clef", "https://ma-place.rooftop.gg/join#clef"] {
            XCTAssertNil(MessageLinks.cardURL(in: text, encrypted: false), text)
        }
    }

    func testAnEncryptedMessageNeverGetsACardButItsLinkStaysTappable() throws {
        for text in [video, "vu \(video)", "www.example.com", "[Ma vidéo](\(video))", "[\(video)](\(video))"] {
            XCTAssertNotNil(MessageLinks.cardURL(in: text, encrypted: false), text)
            XCTAssertNil(MessageLinks.cardURL(in: text, encrypted: true), text)
        }
        XCTAssertEqual(try tappable(video), [video])
    }

    /// `isEncrypted` is what the message list hands to the decision, in a room as in a conversation.
    func testAMessageThatCameEncryptedStaysMarkedSo() throws {
        let room = #"{"id":1,"channel":"c","author":"a","name":"A","text":"","at":1,"e2ee":{"v":1}}"#
        let note = #"{"id":1,"from":"a","text":"","at":1,"e2ee":{"v":1}}"#
        XCTAssertTrue(try JSONDecoder().decode(ChannelMessage.self, from: Data(room.utf8)).toChatItem().isEncrypted)
        XCTAssertTrue(try JSONDecoder().decode(DirectNote.self, from: Data(note.utf8)).toChatItem(authorName: "A").isEncrypted)
        let clear = #"{"id":1,"from":"a","text":"x","at":1}"#
        XCTAssertFalse(try JSONDecoder().decode(DirectNote.self, from: Data(clear.utf8)).toChatItem(authorName: "A").isEncrypted)
    }

    func testAPreviewIsAskedWithTheWholeLinkButItsFragment() throws {
        let link = try XCTUnwrap(URL(string: "https://a.com/x?q=1+2&r=%C3%A9#secret"))
        let asked = try XCTUnwrap(RooftopAPI.linkPreviewURL(frontURL: "https://new.rooftop.gg", link: link))
        XCTAssertTrue(asked.absoluteString.hasPrefix("https://new.rooftop.gg/api/preview?url="))
        XCTAssertFalse(asked.absoluteString.contains("+"))
        XCTAssertFalse(asked.absoluteString.contains("secret"))
        let sent = URLComponents(url: asked, resolvingAgainstBaseURL: false)?.queryItems?.first?.value
        XCTAssertEqual(sent, "https://a.com/x?q=1+2&r=%C3%A9")
    }

    func testAPreviewIsRememberedAndAMissIsNotForgottenAtOnce() throws {
        let cache = LinkPreviewCache()
        let known = try XCTUnwrap(URL(string: "https://a.com/known"))
        let missing = try XCTUnwrap(URL(string: "https://a.com/missing"))
        XCTAssertNil(cache.entry(for: known))
        let preview = try JSONDecoder().decode(LinkPreview.self, from: Data(#"{"url":"https://a.com/known","domain":"a.com","layout":"compact","title":"A"}"#.utf8))
        cache.insert(preview, for: known)
        cache.insert(nil, for: missing)
        XCTAssertEqual(cache.entry(for: known)?.preview?.title, "A")
        XCTAssertNotNil(cache.entry(for: missing))
        XCTAssertNil(cache.entry(for: missing)?.preview)
    }
}
