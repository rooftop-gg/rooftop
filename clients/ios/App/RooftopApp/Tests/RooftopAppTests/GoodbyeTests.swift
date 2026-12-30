import XCTest
@testable import RooftopApp

/// Why one deletes their account: when it is asked, what is told of the email, and what leaves with the deletion.
final class GoodbyeTests: XCTestCase {
    private func account(_ json: String) throws -> AccountInfo {
        try JSONDecoder().decode(AccountInfo.self, from: Data(json.utf8))
    }

    /// As it goes over the wire.
    private func sent(_ answer: GoodbyeAnswer) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: answer.body, options: .sortedKeys), as: UTF8.self)
    }

    func testTheQuestionIsAskedOnlyWhereTheServerSaysIt() throws {
        XCTAssertEqual(try account(#"{"signedIn":true,"name":"Mia","goodbye":{"mail":true}}"#).goodbye, Goodbye(mail: true))
        XCTAssertEqual(try account(#"{"signedIn":true,"goodbye":{"mail":false,"later":1}}"#).goodbye, Goodbye(mail: false))
        for none in [#"{"signedIn":true,"name":"Mia"}"#, #"{"signedIn":true,"name":"Mia","goodbye":null}"#, #"{"signedIn":true,"name":"Mia","goodbye":{}}"#, #"{"signedIn":true,"name":"Mia","goodbye":{"mail":"yes"}}"#, #"{"signedIn":true,"name":"Mia","goodbye":true}"#] {
            let info = try account(none)
            XCTAssertNil(info.goodbye, none)
            // The rest of the account is read all the same.
            XCTAssertTrue(info.signedIn, none)
            XCTAssertEqual(info.name, "Mia", none)
        }
        let kept = AccountInfo(signedIn: true, name: "Mia", goodbye: Goodbye(mail: true))
        XCTAssertEqual(try JSONDecoder().decode(AccountInfo.self, from: JSONEncoder().encode(kept)), kept)
    }

    func testWhatLeavesWithTheDeletion() throws {
        XCTAssertEqual(try sent(GoodbyeAnswer()), "{}")
        XCTAssertEqual(try sent(GoodbyeAnswer(why: " \n ")), "{}")
        XCTAssertEqual(try sent(GoodbyeAnswer(reasons: [.trying, .bugs])), #"{"reasons":["bugs","trying"]}"#)
        XCTAssertEqual(try sent(GoodbyeAnswer(reasons: [.friends], why: "  Too quiet.\n")), #"{"reasons":["friends"],"why":"Too quiet."}"#)
        XCTAssertEqual(GoodbyeAnswer.Reason.allCases.map(\.rawValue), ["friends", "bugs", "complicated", "missing", "trying"])
    }

    func testTheNoteFollowsTheAnswer() {
        let mail = Goodbye(mail: true)
        XCTAssertEqual(GoodbyeAnswer().note(mail), .mail)
        XCTAssertEqual(GoodbyeAnswer(why: "   ").note(mail), .mail)
        XCTAssertEqual(GoodbyeAnswer(why: "Bye").note(mail), .noMail)
        XCTAssertEqual(GoodbyeAnswer(reasons: [.missing]).note(mail), .noMail)
        for answer in [GoodbyeAnswer(), GoodbyeAnswer(reasons: [.bugs], why: "Bye")] {
            XCTAssertNil(answer.note(Goodbye(mail: false)))
            XCTAssertNil(answer.note(nil))
        }
    }

    func testAnAnswerHoldsFiveHundredCharactersAsTheServerCountsThem() throws {
        let long = try XCTUnwrap(GoodbyeAnswer(why: "  " + String(repeating: "a", count: 501)).body["why"] as? String)
        XCTAssertEqual(long, String(repeating: "a", count: 500))
        // Two for the server: the one that would be cut in half stays out.
        let faces = try XCTUnwrap(GoodbyeAnswer(why: "a" + String(repeating: "😀", count: 250)).body["why"] as? String)
        XCTAssertEqual(faces, "a" + String(repeating: "😀", count: 249))
    }

    func testARefusalForAnOldSignInIsSaidInWords() {
        let l10n = L10n(.en)
        XCTAssertEqual(GoodbyeAnswer.refusal(RooftopAPIError.http(403, "stale"), l10n), "Session expired, please sign in again.")
        XCTAssertEqual(GoodbyeAnswer.refusal(RooftopAPIError.http(401, "signed out"), l10n), "Session expired, please sign in again.")
        XCTAssertEqual(GoodbyeAnswer.refusal(RooftopAPIError.http(500, "HTTP 500"), l10n), "HTTP 500")
    }

    func testItIsSaidInEveryLanguage() {
        let said = ["Permanently delete your account?", "Why are you leaving?", "Optional", "My friends aren't here", "Too complicated", "A feature is missing", "I was just trying it out", "Tell us in a sentence…", "If you don't answer, we'll send you one single email to ask why.", "Thanks. We won't send you an email.", "Your account is deleted.", "Thanks for your answer."]
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in said { XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)") }
        }
        XCTAssertEqual(L10n(.es).t("", "Your account is deleted."), "Tu cuenta se ha eliminado.")
        XCTAssertEqual(L10n(.es419).t("", "Your account is deleted."), "Tu cuenta se eliminó.")
        XCTAssertEqual(GoodbyeAnswer.Reason.bugs.label(L10n(.pt)), "Bugs")
        XCTAssertEqual(GoodbyeAnswer.Reason.bugs.label(L10n(.ptPt)), "Erros")
        XCTAssertEqual(GoodbyeAnswer().farewell(L10n(.fr)), "Ton compte est supprimé.")
        XCTAssertEqual(GoodbyeAnswer(reasons: [.bugs]).farewell(L10n(.fr)), "Ton compte est supprimé. Merci pour ta réponse.")
    }
}
