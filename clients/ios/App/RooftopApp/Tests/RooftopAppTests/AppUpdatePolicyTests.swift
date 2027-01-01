import Foundation
import XCTest
@testable import RooftopApp

final class AppUpdatePolicyTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_798_700_000)

    func testRecentReleaseWaitsGracePeriodButShowsFeedbackHintImmediately() {
        let remote = StoreVersionInfo(
            latest: 3948,
            releasedAt: t0.addingTimeInterval(-12 * 3600),
            minSupported: 0
        )
        let status = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 3948,
            firstSeenLatestAt: t0
        )
        XCTAssertTrue(status.hasUpdate)
        XCTAssertFalse(status.showSoftBanner, "Must wait 24 h so iOS auto-update runs silently")
        XCTAssertFalse(status.requiresBlockingUpdate)
        XCTAssertTrue(status.showFeedbackHint, "Feedback sheet must warn immediately on outdated builds")
    }

    func testStaleReleaseShowsSoftBannerAfterGracePeriod() {
        let remote = StoreVersionInfo(
            latest: 3948,
            releasedAt: t0.addingTimeInterval(-AppUpdatePolicy.gracePeriodSeconds - 60),
            minSupported: 0
        )
        let status = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 0,
            firstSeenLatestAt: nil
        )
        XCTAssertTrue(status.showSoftBanner)
        XCTAssertTrue(status.showFeedbackHint)
        XCTAssertFalse(status.requiresBlockingUpdate)
    }

    func testRapidReleasesNeverResetOutdatedGraceTimer() {
        // User on 3916 first saw 3948 30 hours ago; 3982 just shipped 2 hours ago.
        let remote = StoreVersionInfo(
            latest: 3982,
            releasedAt: t0.addingTimeInterval(-2 * 3600),
            minSupported: 0
        )
        let status = AppUpdatePolicy.evaluate(
            currentVersion: 3916,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 3948,
            firstSeenLatestAt: t0.addingTimeInterval(-30 * 3600)
        )
        XCTAssertTrue(status.showSoftBanner, "Rapid releases must not starve outdated installs from seeing the update banner")
    }

    func testDismissalEnforcesCooldownAcrossNewerVersions() {
        let remote = StoreVersionInfo(
            latest: 3960,
            releasedAt: t0.addingTimeInterval(-8 * 24 * 3600),
            minSupported: 0
        )
        let recentlyDismissed = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: t0.addingTimeInterval(-2 * 24 * 3600),
            firstSeenLatestVersion: 0,
            firstSeenLatestAt: nil
        )
        XCTAssertFalse(recentlyDismissed.showSoftBanner, "Must not re-prompt before cooldown expires")
        XCTAssertTrue(recentlyDismissed.showFeedbackHint, "Feedback hint stays visible despite banner dismiss")

        let cooldownOver = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: t0.addingTimeInterval(-AppUpdatePolicy.dismissCooldownSeconds - 1),
            firstSeenLatestVersion: 0,
            firstSeenLatestAt: nil
        )
        XCTAssertTrue(cooldownOver.showSoftBanner)
    }

    func testActiveVoiceCallSuppressesBothSoftBannerAndEmergencyBlockingGate() {
        let remote = StoreVersionInfo(
            latest: 3948,
            releasedAt: t0.addingTimeInterval(-10 * 24 * 3600),
            minSupported: 3900
        )
        let inCall = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: true,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 0,
            firstSeenLatestAt: nil
        )
        XCTAssertFalse(inCall.showSoftBanner)
        XCTAssertFalse(inCall.requiresBlockingUpdate, "Never interrupt an active voice call")

        let outOfCall = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 0,
            firstSeenLatestAt: nil
        )
        XCTAssertTrue(outOfCall.requiresBlockingUpdate)
        XCTAssertFalse(outOfCall.showSoftBanner)
    }

    func testTestFlightAndDebugNeverShowAppStorePrompts() {
        let remote = StoreVersionInfo(
            latest: 3948,
            releasedAt: t0.addingTimeInterval(-10 * 24 * 3600),
            minSupported: 3900
        )
        for channel in [AppDistributionChannel.testFlight, .debug] {
            let status = AppUpdatePolicy.evaluate(
                currentVersion: 3875,
                channel: channel,
                remote: remote,
                now: t0,
                isInVoiceOrCall: false,
                lastDismissedAt: nil,
                firstSeenLatestVersion: 0,
                firstSeenLatestAt: nil
            )
            XCTAssertFalse(status.hasUpdate)
            XCTAssertFalse(status.showSoftBanner)
            XCTAssertFalse(status.requiresBlockingUpdate)
            XCTAssertFalse(status.showFeedbackHint)
        }
    }

    func testMisconfiguredMinSupportedAboveLatestNeverLocksUsersOut() {
        let remote = StoreVersionInfo(
            latest: 3948,
            releasedAt: t0.addingTimeInterval(-1 * 24 * 3600),
            minSupported: 4000
        )
        let status = AppUpdatePolicy.evaluate(
            currentVersion: 3948,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 0,
            firstSeenLatestAt: nil
        )
        XCTAssertFalse(status.requiresBlockingUpdate)
        XCTAssertFalse(status.hasUpdate)
    }

    func testMissingReleasedAtFallsBackToFirstSeenTimestamp() {
        let remote = StoreVersionInfo(latest: 3948, releasedAt: nil, minSupported: 0)
        let fresh = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 3948,
            firstSeenLatestAt: t0.addingTimeInterval(-12 * 3600)
        )
        XCTAssertFalse(fresh.showSoftBanner)

        let aged = AppUpdatePolicy.evaluate(
            currentVersion: 3875,
            channel: .appStore,
            remote: remote,
            now: t0,
            isInVoiceOrCall: false,
            lastDismissedAt: nil,
            firstSeenLatestVersion: 3948,
            firstSeenLatestAt: t0.addingTimeInterval(-6 * 24 * 3600)
        )
        XCTAssertTrue(aged.showSoftBanner)
    }

    func testPayloadDecodingHandlesFractionalAndPlainISODatesAndFailsOpen() {
        let frac = Data("""
        {"ios":{"latest":3948,"releasedAt":"2026-12-31T05:23:42.000Z","minSupported":3900},"android":{"latest":3948,"releasedAt":null,"minSupported":0}}
        """.utf8)
        let parsed = AppUpdatePolicy.parseVersionPayload(frac)
        XCTAssertEqual(parsed?.latest, 3948)
        XCTAssertEqual(parsed?.minSupported, 3900)
        XCTAssertNotNil(parsed?.releasedAt)

        let clamped = Data("""
        {"ios":{"latest":3948,"releasedAt":"2026-12-31T05:23:42Z","minSupported":4500}}
        """.utf8)
        let parsedClamped = AppUpdatePolicy.parseVersionPayload(clamped)
        XCTAssertEqual(parsedClamped?.latest, 3948)
        XCTAssertEqual(parsedClamped?.minSupported, 0)
        XCTAssertNotNil(parsedClamped?.releasedAt)

        XCTAssertNil(AppUpdatePolicy.parseVersionPayload(Data("not json".utf8)))
        XCTAssertNil(AppUpdatePolicy.parseVersionPayload(Data("{\"ios\":null}".utf8)))
    }
}
