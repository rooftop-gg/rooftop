import RooftopWidgetShared
import Intents
import UIKit
import UniformTypeIdentifiers

/// Native iOS Share Extension for Rooftop.
/// Accepts photos, videos, audio, PDFs, arbitrary files (up to 100 MiB each), links, and text from any iOS app,
/// captures iOS Share Sheet direct-contact suggestions (`INSendMessageIntent.conversationIdentifier`),
/// stages payloads sequentially via disk copy into App Group `group.gg.rooftop.Rooftop`, and opens Rooftop on the multi-recipient Share picker.
class ShareViewController: UIViewController {
    private let appGroupId = "group.gg.rooftop.Rooftop"
    private let key = "share-target-data"
    private let maxFileBytes: Int64 = 100 * 1024 * 1024

    private var shareTitle = ""
    private var suggestedTarget = ""
    private var texts: [String] = []
    private var files: [[String: Any]] = []
    private let lock = NSLock()
    private var copied = false
    private var shown = false

    override func viewDidLoad() {
        super.viewDidLoad()
        showIfLong()

        if let sendIntent = extensionContext?.intent as? INSendMessageIntent,
           let convId = sendIntent.conversationIdentifier, !convId.isEmpty {
            suggestedTarget = convId
        }

        let inputItems = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        for item in inputItems {
            if let body = item.attributedContentText?.string {
                add(text: body)
            }
            let t = (item.attributedTitle?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty && shareTitle.isEmpty {
                shareTitle = t
            }
        }

        let providers = Array(inputItems.flatMap { $0.attachments ?? [] }.prefix(10))
        let folder = sharedFolder()
        // Process attachments one at a time so multi-file shares stay far below iOS's 120 MB
        // Share Extension memory ceiling even when iOS materializes temporary media exports.
        processProviders(providers, index: 0, folder: folder) { [weak self] in
            DispatchQueue.main.async {
                self?.copied = true
                self?.saveWhenReady()
            }
        }
    }

    private func processProviders(_ providers: [NSItemProvider], index: Int, folder: URL?, done: @escaping () -> Void) {
        guard index < providers.count else { return done() }
        let provider = providers[index]
        let group = DispatchGroup()
        let media: [UTType] = [.image, .movie, .audio, .pdf]
        if let folder, let type = media.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }) {
            copyFile(provider, type: type, into: folder, group: group)
        } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            // A file URL representation is the address, not the contents of the file.
            extractURL(provider, type: .fileURL, group: group)
        } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            extractURL(provider, type: .url, group: group)
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            extractText(provider, group: group)
        } else if let folder, provider.hasItemConformingToTypeIdentifier(UTType.data.identifier) {
            copyFile(provider, type: .data, into: folder, group: group)
        }
        group.notify(queue: .global(qos: .userInitiated)) { [weak self] in
            self?.processProviders(providers, index: index + 1, folder: folder, done: done)
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        shown = true
        saveWhenReady()
    }

    /// The app opens at once: nothing is drawn over the photo being shared, but a spinner when a large file takes time.
    private func showIfLong() {
        view.backgroundColor = .clear
        let spinner = UIActivityIndicatorView(style: .large)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { spinner.startAnimating() }
    }

    private func saveWhenReady() {
        guard copied, shown else { return }
        copied = false
        guard !texts.isEmpty || !files.isEmpty else { return done() }
        save()
    }

    private func sharedFolder() -> URL? {
        guard let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else { return nil }
        let folder = root.appendingPathComponent("shared", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    // NSItemProvider delivers Foundation objects bridged from the host application.
    private static func sharedText(_ item: Any?) -> String? {
        if let text = item as? String { return text }
        if let attributed = item as? NSAttributedString { return attributed.string }
        if let data = item as? Data { return String(data: data, encoding: .utf8) }
        return nil
    }

    private func extractURL(_ provider: NSItemProvider, type: UTType, group: DispatchGroup) {
        group.enter()
        provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { [weak self] item, _ in
            defer { group.leave() }
            guard let self else { return }
            let raw = Self.sharedText(item)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let nativeURL = (item as? NSURL).map { $0 as URL }
            let url = nativeURL ?? raw.flatMap { URL(string: $0) }
            if let url, url.isFileURL, type == .fileURL || nativeURL != nil {
                if let folder = self.sharedFolder() {
                    self.copyLocalURL(url, fallbackType: .data, into: folder)
                }
            } else if type == .url, let url, !url.isFileURL, url.scheme != nil {
                self.add(text: url.absoluteString)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                self.extractText(provider, group: group)
            }
        }
    }

    private func extractText(_ provider: NSItemProvider, group: DispatchGroup) {
        group.enter()
        provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { [weak self] item, _ in
            defer { group.leave() }
            if let text = Self.sharedText(item) { self?.add(text: text) }
        }
    }

    private func copyFile(_ provider: NSItemProvider, type: UTType, into folder: URL, group: DispatchGroup) {
        group.enter()
        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { [weak self] url, _ in
            defer { group.leave() }
            guard let self else { return }
            if let url {
                self.copyLocalURL(url, fallbackType: type, into: folder)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                self.extractURL(provider, type: .fileURL, group: group)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                self.extractURL(provider, type: .url, group: group)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                self.extractText(provider, group: group)
            }
        }
    }

    private func copyLocalURL(_ url: URL, fallbackType: UTType, into folder: URL) {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        guard size == 0 || size <= maxFileBytes else { return }

        let name = url.lastPathComponent.isEmpty ? "shared-file" : url.lastPathComponent
        let target = folder.appendingPathComponent("\(Int(Date().timeIntervalSince1970))-\(UUID().uuidString)-\(name)")
        guard (try? FileManager.default.copyItem(at: url, to: target)) != nil else { return }
        let copiedSize = ((try? FileManager.default.attributesOfItem(atPath: target.path))?[.size] as? NSNumber)?.int64Value ?? size
        let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
            ?? fallbackType.preferredMIMEType
            ?? "application/octet-stream"
        lock.lock()
        files.append(["uri": target.absoluteString, "name": name, "mimeType": mime, "size": copiedSize])
        lock.unlock()
    }

    private func add(text: String) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        lock.lock()
        if !texts.contains(clean) {
            texts.append(clean)
        }
        lock.unlock()
    }

    private func save() {
        let defaults = UserDefaults(suiteName: appGroupId)
        var payload: [String: Any] = [
            "title": shareTitle,
            "texts": texts,
            "files": files,
        ]
        if !suggestedTarget.isEmpty {
            payload["suggestedTarget"] = suggestedTarget
        }
        defaults?.set(payload, forKey: key)
        defaults?.synchronize()
        openRooftop { self.done() }
    }

    private func openRooftop(then: @escaping () -> Void) {
        guard let url = URL(string: "rooftop://share") else { return then() }
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        let appClass: AnyClass? = NSClassFromString("UIApplication")
        typealias OpenURLFn = @convention(c) (
            AnyObject,
            Selector,
            NSURL,
            NSDictionary,
            (@convention(block) (Bool) -> Void)?
        ) -> Void
        var responder: UIResponder? = self
        while let current = responder {
            if let appClass, current.isKind(of: appClass),
               current.responds(to: selector),
               let imp = current.method(for: selector) {
                let openURL = unsafeBitCast(imp, to: OpenURLFn.self)
                openURL(current, selector, url as NSURL, [:] as NSDictionary) { _ in
                    DispatchQueue.main.async { then() }
                }
                return
            }
            responder = current.next
        }
        then()
    }

    private func done() {
        extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
    }
}
