import XCTest
@testable import RooftopApp

/// Servers people run themselves, as the phone sees them: what each was asked, and the answers it is told to give.
private final class OwnSites: URLProtocol {
    struct Asked {
        let host: String
        let path: String
        let headers: [String: String]
        let body: [String: String]
    }

    struct Answer {
        var status = 200
        var headers: [String: String] = [:]
        var json = "{}"
        var redirect: String?
    }

    private static let lock = NSLock()
    private static var answers: [String: (Asked) -> Answer] = [:]
    private static var all: [Asked] = []

    static func answer(_ host: String, _ with: @escaping (Asked) -> Answer) {
        lock.withLock { answers[host] = with }
    }

    static func asked(_ host: String) -> [Asked] { lock.withLock { all.filter { $0.host == host } } }

    static func accounts() -> SelfHostAccounts {
        let setup = URLSessionConfiguration.ephemeral
        setup.protocolClasses = [OwnSites.self]
        return SelfHostAccounts(configuration: setup)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        var sent = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var some = [UInt8](repeating: 0, count: 4096)
            while case let n = stream.read(&some, maxLength: some.count), n > 0 { sent.append(contentsOf: some[0..<n]) }
            stream.close()
        }
        let url = request.url!
        let asked = Asked(
            host: url.host ?? "", path: url.path,
            headers: (request.allHTTPHeaderFields ?? [:]).reduce(into: [:]) { $0[$1.key.lowercased()] = $1.value },
            body: (try? JSONSerialization.jsonObject(with: sent)) as? [String: String] ?? [:]
        )
        let answer = Self.lock.withLock { () -> ((Asked) -> Answer)? in
            Self.all.append(asked)
            return Self.answers[asked.host]
        }?(asked) ?? Answer(status: 404)
        let http = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: nil, headerFields: answer.headers)!
        if let to = answer.redirect {
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: URL(string: to)!), redirectResponse: http)
        }
        client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

private func freshStore() -> SessionStore {
    SessionStore(defaults: UserDefaults(suiteName: "rooftop.selfhost.test.\(UUID().uuidString)")!, useKeychain: false)
}

private func host() -> String { "own-\(UUID().uuidString.prefix(8).lowercased()).test" }

final class SelfHostAccountsTests: XCTestCase {
    private func refusal(_ act: () async throws -> Void) async -> SelfHostRefusal? {
        do {
            try await act()
            return nil
        } catch { return error as? SelfHostRefusal }
    }

    func testEachServerIsOnlyEverSentItsOwnSession() async throws {
        let (one, two) = (host(), host())
        for site in [one, two] { OwnSites.answer(site) { _ in .init(json: #"{"token":"pass-\#(site)"}"#) } }
        let store = freshStore()
        _ = store.replaceCookieHeader("rooftop.session_token=of-rooftop")
        let accounts = OwnSites.accounts()
        let api = RooftopAPI(siteURL: "https://rooftop.test", frontURL: "https://new.rooftop.test", store: store, selfHost: accounts)
        accounts.keep([
            SavedCustomServer(url: "https://\(one)", name: "One", accountCookie: "rooftop.session_token=first", accountName: "mia"),
            SavedCustomServer(url: "https://\(two)", name: "Two", accountCookie: "rooftop.session_token=second"),
            SavedCustomServer(url: "https://visited.test", name: "Three"),
        ])

        for (site, session) in [(one, "first"), (two, "second")] {
            let cookie = try XCTUnwrap(api.selfHost.cookie(for: "https://\(site)/"))
            let pass = try await accounts.pass(for: "https://\(site)", cookie: cookie, lang: "fr")
            XCTAssertEqual(pass, "pass-\(site)")
            let asked = OwnSites.asked(site)
            XCTAssertEqual(asked.map(\.path), ["/account/token"])
            XCTAssertEqual(asked.first?.body, ["aud": site])
            XCTAssertEqual(asked.first?.headers["cookie"], "rooftop.session_token=\(session)")
            XCTAssertEqual(asked.first?.headers["x-lang"], "fr")
            XCTAssertTrue(asked.first?.headers["x-rooftop-device"]?.contains("ios") == true)
            XCTAssertNil(asked.first?.headers["origin"])
        }
        XCTAssertEqual(accounts.name(for: "https://\(one)"), "mia")
        XCTAssertNil(accounts.cookie(for: "https://visited.test"))
        XCTAssertNil(accounts.cookie(for: "https://new.rooftop.test"))
    }

    func testAServerCannotSendOnesSessionElsewhere() async {
        let (site, other) = (host(), host())
        OwnSites.answer(site) { _ in .init(status: 302, headers: ["Location": "https://\(other)/account/token"], redirect: "https://\(other)/account/token") }
        let no = await refusal { _ = try await OwnSites.accounts().pass(for: "https://\(site)", cookie: "rooftop.session_token=s", lang: "en") }
        XCTAssertNotNil(no)
        XCTAssertNotEqual(no?.endsSession, true)
        XCTAssertTrue(OwnSites.asked(other).isEmpty)
    }

    func testANewAccountTakesItsHandleAndOneWithoutIsAskedForIt() async throws {
        let site = host()
        OwnSites.answer(site) { asked in
            switch asked.path {
            case "/account/auth/password/sign-up": return .init(headers: ["Set-Cookie": "rooftop.session_token=new; Path=/; HttpOnly"])
            case "/account" where asked.body["name"] == "taken": return .init(status: 409, json: #"{"error":"taken"}"#)
            case "/account" where asked.body["name"] != nil: return .init(json: #"{"name":"\#(asked.body["name"]!)"}"#)
            case "/account": return .init(json: #"{"signedIn":true,"name":null}"#)
            default: return .init(status: 404)
            }
        }
        let accounts = OwnSites.accounts()
        func create(_ handle: String) async throws -> SelfHostEntry {
            try await accounts.enter("https://\(site)", email: "mia@example.com", password: "password1", creating: true, handle: handle, lang: "en")
        }
        let named = try await create("mia")
        XCTAssertEqual(named, SelfHostEntry(cookie: "rooftop.session_token=new", name: "mia"))
        let unnamed = try await create("")
        XCTAssertEqual(unnamed.handleRefused, "handle_required")
        XCTAssertNil(unnamed.name)
        let taken = try await create("taken")
        XCTAssertEqual(taken, SelfHostEntry(cookie: "rooftop.session_token=new", name: nil, handleRefused: "taken"))
    }

    func testAWrongPasswordSaysSo() async {
        let site = host()
        OwnSites.answer(site) { _ in .init(status: 401, json: #"{"error":"wrong"}"#) }
        let no = await refusal {
            _ = try await OwnSites.accounts().enter("https://\(site)", email: "a@example.com", password: "nope-nope", creating: false, handle: "", lang: "en")
        }
        XCTAssertEqual(no, SelfHostRefusal(status: 401, code: "wrong"))
        XCTAssertEqual(SelfHostForm.words(no?.code ?? "", way: .password, L10n(.en)), "Incorrect email or password.")
    }

    // MARK: - Its connection

    /// What the connection to a server says, until `done` has enough of it.
    private func heard(_ site: String, until done: @escaping ([PlaceSocketEvent]) -> Bool) async -> [PlaceSocketEvent] {
        let accounts = OwnSites.accounts()
        accounts.keep([SavedCustomServer(url: "https://\(site)", name: "Own", accountCookie: "rooftop.session_token=s", accountName: "mia")])
        let places = PlaceSocketManager(api: RooftopAPI(frontURL: "https://new.rooftop.test", store: freshStore(), selfHost: accounts), identity: .generateEphemeral())
        defer { places.disconnectAll() }
        places.connect(serverURL: "https://\(site)", displayName: "Tester", useAccountPass: true)
        let listening = Task { () -> [PlaceSocketEvent] in
            var all: [PlaceSocketEvent] = []
            for await event in places.events {
                all.append(event)
                if done(all) { break }
            }
            return all
        }
        let limit = Task {
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            listening.cancel()
        }
        defer { limit.cancel() }
        return await listening.value
    }

    private func status(_ event: PlaceSocketEvent) -> String? {
        if case .status(_, _, let detail) = event { return detail }
        return nil
    }

    private func refused(_ event: PlaceSocketEvent) -> String? {
        if case .refused(_, let reason) = event { return reason }
        return nil
    }

    func testAPassThatCannotBeMadeForNowIsAskedAgainAndNothingIsSaidWithoutIt() async {
        let site = host()
        OwnSites.answer(site) { _ in .init(status: OwnSites.asked(site).count == 1 ? 503 : 500) }
        let events = await heard(site) { $0.filter { self.status($0) == "Reconnecting…" }.count >= 2 }
        XCTAssertGreaterThanOrEqual(OwnSites.asked(site).count, 2)
        XCTAssertFalse(events.contains { status($0) == "Connecting…" }, "It went to the server without a pass")
        XCTAssertTrue(events.compactMap(refused).isEmpty, "A server in trouble signed the person out")
    }

    func testASessionTheServerDoesNotKnowIsOver() async {
        for (status, code) in [(401, "signed out"), (409, "no name yet")] {
            let site = host()
            OwnSites.answer(site) { _ in .init(status: status, json: #"{"error":"\#(code)"}"#) }
            let events = await heard(site) { !$0.compactMap(self.refused).isEmpty }
            XCTAssertEqual(events.compactMap(refused), ["identity"])
            XCTAssertEqual(OwnSites.asked(site).count, 1)
        }
    }
}

final class SelfHostFormTests: XCTestCase {
    private func pending(admin: String? = nil, auth: SelfHostAuthMethods = .init(), account: Bool = true, password: Bool = false) -> PendingSelfHost {
        PendingSelfHost(base: "https://own.test", name: "Own", admin: admin, auth: auth, needsAccount: account, needsPassword: password)
    }

    func testItStartsWhereOneIs() {
        XCTAssertEqual(SelfHostForm(pending()).step(pending()), .signIn)
        let owner = pending(admin: "key")
        XCTAssertEqual(SelfHostForm(owner).step(owner), .create)
        let codes = pending(auth: .init(emailPassword: false))
        XCTAssertEqual(SelfHostForm(codes).step(codes), .sendCode)
        XCTAssertFalse(SelfHostForm(codes).choosesWay(codes))
        XCTAssertTrue(SelfHostForm(pending()).choosesWay(pending()))
        let locked = pending(account: false, password: true)
        XCTAssertEqual(SelfHostForm(locked).step(locked), .serverPassword)
        // Signed in there already: the handle alone is missing.
        var unnamed = pending()
        unnamed.session = "rooftop.session_token=s"
        XCTAssertEqual(SelfHostForm(unnamed).step(unnamed), .handle)
        XCTAssertFalse(SelfHostForm(unnamed).choosesWay(unnamed))
    }

    func testWhatTheServerTakesMayChangeWithoutUndoingWhatOneChose() {
        var form = SelfHostForm(pending())
        form.create(true)
        form.keep(to: pending(auth: .init(emailCodeReady: true)))
        XCTAssertTrue(form.creating)
        form.keep(to: pending(auth: .init(emailPassword: false)))
        XCTAssertEqual(form.way, .code)
        XCTAssertFalse(form.creating)
    }

    func testNothingIsSentThatTheServerWouldRefuse() {
        let l10n = L10n(.en)
        var form = SelfHostForm(pending(), email: "mia", handle: "")
        XCTAssertEqual(form.wrong(pending(), l10n), "Enter a valid email address.")
        form.email = " mia@example.com "
        XCTAssertEqual(form.cleanEmail, "mia@example.com")
        XCTAssertEqual(form.wrong(pending(), l10n), "Enter your password.")
        form.password = "short"
        XCTAssertNil(form.wrong(pending(), l10n))
        form.create(true)
        XCTAssertEqual(form.wrong(pending(), l10n), "Password must be at least 8 characters.")
        form.password = "password1"
        form.handle = "mi"
        XCTAssertEqual(form.wrong(pending(), l10n), "Handle must be 3 to 16 characters.")
        form.handle = "mia"
        XCTAssertNil(form.wrong(pending(), l10n))
        XCTAssertEqual(form.wrong(pending(password: true), l10n), "A password is required for this server.")
        form.take(.code)
        XCTAssertNil(form.wrong(pending(), l10n))
        form.codeSent = true
        form.code = "12 34"
        XCTAssertEqual(form.wrong(pending(), l10n), "Enter the 6-digit code sent by email.")
        form.code = "123 456"
        XCTAssertNil(form.wrong(pending(), l10n))
    }

    func testNoAnswerIsShownAsItsCode() {
        let l10n = L10n(.en)
        for code in ["exists", "wrong", "busy", "method_disabled", "taken", "reserved", "chars", "handle_required", "down", "not_supported", "http_500", "missing_session_cookie", ""] {
            for way in [SelfHostForm.Way.password, .code] {
                let words = SelfHostForm.words(code, way: way, l10n)
                XCTAssertTrue(words.hasSuffix(".") || code == "chars", words)
                XCTAssertFalse(words.contains("_") && code != "chars", words)
            }
        }
        XCTAssertNotEqual(SelfHostForm.words("wrong", way: .code, l10n), SelfHostForm.words("wrong", way: .password, l10n))
        // A code that cannot be mailed is only the server's lack of mail when it said it has none.
        XCTAssertNotEqual(SelfHostForm.words("down", way: .code, mails: false, l10n), SelfHostForm.words("down", way: .code, mails: true, l10n))
    }
}

@MainActor
final class OwnServersOnlyTests: XCTestCase {
    private func app(_ servers: [SavedCustomServer], rooftop: Bool = false) -> AppModel {
        let store = freshStore()
        store.savedCustomServers = servers
        if rooftop { _ = store.replaceCookieHeader("rooftop.session_token=of-rooftop") }
        return AppModel(store: store, identity: .generateEphemeral(), selfHost: OwnSites.accounts())
    }

    private func saved(_ site: String, name: String = "Own") -> SavedCustomServer {
        SavedCustomServer(url: "https://\(site)", name: name, accountCookie: "rooftop.session_token=\(site)", accountName: "mia")
    }

    private func until(_ done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    func testARefusedSessionAsksToSignInAgainInPlainWords() {
        let site = host()
        let app = app([saved(site)])
        app.openOwnServers()
        XCTAssertEqual(app.activeServerURL, "https://\(site)")
        app.handlePlaceEvent(.refused(serverURL: "https://\(site)", reason: "identity"))

        XCTAssertNil(app.savedCustomServers.first?.accountCookie)
        XCTAssertNil(app.store.savedCustomServers.first?.accountCookie)
        XCTAssertNil(app.api.selfHost.cookie(for: "https://\(site)"))
        XCTAssertEqual(app.savedCustomServers.first?.accountName, "mia")
        let words = app.l10n.t("Connecte-toi à ton compte local sur ce serveur.", "Sign in to your local account on this server.")
        XCTAssertEqual(app.pendingSelfHost?.base, "https://\(site)")
        XCTAssertEqual(app.pendingSelfHost?.error, words)
        XCTAssertEqual(app.pendingSelfHost?.needsAccount, true)
        XCTAssertEqual(app.serverNeedsSignIn, words)
        XCTAssertNil(app.toastMessage)

        // Left without signing in: the server still says why it shows nothing, and the way back.
        app.cancelSelfHost()
        XCTAssertEqual(app.serverNeedsSignIn, words)
    }

    func testAServerBehindNeverOpensItsPageOverAnother() {
        let (here, behind) = (host(), host())
        let app = app([saved(here), saved(behind, name: "Behind")])
        app.selectSpace(slug: AddServer.customSpaceSlug(for: "https://\(here)"))
        app.handlePlaceEvent(.refused(serverURL: "https://\(behind)", reason: "identity"))
        XCTAssertNil(app.pendingSelfHost)
        XCTAssertNil(app.serverNeedsSignIn)
        XCTAssertNil(app.toastMessage)
        XCTAssertNotNil(app.savedCustomServers.first { $0.url == "https://\(here)" }?.accountCookie)
        XCTAssertNil(app.savedCustomServers.first { $0.url == "https://\(behind)" }?.accountCookie)
    }

    func testAnUnknownRefusalIsNeverShownAsItsCode() {
        let site = host()
        let app = app([saved(site)])
        app.openOwnServers()
        app.handlePlaceEvent(.refused(serverURL: "https://\(site)", reason: "some_new_code"))
        XCTAssertEqual(app.toastMessage, app.l10n.t("Connexion refusée par le serveur.", "Connection refused by server."))
    }

    func testSigningInAgainKeepsWhatWasThere() async {
        let site = host()
        OwnSites.answer(site) { asked in
            switch asked.path {
            case "/account/auth/password/sign-in": return .init(headers: ["Set-Cookie": "rooftop.session_token=again; Path=/"])
            case "/account": return .init(json: #"{"signedIn":true,"name":"mia"}"#)
            default: return .init(status: 503)
            }
        }
        var server = saved(site)
        server.password = "door"
        server.addedAtMs = 5
        var after = saved(host(), name: "After")
        after.addedAtMs = 9
        let app = app([server, after])
        app.openOwnServers()
        app.handlePlaceEvent(.refused(serverURL: "https://\(site)", reason: "identity"))
        guard let pending = app.pendingSelfHost else { return XCTFail("Nothing asks to sign in") }
        var form = app.selfHostForm(pending)
        XCTAssertEqual(form.handle, "mia")
        form.email = "mia@example.com"
        form.password = "password1"
        let answer = await app.submitSelfHost(form)
        XCTAssertEqual(answer, .entered)
        XCTAssertNil(app.pendingSelfHost)
        XCTAssertNil(app.serverNeedsSignIn)
        XCTAssertEqual(app.savedCustomServers.map(\.name), ["Own", "After"])
        XCTAssertEqual(app.savedCustomServers.first?.accountCookie, "rooftop.session_token=again")
        XCTAssertEqual(app.savedCustomServers.first?.password, "door")
        XCTAssertEqual(app.api.selfHost.cookie(for: "https://\(site)"), "rooftop.session_token=again")
    }

    func testWithoutARooftopAccountNothingOfItShows() async {
        let site = host()
        let app = app([saved(site)])
        XCTAssertTrue(app.onOwnServersOnly)
        app.openOwnServers()
        XCTAssertEqual(app.tabs, [.servers, .profile])
        XCTAssertEqual(app.selectedTab, .servers)
        app.selectedTab = .messages
        XCTAssertEqual(app.selectedTab, .servers)
        XCTAssertEqual(app.orderedSpaces.map(\.name), ["Own"])
        XCTAssertEqual(app.myHandle, "mia")
        let hosted = await app.joinServer("https://rooftop.gg/i/guild")
        XCTAssertEqual(hosted, .needsRooftop)
        // The link of one of Rooftop's servers leads to the page that signs in to it, and back.
        app.handleIncomingURL(URL(string: "https://rooftop.gg/i/guild")!)
        XCTAssertTrue(app.signInAsked)
        app.openOwnServers()
        XCTAssertFalse(app.signInAsked)

        XCTAssertFalse(self.app([saved(site)], rooftop: true).onOwnServersOnly)
        XCTAssertFalse(self.app([]).onOwnServersOnly)
    }

    func testAMessageLeavesWithoutARooftopAccountAsWhoOneIsThere() {
        let site = host()
        let app = app([saved(site)])
        app.openOwnServers()
        let base = "https://\(site)"
        app.store.pinEncryptedChannels(["c1"], for: base)
        func welcome(as me: String) {
            app.handlePlaceEvent(.welcome(PlaceWelcomePayload(
                serverURL: base, me: me, info: ServerInfo(name: "Own"), channels: [Channel(id: "c1", name: "vip", kind: "text")],
                categories: [], roles: [], members: [], uploadToken: nil, invite: nil, staff: false, caps: nil
            )))
        }
        var left: [String] = []
        app.encryptedSendOverrideForTesting = { _, _, text, _, _, _ in
            left.append(text)
            return nil
        }
        welcome(as: "mia-there")
        let room = ChatDestination.channel(serverURL: base, channelID: "c1", title: "#vip")
        app.sendMessage(to: room, text: "Bonjour", nonce: "n1")
        XCTAssertEqual(left, ["Bonjour"])
        XCTAssertEqual(app.buildOutgoingPersona()?.name ?? "mia", "mia", "Another name went with the message")

        // Written, then someone else signs in there: it is not theirs to send.
        app.handlePlaceEvent(.status(serverURL: base, connected: false, detail: "Reconnecting…"))
        app.sendMessage(to: room, text: "De Mia", nonce: "n2")
        welcome(as: "zoe-there")
        XCTAssertFalse(left.contains("De Mia"))
        XCTAssertFalse(app.outbox.items.contains { $0.nonce == "n2" })
    }

    func testTakingAServerOffSignsOutThereAndTheLastOneLeadsToSigningIn() async throws {
        let site = host()
        OwnSites.answer(site) { _ in .init() }
        let app = app([saved(site)])
        app.openOwnServers()
        try await app.leaveServer(slug: AddServer.customSpaceSlug(for: "https://\(site)"))
        XCTAssertTrue(app.savedCustomServers.isEmpty)
        XCTAssertFalse(app.onOwnServersOnly)
        await until { OwnSites.asked(site).contains { $0.path == "/account/signout" } }
        XCTAssertEqual(OwnSites.asked(site).last { $0.path == "/account/signout" }?.headers["cookie"], "rooftop.session_token=\(site)")
    }
}
