import Foundation
import RooftopWidgetShared
import UIKit
#if canImport(ActivityKit)
import ActivityKit

@MainActor
public final class VoiceLiveActivityManager {
    public static let shared = VoiceLiveActivityManager()

    private var activityBox: Any?

    private var hasHostAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension == "app"
    }

    /// Live Activities are unsupported on iPadOS 16 and Mac-hosted iOS apps, and unnecessary in iPhone-compat mode on iPad.
    public static func supportsLiveActivities(isPad: Bool, isMacApp: Bool, osMajorVersion: Int) -> Bool {
        if isMacApp { return false }
        if isPad && osMajorVersion < 17 { return false }
        return true
    }

    private init() {}

    public func sync(session: ActiveVoiceSession?, participantCount: Int, speakingCount: Int) {
        guard hasHostAppBundle else { return }
        guard #available(iOS 16.2, *) else { return }
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let isMac = ProcessInfo.processInfo.isiOSAppOnMac
        let osMajor = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        guard Self.supportsLiveActivities(isPad: isPad, isMacApp: isMac, osMajorVersion: osMajor) else { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

        guard let session else {
            endAll()
            return
        }

        let state = RooftopVoiceActivityAttributes.ContentState(
            muted: session.muted,
            deafened: session.deafened,
            e2eeActive: session.e2eeStatus == .active,
            participantCount: max(1, participantCount),
            speakingCount: speakingCount
        )

        if let current = activityBox as? Activity<RooftopVoiceActivityAttributes>,
           current.attributes.roomLabel == session.label,
           current.attributes.serverName == session.serverName {
            Task {
                await current.update(ActivityContent(state: state, staleDate: nil))
            }
            return
        }

        endAll()
        let attrs = RooftopVoiceActivityAttributes(
            roomLabel: session.label,
            serverName: session.serverName,
            startedAt: session.startedAt
        )
        if let started = try? Activity<RooftopVoiceActivityAttributes>.request(
            attributes: attrs,
            content: ActivityContent(state: state, staleDate: nil),
            pushType: nil
        ) {
            activityBox = started
        }
    }

    public func endAll() {
        guard #available(iOS 16.2, *) else { return }
        if let current = activityBox as? Activity<RooftopVoiceActivityAttributes> {
            activityBox = nil
            Task {
                await current.end(nil, dismissalPolicy: .immediate)
            }
        }
        for stray in Activity<RooftopVoiceActivityAttributes>.activities {
            Task {
                await stray.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
}
#else
@MainActor
public final class VoiceLiveActivityManager {
    public static let shared = VoiceLiveActivityManager()
    private init() {}
    public func sync(session: ActiveVoiceSession?, participantCount: Int, speakingCount: Int) {}
    public func endAll() {}
}
#endif
