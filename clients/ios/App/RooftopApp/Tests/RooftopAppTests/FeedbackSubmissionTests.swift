import XCTest
@testable import RooftopApp

final class FeedbackSubmissionTests: XCTestCase {
    @MainActor
    func testClosingFeedbackBeforeCountdownCannotSend() async {
        let pending = Task { @MainActor in
            try await FeedbackSubmission.countdown { _ in XCTFail("Already closed") }
        }
        pending.cancel()
        do {
            try await pending.value
            XCTFail("A cancelled countdown must not reach submission")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
    }

    func testAutoScreenshotAloneNeverEnablesSend() {
        // Untouched sheet with only an auto-captured screenshot blocks empty or 1-char sends.
        XCTAssertFalse(FeedbackSubmission.canSend(text: "", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: false))
        XCTAssertFalse(FeedbackSubmission.canSend(text: "1", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: false))
        XCTAssertFalse(FeedbackSubmission.canSend(text: "  ab  ", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: false))

        // Real text (3+ Latin chars or 2+ CJK/Hangul chars), drawing on auto-shot, manual media, or video enables Send.
        XCTAssertTrue(FeedbackSubmission.canSend(text: "bug", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: false))
        XCTAssertTrue(FeedbackSubmission.canSend(text: "バグ", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: false))
        XCTAssertTrue(FeedbackSubmission.canSend(text: "卡顿", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: false))
        XCTAssertTrue(FeedbackSubmission.canSend(text: "", sending: false, transcribing: false, hasManualShot: true, hasMarkedShot: false, hasVideo: false))
        XCTAssertTrue(FeedbackSubmission.canSend(text: "", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: true, hasVideo: false))
        XCTAssertTrue(FeedbackSubmission.canSend(text: "", sending: false, transcribing: false, hasManualShot: false, hasMarkedShot: false, hasVideo: true))

        // Active transcription or in-flight submit always blocks Send.
        XCTAssertFalse(FeedbackSubmission.canSend(text: "real bug report", sending: false, transcribing: true, hasManualShot: true, hasMarkedShot: true, hasVideo: true))
        XCTAssertFalse(FeedbackSubmission.canSend(text: "real bug report", sending: true, transcribing: false, hasManualShot: true, hasMarkedShot: true, hasVideo: true))
    }

    func testRecipientCaptionTranslatedInAllLanguages() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            let translated = L10n(lang).t("Envoyé à l'équipe Rooftop", "Sent to the Rooftop team")
            XCTAssertNotEqual(translated, "Sent to the Rooftop team", "Missing translation in \(lang.rawValue)")
            XCTAssertFalse(translated.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, lang.rawValue)
        }
    }

    func testFeedbackItemsUseExclamationBubbleNotMegaphone() throws {
        let viewsRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // RooftopAppTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // RooftopApp
            .appendingPathComponent("Sources/RooftopApp/Views")

        let sheet = try String(contentsOf: viewsRoot.appendingPathComponent("Common/FeedbackAndWhatsNewSheets.swift"), encoding: .utf8)
        XCTAssertTrue(sheet.contains("\"exclamationmark.bubble\""))
        let profile = try String(contentsOf: viewsRoot.appendingPathComponent("Profile/ProfileView.swift"), encoding: .utf8)
        XCTAssertTrue(profile.contains("\"exclamationmark.bubble.fill\""))
        XCTAssertFalse(profile.contains("\"megaphone.fill\""))
    }
}
