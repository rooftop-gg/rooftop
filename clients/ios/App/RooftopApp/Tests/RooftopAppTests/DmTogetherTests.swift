import XCTest
@testable import RooftopApp

final class DmTogetherTests: XCTestCase {
    private let front = "https://new.rooftop.gg"
    private let channels = [
        Channel(id: "v2", name: "Jeux", kind: "voice", position: 2, textId: "t2"), Channel(id: "v1", name: "Salon", kind: "voice", position: 1),
        Channel(id: "t2", name: "Jeux", kind: "text", position: 2), Channel(id: "t3", name: "Notes", kind: "text", position: 3), Channel(id: "v5", name: "AFK", kind: "voice", position: 5),
    ]

    func testAFriendIsJoinedWhereOneIsNotAlready() throws {
        func friend(_ online: Bool, _ room: String) throws -> Person {
            try JSONDecoder().decode(Person.self, from: Data(#"{"id":"a","name":"Ana","online":\#(online),"where":{"base":"https://team.rooftop.gg","server":"Team"\#(room)}}"#.utf8))
        }
        let there = #","room":"Salon","roomId":"v1""#
        XCTAssertEqual(DmTogether.roomToJoin(try friend(true, there), voiceRoom: nil)?.roomId, "v1")
        XCTAssertNil(DmTogether.roomToJoin(try friend(true, there), voiceRoom: "v1"))
        XCTAssertNil(DmTogether.roomToJoin(try friend(false, there), voiceRoom: nil))
        XCTAssertNil(DmTogether.roomToJoin(try friend(true, ""), voiceRoom: nil))
    }

    func testTheRoomsAFriendIsAskedInto() {
        XCTAssertEqual(DmTogether.rooms(channels, ServerInfo()).map(\.id), ["v1", "v2", "t3"])
        XCTAssertEqual(
            DmTogether.invite("Viens dans {0}, sur {1} :", to: channels[0], of: "Team", link: "https://rooftop.gg/i/team#key"),
            "Viens dans Jeux, sur Team : https://rooftop.gg/i/team#i=key&r=v2"
        )
    }

    func testAnUnknownAddressIsNeverTakenForAServerOfRooftop() {
        func slug(_ address: String, _ spaces: [SpaceEntry] = []) -> String? {
            DmTogether.slug(at: address, spaces: spaces, own: [(url: "https://voice.example.org", slug: "ext:x")], frontURL: front)
        }
        XCTAssertEqual(slug("https://team.rooftop.gg/"), "team")
        XCTAssertEqual(slug("team", [SpaceEntry(slug: "team", name: "Team")]), "team")
        XCTAssertEqual(slug("https://voice.example.org"), "ext:x")
        XCTAssertNil(slug("https://team.example.org"))
        XCTAssertNil(slug("https://team.rooftop.gg.example.org"))
    }

    func testWhatIsInCommonIsReadAsTheServerTellsIt() throws {
        let told = try JSONDecoder().decode(Mutuals.self, from: Data(#"{"t":"mutuals","person":"a","friends":[{"id":"b","name":"Bo"}],"servers":[{"address":"https://team.rooftop.gg","name":"Team","icon":"i1"}]}"#.utf8))
        XCTAssertEqual(told.friends.first?.name, "Bo")
        XCTAssertEqual(told.servers.first?.icon, "i1")
    }

    func testTheNotesAreLeftOutOfBackupsAndGoWhenForgotten() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = FriendNoteFile(folder: folder)
        XCTAssertEqual(file.read(), [:])
        file.write(["a": "voisin"])
        XCTAssertEqual(file.read(), ["a": "voisin"])
        #if canImport(Darwin)
        XCTAssertEqual(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        #endif
        file.write([:])
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
    }

    /// `src/app/friends/friend-notes.ts`: 200 characters, and an empty one is no note.
    func testThePrivateNote() {
        XCTAssertEqual(FriendNote.set("  voisin ", for: "a", in: [:]), ["a": "voisin"])
        XCTAssertEqual(FriendNote.set("  ", for: "a", in: ["a": "voisin"]), [:])
        XCTAssertEqual(FriendNote.set(String(repeating: "x", count: 300), for: "a", in: [:])["a"]?.count, 200)
    }

    func testAServerInCommonIsDrawnFromItsAddressNotFromItsName() throws {
        let front = "https://new.rooftop.gg"
        let hub = try JSONDecoder().decode(Mutuals.Server.self, from: Data(#"{"address":"https://hub.rooftop.gg","name":"Rooftop"}"#.utf8)).entry(frontURL: front)
        XCTAssertEqual(hub.slug, "hub")
        XCTAssertEqual(hub.baseURL(frontURL: front), "https://hub.rooftop.gg")
        let other = try JSONDecoder().decode(Mutuals.Server.self, from: Data(#"{"address":"https://hub.example.org","name":"Rooftop"}"#.utf8))
        XCTAssertEqual(other.entry(frontURL: front).slug, "")
    }
}
