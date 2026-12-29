import XCTest
@testable import RooftopApp

/// The sign-in without its screen: the code as typed, the name as the server takes it, and why a step did not go through.
final class SignInTests: XCTestCase {
    private func answer(_ asked: SignInRefusal.Asked, _ status: Int, _ json: String) -> SignInRefusal {
        SignInRefusal(asked, status: status, data: Data(json.utf8))
    }

    func testTheCodeKeepsSixDigitsHoweverTheyArePasted() {
        XCTAssertEqual(SignIn.nextCode(before: "4", raw: "4a", refusedCode: ""), "4")
        XCTAssertEqual(SignIn.nextCode(before: "", raw: "482 913", refusedCode: ""), "482913")
        XCTAssertEqual(SignIn.nextCode(before: "", raw: "482-913", refusedCode: ""), "482913")
        XCTAssertEqual(SignIn.nextCode(before: "482913", raw: "4829137", refusedCode: ""), "482913")
    }

    func testAfterARefusalTheNextDigitStartsAnotherCode() {
        XCTAssertEqual(SignIn.nextCode(before: "482913", raw: "4829137", refusedCode: "482913"), "7")
        XCTAssertEqual(SignIn.nextCode(before: "482913", raw: "482913123456", refusedCode: "482913"), "123456")
        XCTAssertEqual(SignIn.nextCode(before: "482913", raw: "48291", refusedCode: "482913"), "48291")
        // Typed fast, all of them before the screen is drawn again: none is lost.
        XCTAssertEqual("123456".reduce("482913") { SignIn.nextCode(before: $0, raw: $0 + String($1), refusedCode: "482913") }, "123456")
    }

    func testANameIsThreeToSixteenUnicodeLettersWithoutMixedScriptSpoofing() {
        XCTAssertEqual(SignIn.pseudoMax, 16)
        for yes in ["Mia", "mia_01", "Zoé", "タロウ", "Kenta_健太", "민수01", "أحمد", "Иван", String(repeating: "a", count: 16)] {
            XCTAssertTrue(SignIn.pseudoFits(yes), yes)
        }
        for no in ["Mi", "_mia", "mia b", "Аyk", "Ρooftop", "a\u{200B}bc", String(repeating: "a", count: 17)] {
            XCTAssertFalse(SignIn.pseudoFits(no), no)
        }
    }

    func testEmailNormalizationAndValidationMatchServer() {
        XCTAssertEqual(SignIn.normalizeEmail("  User＠Gmail．com. "), "user@gmail.com")
        XCTAssertEqual(SignIn.normalizeEmail("user @outlook.fr"), "user@outlook.fr")
        XCTAssertTrue(SignIn.emailFits("user＠gmail．com."))
        XCTAssertFalse(SignIn.emailFits("user@gmail"))
        XCTAssertFalse(SignIn.emailFits("user@.com"))
        XCTAssertFalse(SignIn.emailFits("not-an-email"))
    }

    func testTheSlipsInAnAddress() {
        XCTAssertEqual(SignIn.emailFix("mia@gmial.com"), "mia@gmail.com")
        XCTAssertEqual(SignIn.emailFix("mia@gmxil.com"), "mia@gmail.com")
        XCTAssertNil(SignIn.emailFix("mia@gmail.com"))
        XCTAssertNil(SignIn.emailFix("mia@ymail.com"))
        XCTAssertNil(SignIn.emailFix("mia@example.com"))
        XCTAssertNil(SignIn.emailFix("mia"))
    }

    func testTheServersWordsAreRead() {
        let wrong = answer(.code, 400, #"{"code":"INVALID_OTP","error":"wrong","attemptsLeft":2}"#)
        XCTAssertEqual(wrong, SignInRefusal(.wrong, .code, attemptsLeft: 2))
        XCTAssertTrue(wrong.endsTheCode)
        XCTAssertEqual(answer(.code, 400, #"{"error":"expired"}"#).trouble, .expired)
        XCTAssertEqual(answer(.code, 429, #"{"error":"max_attempts"}"#).trouble, .tooManyTries)
        XCTAssertEqual(answer(.email, 429, #"{"error":"busy","retryAfter":12}"#), SignInRefusal(.busy, .email, retryAfter: 12))
        XCTAssertEqual(answer(.email, 400, #"{"error":"no_mx"}"#).trouble, .noMail)
        XCTAssertEqual(answer(.name, 409, #"{"error":"taken"}"#).trouble, .taken)
        XCTAssertEqual(answer(.name, 400, #"{"error":"chars"}"#).trouble, .chars)
        let silent = SignInRefusal(.code, URLError(.notConnectedToInternet))
        XCTAssertEqual(silent.trouble, .down)
        XCTAssertFalse(silent.endsTheCode, "a code the server never heard can be sent again")
    }

    func testWhyItWasRefusedIsNeverTheServersOwnWord() {
        XCTAssertEqual(SignInRefusal(.taken, .name).why(L10n(.fr)), "Ce pseudo est déjà pris.")
        XCTAssertEqual(SignInRefusal(.wrong, .code, attemptsLeft: 2).why(L10n(.fr)), "Ce code ne marche pas (2 essais restants).")
        XCTAssertEqual(SignInRefusal(.busy, .email, retryAfter: 12).why(L10n(.en)), "Please wait 12s before requesting a new code.")
        let troubles: [SignInRefusal.Trouble] = [.badEmail, .disposable, .noMail, .notAccepted, .wrong, .expired, .tooManyTries, .busy, .taken, .reserved, .chars, .signedOut, .down]
        for lang in RooftopLang.allCases {
            for trouble in troubles {
                for asked in [SignInRefusal.Asked.email, .code, .name] {
                    for left in [nil, 1, 2] {
                        let refusal = SignInRefusal(trouble, asked, attemptsLeft: left, retryAfter: left)
                        let said = refusal.why(L10n(lang))
                        XCTAssertGreaterThan(said.count, 4, "\(trouble) in \(lang)")
                        XCTAssertFalse(said.contains("{0}"), said)
                        if lang != .en { XCTAssertNotEqual(said, refusal.why(L10n(.en)), "\(trouble) is not translated in \(lang)") }
                    }
                }
            }
        }
    }
}
