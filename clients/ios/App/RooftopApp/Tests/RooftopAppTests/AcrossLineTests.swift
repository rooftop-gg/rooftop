import XCTest
@testable import RooftopApp

/// A wizz and a sound are written across a conversation, as in `src/app/chat/chat-lines.ts`.
final class AcrossLineTests: XCTestCase {
    private let file = String(repeating: "a", count: 32)

    private func words(wizz: Bool = false, _ sound: PlayedSound? = nil, mine: Bool, direct: Bool = true) -> String? {
        AcrossLine.words(wizz: wizz, sound: sound, author: "Ana", mine: mine, direct: direct, french: true) { fr, _ in fr }
    }

    func testWhatIsWrittenAcross() {
        XCTAssertNil(words(mine: true))
        XCTAssertEqual(words(wizz: true, mine: true), "Tu as envoyé un wizz")
        XCTAssertEqual(words(wizz: true, mine: false), "Ana t'a envoyé un wizz")
        XCTAssertEqual(words(wizz: true, mine: false, direct: false), "Ana a envoyé un wizz")
        XCTAssertEqual(words(.box("airhorn"), mine: true), "Tu as joué le son 📯 Klaxon")
        XCTAssertEqual(words(.file(file, name: "Mon {0}"), mine: false), "Ana a joué le son 🔊 Mon {0}")
    }

    func testACallSaysHowItWent() {
        func said(_ missed: Bool, _ seconds: Int?) -> String { AcrossLine.call(missed: missed, seconds: seconds) { fr, _ in fr } }
        XCTAssertEqual(said(true, nil), "Appel manqué")
        XCTAssertEqual(said(false, 192), "Appel vocal (3:12)")
        XCTAssertEqual(said(false, 3723), "Appel vocal (1:02:03)")
        XCTAssertEqual(said(false, nil), "Appel vocal")
    }

    func testTheSoundsOfAConversationAreReadAsTheServerTellsThem() throws {
        func item(_ json: String) throws -> ChatItem { try JSONDecoder().decode(DirectNote.self, from: Data(json.utf8)).toChatItem(authorName: "Ana") }
        XCTAssertEqual(try item(#"{"id":1,"from":"a","text":"🔊 Air horn","at":1,"sound":{"box":"airhorn"}}"#).sound, .box("airhorn"))
        XCTAssertEqual(try item(#"{"id":2,"from":"a","text":"🔊 Mien","at":1,"heard":{"file":"\#(file)","name":"Mien"}}"#).sound, .file(file, name: "Mien"))
        let kept = try item(#"{"id":5,"from":"a","text":"🔊 Mien","at":1,"sound":{"file":"\#(file)","name":"Mien"}}"#)
        XCTAssertEqual(try JSONDecoder().decode(ChatItem.self, from: JSONEncoder().encode(kept)).sound, kept.sound)
        XCTAssertFalse(try item(#"{"id":6,"from":"a","text":"🔊 New","at":1,"sound":{"box":"unknown"}}"#).isAcross)
        XCTAssertTrue(try item(#"{"id":3,"from":"a","text":"Wizz !","at":1,"wizz":true}"#).isAcross)
        XCTAssertFalse(try item(#"{"id":4,"from":"a","text":"Salut","at":1}"#).isAcross)
    }
}
