import CryptoKit
import UserNotifications
import XCTest
@testable import RooftopApp

/// iOS ends the app when a notification is answered from another thread than the main one.
final class NotificationAnswerTests: XCTestCase {
    /// Gives the system's own classes, which nobody else may make, what they read of themselves.
    private final class Made: NSKeyedArchiver {
        private var values: [String: Any] = [:]
        static func of(_ values: [String: Any]) -> Made {
            let made = Made(requiringSecureCoding: false)
            made.values = values
            return made
        }
        override func decodeObject(forKey key: String) -> Any? { values[key] }
        override func decodeInteger(forKey key: String) -> Int { 0 }
        override func decodeInt64(forKey key: String) -> Int64 { 0 }
        override func decodeBool(forKey key: String) -> Bool { false }
        override func containsValue(forKey key: String) -> Bool { values[key] != nil }
    }

    private func notification() throws -> UNNotification {
        let content = UNMutableNotificationContent()
        content.userInfo = ["key": "r:nobody"]
        let request = UNNotificationRequest(identifier: "essai", content: content, trigger: nil)
        return try XCTUnwrap(UNNotification(coder: Made.of(["request": request, "date": Date()])))
    }

    /// Never read by the app, which only hands it over.
    private let center = unsafeBitCast(NSObject(), to: UNUserNotificationCenter.self)

    @MainActor
    func testTouchingANotificationIsAnsweredOnTheMainThread() async throws {
        let touched = try XCTUnwrap(UNNotificationResponse(coder: Made.of([
            "notification": try notification(), "actionIdentifier": UNNotificationDefaultActionIdentifier,
        ])))
        let delegate: UNUserNotificationCenterDelegate = PushManager.shared
        let answered = expectation(description: "answered")
        delegate.userNotificationCenter?(center, didReceive: touched) {
            XCTAssertTrue(Thread.isMainThread)
            answered.fulfill()
        }
        await fulfillment(of: [answered], timeout: 5)
    }

    @MainActor
    func testANotificationThatComesWhileTheAppIsOpenIsAnsweredOnTheMainThread() async throws {
        let delegate: UNUserNotificationCenterDelegate = PushManager.shared
        let answered = expectation(description: "answered")
        delegate.userNotificationCenter?(center, willPresent: try notification()) { shown in
            XCTAssertTrue(Thread.isMainThread)
            XCTAssertEqual(shown, [.banner, .sound, .list])
            answered.fulfill()
        }
        await fulfillment(of: [answered], timeout: 5)
    }

    func testSilentClearPushDecryptsKeysAndRejectsWrongKey() throws {
        let keyData = Data((0..<32).map { UInt8($0 + 3) })
        let wrongKey = Data((0..<32).map { UInt8($0 + 7) })
        let payload = Data(#"{"clear":["dm:ada-id","room:ch1:https://hub.rooftop.gg","space:https://hub.rooftop.gg"]}"#.utf8)
        let sealed = try AES.GCM.seal(payload, using: SymmetricKey(data: keyData))
        let combined = try XCTUnwrap(sealed.combined).base64EncodedString()

        let keys = PushManager.decryptSilentClearKeys(from: ["x": combined], keyData: keyData)
        XCTAssertEqual(keys, ["dm:ada-id", "room:ch1:https://hub.rooftop.gg", "space:https://hub.rooftop.gg"])
        XCTAssertNil(PushManager.decryptSilentClearKeys(from: ["x": combined], keyData: wrongKey))
        XCTAssertNil(PushManager.decryptSilentClearKeys(from: ["c": combined], keyData: keyData))
    }

    func testNotificationMatchesClearKeyCoversDmRoomMentionAndWholeSpace() {
        XCTAssertTrue(PushManager.notificationMatchesClearKey(
            thread: "dm:ada-id",
            rawKey: "dm:ada-id",
            clearKey: "dm:ada-id"
        ))
        XCTAssertFalse(PushManager.notificationMatchesClearKey(
            thread: "dm:bob-id",
            rawKey: "dm:bob-id",
            clearKey: "dm:ada-id"
        ))
        // Mention notifications carry `tag:<ch>:<msgId>:<base>` in userInfo["key"] and `tag:<ch>:<base>` in threadIdentifier.
        XCTAssertTrue(PushManager.notificationMatchesClearKey(
            thread: "tag:ch1:https://hub.rooftop.gg",
            rawKey: "tag:ch1:991:https://hub.rooftop.gg",
            clearKey: "tag:ch1:https://hub.rooftop.gg"
        ))
        XCTAssertTrue(PushManager.notificationMatchesClearKey(
            thread: "",
            rawKey: "tag:ch1:991:https://hub.rooftop.gg",
            clearKey: "tag:ch1:https://hub.rooftop.gg"
        ))
        XCTAssertTrue(PushManager.notificationMatchesClearKey(
            thread: "room:ch1:https://hub.rooftop.gg",
            rawKey: "room:ch1:https://hub.rooftop.gg",
            clearKey: "space:https://hub.rooftop.gg/"
        ))
        XCTAssertFalse(PushManager.notificationMatchesClearKey(
            thread: "room:ch1:https://other.rooftop.gg",
            rawKey: "room:ch1:https://other.rooftop.gg",
            clearKey: "space:https://hub.rooftop.gg"
        ))
    }

    func testServerUnreadCountExcludesMutedSpaces() {
        let hub = SpaceEntry(slug: "hub", name: "Rooftop", kind: "mine", unread: 12, mentions: 1)
        let guild = SpaceEntry(slug: "guild", name: "Guild", kind: "mine", unread: 9, mentions: 0)
        let activeReads = ["ch1": ChannelRead(channel: "ch1", upTo: 10, unread: 3, tagged: 0)]
        XCTAssertEqual(
            AppModel.totalServerUnreadCount(
                spaces: [hub, guild],
                activeSlug: "hub",
                channelReads: activeReads,
                serverConnected: true,
                isSpaceMuted: { $0.caseInsensitiveCompare("guild") == .orderedSame }
            ),
            3
        )
        XCTAssertEqual(
            AppModel.totalServerUnreadCount(
                spaces: [hub, guild],
                activeSlug: "hub",
                channelReads: activeReads,
                serverConnected: true,
                isSpaceMuted: { _ in true }
            ),
            0
        )
    }

    func testVoiceAndDmWizzRespectRightsSanctionsAndCooldown() throws {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let session = ActiveVoiceSession(
            isHome: false,
            serverURL: "https://guild.rooftop.gg",
            serverName: "Guild",
            targetID: "v1",
            label: "Lobby",
            connected: true,
            muted: false,
            deafened: false,
            cameraEnabled: false,
            serverMuted: false,
            serverDeafened: false,
            e2eeStatus: .active,
            e2eeEpoch: 1,
            privacyCode: "",
            unverifiedPeers: [],
            startedAt: now
        )
        let okRoom = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"v1","name":"Lobby","kind":"voice","position":0,"caps":{"speak":true}}"#.utf8))
        let noSpeakRoom = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"v1","name":"Lobby","kind":"voice","position":0,"caps":{"speak":false}}"#.utf8))
        let lockedRoom = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"v1","name":"Lobby","kind":"voice","position":0,"micLocked":true}"#.utf8))
        let pausedRoom = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"v1","name":"Lobby","kind":"voice","position":0,"pauses":{"m1":1700000060000}}"#.utf8))
        let textRoom = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"v1","name":"general","kind":"text","position":0}"#.utf8))
        var info = ServerInfo(name: "Guild")
        info.afkChannelId = "v-afk"

        XCTAssertTrue(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [okRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        // 10s cooldown blocks repeat shake
        XCTAssertFalse(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [okRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: now.addingTimeInterval(5), now: now))
        // Missing speak permission, micLocked, paused, text room, or serverMuted all refuse
        XCTAssertFalse(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [noSpeakRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        XCTAssertFalse(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [lockedRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        XCTAssertFalse(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [pausedRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        XCTAssertFalse(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [textRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        // Another server on screen says nothing of this call, even with a room of the same id.
        for room in [noSpeakRoom, lockedRoom, textRoom] {
            XCTAssertTrue(AppModel.canVoiceWizz(session: session, activeServerURL: "https://other.rooftop.gg", channels: [room], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        }
        // The call's own server no longer has its room.
        XCTAssertFalse(AppModel.canVoiceWizz(session: session, activeServerURL: "https://guild.rooftop.gg", channels: [], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))
        var silenced = session
        silenced.serverMuted = true
        XCTAssertFalse(AppModel.canVoiceWizz(session: silenced, activeServerURL: "https://guild.rooftop.gg", channels: [okRoom], serverInfo: info, myMemberID: "m1", homeConnected: true, friends: [], groups: [], cooldownUntil: nil, now: now))

        // DM wizz checks online, non-busy, non-support, and cooldown
        let ada = try JSONDecoder().decode(Person.self, from: Data(#"{"id":"f1","name":"Ada","online":true,"status":"online","unread":0,"lastAt":0}"#.utf8))
        let busy = try JSONDecoder().decode(Person.self, from: Data(#"{"id":"f2","name":"Bob","online":true,"status":"busy","unread":0,"lastAt":0}"#.utf8))
        let off = try JSONDecoder().decode(Person.self, from: Data(#"{"id":"f3","name":"Cam","online":false,"unread":0,"lastAt":0}"#.utf8))
        XCTAssertTrue(AppModel.canDmWizz(targetID: "f1", homeConnected: true, friends: [ada, busy, off], groups: [], cooldownUntil: nil, now: now))
        XCTAssertFalse(AppModel.canDmWizz(targetID: "f1", homeConnected: true, friends: [ada, busy, off], groups: [], cooldownUntil: now.addingTimeInterval(3), now: now))
        XCTAssertFalse(AppModel.canDmWizz(targetID: "f2", homeConnected: true, friends: [ada, busy, off], groups: [], cooldownUntil: nil, now: now))
        XCTAssertFalse(AppModel.canDmWizz(targetID: "f3", homeConnected: true, friends: [ada, busy, off], groups: [], cooldownUntil: nil, now: now))
    }

    func testIosPreOssSecurityHardeningGuards() throws {
        // Walk up from this test file to clients/ios/App/
        let iosAppDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // RooftopAppTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // RooftopApp
            .deletingLastPathComponent() // App

        let releaseEnt = try String(contentsOf: iosAppDir.appendingPathComponent("App/AppRelease.entitlements"), encoding: .utf8)
        XCTAssertTrue(releaseEnt.contains("<string>production</string>"), "Release entitlements must use production aps-environment")

        let appPlist = try String(contentsOf: iosAppDir.appendingPathComponent("App/Info.plist"), encoding: .utf8)
        XCTAssertTrue(appPlist.contains("ITSAppUsesNonExemptEncryption"), "App Info.plist must explicitly declare ITSAppUsesNonExemptEncryption")
        if appPlist.range(of: "<key>ITSAppUsesNonExemptEncryption</key>\\s*<true/>", options: .regularExpression) != nil {
            XCTAssertTrue(appPlist.contains("ITSEncryptionExportComplianceCode"), "Setting ITSAppUsesNonExemptEncryption = true requires ITSEncryptionExportComplianceCode (prevents Apple altool error 90592)")
        }
        XCTAssertTrue(appPlist.contains("AppIdentifierPrefix"), "App Info.plist must expose AppIdentifierPrefix")

        let notifySrc = try String(contentsOf: iosAppDir.appendingPathComponent("Notify/NotificationService.swift"), encoding: .utf8)
        XCTAssertFalse(notifySrc.contains("new.rooftop.gg"), "NotificationService must not hardcode new.rooftop.gg")
        XCTAssertTrue(notifySrc.contains("PushKey.readFrontURL"), "NotificationService must resolve avatar origin via PushKey.readFrontURL")

        let pushKeySrc = try String(contentsOf: iosAppDir.appendingPathComponent("App/PushKey.swift"), encoding: .utf8)
        XCTAssertFalse(pushKeySrc.contains("VP9U3RSL2K"), "PushKey must not hardcode Apple Team ID")
        XCTAssertTrue(pushKeySrc.contains("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly"), "PushKey must use ThisDeviceOnly Keychain accessibility")

        let pushMgrSrc = try String(contentsOf: iosAppDir.appendingPathComponent("RooftopApp/Sources/RooftopApp/Core/PushManager.swift"), encoding: .utf8)
        XCTAssertFalse(pushMgrSrc.contains("VP9U3RSL2K"), "PushManager must not hardcode Apple Team ID")
        XCTAssertTrue(pushMgrSrc.contains("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly"), "PushManager must use ThisDeviceOnly Keychain accessibility")
    }
}
