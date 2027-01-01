import SwiftUI
import XCTest
@testable import RooftopApp

/// The windows brought together: a new room, « Send to… », a conversation's information, crates, marks on a capture, and
/// what one says of a picture.
@MainActor
final class SmallCasesTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!

    override func setUp() async throws {
        suite = "small-cases-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }
    override func tearDown() async throws { defaults.removePersistentDomain(forName: suite) }

    private func model() -> AppModel { AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral()) }
    private func read<T: Decodable>(_ json: String, as type: T.Type = T.self) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }
    private func json(_ message: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: message, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }
    private func said(_ id: Int64, _ text: String, files: String = "[]", from: String = "anna", extra: String = "") throws -> ChatItem {
        try read(#"{"id":\#(id),"from":"\#(from)","text":"\#(text)","at":\#(id * 1000),"files":\#(files)\#(extra)}"#, as: DirectNote.self).toChatItem(authorName: "Anna")
    }

    // MARK: - A new room

    func testANewRoomTakesItsCategoryAndUsesServerPermissions() throws {
        let plain = RoomDraft(kind: .text, name: "  raid   du samedi ")
        XCTAssertEqual(try json(ServerChange.newRoom(plain, before: []).message), #"{"ephemeral":false,"kind":"text","name":"raid du samedi","op":"create","t":"channel"}"#)
        let voice = RoomDraft(kind: .voice, name: "Raid", topic: "21 h", category: "c1")
        XCTAssertEqual(try json(ServerChange.newRoom(voice, before: []).message), #"{"categoryId":"c1","ephemeral":false,"kind":"voice","name":"Raid","op":"create","t":"channel"}"#)
    }

    func testACategoryGoneMeanwhileIsNotSent() throws {
        let there: RooftopApp.Category = try read(#"{"id":"c1","name":"Jeux","position":0}"#)
        let draft = RoomDraft(name: "a", category: "c1")
        XCTAssertEqual(draft.among([there]).category, "c1")
        XCTAssertNil(draft.among([]).category)
    }

    func testARoomIsMadeOnceTheServerShowsANewOne() throws {
        let old = Channel(id: "1", name: "Raid", kind: "text"), voice = Channel(id: "2", name: "Raid", kind: "voice")
        let new = Channel(id: "3", name: "Raid", kind: "text")
        let change = ServerChange.newRoom(RoomDraft(name: "Raid"), before: ["1"])
        let info: ServerInfo = try read(#"{"name":"Guilde"}"#)
        XCTAssertFalse(change.made(in: ServerShown(info: info, channels: [old, voice])))
        XCTAssertTrue(change.made(in: ServerShown(info: info, channels: [old, voice, new])))
        XCTAssertNil(change.room, "a refusal is said about the server")
        XCTAssertNotEqual(model().serverRefusal("name_taken"), model().serverRefusal("bad"))
    }

    func testOnlyWhoManagesTheRoomsMakesOneEvenOnTheHub() throws {
        let hub: ServerInfo = try read(#"{"name":"Rooftop","open":true}"#)
        XCTAssertFalse(ServerRights(caps: try read(#"{"createInvite":true}"#), info: hub).categories)
        XCTAssertTrue(ServerRights(caps: try read(#"{"manageChannels":true}"#), info: hub).categories)
    }

    // MARK: - Send to…

    func testOnlyRoomsOneMayWriteInAreOffered() throws {
        func room(_ caps: String, _ more: String = "") throws -> Channel { try read(#"{"id":"1","name":"a","kind":"text","position":0\#(more)\#(caps)}"#) }
        XCTAssertTrue(try room(#","caps":{"write":true,"attachFiles":false}"#).takes(files: false))
        XCTAssertFalse(try room(#","caps":{"write":true,"attachFiles":false}"#).takes(files: true))
        XCTAssertFalse(try room(#","caps":{"write":false}"#).takes(files: false))
        XCTAssertFalse(try room("", #","readonly":true"#).takes(files: false), "a server of before says no more")
        XCTAssertTrue(try room("").takes(files: true))
        XCTAssertFalse(Channel(id: "2", name: "v", kind: "voice").takes(files: false))
    }

    func testPlacesAreTheLastOnesWrittenToFirst() {
        let app = model()
        app.friends = [Person(id: "a", name: "Anna", lastAt: 1), Person(id: "t", name: "Théo", lastAt: 9)]
        app.groups = [GroupChat(id: "g:1", name: "Soirée jeux", lastAt: 5)]
        XCTAssertEqual(app.sendPlaces(files: false).map(\.name), ["Théo", "Soirée jeux", "Anna"])
        XCTAssertEqual(app.sendPlaces(files: false).filter { $0.matches("theo ") }.map(\.name), ["Théo"])
        app.dmE2eeTargets = ["a"]
        XCTAssertEqual(app.sendPlaces(files: false).filter(\.encrypted).map(\.name), ["Anna"])
    }

    func testAMessageThatWaitsKeepsItsDescriptions() throws {
        var item = HeldSend(nonce: "n", serverURL: nil, target: "theo", text: "salut")
        item.fileNotes = ["f1": FileNote(alt: "Un chat", spoiler: true)]
        item.media = [HeldFile(id: "f1", name: "a.jpg", mime: "image/jpeg", alt: "Un chat", spoiler: true)]
        let back = try JSONDecoder().decode(HeldSend.self, from: JSONEncoder().encode(item))
        XCTAssertEqual(back.fileNotes, item.fileNotes)
        XCTAssertEqual(back.media?.first?.alt, "Un chat")
        XCTAssertEqual(back.media?.first?.spoiler, true)
    }

    // MARK: - A conversation's information

    func testEachChangeOfAGroupIsTheMessageTheServerReads() throws {
        XCTAssertEqual(try json(GroupChange.leave.message("g:1")), #"{"group":"g:1","t":"leavegroup"}"#)
        XCTAssertEqual(try json(GroupChange.kick("t").message("g:1")), #"{"group":"g:1","t":"kickgroup","who":"t"}"#)
        XCTAssertEqual(try json(GroupChange.transfer("t").message("g:1")), #"{"group":"g:1","t":"transfergroup","to":"t"}"#)
        XCTAssertEqual(try json(GroupChange.rename("Jeux").message("g:1")), #"{"group":"g:1","name":"Jeux","t":"namegroup"}"#)
        XCTAssertEqual(try json(GroupChange.add(["t"]).message("g:1")), #"{"add":["t"],"t":"group","with":"g:1"}"#)
    }

    func testAChangeOfAGroupIsMadeOnceTheServerShowsIt() {
        let group = GroupChat(id: "g:1", name: "Jeux", owner: "mia", people: [GroupMember(id: "mia", name: "Mia"), GroupMember(id: "theo", name: "Theo")])
        XCTAssertFalse(GroupChange.leave.made(in: group))
        XCTAssertTrue(GroupChange.leave.made(in: nil))
        XCTAssertFalse(GroupChange.kick("theo").made(in: group))
        XCTAssertTrue(GroupChange.kick("anna").made(in: group))
        XCTAssertFalse(GroupChange.kick("anna").made(in: nil), "put out oneself meanwhile")
        XCTAssertTrue(GroupChange.transfer("mia").made(in: group))
        XCTAssertFalse(GroupChange.transfer("theo").made(in: group))
        XCTAssertTrue(GroupChange.rename("Jeux").made(in: group))
        XCTAssertFalse(GroupChange.add(["theo", "anna"]).made(in: group))
    }

    func testWhatWasSharedIsListedTheNewestFirst() throws {
        let items = SharedItems([
            try said(1, "voir https://www.example.com/a. et https://example.com/b", files: #"[{"id":"p1","type":"image/png"},{"id":"d1","type":"application/pdf","name":"plan.pdf"}]"#),
            try said(2, "https://static.klipy.com/x/chat.gif"),
            try said(3, "https://hub.rooftop.gg/i/secret et https://www.example.com/a", files: #"[{"id":"p1","type":"image/png"},{"id":"p2","type":"image/png"}]"#),
        ])
        XCTAssertEqual(items.images.map(\.id), ["p2", "p1", "https://static.klipy.com/x/chat.gif"])
        XCTAssertEqual(items.files.map(\.id), ["d1"])
        XCTAssertEqual(items.links.map(\.host), ["example.com", "example.com"], "an invite's key stays in the conversation")
        XCTAssertTrue(SharedItems([try said(1, "salut")]).isEmpty)
        let many = try (1...30).map { try said(Int64($0), "https://example.com/\($0)", files: #"[{"id":"p\#($0)","type":"image/png"},{"id":"d\#($0)","type":"text/plain"}]"#) }
        XCTAssertEqual([SharedItems(many).images.count, SharedItems(many).files.count, SharedItems(many).links.count], [12, 8, 8])
    }

    func testRooftopsOwnConversationIsNotAFriend() {
        let app = model()
        XCTAssertFalse(app.hasSomeoneToWriteTo)
        app.friends = [Person(id: RooftopConfig.supportBotID, name: "Rooftop")]
        XCTAssertFalse(app.hasSomeoneToWriteTo)
        app.friends.append(Person(id: "a", name: "Anna"))
        XCTAssertTrue(app.hasSomeoneToWriteTo)
    }

    // MARK: - Crates

    private func crate(_ kind: String, _ reward: String, opened: Bool = false) throws -> LootCrate {
        try read(#"{"id":"\#(kind)","kind":"\#(kind)","rewardType":"badge","rewardId":"\#(reward)","grantedAt":1\#(opened ? #","openedAt":2"# : "")}"#)
    }

    func testABadgeNeverShowsItsCode() throws {
        XCTAssertEqual(LootBadge.of(try crate("o4b_crate", "o4b"))?.name, "Out 4 Blood")
        XCTAssertEqual(LootBadge.of(try crate("werewolf_crate", "of_later"))?.name, "Werewolf")
        XCTAssertNil(LootBadge.of(try crate("later_crate", "later_badge")))
        XCTAssertEqual(LootBadge.name("later_badge"), "Badge")
        for badge in LootBadge.allCases { XCTAssertNotNil(RooftopAssets.badgeImage(for: badge.rawValue), badge.rawValue) }
        for picture in ["lootbox-closed", "lootbox-cracked", "lootbox-open", "lootbox-open-empty"] { XCTAssertNotNil(RooftopAssets.uiImage(named: picture), picture) }
    }

    func testTheProgressGoesOnceTheBadgeIsWon() throws {
        XCTAssertEqual(InventorySnapshot(early26VoiceMs: 4 * 60_000 + 5).early26Minutes, 4)
        XCTAssertEqual(InventorySnapshot(early26VoiceMs: 99 * 60_000).early26Minutes, 10)
        XCTAssertNil(InventorySnapshot(crates: [try crate("early26_crate", "early26")], early26VoiceMs: 600_000).early26Minutes)
        let won = InventorySnapshot(badges: [OwnedBadge(id: "early26", earnedAt: 1, equipped: true), OwnedBadge(id: "later", earnedAt: 1, equipped: true)])
        XCTAssertNil(won.early26Minutes)
        XCTAssertEqual(won.collected, 1)
    }

    func testACrateThatDoesNotOpenIsClosedAgain() throws {
        var step = CrateStep.opening(try crate("a", "early26"))
        XCTAssertFalse(step.gaveUp(on: "b"))
        XCTAssertTrue(step.gaveUp(on: "a"))
        XCTAssertEqual(step, .closed)
        // The answer came late: it is open for good, so it shows.
        let opened = try crate("early26_crate", "early26", opened: true)
        step.opened(opened)
        XCTAssertEqual(step, .won(opened))
        XCTAssertFalse(step.gaveUp(on: opened.id))
    }

    // MARK: - Marks on a capture

    private func white(_ size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { UIColor.white.setFill(); $0.fill(CGRect(origin: .zero, size: size)) }
    }
    private func tone(_ image: UIImage, _ x: Int, _ y: Int) throws -> [UInt8] {
        let one = try XCTUnwrap(image.cgImage?.cropping(to: CGRect(x: x, y: y, width: 1, height: 1)))
        var out = [UInt8](repeating: 0, count: 4)
        let paper = try XCTUnwrap(CGContext(data: &out, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        paper.draw(one, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return out
    }

    func testWhatIsHiddenIsBlackInWhatLeaves() throws {
        var marks = ShotMarks()
        // Drawn on a small view, for a picture four times as large.
        marks.draw(.hide, at: CGPoint(x: 20, y: 50), in: CGSize(width: 100, height: 200))
        marks.draw(.hide, at: CGPoint(x: 80, y: 50), in: CGSize(width: 100, height: 200))
        marks.lift()
        let sent = try XCTUnwrap(marks.burned(into: white(CGSize(width: 400, height: 800))).flatMap(UIImage.init(data:)))
        XCTAssertEqual(sent.size, CGSize(width: 400, height: 800))
        XCTAssertLessThan(try tone(sent, 200, 200)[0], 12)
        XCTAssertLessThan(try tone(sent, 200, 212)[0], 12, "as wide as it was seen")
        XCTAssertGreaterThan(try tone(sent, 200, 400)[0], 240)
    }

    func testOneTouchMarksAndEachMarkIsUndone() throws {
        var marks = ShotMarks()
        let size = CGSize(width: 100, height: 100)
        marks.draw(.hide, at: CGPoint(x: 50, y: 50), in: size)
        marks.lift()
        XCTAssertLessThan(try tone(try XCTUnwrap(marks.burned(into: white(size)).flatMap(UIImage.init(data:))), 50, 50)[0], 40)
        marks.draw(.circle, at: CGPoint(x: 500, y: -4), in: size)
        XCTAssertEqual(marks.strokes.map(\.tool), [.hide, .circle], "a new touch is a new mark")
        XCTAssertEqual(marks.strokes.last?.points, [CGPoint(x: 1, y: 0)], "never out of the picture")
        marks.undo()
        XCTAssertEqual(marks.strokes.map(\.tool), [.hide])
        marks.clear()
        XCTAssertTrue(marks.isEmpty)
        marks.undo()
    }

    // MARK: - What one says of a picture

    func testTheDescriptionAndTheSpoilerLeaveWithThePicture() async throws {
        let files = OutgoingFiles()
        files.add(name: "chat.jpg", symbol: "photo") { _ in .init(file: try .init(Data("x".utf8)), name: "chat.jpg", mime: "image/jpeg") }
        files.add(name: "plan.pdf", symbol: "doc") { _ in .init(file: try .init(Data("y".utf8)), name: "plan.pdf", mime: "application/pdf") }
        for _ in 0..<500 where files.busy { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(files.items.map(\.isImage), [true, false])
        for item in files.items { files.describe(item.id, " Un chat noir\naux yeux jaunes "); files.hide(item.id, true) }
        let taken = files.take()
        XCTAssertEqual(taken.map(\.alt), ["Un chat noir aux yeux jaunes", nil])
        XCTAssertEqual(taken.map(\.spoiler), [true, true], "any file can be marked as a spoiler, as on Desktop and Web")
        XCTAssertEqual(FileRef.meta(["a"], names: ["a": "chat.jpg"], notes: ["a": FileNote(alt: "Un chat", spoiler: true)]), ["a": ["name": "chat.jpg", "alt": "Un chat", "spoiler": true]])
        XCTAssertNil(FileNote.cleanAlt("  \n "))
        XCTAssertEqual(FileNote.cleanAlt(String(repeating: "a", count: 2000))?.count, 1000)
    }

    func testAnEncryptedPictureIsDescribedInsideItsSeal() throws {
        let sealed = E2eeAttachmentDescriptor(id: "f", keyB64: "k", ivB64: "i", sha256Hex: "s", name: "a.png", mime: "image/png", size: 1)
        let words = String(decoding: try JSONEncoder().encode(sealed.saying(alt: "Un chat", spoiler: true)), as: UTF8.self)
        XCTAssertTrue(words.contains("Un chat"))
        XCTAssertTrue(words.contains(#""spoiler":true"#))
    }
}
