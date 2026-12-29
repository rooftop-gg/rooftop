import Foundation
#if canImport(WidgetKit)
import WidgetKit
#endif
#if canImport(ActivityKit)
import ActivityKit
#endif

public enum RooftopWidgetGroup {
    public static let appGroupID = "group.gg.rooftop.Rooftop"
}

public struct WidgetFriendSummary: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let status: String
    public let colorHex: String?
    public let roomLabel: String?

    public init(id: String, name: String, status: String, colorHex: String? = nil, roomLabel: String? = nil) {
        self.id = id
        self.name = name
        self.status = status
        self.colorHex = colorHex
        self.roomLabel = roomLabel
    }
}

public struct WidgetLiveRoomSummary: Codable, Identifiable, Equatable, Sendable {
    public var id: String { "\(serverSlug):\(channelId)" }
    public let serverSlug: String
    public let serverName: String
    public let channelId: String
    public let channelName: String
    public let memberNames: [String]

    public init(serverSlug: String, serverName: String, channelId: String, channelName: String, memberNames: [String]) {
        self.serverSlug = serverSlug
        self.serverName = serverName
        self.channelId = channelId
        self.channelName = channelName
        self.memberNames = memberNames
    }
}

/// Lightweight, zero-secret snapshot shared between Rooftop iOS and its native WidgetKit extension via App Group `group.gg.rooftop.Rooftop`.
public struct RooftopWidgetSnapshot: Codable, Equatable, Sendable {
    public let signedIn: Bool
    public let myName: String
    public let unreadCount: Int
    public let onlineFriends: [WidgetFriendSummary]
    public let liveRooms: [WidgetLiveRoomSummary]
    public let updatedAt: Date

    public init(
        signedIn: Bool = false,
        myName: String = "",
        unreadCount: Int = 0,
        onlineFriends: [WidgetFriendSummary] = [],
        liveRooms: [WidgetLiveRoomSummary] = [],
        updatedAt: Date = Date()
    ) {
        self.signedIn = signedIn
        self.myName = myName
        self.unreadCount = unreadCount
        self.onlineFriends = onlineFriends
        self.liveRooms = liveRooms
        self.updatedAt = updatedAt
    }
}

public enum WidgetSnapshotStore {
    private static let key = "rooftop.widget.snapshot.v1"

    private static var hasHostAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension == "app"
    }

    public static func save(_ snapshot: RooftopWidgetSnapshot, suiteName: String = RooftopWidgetGroup.appGroupID) {
        guard let defaults = UserDefaults(suiteName: suiteName),
              let data = try? JSONEncoder().encode(snapshot) else { return }
        defaults.set(data, forKey: key)
        #if canImport(WidgetKit)
        if hasHostAppBundle {
            WidgetCenter.shared.reloadAllTimelines()
        }
        #endif
    }

    public static func load(suiteName: String = RooftopWidgetGroup.appGroupID) -> RooftopWidgetSnapshot {
        guard let defaults = UserDefaults(suiteName: suiteName),
              let data = defaults.data(forKey: key),
              let decoded = try? JSONDecoder().decode(RooftopWidgetSnapshot.self, from: data) else {
            return RooftopWidgetSnapshot()
        }
        return decoded
    }

    private static let languageKey = "rooftop.widget.lang.v1"

    public static func language(suiteName: String = RooftopWidgetGroup.appGroupID) -> RooftopLang? {
        RooftopLang.parse(UserDefaults(suiteName: suiteName)?.string(forKey: languageKey))
    }

    /// The language of the app, for the widgets. Kept when an account leaves: it is the phone's, not the account's.
    public static func saveLanguage(_ lang: RooftopLang, suiteName: String = RooftopWidgetGroup.appGroupID) {
        guard language(suiteName: suiteName) != lang, let defaults = UserDefaults(suiteName: suiteName) else { return }
        defaults.set(lang.rawValue, forKey: languageKey)
        #if canImport(WidgetKit)
        if hasHostAppBundle {
            WidgetCenter.shared.reloadAllTimelines()
        }
        #endif
    }

    public static func clear(suiteName: String = RooftopWidgetGroup.appGroupID) {
        guard let defaults = UserDefaults(suiteName: suiteName) else { return }
        defaults.removeObject(forKey: key)
        #if canImport(WidgetKit)
        if hasHostAppBundle {
            WidgetCenter.shared.reloadAllTimelines()
        }
        #endif
    }

    private static let voiceAuthKey = "rooftop.widget.voice_auth.v1"

    /// Per-install random secret stored exclusively in the private App Group container so the host app
    /// can distinguish taps from its own WidgetKit extension from untrusted external `rooftop://` URLs.
    public static func widgetVoiceToken(suiteName: String = RooftopWidgetGroup.appGroupID) -> String? {
        guard let defaults = UserDefaults(suiteName: suiteName) else { return nil }
        if let existing = defaults.string(forKey: voiceAuthKey), existing.count == 32 {
            return existing
        }
        let created = (UUID().uuidString + UUID().uuidString)
            .replacingOccurrences(of: "-", with: "")
            .prefix(32)
            .lowercased()
        let token = String(created)
        defaults.set(token, forKey: voiceAuthKey)
        return token
    }

    public static func isTrustedWidgetVoiceToken(_ provided: String?, suiteName: String = RooftopWidgetGroup.appGroupID) -> Bool {
        guard let provided, provided.count == 32,
              let expected = UserDefaults(suiteName: suiteName)?.string(forKey: voiceAuthKey),
              expected.count == 32 else { return false }
        var diff: UInt8 = 0
        for (a, b) in zip(provided.utf8, expected.utf8) {
            diff |= a ^ b
        }
        return diff == 0
    }
}

#if canImport(ActivityKit)
/// Shared ActivityKit attributes for Dynamic Island & Lock Screen Live Activity during active Rooftop voice calls.
@available(iOS 16.2, *)
public struct RooftopVoiceActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var muted: Bool
        public var deafened: Bool
        public var e2eeActive: Bool
        public var participantCount: Int
        public var speakingCount: Int

        public init(muted: Bool, deafened: Bool, e2eeActive: Bool, participantCount: Int, speakingCount: Int) {
            self.muted = muted
            self.deafened = deafened
            self.e2eeActive = e2eeActive
            self.participantCount = participantCount
            self.speakingCount = speakingCount
        }
    }

    public let roomLabel: String
    public let serverName: String
    public let startedAt: Date

    public init(roomLabel: String, serverName: String, startedAt: Date) {
        self.roomLabel = roomLabel
        self.serverName = serverName
        self.startedAt = startedAt
    }
}
#endif
