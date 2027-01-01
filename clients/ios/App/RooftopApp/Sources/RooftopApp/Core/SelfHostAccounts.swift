import Foundation

/// Why a server someone runs themselves said no: its own word when it gives one, else what the status means.
struct SelfHostRefusal: Error, Equatable {
    let status: Int
    let code: String

    init(status: Int, code: String) {
        self.status = status
        self.code = code
    }

    init(status: Int, data: Data) {
        let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let word = ((said["error"] ?? said["code"]) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let usual: String
        switch status {
        case 401: usual = "unauthorized"
        case 404: usual = "not_supported"
        case 409: usual = "exists"
        case 429: usual = "busy"
        default: usual = "http_\(status)"
        }
        self.init(status: status, code: word.isEmpty ? usual : word)
    }

    /// Asked for a pass, the server knows no such session, or an account without a handle: signing in again settles both.
    /// Anything else may pass by itself, and never ends a session.
    var endsSession: Bool { status == 401 || status == 409 }
}

/// What signing in to such a server gave: its session, and one's handle there, or why there is none yet.
struct SelfHostEntry: Equatable, Sendable {
    let cookie: String
    let name: String?
    var handleRefused: String?
}

/// The accounts of the servers people run themselves, the same calls as the desktop's (`self_host_auth.rs`).
/// Each server keeps its own, and nothing crosses: no cookie jar, no redirect followed, the session of rooftop.gg never read
/// here, and the one of a server sent to that server alone.
final class SelfHostAccounts: @unchecked Sendable {
    private struct Kept {
        let cookie: String
        let name: String?
    }

    private let lock = NSLock()
    private var kept: [String: Kept] = [:]
    private let session: URLSession

    init(configuration: URLSessionConfiguration = .ephemeral) {
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 15
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        session = URLSession(configuration: configuration, delegate: SelfHostNoRedirectDelegate(), delegateQueue: nil)
    }

    // MARK: - The sessions of now

    /// The saved servers changed: their connections read their session here at every try.
    func keep(_ servers: [SavedCustomServer]) {
        let now = servers.reduce(into: [String: Kept]()) { all, server in
            if let base = AddServer.canonicalCustomServerURL(server.url), let cookie = server.accountCookie {
                all[base] = Kept(cookie: cookie, name: server.accountName)
            }
        }
        lock.lock()
        kept = now
        lock.unlock()
    }

    func cookie(for server: String) -> String? { entry(for: server)?.cookie }

    func name(for server: String) -> String? { entry(for: server)?.name }

    private func entry(for server: String) -> Kept? {
        guard let base = AddServer.canonicalCustomServerURL(server) else { return nil }
        lock.lock()
        defer { lock.unlock() }
        return kept[base]
    }

    // MARK: - Calls

    /// `creating`: a new account, else an existing one. The handle is only taken by an account without one.
    func enter(_ server: String, email: String, password: String, creating: Bool, handle: String, lang: String) async throws -> SelfHostEntry {
        let path = creating ? "/account/auth/password/sign-up" : "/account/auth/password/sign-in"
        return try await entered(server, try await call(server, path, ["email": email, "password": password], lang: lang), handle: handle, lang: lang)
    }

    func sendCode(_ server: String, email: String, lang: String) async throws {
        _ = try await call(server, "/account/auth/email-otp/send-verification-otp", ["email": email, "type": "sign-in"], lang: lang)
    }

    func enter(_ server: String, email: String, code: String, handle: String, lang: String) async throws -> SelfHostEntry {
        try await entered(server, try await call(server, "/account/auth/sign-in/email-otp", ["email": email, "otp": code], lang: lang), handle: handle, lang: lang)
    }

    /// Gives its handle to an account that has none yet.
    func setHandle(_ server: String, cookie: String, handle: String, lang: String) async throws -> SelfHostEntry {
        do {
            let answer = try await call(server, "/account", ["name": handle], cookie: cookie, lang: lang)
            return SelfHostEntry(cookie: cookie, name: Self.name(in: answer.data) ?? handle)
        } catch let no as SelfHostRefusal where no.status != 401 {
            return SelfHostEntry(cookie: cookie, name: nil, handleRefused: no.code)
        }
    }

    /// A pass for one connection to that server, made from its own session.
    func pass(for server: String, cookie: String, lang: String) async throws -> String {
        let answer = try await call(server, "/account/token", ["aud": RooftopConfig.audience(of: server)], cookie: cookie, lang: lang)
        struct Made: Decodable { let token: String }
        guard let made = try? JSONDecoder().decode(Made.self, from: answer.data), !made.token.isEmpty else {
            throw SelfHostRefusal(status: answer.http.statusCode, code: "missing_token")
        }
        return made.token
    }

    /// Ends the session on a server one takes off the list. It never holds nor fails that.
    func signOut(_ server: String, cookie: String, lang: String) {
        Task.detached(priority: .utility) { [self] in _ = try? await call(server, "/account/signout", [:], cookie: cookie, lang: lang) }
    }

    /// Signed in: the account says its handle, or takes the one asked for.
    private func entered(_ server: String, _ answer: (data: Data, http: HTTPURLResponse), handle: String, lang: String) async throws -> SelfHostEntry {
        guard let cookie = Self.cookie(in: answer.http) else { throw SelfHostRefusal(status: answer.http.statusCode, code: "missing_session_cookie") }
        let account = try await call(server, "/account", nil, cookie: cookie, lang: lang)
        guard Self.said(account.data)["signedIn"] as? Bool == true else { throw SelfHostRefusal(status: account.http.statusCode, code: "missing_session_cookie") }
        if let name = Self.name(in: account.data) { return SelfHostEntry(cookie: cookie, name: name) }
        guard !handle.isEmpty else { return SelfHostEntry(cookie: cookie, name: nil, handleRefused: "handle_required") }
        return try await setHandle(server, cookie: cookie, handle: handle, lang: lang)
    }

    /// No `Origin`, and `x-rooftop-device`: a phone, whatever stands before the server.
    private func call(_ server: String, _ path: String, _ body: [String: String]?, cookie: String? = nil, lang: String) async throws -> (data: Data, http: HTTPURLResponse) {
        guard let base = AddServer.canonicalCustomServerURL(server), let url = URL(string: base + path) else {
            throw SelfHostRefusal(status: 0, code: "invalid_server")
        }
        var req = URLRequest(url: url)
        req.httpShouldHandleCookies = false
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        req.setValue(RooftopAPI.deviceHeaderJSON(), forHTTPHeaderField: "x-rooftop-device")
        req.setValue(lang, forHTTPHeaderField: "x-lang")
        if let cookie { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw SelfHostRefusal(status: 0, code: "no_answer") }
        guard (200..<300).contains(http.statusCode) else { throw SelfHostRefusal(status: http.statusCode, data: data) }
        return (data, http)
    }

    private static func said(_ answer: Data) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: answer)) as? [String: Any] ?? [:]
    }

    private static func name(in account: Data) -> String? {
        let name = (said(account)["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? nil : name
    }

    private static func cookie(in answer: HTTPURLResponse) -> String? {
        let set = RooftopAPI.extractSetCookies(from: answer).compactMap { SessionStore.parseSetCookie($0) }
        return SessionStore.formatCookieHeader(set.reduce(into: [:]) { if !$1.expired && !$1.value.isEmpty { $0[$1.name] = $1.value } })
    }
}
