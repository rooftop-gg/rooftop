import Foundation
import WebKit

/// What the app from before 2792 (a web page in a shell) left on this iPhone.
struct LegacyShellState: Equatable {
    static let vaultDBPrefix = "rooftop-e2ee-state-v1:"

    /// The account's session, as a Cookie header.
    let cookie: String?
    /// Recovery keys of the encryption vault, by the name of the database each was in.
    let recoveryKeys: [String: String]

    func recoveryKey(origin: String, ownerID: String) -> String? {
        let name = origin.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return recoveryKeys["\(Self.vaultDBPrefix)\(name):\(ownerID)"]
    }

    /// Nil when the page said it could not read: nothing is concluded from half an answer.
    static func parse(_ said: String) -> LegacyShellState? {
        guard let root = try? JSONSerialization.jsonObject(with: Data(said.utf8)) as? [String: Any],
              !(root["error"] is String) else { return nil }
        var cookie: String?
        if let kept = root["cookies"] as? String {
            guard let jar = try? JSONSerialization.jsonObject(with: Data(kept.utf8)) as? [String: Any] else { return nil }
            let header = jar.compactMap { name, value in (value as? String).flatMap { $0.isEmpty ? nil : "\(name)=\($0)" } }
                .sorted().joined(separator: "; ")
            if !header.isEmpty, header.rangeOfCharacter(from: .newlines) == nil { cookie = header }
        }
        var keys: [String: String] = [:]
        for one in root["vaults"] as? [[String: Any]] ?? [] {
            if let name = one["name"] as? String, let key = one["recoveryKey"] as? String, !key.isEmpty { keys[name] = key }
        }
        return LegacyShellState(cookie: cookie, recoveryKeys: keys)
    }
}

/// Reads, once, the session and the vault's key that the web shell kept in its page's storage. iOS keeps those files
/// through the update, but only a web view can read them: one is opened off screen on the shell's own address, answered
/// from here and never from the network, and closed.
@MainActor
enum LegacyShell {
    private static let address = URL(string: "capacitor://localhost/")!
    private static let patienceNs: UInt64 = 8_000_000_000

    static var isPresent: Bool {
        guard let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else { return false }
        return FileManager.default.fileExists(atPath: library.appendingPathComponent("WebKit").path)
    }

    /// Nil when it could not be read this time.
    static func read() async -> LegacyShellState? {
        let page = LegacyPage()
        let settings = WKWebViewConfiguration()
        settings.websiteDataStore = .default()
        settings.setURLSchemeHandler(page, forURLScheme: "capacitor")
        settings.userContentController.add(page, name: "rooftopLegacy")
        let view = WKWebView(frame: .zero, configuration: settings)
        defer {
            view.stopLoading()
            settings.userContentController.removeScriptMessageHandler(forName: "rooftopLegacy")
        }
        let late = Task { @MainActor in
            try? await Task.sleep(nanoseconds: patienceNs)
            page.answer(nil)
        }
        defer { late.cancel() }
        let said = await withCheckedContinuation { waiting in
            page.waiting = waiting
            view.load(URLRequest(url: address))
        }
        return said.flatMap(LegacyShellState.parse)
    }

    /// Once everything has been taken over: the session and the key do not stay behind in a second copy.
    static func erase() async {
        await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
}

@MainActor
private final class LegacyPage: NSObject, WKURLSchemeHandler, WKScriptMessageHandler {
    var waiting: CheckedContinuation<String?, Never>?

    func answer(_ said: String?) {
        waiting?.resume(returning: said)
        waiting = nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        answer(message.body as? String)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let body = Data((url.path == "/" ? Self.html : "").utf8)
        task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: body.count, textEncodingName: "utf-8"))
        task.didReceive(body)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private static let html = """
    <!doctype html><script>
    (async () => {
      const out = { cookies: null, vaults: [], error: null }
      try {
        out.cookies = localStorage.getItem('rooftop.cookies')
        for (const { name } of await indexedDB.databases()) {
          if (!name || !name.startsWith('\(LegacyShellState.vaultDBPrefix)')) continue
          const db = await new Promise((ok, no) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
          if (db.objectStoreNames.contains('kv')) {
            const kept = await new Promise((ok, no) => { const r = db.transaction('kv').objectStore('kv').getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
            for (const one of kept) if (one && one.recoveryKey) out.vaults.push({ name, recoveryKey: one.recoveryKey })
          }
          db.close()
        }
      } catch (e) { out.error = String(e) }
      webkit.messageHandlers.rooftopLegacy.postMessage(JSON.stringify(out))
    })()
    </script>
    """
}
