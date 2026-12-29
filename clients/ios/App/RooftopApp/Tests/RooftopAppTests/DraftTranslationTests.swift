import XCTest
@testable import RooftopApp

/// An answer translated before it is sent, held to `src/app/chat/translate.ts`.
final class DraftTranslationTests: XCTestCase {
    func testEachConversationKeepsItsLanguage() {
        let two = DraftTranslation.set("de", for: "dm:b", in: DraftTranslation.set("pt-PT", for: "dm:a", in: []))
        XCTAssertEqual(two, [["dm:a", "pt"], ["dm:b", "de"]])
        XCTAssertEqual(DraftTranslation.lang(of: "dm:a", in: two), "pt")
        XCTAssertNil(DraftTranslation.lang(of: "dm:c", in: two))
        XCTAssertEqual(DraftTranslation.set(nil, for: "dm:a", in: two), [["dm:b", "de"]])
        var many: [[String]] = []
        for n in 0 ... DraftTranslation.maxKept { many = DraftTranslation.set("de", for: "dm:\(n)", in: many) }
        XCTAssertEqual(many.count, DraftTranslation.maxKept)
        XCTAssertEqual(many[0], ["dm:1", "de"])
    }

    func testTheLatestLanguagesComeFirst() {
        XCTAssertEqual(DraftTranslation.recent("de", before: ["fr", "de", "ja", "it"]), ["de", "fr", "ja", "it"])
        XCTAssertEqual(DraftTranslation.recent("ko", before: ["fr", "de", "ja", "it"]), ["ko", "fr", "de", "ja"])
    }

    func testWordsChangedMeanwhileAreNeverWrittenOver() {
        XCTAssertEqual(DraftTranslation.answer(asked: "salut", now: "salut", sameLanguage: false), .replace)
        XCTAssertEqual(DraftTranslation.answer(asked: "salut", now: "salut toi", sameLanguage: false), .leave)
        XCTAssertEqual(DraftTranslation.answer(asked: "hi", now: "hi", sameLanguage: true), .already)
    }

    private let clear = DraftPlace(open: true, told: true, encrypted: false)

    /// Why the words stayed, nil when they left. `then` is what becomes of the conversation while the pass is asked for.
    private func stay(_ before: DraftPlace, then: DraftPlace? = nil) async throws -> DraftStay? {
        var place = before
        var sent = 0
        var why: DraftStay?
        do {
            try await DraftTranslation.send(place: { place }, prepare: { place = then ?? before }) { _ in sent += 1 }
        } catch let kept as DraftStay {
            why = kept
        }
        XCTAssertEqual(sent, why == nil ? 1 : 0)
        return why
    }

    private func with(open: Bool = true, told: Bool = true, encrypted: Bool = false) -> DraftPlace {
        DraftPlace(open: open, told: told, encrypted: encrypted)
    }

    func testADraftInClearLeaves() async throws {
        let why = try await stay(clear)
        XCTAssertNil(why)
    }

    func testADraftOfAnEncryptedConversationNeverLeaves() async throws {
        let why = try await stay(with(encrypted: true))
        XCTAssertEqual(why, .encrypted)
    }

    func testAConversationEncryptedMeanwhileKeepsItsDraft() async throws {
        let why = try await stay(clear, then: with(encrypted: true))
        XCTAssertEqual(why, .encrypted)
    }

    func testWhatIsNotKnownYetCountsAsEncrypted() async throws {
        let before = try await stay(with(told: false))
        let after = try await stay(clear, then: with(told: false))
        XCTAssertEqual(before, .unknown)
        XCTAssertEqual(after, .unknown)
    }

    func testAConversationLeftMeanwhileKeepsItsDraft() async throws {
        let why = try await stay(clear, then: with(open: false))
        XCTAssertEqual(why, .gone)
    }

    func testARefusalSaysWhy() {
        func why(_ status: Int, _ body: String) -> TranslateRefusal? { TranslateRefusal(status: status, body: Data(body.utf8)) }
        XCTAssertEqual(why(429, #"{"error":"quota_global"}"#), .everyone)
        XCTAssertEqual(why(429, #"{"error":"quota_user","reason":"burst"}"#), .burst)
        XCTAssertEqual(why(429, #"{"error":"quota_user"}"#), .day)
        XCTAssertNil(why(502, "{}"))
    }
}
