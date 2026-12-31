import XCTest
@testable import RooftopApp

/// The card of someone: whom a block is sent to, who is taken for blocked, and what one hears of them.
@MainActor
final class PersonCardTests: XCTestCase {
    private let ours = "https://hub.rooftop.gg"
    private let front = "https://new.rooftop.gg"
    private var suite = ""
    private var defaults: UserDefaults!

    override func setUp() async throws {
        suite = "person-card-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }
    override func tearDown() async throws { defaults.removePersistentDomain(forName: suite) }

    private func store() -> SessionStore { SessionStore(defaults: defaults, useKeychain: false) }
    private func model() -> AppModel { AppModel(store: store(), identity: .generateEphemeral()) }
    private func member(_ id: String, _ name: String, handle: String? = nil, bot: Bool = false) throws -> Member {
        var raw: [String: Any] = ["id": id, "name": name, "online": true]
        if let handle { raw["accountHandle"] = handle }
        if bot { raw["bot"] = true }
        return try JSONDecoder().decode(Member.self, from: JSONSerialization.data(withJSONObject: raw))
    }

    // MARK: - Whom a block is sent to

    func testAFriendIsBlockedByAccountAndAStrangerByVerifiedHandle() throws {
        let app = model()
        app.friends = [Person(id: "acc-anna", name: "anna")]
        XCTAssertEqual(app.facts(of: PersonCardTarget(try member("m1", "Annie", handle: "Anna"), on: ours)).blockID, "acc-anna")
        let stranger = app.facts(of: PersonCardTarget(try member("m2", "Theo", handle: "theo_7"), on: ours))
        XCTAssertEqual(stranger.blockID, "name:theo_7")
        XCTAssertTrue(stranger.canBlock)
        XCTAssertFalse(stranger.isFriend)
    }

    func testNobodyIsBlockedOnANameAlone() throws {
        let app = model()
        app.blockedUsers = [Person(id: "acc-theo", name: "theo")]
        // The name of who is blocked, taken by someone else.
        let namesake = app.facts(of: PersonCardTarget(try member("m1", "theo", handle: "zoe"), on: ours))
        XCTAssertNil(namesake.blocked)
        let guest = app.facts(of: PersonCardTarget(try member("m2", "theo"), on: ours))
        XCTAssertNil(guest.blocked)
        XCTAssertFalse(guest.canBlock)
        // Somebody else's server can claim any handle: enough to hide who is blocked, never to block someone.
        let elsewhere = "https://example.com"
        XCTAssertEqual(app.facts(of: PersonCardTarget(try member("m3", "x", handle: "theo"), on: elsewhere)).blocked?.id, "acc-theo")
        XCTAssertFalse(app.facts(of: PersonCardTarget(try member("m3", "x", handle: "zoe"), on: elsewhere)).canBlock)
        XCTAssertNil(app.facts(of: PersonCardTarget(try member("m4", "x", handle: "theo", bot: true), on: ours)).blocked)
        XCTAssertFalse(app.facts(of: PersonCardTarget(try member("m4", "x", handle: "theo", bot: true), on: ours)).canBlock)
        // Renamed here, still the same account.
        XCTAssertEqual(app.facts(of: PersonCardTarget(try member("m5", "Nobody", handle: "Theo"), on: ours)).blocked?.id, "acc-theo")
    }

    func testOnlyRooftopsServersAreTakenAtTheirWord() {
        for good in ["https://rooftop.gg", "https://hub.rooftop.gg", "https://new.rooftop.gg"] { XCTAssertTrue(PersonBlocks.trusts(good, front: front), good) }
        for bad in ["http://hub.rooftop.gg", "https://rooftop.gg.example.com", "https://notrooftop.gg", "https://example.com", ""] { XCTAssertFalse(PersonBlocks.trusts(bad, front: front), bad) }
        XCTAssertTrue(PersonBlocks.trusts("http://hub.localhost:47331", front: "http://new.localhost:47331"))
        XCTAssertFalse(PersonBlocks.trusts("http://hub.localhost:1", front: "http://new.localhost:47331"))
    }

    // MARK: - Blocked once the server says so

    func testBlockedComesFromTheServersListAlone() {
        let app = model()
        let anna = Person(id: "acc-anna", name: "anna")
        app.friends = [anna]
        XCTAssertNil(app.setBlocked(anna.id, true), "offline: nothing left, and the card says so")
        app.homeConnected = true
        let nonce = app.setBlocked(anna.id, true)
        XCTAssertEqual(nonce?.hasPrefix("block-"), true)
        XCTAssertNil(app.facts(of: PersonCardTarget(anna)).blocked, "asked is not done")
        app.handleHomeEvent(.blocked([anna]))
        XCTAssertEqual(app.facts(of: PersonCardTarget(anna)).blocked?.id, anna.id)
        app.handleHomeEvent(.blocked([]))
        XCTAssertNil(app.facts(of: PersonCardTarget(anna)).blocked)
    }

    func testARefusedBlockIsNotARefusedFriendRequest() {
        let app = model()
        app.toastMessage = nil
        app.handleHomeEvent(.error(code: "nobody", nonce: "block-1"))
        XCTAssertEqual(app.blockRefused, "block-1")
        XCTAssertNil(app.toastMessage)
    }

    // MARK: - What one hears

    func testWhoIsBlockedIsNotHeardAndTheirVolumeIsKept() throws {
        let app = model()
        app.voice.hear("m1", Hearing(volume: 1.4))
        app.keepHandles(of: [try member("m1", "Annie", handle: "Anna"), try member("m2", "anna")], on: ours, anew: true)
        app.handleHomeEvent(.blocked([Person(id: "acc-anna", name: "anna")]))
        XCTAssertEqual(app.voice.silenced, ["acc-anna", "m1"], "on a server and in a private call, never their namesake")
        XCTAssertEqual(app.voice.gain(for: "m1"), 0)
        XCTAssertEqual(app.voice.gain(for: "m2"), 1)
        XCTAssertEqual(app.voice.hears("m1"), Hearing(volume: 1.4))
        XCTAssertEqual(store().hearing, ["m1": Hearing(volume: 1.4)])
        app.handleHomeEvent(.blocked([]))
        XCTAssertEqual(app.voice.gain(for: "m1"), 1.4)
    }

    func testWhoComesInLaterIsSilencedToo() throws {
        let app = model()
        app.blockedUsers = [Person(id: "acc-theo", name: "theo")]
        XCTAssertEqual(app.voice.gain(for: "m9"), 1)
        app.keepHandles(of: [try member("m9", "Theo", handle: "theo")], on: ours, anew: false)
        XCTAssertEqual(app.voice.gain(for: "m9"), 0)
        app.keepHandles(of: [try member("s1", "Theo", handle: "theo")], on: "https://example.com", anew: false)
        XCTAssertEqual(app.voice.gain(for: "s1"), 0, "on anybody's server too")
    }

    func testARoomShowsNothingOfWhoIsBlocked() throws {
        let app = model()
        app.keepHandles(of: [try member("m1", "Theo", handle: "theo"), try member("m2", "Zoe", handle: "zoe")], on: ours, anew: true)
        let lines = try ["m1", "m2"].map { try JSONDecoder().decode(ChannelMessage.self, from: Data(#"{"id":1,"channel":"lobby","author":"\#($0)","name":"x","text":"x","at":1}"#.utf8)).toChatItem() }
        let room = ChatDestination.channel(serverURL: ours, channelID: "lobby", title: "Lobby")
        XCTAssertEqual(app.readable(lines, in: room).map(\.authorID), ["m1", "m2"])
        app.handleHomeEvent(.blocked([Person(id: "acc-theo", name: "theo")]))
        XCTAssertEqual(app.readable(lines, in: room).map(\.authorID), ["m2"])
        app.handleHomeEvent(.blocked([]))
        XCTAssertEqual(app.readable(lines, in: room).count, 2, "back at once")
    }

    func testTheVolumeOutlivesTheCallAndTheApp() async {
        let first = VoiceEngine(store: store())
        first.hear("anna", Hearing(volume: 0.35))
        first.hear("theo", Hearing(volume: 1, muted: true))
        await first.leave()
        XCTAssertEqual(first.gain(for: "anna"), 0.35)
        let restarted = VoiceEngine(store: store())
        XCTAssertEqual(restarted.gain(for: "anna"), 0.35)
        XCTAssertEqual(restarted.gain(for: "theo"), 0)
        restarted.hear("theo", Hearing())
        XCTAssertEqual(store().hearing.keys.sorted(), ["anna"], "back to 100 %: nothing to keep")
        restarted.forgetHearing()
        XCTAssertEqual(VoiceEngine(store: store()).gain(for: "anna"), 1, "gone at sign-out")
    }

    func testTheVolumeStaysBetweenNothingAndTwice() {
        let voice = VoiceEngine(store: store())
        voice.hear("a", Hearing(volume: 9))
        XCTAssertEqual(voice.gain(for: "a"), 2)
        voice.hear("a", Hearing(volume: -1))
        XCTAssertEqual(voice.gain(for: "a"), 0)
        XCTAssertEqual(Hearing.gain(Hearing(volume: 1.5), silenced: false, deafened: true), 0)
    }

    func testTheVolumeShowsOnlyDuringACallTogether() throws {
        func call(_ target: String, on server: String? = nil) -> ActiveVoiceSession {
            ActiveVoiceSession(isHome: server == nil, serverURL: server ?? "", serverName: "", targetID: target, label: "", connected: true, muted: false, deafened: false, cameraEnabled: false, serverMuted: false, serverDeafened: false, e2eeStatus: .negotiating, e2eeEpoch: 0, privacyCode: "", unverifiedPeers: [], startedAt: Date())
        }
        let app = model()
        let anna = PersonCardTarget(Person(id: "acc-anna", name: "anna", online: true))
        XCTAssertNil(app.facts(of: anna, during: nil).voiceID)
        XCTAssertNil(app.facts(of: anna, during: call("acc-theo")).voiceID, "in a call, with someone else")
        app.activeDMCalls["acc-anna"] = [InCallPerson(id: "acc-anna", muted: false, deafened: false, cam: nil, screen: nil, noClips: nil, recording: nil)]
        XCTAssertEqual(app.facts(of: anna, during: call("acc-anna")).voiceID, "acc-anna")
        let raw = #"{"id":"m1","name":"Theo","online":true,"voice":{"channel":"lobby","muted":false,"deafened":false}}"#
        let theo = PersonCardTarget(try JSONDecoder().decode(Member.self, from: Data(raw.utf8)), on: ours)
        XCTAssertEqual(app.facts(of: theo, during: call("lobby", on: ours)).voiceID, "m1")
        XCTAssertNil(app.facts(of: theo, during: call("other", on: ours)).voiceID, "in another room")
        XCTAssertNil(app.facts(of: theo, during: call("lobby", on: "https://example.com")).voiceID, "on another server")
        XCTAssertNil(app.facts(of: theo, during: nil).voiceID)
    }

    // MARK: - One card, no other window

    func testTheVolumeHasNoWindowOfItsOwn() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Sources/RooftopApp/Views")
        let stage = try String(contentsOf: views.appendingPathComponent("Voice/VoiceStageView.swift"))
        XCTAssertFalse(stage.contains("Slider("))
        XCTAssertFalse(stage.contains("olumeSheet"))
        XCTAssertTrue(stage.contains("PersonCard("))
    }

    func testThePictureOpensOnlyWhenThereIsOne() {
        var who = PersonFacts(name: "Anna", color: "#2563EB")
        XCTAssertNil(PersonCard.album(of: who))
        who.avatar = "preset:3"
        XCTAssertEqual(PersonCard.album(of: who)?.files.first?.url?.isFileURL, true)
        who.official = true
        XCTAssertNil(PersonCard.album(of: who))
    }

    func testTheCardIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in ["Block {0}?", "You blocked {0}", "Remove {0} from your friends?", "In voice with you", "Volume for you", "Back to 100%", "Mute for me", "Could not block right now. Try again.", "Send report", "Edit profile"] {
                XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)")
            }
        }
    }

    func testTheWordsSayWhatTheDotSays() throws {
        func word(_ more: String) throws -> String {
            let who = try JSONDecoder().decode(Person.self, from: Data(#"{"id":"a","name":"Ana"\#(more)}"#.utf8))
            return L10n(.fr).word(of: who.effectiveStatus)
        }
        XCTAssertEqual(try word(#","online":true,"afk":true"#), "Absent")
        XCTAssertEqual(try word(#","online":true,"status":"busy""#), "Occupé")
        XCTAssertEqual(try word(#","online":true"#), "En ligne")
        XCTAssertEqual(try word(#","status":"away""#), "Hors ligne")
    }

    func testProfileCardExposesAssignableRolesForPermittedViewerOnly() throws {
        let app = model()
        app.activeServerURL = ours
        app.serverConnected = true
        app.myMemberID = "me"
        let owner = try JSONDecoder().decode(Member.self, from: Data(#"{"id":"me","name":"Alex","admin":true,"online":true,"player":true}"#.utf8))
        let jarvis = try JSONDecoder().decode(Member.self, from: Data(#"{"id":"m1","name":"Jarvis","admin":false,"online":true,"player":true,"roleIds":[]}"#.utf8))
        let guest = try JSONDecoder().decode(Member.self, from: Data(#"{"id":"g1","name":"Jarvis","admin":false,"online":true,"player":false,"roleIds":[]}"#.utf8))
        let bot = try JSONDecoder().decode(Member.self, from: Data(#"{"id":"b1","name":"Bot","admin":false,"bot":true,"online":true}"#.utf8))
        let roles = try JSONDecoder().decode([Role].self, from: Data(#"""
        [
            {"id":"owner","name":"Owner","color":"#FF8000","position":100,"hoist":true,"perms":12287,"isSystem":true},
            {"id":"mod","name":"Mod","color":"#2E90FF","position":60,"hoist":true,"perms":3071,"isSystem":true},
            {"id":"helper","name":"Helper","color":"#1EFF00","position":11,"hoist":true,"perms":820},
            {"id":"member","name":"Member","color":"#FFFFFF","position":0,"hoist":false,"perms":820,"isDefault":true,"isSystem":true}
        ]
        """#.utf8))
        app.roles = roles
        app.members = [owner, jarvis, guest, bot]

        let asOwner = app.facts(of: PersonCardTarget(jarvis, on: ours))
        XCTAssertTrue(asOwner.roles.isEmpty)
        XCTAssertEqual(asOwner.assignableRoles.map(\.id), ["mod", "helper"])
        XCTAssertEqual(MemberRoles.toggledRoleIDs(of: jarvis, toggling: "helper"), ["helper"])
        XCTAssertTrue(app.facts(of: PersonCardTarget(guest, on: ours)).assignableRoles.isEmpty)
        XCTAssertTrue(app.facts(of: PersonCardTarget(bot, on: ours)).assignableRoles.isEmpty)
        // DM cards never expose server role pickers.
        XCTAssertTrue(app.facts(of: PersonCardTarget(Person(id: "acc-1", name: "jarvis"))).assignableRoles.isEmpty)

        // Regular member with no MANAGE_ROLES sees zero assignable roles.
        let plain = try JSONDecoder().decode(Member.self, from: Data(#"{"id":"me","name":"Plain","admin":false,"online":true,"player":true,"roleIds":[]}"#.utf8))
        app.members = [plain, jarvis]
        XCTAssertTrue(app.facts(of: PersonCardTarget(jarvis, on: ours)).assignableRoles.isEmpty)
    }
}
