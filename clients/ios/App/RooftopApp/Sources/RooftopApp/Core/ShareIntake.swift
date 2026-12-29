import Foundation
import Intents

/// Reads payloads written by `ios/App/Share/ShareViewController.swift` into App Group `group.gg.rooftop.Rooftop`,
/// donates recent Rooftop contacts to the iOS system Share Sheet via `INSendMessageIntent`,
/// and sweeps stale shared files after 24 hours so storage stays bounded.
public enum ShareIntake {
    private static let defaultsKey = "share-target-data"

    private static var hasHostAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension == "app"
    }

    public static func sharedFolder() -> URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: RooftopConfig.appGroupID)?
            .appendingPathComponent("shared", isDirectory: true)
            .standardizedFileURL
    }

    // A cold start can deliver both the URL and scene activation before the
    // account and recipient list arrive. Leave the payload in the App Group.
    static func readyToPresent(bootstrapping: Bool, signedIn: Bool, recipientsReady: Bool, sheetBusy: Bool) -> Bool {
        !bootstrapping && signedIn && recipientsReady && !sheetBusy
    }

    static var hasPendingPayload: Bool {
        UserDefaults(suiteName: RooftopConfig.appGroupID)?.dictionary(forKey: defaultsKey) != nil
    }

    public static func consumePendingPayload() -> SharedIntakePayload? {
        guard let defaults = UserDefaults(suiteName: RooftopConfig.appGroupID) else { return nil }
        return consume(from: defaults, folder: sharedFolder())
    }

    static func consume(from defaults: UserDefaults, folder: URL? = nil) -> SharedIntakePayload? {
        guard let dict = defaults.dictionary(forKey: defaultsKey) else {
            return nil
        }
        defaults.removeObject(forKey: defaultsKey)
        defaults.synchronize()

        let rawTitle = (dict["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let title = rawTitle.isEmpty ? nil : rawTitle
        let rawSuggested = (dict["suggestedTarget"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let suggestedTarget = rawSuggested.isEmpty ? nil : rawSuggested

        let texts = (dict["texts"] as? [String] ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        let rawFiles = dict["files"] as? [[String: Any]] ?? []
        let files: [SharedIntakePayload.SharedFile] = rawFiles.compactMap { entry in
            guard let uri = entry["uri"] as? String,
                  let url = URL(string: uri),
                  let folder, isSharedFile(url, in: folder) else {
                return nil
            }
            let name = entry["name"] as? String ?? url.lastPathComponent
            let mime = entry["mimeType"] as? String ?? "application/octet-stream"
            let size = (entry["size"] as? NSNumber)?.int64Value
                ?? ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value
                ?? 0
            return SharedIntakePayload.SharedFile(url: url, name: name, mimeType: mime, size: size)
        }
        guard !texts.isEmpty || !files.isEmpty else { return nil }
        return SharedIntakePayload(title: title, texts: texts, files: files, suggestedTarget: suggestedTarget)
    }

    /// Donates a DM or group conversation to iOS so recent Rooftop recipients show directly in the top row of the iOS Share Sheet.
    public static func donateRecipientSuggestion(targetID: String, displayName: String, isGroup: Bool) {
        guard hasHostAppBundle, !targetID.isEmpty, !displayName.isEmpty else { return }
        let handle = INPersonHandle(value: targetID, type: .unknown)
        let recipient = INPerson(
            personHandle: handle,
            nameComponents: nil,
            displayName: displayName,
            image: nil,
            contactIdentifier: nil,
            customIdentifier: targetID
        )
        let groupName = isGroup ? INSpeakableString(spokenPhrase: displayName) : nil
        let intent = INSendMessageIntent(
            recipients: [recipient],
            outgoingMessageType: .outgoingMessageText,
            content: nil,
            speakableGroupName: groupName,
            conversationIdentifier: "dm:\(targetID)",
            serviceName: "Rooftop",
            sender: nil,
            attachments: nil
        )
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.donate(completion: nil)
    }

    static func isSharedFile(_ url: URL, in folder: URL) -> Bool {
        guard url.isFileURL else { return false }
        let parent = url.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL
        guard parent.path == folder.resolvingSymlinksInPath().standardizedFileURL.path,
              let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else { return false }
        return attributes[.type] as? FileAttributeType == .typeRegular
    }

    public static func forgetFiles(_ urls: [URL]) {
        guard let folder = sharedFolder() else { return }
        for url in urls where isSharedFile(url, in: folder) {
            try? FileManager.default.removeItem(at: url)
        }
    }

    public static func sweepStaleFiles(olderThan seconds: TimeInterval = 24 * 3600) {
        guard let folder = sharedFolder(),
              let entries = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else {
            return
        }
        let limit = Date().addingTimeInterval(-seconds)
        for url in entries {
            let name = url.lastPathComponent
            let head = name.split(separator: "-", maxSplits: 1).first.flatMap { TimeInterval($0) }
            let copiedAt = head.map { Date(timeIntervalSince1970: $0) } ?? .distantPast
            if copiedAt < limit {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }
}
