import XCTest
@testable import RooftopApp

final class AddServerTests: XCTestCase {
    private func place(_ slug: String) throws -> PublicPlace {
        try JSONDecoder().decode(PublicPlace.self, from: Data(#"{"slug":"\#(slug)","name":"\#(slug)","address":"https://\#(slug).example","online":0,"members":1}"#.utf8))
    }
    private func slugs(_ places: [PublicPlace], _ mine: Set<String>, searching: Bool, all: Bool) -> String {
        AddServer.shown(places, mine: mine, searching: searching, all: all).rows.map(\.slug).joined()
    }

    /// The cases of `shared/spaces.test.ts`.
    func testARoomInOneTapBearsTheNameOfWhoMakesIt() {
        XCTAssertEqual(AddServer.quickVoiceRoomName("Alex", french: true), "Salon de Alex")
        XCTAssertEqual(AddServer.quickVoiceRoomName("Alex", french: false), "Alex's room")
        XCTAssertEqual(AddServer.quickVoiceRoomName("   ", french: true), "Mon salon")
        XCTAssertEqual(AddServer.quickVoiceRoomName("", french: false), "My room")
        XCTAssertLessThanOrEqual(AddServer.quickVoiceRoomName(String(repeating: "A", count: 40), french: false).count, 32)
        XCTAssertEqual(AddServer.quickVoiceRoomName(" A\u{0}\n  B ", french: true), "Salon de A B")
        XCTAssertEqual(AddServer.quickVoiceRoomName(String(repeating: "\u{1F600}", count: 40), french: true).unicodeScalars.count, 32)
    }

    func testARoomInOneTapOpensOnesOwnServerAgainNeverTheOfficialOne() {
        let hub = SpaceEntry(slug: "hub", name: "Rooftop", owner: true)
        let friends = SpaceEntry(slug: "guild", name: "Guild")
        let mine = SpaceEntry(slug: "salon", name: "Salon de Alex", owner: true)
        XCTAssertEqual(AddServer.ownedToReuse([hub, friends, mine])?.slug, "salon")
        XCTAssertNil(AddServer.ownedToReuse([hub, friends]))
        XCTAssertNil(AddServer.ownedToReuse([]))
    }

    func testItEntersTheFirstVoiceRoomThatIsNotTheAwayRoom() throws {
        let rooms = [
            Channel(id: "t", name: "general", kind: "text", position: 0),
            Channel(id: "z", name: "Later", kind: "voice", position: 3),
            Channel(id: "afk", name: "AFK", kind: "voice", position: 1),
            Channel(id: "v", name: "Voice", kind: "voice", position: 2),
        ]
        let info = try JSONDecoder().decode(ServerInfo.self, from: Data(#"{"name":"Guild"}"#.utf8))
        XCTAssertEqual(AddServer.firstVoiceRoom(rooms, info)?.id, "v")
        XCTAssertNil(AddServer.firstVoiceRoom([rooms[0]], info))
    }

    /// The cases of `shared/directory.test.ts`.
    func testThreePublicServersThenAll() throws {
        let places = try ["a", "b", "c", "d", "e"].map(place)
        XCTAssertEqual(slugs(places, ["b"], searching: false, all: false), "acd")
        XCTAssertTrue(AddServer.shown(places, mine: ["b"], searching: false, all: false).more)
        XCTAssertFalse(AddServer.shown(Array(places.prefix(3)), mine: [], searching: false, all: false).more)
        XCTAssertEqual(slugs(places, ["b"], searching: false, all: true), "acde")
        XCTAssertEqual(slugs(places, ["b"], searching: true, all: false), "abcde")
        XCTAssertFalse(AddServer.shown(places, mine: ["b"], searching: true, all: false).more)
    }

    func testTheOfficialServerComesFirstForWhoLeftIt() throws {
        let places = try ["a", "b", "c", "d", "hub"].map(place)
        let guild = [SpaceEntry(slug: "a", name: "A")]
        XCTAssertEqual(slugs(places, AddServer.mine(guild, leftOfficial: true), searching: false, all: false), "hubbc")
        XCTAssertEqual(slugs(places, AddServer.mine(guild, leftOfficial: false), searching: false, all: false), "bcd")
        XCTAssertEqual(slugs(places, AddServer.mine(guild, leftOfficial: true), searching: true, all: false), "abcdhub")
    }

    func testDiscoverFilterAndSortMatchesSharedRules() {
        let list = [
            PublicPlace(slug: "hub", name: "Rooftop", about: "Official", address: "https://hub.example", online: 21, voice: 0, members: 982, tags: ["Community"]),
            PublicPlace(slug: "t4", name: "T4", about: "FPS squad", address: "https://t4.example", online: 3, voice: 3, members: 10, tags: ["FPS", "Gaming"]),
            PublicPlace(slug: "raid", name: "Raid", about: "WoW raids", address: "https://raid.example", online: 6, voice: 5, members: 40, tags: ["gaming"]),
        ]
        let active = AddServer.discover(list, sort: .active)
        XCTAssertEqual(active.rows.map(\.slug), ["raid", "t4", "hub"])
        XCTAssertEqual(active.totalServers, 3)
        XCTAssertEqual(active.totalOnline, 30)
        XCTAssertEqual(active.totalVoice, 8)
        XCTAssertEqual(AddServer.discover(list, sort: .voice).rows.map(\.slug), ["raid", "t4"])
        XCTAssertEqual(AddServer.discover(list, sort: .popular).rows.map(\.slug), ["hub", "raid", "t4"])
        XCTAssertEqual(AddServer.discover(list, sort: .popular, tag: "GAMING").rows.map(\.slug), ["raid", "t4"])
        XCTAssertEqual(AddServer.discover(list, query: "wow").rows.map(\.slug), ["raid"])
    }

    func testAnInvitationThatLeadsNowhereIsRefused() {
        let site = "https://rooftop.gg"
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/i/guild#key", site: site)?.invite, "key")
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/i/guild#i=key&r=room", site: site)?.invite, "key")
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/i/guild?invite=key", site: site)?.invite, "key")
        let plain = AddServer.invitation("https://rooftop.gg/i/guild#r=room", site: site)
        XCTAssertEqual(plain?.slug, "guild")
        XCTAssertNil(plain?.invite)
        XCTAssertEqual(plain?.room, "room")
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/i/guild#i=k&r=c1&rk=a%2Fb", site: site), .init(slug: "guild", invite: "k", room: "c1", roomKey: "a/b"))
        XCTAssertEqual(AddServer.invitation("rooftop://i/guild#r=c1&rk=s", site: site), .init(slug: "guild", room: "c1", roomKey: "s"))
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/r/guild/general", site: site), .init(slug: "guild", room: "general"))
        // The key of a room that is not named opens nothing.
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/i/guild#rk=s", site: site), .init(slug: "guild"))
        for good in ["rooftop.gg/i/guild", " guild ", "Guild", "rooftop://i/guild", "rooftop://rooftop.gg/i/guild", "https://guild.rooftop.gg/join#key"] {
            XCTAssertEqual(AddServer.invitation(good, site: site)?.slug, "guild", good)
        }
        for wrong in ["", "   ", "my server!", "https://example.com/i/guild", "https://rooftop.gg/i/@alex", "https://rooftop.gg/download", "https://notrooftop.gg/i/guild"] {
            XCTAssertNil(AddServer.invitation(wrong, site: site)?.slug, wrong)
        }
    }

    func testALinkToAMessageLeadsToItsRoom() {
        XCTAssertEqual(AddServer.invitation("https://rooftop.gg/i/guild#r=c1&m=42", site: "https://rooftop.gg"), AddServer.Invitation(slug: "guild", room: "c1"))
    }

    func testTheLinkOfAServerOfOnesOwnLeadsToItsRoom() {
        let own = AddServer.selfHost("https://voice.example.com/join#i=k&r=c1&rk=a%2Fb", site: "https://rooftop.gg", front: "https://new.rooftop.gg")
        XCTAssertEqual(own?.invite, "k")
        XCTAssertEqual(own?.visit, RoomVisit(serverURL: "https://voice.example.com", room: "c1", key: "a/b"))
        XCTAssertNil(AddServer.selfHost("https://voice.example.com/join#i=k&rk=s", site: "https://rooftop.gg", front: "https://new.rooftop.gg")?.visit)
        XCTAssertNil(AddServer.selfHost("http://voice.example.com/join#r=c1&rk=s", site: "https://rooftop.gg", front: "https://new.rooftop.gg"))
        XCTAssertNil(AddServer.selfHost("https://guild.rooftop.gg/join#r=c1&rk=s", site: "https://rooftop.gg", front: "https://new.rooftop.gg"))
    }

    @MainActor
    func testAnotherTabLeavesTheRoomOfTheLink() throws {
        let suite = "room-visit-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.selectedTab = .servers
        app.roomVisit = RoomVisit(serverURL: "https://guild.rooftop.gg", room: "c1", key: "s")
        app.selectedTab = .servers
        XCTAssertNotNil(app.roomVisit)
        app.selectedTab = .messages
        XCTAssertNil(app.roomVisit)
    }

    func testARoomOneSeesOpensALockedOneIsAskedForWithItsKey() {
        let visit = RoomVisit(serverURL: "https://guild.rooftop.gg", room: "c1", key: "s")
        let room = Channel(id: "c1", name: "vip", kind: "text")
        XCTAssertEqual(visit.next([room]), .open(room))
        XCTAssertEqual(visit.next([]), .unlock(key: "s"))
        XCTAssertEqual(RoomVisit(serverURL: visit.serverURL, room: "c1").next([]), .gone)
        XCTAssertTrue(visit.refused(by: "private_room"))
        XCTAssertFalse(visit.refused(by: "slow_down"))
        XCTAssertEqual(RoomVisit.unlockMessage(room: "c1", key: "s") as? [String: String], ["t": "room_unlock", "channel": "c1", "key": "s"])
    }

    func testAVoiceRoomWithoutAConversationIsLookedAtNeverRead() {
        let lobby = Channel(id: "lobby", name: "Lobby", kind: "voice")
        let rooms = [lobby, Channel(id: "old", name: "Old", kind: "voice", textId: "old-text"), Channel(id: "general", name: "general", kind: "text")]
        XCTAssertEqual(rooms.onlyToJoin("lobby"), lobby)
        for id in ["old", "old-text", "general", "not-told-yet"] { XCTAssertNil(rooms.onlyToJoin(id)) }
    }

    @MainActor
    func testTheLinkOfAVoiceRoomOpensNoConversationAndJoinsNothing() throws {
        let suite = "looked-room-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.channels = [Channel(id: "lobby", name: "Lobby", kind: "voice")]
        app.openChat(.channel(serverURL: app.activeServerURL, channelID: "lobby", title: "#Lobby"))
        XCTAssertEqual(app.lookedRoom?.id, "lobby")
        XCTAssertNil(app.activeChat)
        XCTAssertNil(app.pendingChatNavigation)
        XCTAssertNil(app.voice.session)
    }

    func testASelfHostedAddressIsParsedAndNormalized() {
        let site = "https://rooftop.gg"
        let front = "https://new.rooftop.gg"
        XCTAssertEqual(AddServer.selfHost("voice.example.com", site: site, front: front), .init(base: "https://voice.example.com", invite: nil))
        XCTAssertEqual(AddServer.selfHost("https://voice.example.com:8443/join#i=abc123", site: site, front: front), .init(base: "https://voice.example.com:8443", invite: "abc123"))
        XCTAssertEqual(AddServer.selfHost("https://voice.example.com/join#i=abc123&owner=own99", site: site, front: front), .init(base: "https://voice.example.com", invite: "abc123", admin: "own99"))
        XCTAssertEqual(AddServer.selfHost("https://voice.example.com/join#i=abc123&admin=adm99", site: site, front: front), .init(base: "https://voice.example.com", invite: "abc123", admin: "adm99"))
        XCTAssertEqual(AddServer.selfHost("http://127.0.0.1:4301/#a=ownerKey", site: site, front: front), .init(base: "http://127.0.0.1:4301", invite: nil, admin: "ownerKey"))
        XCTAssertEqual(AddServer.selfHost("https://voice.example.com:443/#secretKey99", site: site, front: front), .init(base: "https://voice.example.com", invite: "secretKey99"))
        XCTAssertEqual(AddServer.selfHost("http://localhost:4301", site: site, front: front), .init(base: "http://localhost:4301", invite: nil))
        XCTAssertEqual(AddServer.selfHost("http://127.0.0.1:4301/", site: site, front: front), .init(base: "http://127.0.0.1:4301", invite: nil))
        XCTAssertEqual(AddServer.selfHost("http://[::1]:4301/", site: site, front: front), .init(base: "http://[::1]:4301", invite: nil))
        for wrong in [
            "", "   ", "not a url", "my_bad_word", "http://voice.example.com", "https://user:pass@voice.example.com",
            "javascript:alert(1)", "https://rooftop.gg/download", "https://new.rooftop.gg", "https://hub.rooftop.gg",
        ] {
            XCTAssertNil(AddServer.selfHost(wrong, site: site, front: front), wrong)
        }
    }

    func testASelfHostedInfoAnswerIsValidated() {
        let plain = AddServer.parseSelfHostInfo(Data(#"{"app":"rooftop","name":"My server"}"#.utf8))
        XCTAssertEqual(plain, SelfHostProbe(name: "My server", icon: nil, password: false, access: nil))
        let locked = AddServer.parseSelfHostInfo(Data(#"{"app":"rooftop","name":"Guild","icon":"ic1","password":true,"access":"private"}"#.utf8))
        XCTAssertEqual(locked, SelfHostProbe(name: "Guild", icon: "ic1", password: true, access: "private"))
        // What it leaves out is as on the desktop.
        XCTAssertEqual(plain?.auth, SelfHostAuthMethods(emailCode: true, emailPassword: true, passkey: true, emailCodeReady: false))
        let strict = AddServer.parseSelfHostInfo(Data(#"{"app":"rooftop","name":"G","auth":{"emailPassword":false,"emailCodeReady":true}}"#.utf8))
        XCTAssertEqual(strict?.auth, SelfHostAuthMethods(emailCode: true, emailPassword: false, passkey: true, emailCodeReady: true))
        XCTAssertTrue(AddServer.isSelfHostInfo(Data(#"{"app":"rooftop","places":null}"#.utf8)))
        XCTAssertFalse(AddServer.isSelfHostInfo(Data(#"{"app":"rooftop","places":"rooftop.gg"}"#.utf8)))
        XCTAssertFalse(AddServer.isSelfHostInfo(Data(#"{"app":"other"}"#.utf8)))
        XCTAssertFalse(AddServer.isSelfHostInfo(Data("not json".utf8)))
        // Oversized > 64 KB body is rejected.
        let huge = Data(("{\"app\":\"rooftop\",\"name\":\"" + String(repeating: "a", count: 70_000) + "\"}").utf8)
        XCTAssertNil(AddServer.parseSelfHostInfo(huge))
    }

    func testCustomServersCanonicalizeDedupBoundAndNeverLeakToSpaceLayout() {
        let slugA = AddServer.customSpaceSlug(for: "https://PAUL.FR:443/")
        let slugB = AddServer.customSpaceSlug(for: "https://paul.fr")
        XCTAssertEqual(slugA, slugB)
        XCTAssertTrue(AddServer.isCustomSpaceSlug(slugA))
        XCTAssertEqual(slugA.count, 4 + 16)
        XCTAssertEqual(AddServer.customServerHost("https://paul.fr:8443"), "paul.fr:8443")
        XCTAssertEqual(AddServer.selfHostShareURL(base: "https://paul.fr/", invite: "inv1"), "https://paul.fr/join#i=inv1")

        // Cap at 32 evicting oldest entries.
        var many: [SavedCustomServer] = []
        for i in 0..<40 {
            many.append(SavedCustomServer(url: "https://srv\(i).example.com", name: "S\(i)", addedAtMs: Int64(1000 + i)))
        }
        let normalized = AddServer.normalizeCustomServers(many)
        XCTAssertEqual(normalized.count, AddServer.customServersMax)
        XCTAssertEqual(normalized.first?.url, "https://srv8.example.com")
        XCTAssertEqual(normalized.last?.url, "https://srv39.example.com")

        // Strip `ext:` slugs from Home SpaceLayout sync.
        let stripped = AddServer.stripCustomSlugs(
            order: ["hub", slugA, "guild"],
            folders: [
                SpaceFolder(id: "f1", name: "Mix", color: "#fff", slugs: ["guild", slugA]),
                SpaceFolder(id: "f2", name: "OnlyExt", color: "#fff", slugs: [slugA]),
            ]
        )
        XCTAssertEqual(stripped.order, ["hub", "guild"])
        XCTAssertEqual(stripped.folders.count, 1)
        XCTAssertEqual(stripped.folders.first?.slugs, ["guild"])
    }

    func testAServerSavedBeforeItsAccountWasKeptStillOpensAndItsSessionStays() throws {
        let old = #"[{"url":"https://paul.fr","name":"Paul","password":"pw","addedAtMs":5}]"#
        let read = try JSONDecoder().decode([SavedCustomServer].self, from: Data(old.utf8))
        XCTAssertEqual(read, [SavedCustomServer(url: "https://paul.fr", name: "Paul", password: "pw", addedAtMs: 5)])
        XCTAssertNil(read.first?.accountCookie)

        let suite = "test.customservers.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let signedIn = SavedCustomServer(url: "https://paul.fr", name: "Paul", accountCookie: "rooftop.session_token=p", accountName: "mia", addedAtMs: 5)
        SessionStore(defaults: defaults, useKeychain: false).savedCustomServers = [signedIn]
        XCTAssertEqual(SessionStore(defaults: defaults, useKeychain: false).savedCustomServers, [signedIn])
    }

    func testCustomServersWipeOnSignOut() {
        let suite = "test.customservers.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = SessionStore(defaults: defaults, useKeychain: false)
        store.savedCustomServers = [SavedCustomServer(url: "https://paul.fr", name: "Paul", password: "pw")]
        XCTAssertEqual(store.savedCustomServers.count, 1)
        store.clearAccountData()
        XCTAssertTrue(store.savedCustomServers.isEmpty)
    }

    func testASelfHostedJoinLinkCarriesLanguageAndKey() {
        XCTAssertEqual(
            AddServer.selfHostJoinURL(base: "https://chat.example.com/", invite: nil, lang: "fr")?.absoluteString,
            "https://chat.example.com/join?lang=fr"
        )
        XCTAssertEqual(
            AddServer.selfHostJoinURL(base: "https://chat.example.com:8443", invite: "k_1-2", lang: "zh-CN")?.absoluteString,
            "https://chat.example.com:8443/join?lang=zh-CN#i=k_1-2"
        )
    }

    func testEachRefusalIsToldApart() {
        XCTAssertEqual(CreateRefusal.code(status: 403, error: "limit", max: 7), "limit:7")
        XCTAssertEqual(CreateRefusal.code(status: 401, error: nil, max: nil), "account")
        XCTAssertEqual(CreateRefusal.code(status: 429, error: "whatever", max: nil), "slow")
        XCTAssertEqual(CreateRefusal.code(status: 503, error: nil, max: nil), "full")
        XCTAssertEqual(CreateRefusal(RooftopAPIError.serverError("limit:7")), CreateRefusal(.limit, max: 7))
        XCTAssertEqual(CreateRefusal(RooftopAPIError.serverError("limit")), CreateRefusal(.limit, max: 5))
        XCTAssertEqual(CreateRefusal(RooftopAPIError.unauthorized), CreateRefusal(.account))
        XCTAssertEqual(CreateRefusal(URLError(.timedOut)), CreateRefusal(.timeout))
        XCTAssertEqual(CreateRefusal(URLError(.notConnectedToInternet)), CreateRefusal(.network))
        // Reported only when nobody expects it.
        XCTAssertNil(CreateRefusal(RooftopAPIError.serverError("slow")).report)
        XCTAssertEqual(CreateRefusal(RooftopAPIError.serverError("http:500")), CreateRefusal(.other, report: "http:500"))
    }

    func testAServerMadeWhileItsAnswerWasLostIsTheOneAskedFor() {
        let spaces = [SpaceEntry(slug: "x", name: "Guild"), SpaceEntry(slug: "g", name: "guild ", owner: true)]
        XCTAssertEqual(CreateRefusal(.timeout).madeAnyway("Guild", spaces)?.slug, "g")
        XCTAssertEqual(CreateRefusal(.name).madeAnyway("Guild", spaces)?.slug, "g")
        XCTAssertNil(CreateRefusal(.limit).madeAnyway("Guild", spaces))
        XCTAssertNil(CreateRefusal(.timeout).madeAnyway("Guild", [spaces[0]]))
    }

    func testThePageSpeaksEveryLanguage() {
        let limit = CreateRefusal(.limit, max: 7)
        XCTAssertEqual(limit.why(L10n(.en)), "You reached the limit of 7 servers. Delete one of your servers to create a new one.")
        for lang in RooftopLang.allCases {
            XCTAssertTrue(limit.why(L10n(lang)).contains("7"), lang.rawValue)
            guard lang != .en && lang != .fr else { continue }
            let words = [
                "Add a server", "Start a voice room", "Private room, the link to share is copied", "Server name", "Private, invite only", "Create", "Creating…",
                "Invite link", "Discover", "Search servers", "Show all", "Open", "Retry", "Loading…", "Server created", "No public server found.", "The list did not load.",
                "Link copied: send it to a friend to talk on the Web.", "Invalid invite link (e.g. rooftop.gg/i/my-server).",
                "Invite link or server address", "No Rooftop server found at that address.",
                "Server password", "Connect", "A password is required for this server.",
                "Incorrect password for this server.", "Server added", "Remove server", "Server removed",
            ]
            for en in words { XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)") }
            for trouble in [CreateRefusal.Trouble.name, .full, .slow, .account, .timeout, .network, .other] {
                XCTAssertNotEqual(CreateRefusal(trouble).why(L10n(lang)), CreateRefusal(trouble).why(L10n(.en)), lang.rawValue)
            }
            XCTAssertNotEqual(CreateRefusal(.other).whyNoVoice(L10n(lang)), CreateRefusal(.other).whyNoVoice(L10n(.en)), lang.rawValue)
        }
    }
}
