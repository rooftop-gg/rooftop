import CryptoKit
import Foundation
import PushKit
import Security
import UIKit
import UserNotifications

public enum RooftopEvents {
    public static let openURL = Notification.Name("gg.rooftop.openURL")
    public static let deviceDidShake = Notification.Name("gg.rooftop.deviceDidShake")
}

/// Native APNs + PushKit VoIP manager + interactive notification categories (`QUICK_REPLY`, `MARK_READ`,
/// `ACCEPT_FRIEND`, `DECLINE_FRIEND`) + shared encrypted push key (`$(AppIdentifierPrefix)gg.rooftop.shared`).
@MainActor
public final class PushManager: NSObject, ObservableObject {
    public static let shared = PushManager()

    public static let categoryMessage = "ROOFTOP_MSG"
    public static let categoryFriendAsk = "ROOFTOP_ASK"
    public static let actionQuickReply = "QUICK_REPLY"
    public static let actionMarkRead = "MARK_READ"
    public static let actionAcceptFriend = "ACCEPT_FRIEND"
    public static let actionDeclineFriend = "DECLINE_FRIEND"

    @Published public private(set) var authStatus: UNAuthorizationStatus = .notDetermined
    @Published public private(set) var deviceTokenHex: String?
    @Published public private(set) var voipTokenHex: String?
    @Published public internal(set) var pendingOpenKey: String?

    /// Key of the currently open conversation (e.g. `dm:<id>` or `room:<chId>`) so foreground banners
    /// stay silent for the active chat while still showing banners for other DMs, mentions, and calls.
    public var activeConversationKey: String?

    public var onTokenUpdated: ((_ token: String, _ keyBase64: String, _ sandbox: Bool, _ voipToken: String?) -> Void)?
    public var onOpenKey: ((String) -> Void)?
    var onQuickReply: ((_ reply: HeldSend) -> Void)?
    public var onMarkRead: ((_ key: String) -> Void)?
    public var onFriendAction: ((_ userID: String, _ accept: Bool) -> Void)?
    public var onReportError: ((String, String) -> Void)? {
        didSet {
            guard let sink = onReportError, !bufferedErrors.isEmpty else { return }
            let pending = bufferedErrors
            bufferedErrors.removeAll()
            for (whereTag, msg) in pending {
                sink(whereTag, msg)
            }
        }
    }

    private var bufferedErrors: [(String, String)] = []
    private var voipRegistry: PKPushRegistry?
    /// The background time asked for each reply on its way, by nonce.
    private var replyTasks: [String: UIBackgroundTaskIdentifier] = [:]

    private var hasHostAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension == "app"
    }

    private override init() {
        super.init()
        guard hasHostAppBundle else { return }
        UNUserNotificationCenter.current().delegate = self
        registerInteractiveCategories()
        setupVoipPushRegistry()
        refreshStatus()
    }

    private func reportError(_ whereTag: String, _ message: String) {
        if let sink = onReportError {
            sink(whereTag, message)
        } else if bufferedErrors.count < 8 {
            bufferedErrors.append((whereTag, message))
        }
    }

    private func registerInteractiveCategories() {
        let lang = Locale.preferredLanguages.first?.lowercased().hasPrefix("fr") == true ? "fr" : "en"
        let replyAction = UNTextInputNotificationAction(
            identifier: Self.actionQuickReply,
            title: lang == "fr" ? "Répondre" : "Reply",
            options: [],
            textInputButtonTitle: lang == "fr" ? "Envoyer" : "Send",
            textInputPlaceholder: lang == "fr" ? "Écrire un message…" : "Write a reply…"
        )
        let markReadAction = UNNotificationAction(
            identifier: Self.actionMarkRead,
            title: lang == "fr" ? "Marquer comme lu" : "Mark as read",
            options: []
        )
        let msgCategory = UNNotificationCategory(
            identifier: Self.categoryMessage,
            actions: [replyAction, markReadAction],
            intentIdentifiers: ["INSendMessageIntent"],
            options: [.customDismissAction]
        )

        let acceptAction = UNNotificationAction(
            identifier: Self.actionAcceptFriend,
            title: lang == "fr" ? "Accepter" : "Accept",
            options: []
        )
        let declineAction = UNNotificationAction(
            identifier: Self.actionDeclineFriend,
            title: lang == "fr" ? "Refuser" : "Decline",
            options: [.destructive]
        )
        let askCategory = UNNotificationCategory(
            identifier: Self.categoryFriendAsk,
            actions: [acceptAction, declineAction],
            intentIdentifiers: [],
            options: []
        )

        UNUserNotificationCenter.current().setNotificationCategories([msgCategory, askCategory])
    }

    private func setupVoipPushRegistry() {
        // CallKit-restricted regions (CN/MIIT) cannot use PushKit VoIP rings.
        guard CallKitManager.shared.callKitEnabled else { return }
        let reg = PKPushRegistry(queue: .main)
        reg.delegate = self
        reg.desiredPushTypes = [.voIP]
        voipRegistry = reg
    }

    public func handleLaunchNotificationResponse(_ response: UNNotificationResponse?) {
        guard let response else { return }
        handleNotificationResponse(response)
    }

    public func refreshStatus() {
        guard hasHostAppBundle else { return }
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let status = settings.authorizationStatus
            Task { @MainActor in
                self.authStatus = status
                if status == .authorized || status == .provisional || status == .ephemeral {
                    UIApplication.shared.registerForRemoteNotifications()
                }
            }
        }
    }

    /// Requests full visible notifications (`.alert, .sound, .badge`) if not determined OR previously stuck
    /// in silent `.provisional` mode from earlier builds so new users actually hear DMs and calls.
    public func requestAuthorizationIfNeeded() {
        guard hasHostAppBundle else { return }
        #if DEBUG
        // Against a test server, the system's question would cover the screen being looked at.
        if ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_SITE_URL"] != nil { return }
        #endif
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            guard settings.authorizationStatus == .notDetermined || settings.authorizationStatus == .provisional else {
                Task { @MainActor in self.refreshStatus() }
                return
            }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
                Task { @MainActor in
                    if let error {
                        self.reportError("ios_push_auth", RooftopErrorScrubber.describeError(error))
                    }
                    self.refreshStatus()
                    if granted { UIApplication.shared.registerForRemoteNotifications() }
                }
            }
        }
    }

    public func requestAuthorization() {
        guard hasHostAppBundle else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            Task { @MainActor in
                if let error {
                    self.reportError("ios_push_auth", RooftopErrorScrubber.describeError(error))
                }
                self.refreshStatus()
                if granted { UIApplication.shared.registerForRemoteNotifications() }
            }
        }
    }

    public func didFailToRegisterForRemoteNotifications(error: Error) {
        guard !RooftopErrorScrubber.isTransientNetwork(error) else { return }
        reportError("ios_push_reg", RooftopErrorScrubber.describeError(error, context: "apns_register"))
    }

    public func didRegisterForRemoteNotifications(deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        deviceTokenHex = hex
        emitTokenUpdateIfReady()
    }

    private func emitTokenUpdateIfReady() {
        guard let hex = deviceTokenHex else { return }
        guard let key = Self.makeOrReadPushKey() else {
            reportError("ios_push_key", "keychain_make_or_read_failed")
            return
        }
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        onTokenUpdated?(hex, key.base64EncodedString(), sandbox, voipTokenHex)
    }

    public func registrationPayload() -> (token: String, keyBase64: String, sandbox: Bool, voipToken: String?)? {
        guard let token = deviceTokenHex, let key = Self.makeOrReadPushKey() else { return nil }
        #if DEBUG
        return (token, key.base64EncodedString(), true, voipTokenHex)
        #else
        return (token, key.base64EncodedString(), false, voipTokenHex)
        #endif
    }

    public func setBadge(_ count: Int) {
        guard hasHostAppBundle else { return }
        let clean = max(0, count)
        UNUserNotificationCenter.current().setBadgeCount(clean) { _ in }
    }

    /// Match a delivered iOS notification's `threadIdentifier` / `userInfo["key"]` against a clear key
    /// (`dm:<id>`, `room:<ch>:<base>`, `tag:<ch>:<base>`, `space:<base>`, or prefix keys ending in `:`).
    nonisolated public static func notificationMatchesClearKey(thread: String, rawKey: String, clearKey: String) -> Bool {
        let clean = clearKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return false }
        if clean.hasPrefix("space:") {
            let base = String(clean.dropFirst(6)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard !base.isEmpty else { return false }
            let suffix = ":\(base)"
            let matchThread = (thread.hasPrefix("room:") || thread.hasPrefix("tag:")) && thread.hasSuffix(suffix)
            let matchRaw = (rawKey.hasPrefix("room:") || rawKey.hasPrefix("tag:")) && rawKey.hasSuffix(suffix)
            return matchThread || matchRaw
        }
        if clean.hasPrefix("tag:") && !clean.hasSuffix(":") {
            let parts = clean.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
            if parts.count == 3 && !parts[1].isEmpty && !parts[2].isEmpty {
                let chPrefix = "tag:\(parts[1]):"
                let baseSuffix = ":\(String(parts[2]).trimmingCharacters(in: CharacterSet(charactersIn: "/")))"
                if thread == clean || rawKey == clean { return true }
                if rawKey.hasPrefix(chPrefix) && rawKey.hasSuffix(baseSuffix) { return true }
                return false
            }
        }
        let prefix = clean.hasSuffix(":") ? clean : "\(clean):"
        return thread == clean || rawKey == clean || thread.hasPrefix(prefix) || rawKey.hasPrefix(prefix)
    }

    public func clearNotifications(matchingKey key: String) {
        clearNotifications(matchingKeys: [key])
    }

    public func clearNotifications(matchingKeys keys: [String], completion: (() -> Void)? = nil) {
        let cleanKeys = keys.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard hasHostAppBundle, !cleanKeys.isEmpty else {
            completion?()
            return
        }
        UNUserNotificationCenter.current().getDeliveredNotifications { shown in
            let ids = shown.filter { notif in
                let thread = notif.request.content.threadIdentifier
                let rawKey = notif.request.content.userInfo["key"] as? String ?? ""
                return cleanKeys.contains { Self.notificationMatchesClearKey(thread: thread, rawKey: rawKey, clearKey: $0) }
            }.map { $0.request.identifier }
            if !ids.isEmpty {
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
            }
            if let completion {
                DispatchQueue.main.async { completion() }
            }
        }
    }

    public func clearNotificationsForServer(baseURL: String) {
        let clean = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !clean.isEmpty else { return }
        clearNotifications(matchingKeys: ["space:\(clean)"])
    }

    private struct SilentClearBox: Decodable {
        let clear: [String]
    }

    /// Decrypt an encrypted cross-device silent clear push (`userInfo["x"]` -> `{ "clear": [...] }`).
    nonisolated public static func decryptSilentClearKeys(from userInfo: [AnyHashable: Any], keyData: Data? = nil) -> [String]? {
        guard let sealed = userInfo["x"] as? String,
              let all = Data(base64Encoded: sealed),
              let key = keyData ?? makeOrReadPushKey(),
              let box = try? AES.GCM.SealedBox(combined: all),
              let open = try? AES.GCM.open(box, using: SymmetricKey(data: key)),
              let payload = try? JSONDecoder().decode(SilentClearBox.self, from: open) else {
            return nil
        }
        return payload.clear.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    }

    /// Handles silent background APNs clear pushes (`content-available: 1` + sealed `x` payload)
    /// so notifications already read on PC/Web disappear from Notification Center while the app is suspended.
    public func handleSilentRemoteNotification(_ userInfo: [AnyHashable: Any], completion: @escaping (UIBackgroundFetchResult) -> Void) {
        if let aps = userInfo["aps"] as? [AnyHashable: Any], let badge = aps["badge"] as? Int {
            setBadge(badge)
        }
        guard let keys = Self.decryptSilentClearKeys(from: userInfo) else {
            completion(.noData)
            return
        }
        clearNotifications(matchingKeys: keys) {
            completion(keys.isEmpty ? .noData : .newData)
        }
    }

    public func openSystemNotificationSettings() {
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }

    private func handleNotificationResponse(_ response: UNNotificationResponse) {
        guard let key = response.notification.request.content.userInfo["key"] as? String else { return }
        switch response.actionIdentifier {
        case Self.actionQuickReply:
            if let textResp = response as? UNTextInputNotificationResponse {
                let clean = textResp.userText.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    let request = response.notification.request
                    let nonce = HeldSend.replyNonce(notificationID: request.identifier, date: response.notification.date, text: clean)
                    takeReply(key: key, text: clean, nonce: nonce)
                }
            }
        case Self.actionMarkRead:
            onMarkRead?(key)
            clearNotifications(matchingKey: key)
        case Self.actionAcceptFriend:
            if key.hasPrefix("ask:") {
                onFriendAction?(String(key.dropFirst(4)), true)
                clearNotifications(matchingKey: key)
            }
        case Self.actionDeclineFriend:
            if key.hasPrefix("ask:") {
                onFriendAction?(String(key.dropFirst(4)), false)
                clearNotifications(matchingKey: key)
            }
        case UNNotificationDismissActionIdentifier:
            break
        default:
            pendingOpenKey = key
            onOpenKey?(key)
        }
    }

    /// Keeps the reply until the server took it. A notice is set for a little later, which iOS shows even if the app is
    /// closed meanwhile: `replySettled` takes it back.
    private func takeReply(key: String, text: String, nonce: String) {
        let store = SessionStore()
        guard store.hasSessionCookie, let account = store.accountID,
              var reply = HeldSend.reply(key: key, text: text, nonce: nonce) else {
            replySettled(nonce: nonce, key: key, taken: false)
            return
        }
        noticeReply(
            nonce: nonce, key: key, after: 25,
            text: L10n(store.effectiveLang).t("Ta réponse n'est pas encore partie. Ouvre Rooftop pour l'envoyer.", "Your reply has not left yet. Open Rooftop to send it.")
        )
        if hasHostAppBundle, replyTasks[nonce] == nil {
            replyTasks[nonce] = UIApplication.shared.beginBackgroundTask { [weak self] in
                MainActor.assumeIsolated { self?.endReplyTask(nonce) }
            }
        }
        reply.account = account
        if reply.serverURL == nil {
            reply.encrypted = store.dmE2eeTargets.contains(reply.target)
        }
        MessageOutbox.shared.add(reply)
        onQuickReply?(reply)
    }

    func replySettled(nonce: String, key: String, taken: Bool) {
        endReplyTask(nonce)
        guard hasHostAppBundle else { return }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: ["reply-\(nonce)"])
        center.removeDeliveredNotifications(withIdentifiers: ["reply-\(nonce)"])
        guard !taken else { return }
        noticeReply(
            nonce: nonce, key: key, after: 1,
            text: L10n(SessionStore().effectiveLang).t("Ta réponse n'a pas pu être envoyée.", "Your reply could not be sent.")
        )
    }

    private func noticeReply(nonce: String, key: String, after seconds: TimeInterval, text: String) {
        guard hasHostAppBundle else { return }
        let content = UNMutableNotificationContent()
        content.title = "Rooftop"
        content.body = text
        content.sound = .default
        content.userInfo = ["key": key]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "reply-\(nonce)", content: content, trigger: trigger))
    }

    private func endReplyTask(_ nonce: String) {
        guard let task = replyTasks.removeValue(forKey: nonce) else { return }
        UIApplication.shared.endBackgroundTask(task)
    }

    private nonisolated static var sharedAccessGroup: String? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains("$(") else { return nil }
        let team = trimmed.hasSuffix(".") ? String(trimmed.dropLast()) : trimmed
        guard team.count == 10, team.unicodeScalars.allSatisfy({ ($0 >= "A" && $0 <= "Z") || ($0 >= "0" && $0 <= "9") }) else { return nil }
        return "\(team).gg.rooftop.shared"
    }

    private nonisolated static func sharedKeychainBase(account: String) -> [String: Any]? {
        guard let group = sharedAccessGroup else { return nil }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "gg.rooftop.push",
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: group,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    private nonisolated static func localKeychainBase(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "gg.rooftop.push",
            kSecAttrAccount as String: account,
        ]
    }

    /// Persist the active account HTTPS front URL into the shared Keychain group so `Notify.appex`
    /// fetches notification avatars exclusively from the user's own front without hardcoding a host.
    nonisolated public static func saveFrontURL(_ frontURL: String) {
        let trimmed = frontURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard trimmed.hasPrefix("https://"), let parsed = URL(string: trimmed), parsed.host?.isEmpty == false else { return }
        let data = Data(trimmed.utf8)
        func store(_ base: [String: Any]) {
            let attrs: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let updated = SecItemUpdate(base as CFDictionary, attrs as CFDictionary)
            if updated == errSecSuccess || updated != errSecItemNotFound { return }
            var item = base
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            _ = SecItemAdd(item as CFDictionary, nil)
        }
        if let shared = sharedKeychainBase(account: "front_url") { store(shared) }
        store(localKeychainBase(account: "front_url"))
    }

    /// Reads or creates the exact same 32-byte AES-256 key in the shared Keychain access group as `ios/App/App/PushKey.swift`,
    /// stored strictly as `ThisDeviceOnly` (excluded from backups) and falling back to app-local Keychain on unsigned simulator runs.
    nonisolated public static func makeOrReadPushKey() -> Data? {
        let sharedPlace = sharedKeychainBase(account: "key")
        let localPlace = localKeychainBase(account: "key")

        func readFrom(_ base: [String: Any]) -> Data? {
            var found: CFTypeRef?
            var query = base
            query[kSecReturnData as String] = true
            return SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess ? found as? Data : nil
        }

        func writeTo(_ base: [String: Any], key: Data) -> Bool {
            // Non-destructive atomic update: migrate existing items in-place to ThisDeviceOnly without
            // ever deleting a live push key before replacement succeeds.
            let attrs: [String: Any] = [
                kSecValueData as String: key,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let updated = SecItemUpdate(base as CFDictionary, attrs as CFDictionary)
            if updated == errSecSuccess { return true }
            if updated != errSecItemNotFound { return false }
            var item = base
            item[kSecValueData as String] = key
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let status = SecItemAdd(item as CFDictionary, nil)
            return status == errSecSuccess || status == errSecDuplicateItem
        }

        if let sharedPlace, let shared = readFrom(sharedPlace), shared.count == 32 {
            _ = writeTo(sharedPlace, key: shared)
            return shared
        }
        if let local = readFrom(localPlace), local.count == 32 {
            if let sharedPlace { _ = writeTo(sharedPlace, key: local) }
            _ = writeTo(localPlace, key: local)
            return local
        }
        var made = Data(count: 32)
        let ok = made.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) } == errSecSuccess
        guard ok else { return nil }
        if let sharedPlace, writeTo(sharedPlace, key: made) { return made }
        if writeTo(localPlace, key: made) { return made }
        return nil
    }

    private struct VoipSealedWords: Decodable {
        let key: String
        let title: String
        let senderName: String?
    }

    nonisolated private static func decryptVoipPayload(_ payload: [AnyHashable: Any]) -> (callKey: String, callerName: String) {
        if let sealed = payload["c"] as? String,
           let all = Data(base64Encoded: sealed),
           let key = makeOrReadPushKey(),
           let box = try? AES.GCM.SealedBox(combined: all),
           let open = try? AES.GCM.open(box, using: SymmetricKey(data: key)),
           let words = try? JSONDecoder().decode(VoipSealedWords.self, from: open) {
            let callKey = words.key.hasPrefix("call:") ? String(words.key.dropFirst(5)) : words.key
            let name = words.title.trimmingCharacters(in: .whitespacesAndNewlines)
            return (callKey, name.isEmpty ? (words.senderName ?? "Rooftop") : name)
        }
        return ("unknown", "Rooftop")
    }
}

extension PushManager: PKPushRegistryDelegate {
    nonisolated public func pushRegistry(
        _ registry: PKPushRegistry,
        didUpdate pushCredentials: PKPushCredentials,
        for type: PKPushType
    ) {
        guard type == .voIP else { return }
        let hex = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in
            self.voipTokenHex = hex
            self.emitTokenUpdateIfReady()
        }
    }

    nonisolated public func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        Task { @MainActor in
            self.voipTokenHex = nil
        }
    }

    nonisolated public func pushRegistry(
        _ registry: PKPushRegistry,
        didReceiveIncomingPushWith payload: PKPushPayload,
        for type: PKPushType,
        completion: @escaping () -> Void
    ) {
        guard type == .voIP else {
            completion()
            return
        }
        let info = Self.decryptVoipPayload(payload.dictionaryPayload)
        // Strictly obey Apple iOS 13+ PushKit requirement: report every VoIP push to CallKit synchronously.
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                _ = CallKitManager.shared.reportIncomingCall(
                    callKey: info.callKey,
                    callerName: info.callerName,
                    hasVideo: false,
                    fromVoipPush: true,
                    completion: completion
                )
            }
        } else {
            DispatchQueue.main.async {
                CallKitManager.shared.reportIncomingCall(
                    callKey: info.callKey,
                    callerName: info.callerName,
                    hasVideo: false,
                    fromVoipPush: true,
                    completion: completion
                )
            }
        }
    }
}

/// Answered by the block the system hands over, on the main thread. Written `async`, Swift calls that block from a thread
/// of its own, and iOS ends the app there ("Call must be made on main thread"): touching a notification closed Rooftop.
extension PushManager: UNUserNotificationCenterDelegate {
    nonisolated public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let info = notification.request.content.userInfo
        let key = info["key"] as? String ?? ""
        let isTest = key == "test" || (info["test"] as? Bool) == true
        DispatchQueue.main.async {
            let open = self.activeConversationKey ?? ""
            let isRead = !open.isEmpty && (key == open || key.hasPrefix("\(open):"))
            completionHandler(isRead && !isTest ? [] : [.banner, .sound, .list])
        }
    }

    nonisolated public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        DispatchQueue.main.async {
            self.handleNotificationResponse(response)
            completionHandler()
        }
    }
}
