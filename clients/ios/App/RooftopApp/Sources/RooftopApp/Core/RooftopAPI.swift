import Foundation
import UIKit

public enum RooftopAPIError: LocalizedError, Sendable {
    case network(String)
    case http(Int, String)
    case decoding(String)
    case authChanged
    case signInCancelled
    case missingSessionCookie
    case unauthorized
    case serverError(String)
    /// A file the server did not take: in the person's words, why when it said so, and its status.
    case upload(String, UploadRefusal?, Int)

    public var errorDescription: String? {
        switch self {
        case .network(let msg): return msg
        case .http(let code, let msg): return msg.isEmpty ? "HTTP \(code)" : msg
        case .decoding(let msg): return "Decode error: \(msg)"
        case .authChanged: return "Session changed"
        case .signInCancelled: return "Sign-in cancelled"
        case .missingSessionCookie: return "Missing session cookie"
        case .unauthorized: return "Session expired"
        case .serverError(let msg), .upload(let msg, _, _): return msg
        }
    }
}

/// Native `URLSession` REST client speaking the exact Rooftop account (`rooftop.gg`) and front-desk (`new.rooftop.gg`) HTTP APIs.
public final class RooftopAPI: @unchecked Sendable {
    public let siteURL: String
    public let frontURL: String
    public let store: SessionStore

    private let session: URLSession
    private let transferSession: URLSession
    private let reportLock = NSLock()
    private var lastReported: [String: Date] = [:]
    private var lastAudioIncident: [String: Date] = [:]

    public init(
        siteURL: String = RooftopConfig.siteURL,
        frontURL: String = RooftopConfig.frontURL,
        store: SessionStore
    ) {
        self.siteURL = siteURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.frontURL = frontURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.store = store

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 25
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        self.session = URLSession(configuration: cfg)

        let tCfg = URLSessionConfiguration.ephemeral
        tCfg.timeoutIntervalForRequest = 60
        tCfg.timeoutIntervalForResource = 600
        tCfg.httpShouldSetCookies = false
        tCfg.httpCookieAcceptPolicy = .never
        self.transferSession = URLSession(configuration: tCfg)
    }

    private func deviceHeaderJSON() -> String {
        let ver = RooftopConfig.appVersionString
        return "{\"kind\":\"ios\",\"os\":\"iOS\",\"version\":\"\(ver)\"}"
    }

    private func makeAccountRequest(path: String, method: String = "GET", lang: String, cookieOverride: String? = nil, useStoreCookie: Bool = true) -> (URLRequest, SessionStore.CookieSnapshot) {
        let snap = store.snapshot()
        var req = URLRequest(url: URL(string: "\(siteURL)\(path)")!)
        req.httpMethod = method
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        req.setValue(siteURL, forHTTPHeaderField: "Origin")
        req.setValue(deviceHeaderJSON(), forHTTPHeaderField: "x-rooftop-device")
        req.setValue(lang, forHTTPHeaderField: "x-lang")
        let cookieVal = cookieOverride ?? (useStoreCookie ? snap.header : nil)
        if let cookieVal, !cookieVal.isEmpty {
            req.setValue(cookieVal, forHTTPHeaderField: "Cookie")
        }
        return (req, snap)
    }

    private static func extractSetCookies(from response: HTTPURLResponse) -> [String] {
        // HTTPURLResponse.allHeaderFields may coalesce multiple Set-Cookie headers; HTTPCookie.cookies handles commas cleanly.
        guard let url = response.url else { return [] }
        var headers: [String: String] = [:]
        for (k, v) in response.allHeaderFields {
            if let ks = k as? String, let vs = v as? String {
                headers[ks] = vs
            }
        }
        let parsed = HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
        if !parsed.isEmpty {
            return parsed.map { c in
                var parts = ["\(c.name)=\(c.value)"]
                if let exp = c.expiresDate {
                    let df = DateFormatter()
                    df.locale = Locale(identifier: "en_US_POSIX")
                    df.timeZone = TimeZone(secondsFromGMT: 0)
                    df.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
                    parts.append("Expires=\(df.string(from: exp))")
                }
                return parts.joined(separator: "; ")
            }
        }
        if let raw = response.value(forHTTPHeaderField: "Set-Cookie"), !raw.isEmpty {
            return [raw]
        }
        return []
    }

    // MARK: - Account & Passwordless OTP Auth

    public func getAccount(lang: String? = nil) async throws -> AccountInfo {
        let activeLang = lang ?? store.effectiveLang.rawValue
        for attempt in 0..<3 {
            if attempt > 0 {
                try? await Task.sleep(nanoseconds: 60_000_000)
            }
            let (req, snap) = makeAccountRequest(path: "/account", method: "GET", lang: activeLang)
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                throw RooftopAPIError.network("Invalid response")
            }
            let setCookies = Self.extractSetCookies(from: http)
            guard let updated = store.absorbSetCookies(setCookies, expectedAuth: snap.authEpoch) else {
                if attempt < 2 { continue }
                throw RooftopAPIError.authChanged
            }
            guard (200..<300).contains(http.statusCode) else {
                if http.statusCode >= 500 {
                    reportErrorAsync(whereTag: "ios_api_http", message: "GET /account HTTP \(http.statusCode)")
                }
                throw RooftopAPIError.http(http.statusCode, "Account HTTP \(http.statusCode)")
            }
            let info: AccountInfo
            do {
                info = try JSONDecoder().decode(AccountInfo.self, from: data)
            } catch {
                reportError(whereTag: "ios_api_decode", error: error, context: "GET /account")
                throw error
            }
            if !info.signedIn && snap.header != nil {
                store.clearInvalidatedSession(expectedAuth: updated.authEpoch, expectedRev: updated.cookieRev)
            }
            return info
        }
        throw RooftopAPIError.authChanged
    }

    /// Send a 6-digit passwordless verification code to `email`. Returns cooldown seconds.
    public func sendOTP(email: String, lang: String? = nil) async throws -> Int {
        let activeLang = lang ?? store.effectiveLang.rawValue
        var (req, snap) = makeAccountRequest(path: "/account/auth/email-otp/send-verification-otp", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
            "type": "sign-in",
        ])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        _ = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch)
        guard (200..<300).contains(http.statusCode) else {
            let msg = parseErrorMessage(data: data, status: http.statusCode)
            if http.statusCode >= 500 {
                reportErrorAsync(whereTag: "ios_api_http", message: "POST /send-verification-otp HTTP \(http.statusCode): \(msg)")
            }
            throw SignInRefusal(.email, status: http.statusCode, data: data)
        }
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let cooldown = json["cooldownSec"] as? Int, cooldown > 0, cooldown <= 300 {
            return cooldown
        }
        return 30
    }

    /// Verify 6-digit OTP, validate session against `GET /account`, and atomically commit session cookies.
    public func verifyOTP(email: String, otp: String, lang: String? = nil) async throws -> AccountInfo {
        let activeLang = lang ?? store.effectiveLang.rawValue
        let initialSignout = store.snapshot().signoutEpoch
        let cleanOTP = otp.filter(\.isNumber)

        var (req, _) = makeAccountRequest(path: "/account/auth/sign-in/email-otp", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
            "otp": cleanOTP,
        ])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        guard (200..<300).contains(http.statusCode) else {
            let msg = parseErrorMessage(data: data, status: http.statusCode)
            if http.statusCode >= 500 {
                reportErrorAsync(whereTag: "ios_api_http", message: "POST /sign-in/email-otp HTTP \(http.statusCode): \(msg)")
            }
            throw SignInRefusal(.code, status: http.statusCode, data: data)
        }
        return try await commitValidatedSession(from: http, activeLang: activeLang, initialSignout: initialSignout)
    }

    public func fetchPasskeyLoginOptions(lang: String? = nil) async throws -> PasskeyLoginOptions {
        let activeLang = lang ?? store.effectiveLang.rawValue
        var (req, _) = makeAccountRequest(path: "/account/auth/passkey/options", method: "POST", lang: activeLang, useStoreCookie: false)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
        return try JSONDecoder().decode(PasskeyLoginOptions.self, from: data)
    }

    public func verifyPasskeyLogin(payload: PasskeyAssertionPayload, lang: String? = nil) async throws -> AccountInfo {
        let activeLang = lang ?? store.effectiveLang.rawValue
        let initialSignout = store.snapshot().signoutEpoch
        var (req, _) = makeAccountRequest(path: "/account/auth/passkey/verify", method: "POST", lang: activeLang, useStoreCookie: false)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "id": payload.id,
            "authenticatorData": payload.authenticatorData,
            "clientDataJSON": payload.clientDataJSON,
            "signature": payload.signature,
        ])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
        return try await commitValidatedSession(from: http, activeLang: activeLang, initialSignout: initialSignout)
    }

    public func listPasskeys(lang: String? = nil) async throws -> [AccountPasskeyInfo] {
        let activeLang = lang ?? store.effectiveLang.rawValue
        let (req, snap) = makeAccountRequest(path: "/account/passkeys", method: "GET", lang: activeLang)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        _ = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch)
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
        struct Res: Decodable { let passkeys: [AccountPasskeyInfo] }
        return try JSONDecoder().decode(Res.self, from: data).passkeys
    }

    public func fetchPasskeyRegisterOptions(lang: String? = nil) async throws -> PasskeyRegisterOptions {
        let activeLang = lang ?? store.effectiveLang.rawValue
        var (req, snap) = makeAccountRequest(path: "/account/passkeys/register/options", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        _ = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch)
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
        return try JSONDecoder().decode(PasskeyRegisterOptions.self, from: data)
    }

    public func verifyPasskeyRegister(payload: PasskeyRegistrationPayload, lang: String? = nil) async throws -> AccountPasskeyInfo {
        let activeLang = lang ?? store.effectiveLang.rawValue
        var (req, snap) = makeAccountRequest(path: "/account/passkeys/register/verify", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "id": payload.id,
            "attestationObject": payload.attestationObject,
            "clientDataJSON": payload.clientDataJSON,
            "label": payload.label,
        ])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        _ = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch)
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
        struct Res: Decodable { let passkey: AccountPasskeyInfo }
        return try JSONDecoder().decode(Res.self, from: data).passkey
    }

    public func deletePasskey(id: String, lang: String? = nil) async throws {
        let activeLang = lang ?? store.effectiveLang.rawValue
        var (req, snap) = makeAccountRequest(path: "/account/passkeys/delete", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["id": id])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        _ = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch)
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
    }

    private func commitValidatedSession(
        from http: HTTPURLResponse,
        activeLang: String,
        initialSignout: UInt64
    ) async throws -> AccountInfo {
        var staged: [String: String?] = [:]
        var activeCookies: [String: String] = [:]
        for raw in Self.extractSetCookies(from: http) {
            if let (name, val, expired) = SessionStore.parseSetCookie(raw) {
                staged[name] = expired ? nil : val
                if expired { activeCookies.removeValue(forKey: name) } else { activeCookies[name] = val }
            }
        }
        guard let candidateHeader = SessionStore.formatCookieHeader(activeCookies) else {
            throw RooftopAPIError.missingSessionCookie
        }

        // Validate candidate session via GET /account before installing into Keychain.
        let (acctReq, _) = makeAccountRequest(path: "/account", method: "GET", lang: activeLang, cookieOverride: candidateHeader, useStoreCookie: false)
        let (acctData, acctResp) = try await session.data(for: acctReq)
        guard let acctHttp = acctResp as? HTTPURLResponse, (200..<300).contains(acctHttp.statusCode) else {
            throw RooftopAPIError.missingSessionCookie
        }
        for raw in Self.extractSetCookies(from: acctHttp) {
            if let (name, val, expired) = SessionStore.parseSetCookie(raw) {
                staged[name] = expired ? nil : val
            }
        }
        let info = try JSONDecoder().decode(AccountInfo.self, from: acctData)
        guard info.signedIn else {
            throw RooftopAPIError.missingSessionCookie
        }
        guard store.commitSignInCookies(staged, expectedSignoutEpoch: initialSignout) else {
            throw RooftopAPIError.signInCancelled
        }
        return info
    }

    public func updateAccount(name: String? = nil, langPref: String? = nil, prefs: AccountPrefs? = nil, lang: String? = nil) async throws -> AccountInfo {
        let activeLang = lang ?? store.effectiveLang.rawValue
        var (req, snap) = makeAccountRequest(path: "/account", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = [:]
        if let name { body["name"] = name }
        if let langPref { body["lang"] = langPref }
        if let prefs, !prefs.isEmpty {
            var p: [String: Any] = [:]
            if let theme = prefs.theme { p["theme"] = theme }
            if let fontSize = prefs.fontSize { p["fontSize"] = fontSize }
            if let chatStyleView = prefs.chatStyleView { p["chatStyleView"] = chatStyleView }
            if let ambiance = prefs.ambiance { p["ambiance"] = ambiance }
            if let accent = prefs.accent { p["accent"] = accent }
            if !p.isEmpty { body["prefs"] = p }
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        _ = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch)
        guard (200..<300).contains(http.statusCode) else {
            if name != nil { throw SignInRefusal(.name, status: http.statusCode, data: data) }
            throw RooftopAPIError.http(http.statusCode, parseErrorMessage(data: data, status: http.statusCode))
        }
        if name != nil {
            store.clearPassCache()
        }
        return try JSONDecoder().decode(AccountInfo.self, from: data)
    }

    public func getPass(for targetURL: String, lang: String? = nil) async throws -> String {
        let aud = RooftopConfig.audience(of: targetURL)
        if let cached = store.cachedPass(for: aud) {
            return cached
        }
        let activeLang = lang ?? store.effectiveLang.rawValue
        for attempt in 0..<2 {
            var (req, snap) = makeAccountRequest(path: "/account/token", method: "POST", lang: activeLang)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: ["aud": aud])
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                throw RooftopAPIError.network("Invalid response")
            }
            guard let updated = store.absorbSetCookies(Self.extractSetCookies(from: http), expectedAuth: snap.authEpoch) else {
                throw RooftopAPIError.authChanged
            }
            if http.statusCode == 401 {
                let latest = store.snapshot()
                if attempt == 0 && latest.authEpoch == updated.authEpoch && latest.cookieRev != updated.cookieRev && latest.header != nil {
                    continue
                }
                store.clearInvalidatedSession(expectedAuth: updated.authEpoch, expectedRev: updated.cookieRev)
                throw RooftopAPIError.unauthorized
            }
            guard (200..<300).contains(http.statusCode) else {
                if http.statusCode >= 500 {
                    reportErrorAsync(whereTag: "home_pass", message: "POST /account/token HTTP \(http.statusCode) aud=\(aud)")
                }
                throw RooftopAPIError.http(http.statusCode, "Token HTTP \(http.statusCode)")
            }
            struct TokenReply: Decodable { let token: String }
            let reply: TokenReply
            do {
                reply = try JSONDecoder().decode(TokenReply.self, from: data)
            } catch {
                reportError(whereTag: "home_pass", error: error, context: "decode /account/token aud=\(aud)")
                throw error
            }
            guard store.storePass(reply.token, for: aud, expectedAuth: updated.authEpoch) else {
                throw RooftopAPIError.authChanged
            }
            return reply.token
        }
        throw RooftopAPIError.unauthorized
    }

    public func signOut() async {
        let activeLang = store.effectiveLang.rawValue
        let prevCookie = store.replaceCookieHeader(nil)
        store.clearAccountData()
        guard let prevCookie, !prevCookie.isEmpty else { return }
        var (req, _) = makeAccountRequest(path: "/account/signout", method: "POST", lang: activeLang, cookieOverride: prevCookie, useStoreCookie: false)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        _ = try? await session.data(for: req)
    }

    public func deleteAccount() async throws {
        let activeLang = store.effectiveLang.rawValue
        var (req, _) = makeAccountRequest(path: "/account/delete", method: "POST", lang: activeLang)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, parseErrorMessage(data: data, status: code))
        }
        store.clearAccountData()
    }

    public func listDevices() async throws -> [AccountDevice] {
        let (req, _) = makeAccountRequest(path: "/account/devices", method: "GET", lang: store.effectiveLang.rawValue)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, parseErrorMessage(data: data, status: code))
        }
        struct Res: Decodable { let devices: [AccountDevice] }
        return try JSONDecoder().decode(Res.self, from: data).devices
    }

    public func revokeDevice(id: String) async throws {
        try await askDevices("revoke", ["id": id])
    }

    /// An empty name gives the device back its own.
    public func renameDevice(id: String, label: String) async throws {
        try await askDevices("rename", ["id": id, "label": label])
    }

    public func revokeOtherDevices() async throws {
        try await askDevices("revoke-others", [:])
    }

    private func askDevices(_ what: String, _ body: [String: String]) async throws {
        var (req, _) = makeAccountRequest(path: "/account/devices/\(what)", method: "POST", lang: store.effectiveLang.rawValue)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, parseErrorMessage(data: data, status: code))
        }
    }

    // MARK: - Spaces, Catch-up, Files, GIFs, Translate, Feedback, Errors

    public func createPlace(name: String, isPrivate: Bool) async throws -> String {
        let lang = store.effectiveLang.rawValue
        let pass = try await getPass(for: frontURL, lang: lang)
        var req = URLRequest(url: URL(string: "\(frontURL)/api/places")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        req.timeoutInterval = 15
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "name": name.trimmingCharacters(in: .whitespacesAndNewlines),
            "access": isPrivate ? "private" : "public",
            "lang": lang,
        ])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        guard (200..<300).contains(http.statusCode), let address = obj["address"] as? String else {
            throw RooftopAPIError.serverError(CreateRefusal.code(status: http.statusCode, error: obj["error"] as? String, max: obj["max"] as? Int))
        }
        return address
    }

    /// One use, counted without who (`server/counts/steps.ts`). It never holds nor fails what it counts.
    func countUse(_ event: String, detail: String) {
        Task.detached(priority: .utility) { [self] in
            guard let url = URL(string: "\(frontURL)/api/telemetry"), let pass = try? await getPass(for: frontURL) else { return }
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.timeoutInterval = 4
            req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
            req.setValue("text/plain", forHTTPHeaderField: "Content-Type")
            req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["event": event, "system": "ios", "detail": detail])
            _ = try? await session.data(for: req)
        }
    }

    public func leavePlace(baseURL: String) async throws {
        let clean = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let pass = try await getPass(for: clean)
        var req = URLRequest(url: URL(string: "\(clean)/api/leave")!)
        req.httpMethod = "POST"
        req.httpBody = Data(pass.utf8)
        let (_, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw RooftopAPIError.network("Invalid response")
        }
        if http.statusCode == 403 {
            throw RooftopAPIError.serverError("owner")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw RooftopAPIError.http(http.statusCode, "Leave failed")
        }
    }

    public func fetchCatchup(serverFilter: String? = nil) async throws -> HomeCatchupResponse {
        let pass = try await getPass(for: frontURL)
        var comps = URLComponents(string: "\(frontURL)/api/home/catchup")!
        var items = [URLQueryItem(name: "limit", value: "40")]
        if let serverFilter, !serverFilter.isEmpty {
            items.append(URLQueryItem(name: "server", value: serverFilter))
        }
        comps.queryItems = items
        var req = URLRequest(url: comps.url!)
        req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, "Catch-up failed")
        }
        return try JSONDecoder().decode(HomeCatchupResponse.self, from: data)
    }

    public func uploadFile(
        baseURL: String,
        isHome: Bool,
        uploadToken: String,
        data: Data,
        filename: String,
        mimeType: String,
        width: Int = 0,
        height: Int = 0,
        patient: Bool = true,
        progress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> FileRef {
        guard data.count <= RooftopConfig.uploadMaxBytes else {
            throw RooftopAPIError.upload(UploadRefusal.tooLarge.text(L10n(store.effectiveLang)), .tooLarge, 413)
        }
        let clean = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let path = isHome ? "/api/home/files" : "/api/files"
        var comps = URLComponents(string: "\(clean)\(path)")!
        comps.queryItems = [
            URLQueryItem(name: "name", value: filename),
            URLQueryItem(name: "w", value: "\(width)"),
            URLQueryItem(name: "h", value: "\(height)"),
        ]
        var req = URLRequest(url: comps.url!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(uploadToken)", forHTTPHeaderField: "Authorization")
        req.setValue(mimeType, forHTTPHeaderField: "Content-Type")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        return try await sendFile(req, data: data, path: path, patient: patient, progress: progress)
    }

    /// A sound of one's own, as this app made it (a WAV): its file on the front desk.
    func uploadSound(_ wav: Data, uploadToken: String) async throws -> FileRef {
        var req = URLRequest(url: URL(string: "\(frontURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")))/api/home/files?sound")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(uploadToken)", forHTTPHeaderField: "Authorization")
        req.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        return try await sendFile(req, data: wav, path: "/api/home/files?sound", patient: true, progress: nil)
    }

    /// `patient`: asks again by itself, a few times, a server that could not check the file.
    private func sendFile(_ req: URLRequest, data: Data, path: String, patient: Bool, progress: (@Sendable (Double) -> Void)?) async throws -> FileRef {
        var waits = patient ? UploadRefusal.uncheckedWaits[...] : []
        while true {
            let (respData, response) = try await transferSession.upload(for: req, from: data, delegate: progress.map(UploadProgress.init))
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if (200..<300).contains(code) { return try JSONDecoder().decode(FileRef.self, from: respData) }
            if let refusal = UploadRefusal(status: code, body: respData) {
                if refusal == .unchecked, let wait = waits.popFirst() {
                    try await Task.sleep(nanoseconds: wait)
                    continue
                }
                throw RooftopAPIError.upload(refusal.text(L10n(store.effectiveLang)), refusal, code)
            }
            let msg = parseErrorMessage(data: respData, status: code)
            if code == 0 || code >= 500 {
                reportErrorAsync(whereTag: "ios_upload", message: "upload \(path) HTTP \(code): \(msg)")
            }
            // The server's own words are for its log: here, that it did not go.
            throw RooftopAPIError.upload(L10n(store.effectiveLang).t("Impossible d'envoyer ce fichier, réessaie", "Could not upload this file, try again"), nil, code)
        }
    }

    /// Upload an opaque client-side AES-256-GCM encrypted blob (`?encrypted=1`) for E2EE DMs or encrypted private channels.
    public func uploadEncryptedFile(
        baseURL: String,
        isHome: Bool,
        uploadToken: String,
        ciphertext: Data,
        patient: Bool = true,
        progress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> FileRef {
        guard ciphertext.count <= RooftopConfig.uploadMaxBytes + 4096 else {
            throw RooftopAPIError.upload(UploadRefusal.tooLarge.text(L10n(store.effectiveLang)), .tooLarge, 413)
        }
        let clean = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let path = isHome ? "/api/home/files" : "/api/files"
        var comps = URLComponents(string: "\(clean)\(path)")!
        comps.queryItems = [URLQueryItem(name: "encrypted", value: "1")]
        var req = URLRequest(url: comps.url!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(uploadToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        return try await sendFile(req, data: ciphertext, path: "encrypted \(path)", patient: patient, progress: progress)
    }

    /// Download raw bytes (for in-memory AES-256-GCM decryption of E2EE attachments without disk caching).
    public func downloadRawData(url: URL) async throws -> Data {
        var req = URLRequest(url: url)
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await transferSession.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, "Download HTTP \(code)")
        }
        return data
    }

    /// The file of a sound someone plays: dropped on the way once it weighs more than a sound may.
    func downloadSound(url: URL) async throws -> Data {
        var req = URLRequest(url: url)
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        let (bytes, response) = try await transferSession.bytes(for: req)
        // Given up or read whole, nothing goes on behind.
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, "Download HTTP \(code)")
        }
        guard http.expectedContentLength <= Int64(Soundbox.bytesMax) else { throw SoundLoads.TooLarge() }
        return try await SoundLoads.gathered(bytes, max: Soundbox.bytesMax)
    }

    public func searchGifs(query: String) async -> [GifItem] {
        var comps = URLComponents(string: "\(frontURL)/api/gifs")!
        comps.queryItems = [
            URLQueryItem(name: "q", value: query.trimmingCharacters(in: .whitespacesAndNewlines)),
            URLQueryItem(name: "lang", value: store.effectiveLang.rawValue),
        ]
        guard let url = comps.url else { return [] }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return [] }
            struct GifEnvelope: Decodable { let gifs: [GifItem]? }
            return (try? JSONDecoder().decode(GifEnvelope.self, from: data).gifs) ?? []
        } catch {
            return []
        }
    }

    /// The title and picture of a link, read by the server, or nil when it knows nothing of it.
    public func linkPreview(for link: URL) async -> LinkPreview? {
        guard let url = Self.linkPreviewURL(frontURL: frontURL, link: link) else { return nil }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return nil }
            struct PreviewEnvelope: Decodable { let preview: LinkPreview? }
            return (try? JSONDecoder().decode(PreviewEnvelope.self, from: data))?.preview
        } catch {
            return nil
        }
    }

    static func linkPreviewURL(frontURL: String, link: URL) -> URL? {
        // What follows `#` never leaves the device: a site may keep a key there.
        var target = URLComponents(url: link, resolvingAgainstBaseURL: false)
        target?.fragment = nil
        guard let address = target?.string, var comps = URLComponents(string: "\(frontURL)/api/preview") else { return nil }
        comps.queryItems = [URLQueryItem(name: "url", value: address)]
        // The server reads a bare `+` as a space.
        comps.percentEncodedQuery = comps.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return comps.url
    }

    /// nil when the server could not be asked, which is not the same as nothing there.
    public func discoverPlaces(query: String = "", tag: String = "") async -> [PublicPlace]? {
        var comps = URLComponents(string: "\(frontURL)/api/places")!
        var items: [URLQueryItem] = []
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !q.isEmpty { items.append(URLQueryItem(name: "q", value: q)) }
        let t = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { items.append(URLQueryItem(name: "tag", value: t)) }
        if !items.isEmpty { comps.queryItems = items }
        guard let url = comps.url else { return nil }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return nil }
            struct PlacesEnvelope: Decodable { let places: [PublicPlace]? }
            return try JSONDecoder().decode(PlacesEnvelope.self, from: data).places
        } catch {
            return nil
        }
    }

    /// Checks whether a third-party address runs a standalone Rooftop server: no cookies, no auth, no redirects, 64 KB cap.
    public func probeSelfHost(base: String) async -> SelfHostProbe? {
        let clean = base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(clean)/api/info") else { return nil }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 8
        cfg.timeoutIntervalForResource = 8
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        let probeSession = URLSession(configuration: cfg, delegate: SelfHostNoRedirectDelegate(), delegateQueue: nil)
        defer { probeSession.finishTasksAndInvalidate() }
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        do {
            let (data, response) = try await probeSession.data(for: req)
            guard let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  data.count <= AddServer.probeMaxBytes else { return nil }
            return AddServer.parseSelfHostInfo(data, fallbackHost: AddServer.customServerHost(clean))
        } catch {
            return nil
        }
    }

    // MARK: - Self-Hosted VPS Owner API (`/api/server/hosting*`, Bearer-only, zero cookies)

    private func hostingRequest(
        baseURL: String,
        path: String,
        method: String,
        uploadToken: String,
        body: Data? = nil
    ) async throws -> Data {
        let clean = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(clean)\(path)") else {
            throw RooftopAPIError.http(0, "invalid_server")
        }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 20
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        let hostingSession = URLSession(configuration: cfg, delegate: SelfHostNoRedirectDelegate(), delegateQueue: nil)
        defer { hostingSession.finishTasksAndInvalidate() }
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = method
        req.setValue("Bearer \(uploadToken)", forHTTPHeaderField: "Authorization")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await hostingSession.data(for: req)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let msg = (obj["error"] as? String) ?? (obj["message"] as? String),
               !msg.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                throw RooftopAPIError.http(code, msg)
            }
            throw RooftopAPIError.http(code, parseErrorMessage(data: data, status: code))
        }
        return data
    }

    public func fetchHosting(baseURL: String, uploadToken: String) async throws -> HostingSnapshot {
        let data = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting", method: "GET", uploadToken: uploadToken)
        return try JSONDecoder().decode(HostingSnapshot.self, from: data)
    }

    public func saveHostingAuth(baseURL: String, uploadToken: String, auth: HostingAuthMethods) async throws {
        let body = try JSONSerialization.data(withJSONObject: [
            "emailCode": auth.emailCode,
            "emailPassword": auth.emailPassword,
            "passkey": auth.passkey,
        ])
        _ = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting/auth-methods", method: "POST", uploadToken: uploadToken, body: body)
    }

    public func saveHostingSmtp(baseURL: String, uploadToken: String, req: HostingSmtpSaveRequest) async throws {
        let body = try JSONEncoder().encode(req)
        _ = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting/smtp", method: "POST", uploadToken: uploadToken, body: body)
    }

    public func clearHostingSmtp(baseURL: String, uploadToken: String) async throws {
        _ = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting/smtp", method: "DELETE", uploadToken: uploadToken)
    }

    public func testHostingSmtp(baseURL: String, uploadToken: String, to: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["to": to.trimmingCharacters(in: .whitespacesAndNewlines)])
        _ = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting/smtp/test", method: "POST", uploadToken: uploadToken, body: body)
    }

    public func setHostingAccountBan(baseURL: String, uploadToken: String, accountID: String, banned: Bool) async throws {
        let enc = accountID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? accountID
        let body = try JSONSerialization.data(withJSONObject: ["on": banned])
        _ = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting/accounts/\(enc)/ban", method: "POST", uploadToken: uploadToken, body: body)
    }

    public func deleteHostingAccount(baseURL: String, uploadToken: String, accountID: String) async throws {
        let enc = accountID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? accountID
        _ = try await hostingRequest(baseURL: baseURL, path: "/api/server/hosting/accounts/\(enc)", method: "DELETE", uploadToken: uploadToken)
    }

    public func translate(text: String, targetLang: String) async throws -> (text: String, sameLanguage: Bool) {
        try await postTranslation(pass: getPass(for: frontURL), text: text, targetLang: targetLang)
    }

    /// What one is writing: `place` is looked at just before the words leave, and they stay here if it is encrypted.
    func translateDraft(text: String, targetLang: String, place: @MainActor () -> DraftPlace) async throws -> (text: String, sameLanguage: Bool) {
        try await DraftTranslation.send(place: { await place() }, prepare: { try await getPass(for: frontURL) }) {
            try await postTranslation(pass: $0, text: text, targetLang: targetLang)
        }
    }

    private func postTranslation(pass: String, text: String, targetLang: String) async throws -> (text: String, sameLanguage: Bool) {
        var req = URLRequest(url: URL(string: "\(frontURL)/api/translate")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "text": text,
            "targetLang": targetLang,
        ])
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if let refusal = TranslateRefusal(status: code, body: data) { throw refusal }
            throw RooftopAPIError.http(code, parseErrorMessage(data: data, status: code))
        }
        struct Reply: Decodable { let text: String?; let sameLanguage: Bool? }
        let parsed = try JSONDecoder().decode(Reply.self, from: data)
        return ((parsed.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines), parsed.sameLanguage == true)
    }

    /// Sound of the feedback sheet, for the words in it. `live`: the sentence is still being said.
    public func transcribeFeedbackAudio(wavData: Data, lang: String, live: Bool) async -> (status: Int, body: Data) {
        guard let pass = try? await getPass(for: frontURL) else { return (403, Data()) }
        guard let url = URL(string: "\(frontURL)/api/f/stt?lang=\(lang.lowercased().prefix(2))\(live ? "&live=1" : "")") else { return (0, Data()) }
        var req = URLRequest(url: url, timeoutInterval: 12)
        req.httpMethod = "POST"
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
        req.httpBody = wavData
        guard let (data, response) = try? await session.data(for: req) else { return (0, Data()) }
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    /// `id` is the same from one try to the next: the server files it once.
    public func sendFeedback(
        id: String,
        text: String,
        shotsDataURLs: [String] = [],
        videoDataURL: String? = nil,
        spoken: Bool = false,
        viewName: String = "ios-native",
        size: String = "",
        diagnostics: String? = nil
    ) async throws {
        let pass = try? await getPass(for: frontURL)
        var req = URLRequest(url: URL(string: "\(frontURL)/api/feedback")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let pass {
            req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
        }
        let sysVer = await MainActor.run { UIDevice.current.systemVersion }
        let model = await MainActor.run { UIDevice.current.model }
        let diag = diagnostics ?? "app=rooftop-ios-native version=\(RooftopConfig.appVersionString)\nos=iOS \(sysVer) device=\(model)"
        var payload: [String: Any] = [
            "id": id,
            "text": text.trimmingCharacters(in: .whitespacesAndNewlines),
            "version": RooftopConfig.appVersionString,
            "platform": "ios",
            "view": viewName,
            "size": size,
            "source": "ios-native",
            "spoken": spoken,
            "diagnostics": diag,
        ]
        if !shotsDataURLs.isEmpty {
            payload["shots"] = Array(shotsDataURLs.prefix(6))
        }
        if let videoDataURL, !videoDataURL.isEmpty {
            payload["video"] = videoDataURL
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let (data, response) = try await transferSession.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw RooftopAPIError.http(code, parseErrorMessage(data: data, status: code))
        }
    }

    /// Reports a Swift `Error` to `POST {frontURL}/api/report` -> Zenhook `#errors`,
    /// automatically dropping offline/cancelled/expected client errors and scrubbing secrets/PII.
    public func reportError(whereTag: String, error: Error, context: String? = nil) {
        guard !RooftopErrorScrubber.isTransientNetwork(error) else { return }
        let msg = RooftopErrorScrubber.describeError(error, context: context)
        reportErrorAsync(whereTag: whereTag, message: msg)
    }

    public func reportErrorAsync(whereTag: String, message: String) {
        let safeWhere = RooftopErrorScrubber.sanitizeWhereTag(whereTag)
        let clean = RooftopErrorScrubber.scrub(message)
        guard clean.count >= 4, !RooftopErrorScrubber.isTransientNetworkMessage(clean) else { return }
        let dedupKey = "\(safeWhere):\(clean.prefix(80))"
        reportLock.lock()
        let now = Date()
        if let prev = lastReported[dedupKey], now.timeIntervalSince(prev) < 600 {
            reportLock.unlock()
            return
        }
        if lastReported.count >= 64 {
            lastReported = lastReported.filter { now.timeIntervalSince($0.value) < 600 }
        }
        lastReported[dedupKey] = now
        reportLock.unlock()

        Task.detached(priority: .utility) { [session, frontURL] in
            _ = await Self.postErrorReport(session: session, frontURL: frontURL, whereTag: safeWhere, message: clean)
        }
    }

    /// Delivers a crash/error report and returns `true` only on HTTP 2xx so callers can clear persisted crash breadcrumbs safely.
    public func reportErrorDelivered(whereTag: String, message: String) async -> Bool {
        let safeWhere = RooftopErrorScrubber.sanitizeWhereTag(whereTag)
        let clean = RooftopErrorScrubber.scrub(message)
        guard clean.count >= 4 else { return false }
        return await Self.postErrorReport(session: session, frontURL: frontURL, whereTag: safeWhere, message: clean)
    }

    private static func postErrorReport(session: URLSession, frontURL: String, whereTag: String, message: String) async -> Bool {
        guard let url = URL(string: "\(frontURL)/api/report") else { return false }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
        let body: [String: Any] = [
            "where": whereTag,
            "version": RooftopConfig.appVersionString,
            "system": "ios-native",
            "message": message,
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let (_, response) = try? await session.data(for: req),
              let http = response as? HTTPURLResponse else {
            return false
        }
        return (200...299).contains(http.statusCode)
    }

    /// Reports a voice/audio fault to `POST {frontURL}/api/audio-incident` (matching Desktop Native)
    /// so in-call iOS LiveKit/CallKit/microphone incidents appear in `/admin` and forward to Zenhook/alerts.
    public func reportAudioIncident(kind: String, detail: String, view: String = "voice", diagnostics: String? = nil) {
        let safeKind = RooftopErrorScrubber.sanitizeWhereTag(kind.lowercased())
        let cleanDetail = RooftopErrorScrubber.scrub(detail, maxLength: 240)
        guard !safeKind.isEmpty, !RooftopErrorScrubber.isTransientNetworkMessage(cleanDetail) else { return }

        reportLock.lock()
        let now = Date()
        if let prev = lastAudioIncident[safeKind], now.timeIntervalSince(prev) < 600 {
            reportLock.unlock()
            return
        }
        if lastAudioIncident.count >= 32 {
            lastAudioIncident = lastAudioIncident.filter { now.timeIntervalSince($0.value) < 600 }
        }
        lastAudioIncident[safeKind] = now
        reportLock.unlock()

        Task.detached(priority: .utility) { [weak self, session, frontURL] in
            guard let self, let url = URL(string: "\(frontURL)/api/audio-incident") else { return }
            guard let pass = try? await self.getPass(for: frontURL) else { return }
            let sysVer = await MainActor.run { UIDevice.current.systemVersion }
            let model = await MainActor.run { UIDevice.current.model }
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization")
            req.setValue("RooftopIOS/\(RooftopConfig.appVersionString)", forHTTPHeaderField: "User-Agent")
            let diagText = diagnostics ?? "app=rooftop-ios-native version=\(RooftopConfig.appVersionString) os=iOS \(sysVer) device=\(model)"
            let body: [String: Any] = [
                "kind": safeKind,
                "detail": cleanDetail,
                "platform": "ios-native",
                "version": RooftopConfig.appVersionString,
                "view": view,
                "diagnostics": RooftopErrorScrubber.scrub(diagText, maxLength: 2000),
            ]
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
            _ = try? await session.data(for: req)
        }
    }

    private func parseErrorMessage(data: Data, status: Int) -> String {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
            if let err = obj["error"] as? String, !err.isEmpty { return err }
            if let code = obj["code"] as? String, !code.isEmpty { return code }
        }
        return "HTTP \(status)"
    }
}

/// Tells how much of an upload has left the phone, from 0 to 1.
final class UploadProgress: NSObject, URLSessionTaskDelegate, Sendable {
    private let report: @Sendable (Double) -> Void

    init(_ report: @escaping @Sendable (Double) -> Void) {
        self.report = report
    }

    func urlSession(_: URLSession, task _: URLSessionTask, didSendBodyData _: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        report(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
    }
}

/// Refuses HTTP redirects when probing an untrusted third-party server address.
private final class SelfHostNoRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
