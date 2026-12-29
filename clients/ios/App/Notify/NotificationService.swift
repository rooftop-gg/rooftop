import CryptoKit
import Intents
import UserNotifications

/// Apple carries a locked box and a line that says nothing. Here, on the phone, the box opens: who wrote, and what.
/// Upgrades chat & mention notifications into iOS Communication Notifications (`INSendMessageIntent`) with circular
/// sender avatars, Focus Mode "Allow People" support, Siri Announce, and Apple Intelligence summaries.
class NotificationService: UNNotificationServiceExtension {
    private struct Words: Decodable {
        let key: String
        let title: String
        let body: String
        let kind: String?
        let badge: Int?
        let quiet: Bool?
        let senderId: String?
        let senderName: String?
        let avatar: String?
    }

    private static func threadId(for key: String) -> String {
        // Group @mentions per room (`tag:<channel>:<msg>:<base>` -> `tag:<channel>:<base>`) so Notification Center threads and clears cleanly.
        if key.hasPrefix("tag:") {
            let parts = key.split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false)
            if parts.count == 4 {
                return "tag:\(parts[1]):\(parts[3])"
            }
        }
        return key
    }

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            return contentHandler(request.content)
        }
        // Apple's own sound and level stay until the box opens: a quiet update (no sound, passive) stays quiet even unopened.
        if content.sound != nil {
            content.sound = UNNotificationSound(named: UNNotificationSoundName("message.caf"))
        }
        guard let sealed = request.content.userInfo["c"] as? String,
              let all = Data(base64Encoded: sealed),
              let key = PushKey.read(),
              let box = try? AES.GCM.SealedBox(combined: all),
              let open = try? AES.GCM.open(box, using: SymmetricKey(data: key)),
              let words = try? JSONDecoder().decode(Words.self, from: open) else {
            return contentHandler(content)
        }

        content.title = words.title
        content.body = words.body
        let thread = Self.threadId(for: words.key)
        content.threadIdentifier = thread
        content.userInfo["key"] = words.key
        if let badge = words.badge, badge >= 0 {
            content.badge = NSNumber(value: badge)
        }

        if words.key.hasPrefix("ask:") {
            content.categoryIdentifier = "ROOFTOP_ASK"
        } else if words.key.hasPrefix("dm:") || words.key.hasPrefix("tag:") || words.key.hasPrefix("room:") {
            content.categoryIdentifier = "ROOFTOP_MSG"
        }

        if words.quiet == true {
            content.sound = nil
            if #available(iOS 15.0, *) {
                content.interruptionLevel = .passive
            }
        } else if #available(iOS 15.0, *),
                  (words.kind == "call" || words.key.hasPrefix("call:") || words.kind == "tag" || words.key.hasPrefix("tag:")) {
            content.interruptionLevel = .timeSensitive
        }

        // Upgrade DMs, mentions, and calls to Communication Notifications so Lock Screen / Focus / Watch show sender avatar.
        let isComm = words.kind == "dm" || words.kind == "tag" || words.kind == "call"
            || words.key.hasPrefix("dm:") || words.key.hasPrefix("tag:") || words.key.hasPrefix("call:")
        guard isComm else {
            return contentHandler(content)
        }

        let senderName = (words.senderName?.isEmpty == false ? words.senderName : nil) ?? words.title
        let senderHandle = (words.senderId?.isEmpty == false ? words.senderId : nil) ?? thread
        let isGroup = words.key.hasPrefix("dm:g:") || words.key.hasPrefix("tag:") || words.key.hasPrefix("room:")

        Self.fetchAvatarImage(avatarID: words.avatar) { image in
            let handle = INPersonHandle(value: senderHandle, type: .unknown)
            var nameComponents = PersonNameComponents()
            nameComponents.nickname = senderName
            let sender = INPerson(
                personHandle: handle,
                nameComponents: nameComponents,
                displayName: senderName,
                image: image,
                contactIdentifier: nil,
                customIdentifier: senderHandle
            )
            let intent = INSendMessageIntent(
                recipients: nil,
                outgoingMessageType: .outgoingMessageText,
                content: words.body,
                speakableGroupName: isGroup ? INSpeakableString(spokenPhrase: words.title) : nil,
                conversationIdentifier: thread,
                serviceName: "Rooftop",
                sender: sender,
                attachments: nil
            )
            if isGroup, let image {
                intent.setImage(image, forParameterNamed: \.speakableGroupName)
            }
            let interaction = INInteraction(intent: intent, response: nil)
            interaction.direction = .incoming
            interaction.donate(completion: nil)

            if let updated = try? content.updating(from: intent) {
                contentHandler(updated)
            } else {
                contentHandler(content)
            }
        }
    }

    private static func isValidHexFileID(_ id: String) -> Bool {
        id.count == 32 && id.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 48 && scalar.value <= 57) || (scalar.value >= 97 && scalar.value <= 102)
        }
    }

    private static func fetchAvatarImage(avatarID: String?, completion: @escaping (INImage?) -> Void) {
        guard let raw = avatarID?.trimmingCharacters(in: .whitespacesAndNewlines),
              isValidHexFileID(raw),
              let frontBase = PushKey.readFrontURL(),
              let url = URL(string: "\(frontBase)/home/files/\(raw)") else {
            completion(nil)
            return
        }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 2.0
        cfg.timeoutIntervalForResource = 2.5
        let session = URLSession(configuration: cfg)
        let task = session.dataTask(with: url) { data, response, _ in
            defer { session.invalidateAndCancel() }
            if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
               let data, !data.isEmpty, data.count <= 2 * 1024 * 1024 {
                completion(INImage(imageData: data))
            } else {
                completion(nil)
            }
        }
        task.resume()
    }
}
