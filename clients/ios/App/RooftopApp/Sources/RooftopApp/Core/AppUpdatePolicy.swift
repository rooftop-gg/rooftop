import Foundation
import UIKit

/// How the running iOS binary was distributed: App Store users update via the App Store,
/// while TestFlight and Debug builds never show App Store update prompts.
public enum AppDistributionChannel: Equatable, Sendable {
    case appStore
    case testFlight
    case debug

    public static func detect(bundle: Bundle = .main) -> AppDistributionChannel {
        #if DEBUG
        return .debug
        #else
        if bundle.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" {
            return .testFlight
        }
        return .appStore
        #endif
    }
}

/// Live store version metadata served by `rooftop.gg/version.json?v=2`.
public struct StoreVersionInfo: Equatable, Sendable {
    public let latest: Int
    public let releasedAt: Date?
    public let minSupported: Int

    public init(latest: Int, releasedAt: Date?, minSupported: Int) {
        self.latest = latest
        self.releasedAt = releasedAt
        self.minSupported = minSupported
    }
}

/// Evaluated update UI decisions for the running app at a point in time.
public struct AppUpdateStatus: Equatable, Sendable {
    public let currentVersion: Int
    public let latestVersion: Int
    public let releasedAt: Date?
    public let minSupported: Int
    public let hasUpdate: Bool
    public let showSoftBanner: Bool
    public let requiresBlockingUpdate: Bool
    public let showFeedbackHint: Bool

    public static let none = AppUpdateStatus(
        currentVersion: 0,
        latestVersion: 0,
        releasedAt: nil,
        minSupported: 0,
        hasUpdate: false,
        showSoftBanner: false,
        requiresBlockingUpdate: false,
        showFeedbackHint: false
    )
}

/// SOTA 2026 mobile update policy:
/// - Let iOS automatic updates work silently for 24 h from the first time this install became outdated
///   (never reset the clock when rapid releases ship back-to-back).
/// - Never nag more than once every 3 days when dismissed.
/// - Never show a banner or blocking screen during an active voice call or incoming ring.
/// - Never prompt TestFlight or Debug builds to open the App Store.
/// - Always show an immediate non-blocking update hint inside the Feedback sheet when outdated.
/// - Fail open on any network/parsing error; never allow a blocking floor above the live store version.
public enum AppUpdatePolicy {
    public static let gracePeriodSeconds: TimeInterval = 24 * 3600
    public static let dismissCooldownSeconds: TimeInterval = 3 * 24 * 3600
    public static let checkIntervalSeconds: TimeInterval = 6 * 3600
    public static let feedbackCheckIntervalSeconds: TimeInterval = 15 * 60
    public static let appStoreDeepLink = URL(string: "itms-apps://apps.apple.com/app/id6841462388")!
    public static let appStoreWebURL = URL(string: "https://apps.apple.com/app/id6841462388")!

    public static func parseVersionInteger(_ raw: String) -> Int {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let head = trimmed.split(separator: ".").first,
              let value = Int(head), value > 0 else {
            return 0
        }
        return value
    }

    public static func evaluate(
        currentVersion: Int,
        channel: AppDistributionChannel,
        remote: StoreVersionInfo?,
        now: Date,
        isInVoiceOrCall: Bool,
        lastDismissedAt: Date?,
        firstSeenLatestVersion: Int,
        firstSeenLatestAt: Date?
    ) -> AppUpdateStatus {
        guard channel == .appStore, currentVersion > 0, let remote, remote.latest > 0 else {
            return .none
        }
        let hasUpdate = remote.latest > currentVersion
        let safeMin = (remote.minSupported > 0 && remote.minSupported <= remote.latest) ? remote.minSupported : 0
        let isEmergency = safeMin > 0 && currentVersion < safeMin
        let requiresBlockingUpdate = isEmergency && !isInVoiceOrCall

        let validFirstSeen: Date? = (firstSeenLatestVersion > currentVersion) ? firstSeenLatestAt : nil
        let effectiveReleasedAt: Date?
        switch (remote.releasedAt, validFirstSeen) {
        case let (released?, seen?):
            effectiveReleasedAt = min(released, seen)
        case let (released?, nil):
            effectiveReleasedAt = released
        case let (nil, seen?):
            effectiveReleasedAt = seen
        case (nil, nil):
            effectiveReleasedAt = nil
        }

        let graceElapsed: Bool
        if let released = effectiveReleasedAt {
            graceElapsed = now.timeIntervalSince(released) >= gracePeriodSeconds
        } else {
            graceElapsed = false
        }

        let cooldownElapsed: Bool
        if let dismissed = lastDismissedAt {
            cooldownElapsed = now.timeIntervalSince(dismissed) >= dismissCooldownSeconds
        } else {
            cooldownElapsed = true
        }

        let showSoftBanner = hasUpdate
            && !requiresBlockingUpdate
            && !isInVoiceOrCall
            && graceElapsed
            && cooldownElapsed

        return AppUpdateStatus(
            currentVersion: currentVersion,
            latestVersion: remote.latest,
            releasedAt: effectiveReleasedAt,
            minSupported: safeMin,
            hasUpdate: hasUpdate,
            showSoftBanner: showSoftBanner,
            requiresBlockingUpdate: requiresBlockingUpdate,
            showFeedbackHint: hasUpdate
        )
    }

    private struct RawVersionEnvelope: Decodable {
        struct Platform: Decodable {
            let latest: Int
            let releasedAt: String?
            let minSupported: Int?
        }
        let ios: Platform?
    }

    public static func parseISODate(_ raw: String?) -> Date? {
        guard let str = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !str.isEmpty else {
            return nil
        }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFrac.date(from: str) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: str)
    }

    public static func parseVersionPayload(_ data: Data) -> StoreVersionInfo? {
        guard let decoded = try? JSONDecoder().decode(RawVersionEnvelope.self, from: data),
              let ios = decoded.ios,
              ios.latest > 0 else {
            return nil
        }
        let minFloor = max(0, ios.minSupported ?? 0)
        return StoreVersionInfo(
            latest: ios.latest,
            releasedAt: parseISODate(ios.releasedAt),
            minSupported: minFloor <= ios.latest ? minFloor : 0
        )
    }

    public static func fetchLatest(
        siteURL: String = RooftopConfig.siteURL,
        session: URLSession = .shared
    ) async -> StoreVersionInfo? {
        let base = siteURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/app/store-versions.json") else { return nil }
        var req = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 8)
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse,
              (200...299).contains(http.statusCode) else {
            return nil
        }
        return parseVersionPayload(data)
    }

    @MainActor
    public static func openAppStore() {
        let app = UIApplication.shared
        app.open(appStoreDeepLink, options: [:]) { opened in
            if !opened {
                app.open(appStoreWebURL, options: [:], completionHandler: nil)
            }
        }
    }
}
