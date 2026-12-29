import XCTest
@testable import RooftopApp

/// The cases of the web and the desktop (shared/space-folders.cases.json), of which this app keeps a copy beside this file.
final class SpaceFoldersTests: XCTestCase {
    private typealias Case = [String: Any]

    private func json(_ url: URL) throws -> [String: Any] {
        try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private var copy: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("space-folders.cases.json")
    }

    private func cases(_ kind: String) throws -> [Case] {
        let all = try XCTUnwrap(try json(copy)[kind] as? [Case])
        XCTAssertFalse(all.isEmpty)
        return all
    }

    private func str(_ one: Case, _ key: String) -> String { one[key] as? String ?? "" }

    private func words(_ text: String) -> [String] { text.split(separator: " ").map { String($0) } }

    /// « a [k: b c] d »: server a, folder k with b and c, server d.
    private func read(_ text: String) -> [SpaceRailItem] {
        var items: [SpaceRailItem] = []
        var folder: SpaceFolder?
        for word in words(text) {
            if word.hasPrefix("[") {
                folder = SpaceFolder(id: String(word.dropFirst().dropLast()), slugs: [])
            } else if var inside = folder {
                inside.slugs.append(word.hasSuffix("]") ? String(word.dropLast()) : word)
                if word.hasSuffix("]") {
                    items.append(.folder(inside))
                    folder = nil
                } else {
                    folder = inside
                }
            } else {
                items.append(.server(word))
            }
        }
        return items
    }

    private func write(_ items: [SpaceRailItem]?) -> String? {
        items?.map { item in
            switch item {
            case .server(let slug): return slug
            case .folder(let folder): return "[\(folder.id): \(folder.slugs.joined(separator: " "))]"
            }
        }.joined(separator: " ")
    }

    private func ref(_ text: String) -> SpaceRef {
        text.hasPrefix("#") ? .folder(String(text.dropFirst())) : .server(text)
    }

    func testTheCopyOfTheCasesIsTheSharedOne() throws {
        var root = copy
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let shared = root.appendingPathComponent("shared/space-folders.cases.json")
        try XCTSkipUnless(FileManager.default.fileExists(atPath: shared.path))
        XCTAssertEqual(try json(shared) as NSDictionary, try json(copy) as NSDictionary)
    }

    func testRail() throws {
        for one in try cases("rail") {
            let items = SpaceFolders.rail(slugs: words(str(one, "slugs")), order: words(str(one, "order")), folders: read(str(one, "folders")).compactMap(\.folder))
            XCTAssertEqual(write(items), str(one, "out"), str(one, "about"))
        }
    }

    func testMove() throws {
        for one in try cases("move") {
            let target = str(one, "target")
            let drop = try XCTUnwrap(SpaceDrop(rawValue: str(one, "where")))
            let out = SpaceFolders.move(read(str(one, "rail")), ref(str(one, "drag")), drop, target == "end" ? nil : ref(target), newID: "new")
            XCTAssertEqual(write(out), one["out"] as? String, str(one, "about"))
        }
    }

    func testOutNewAndUngroup() throws {
        for one in try cases("out") {
            XCTAssertEqual(write(SpaceFolders.takeOut(str(one, "slug"), of: read(str(one, "rail")))), one["out"] as? String, str(one, "about"))
        }
        for one in try cases("new") {
            XCTAssertEqual(write(SpaceFolders.newFolder(with: str(one, "slug"), in: read(str(one, "rail")), newID: "new")), one["out"] as? String, str(one, "about"))
        }
        for one in try cases("ungroup") {
            XCTAssertEqual(write(SpaceFolders.ungroup(str(one, "id"), in: read(str(one, "rail")))), one["out"] as? String, str(one, "about"))
        }
    }

    func testHidden() throws {
        for one in try cases("hidden") {
            let out = SpaceFolders.keepHidden(read(str(one, "rail")), order: words(str(one, "order")), folders: read(str(one, "folders")).compactMap(\.folder))
            XCTAssertEqual(write(out), str(one, "out"), str(one, "about"))
        }
    }

    func testShows() throws {
        for one in try cases("shows") {
            let servers = (one["servers"] as? [Case] ?? []).map { server in
                SpaceShows(
                    name: str(server, "name"),
                    mentions: server["mentions"] as? Int ?? 0,
                    unread: server["unread"] as? Bool ?? false,
                    mine: server["mine"] as? Bool ?? false,
                    live: server["live"] as? Int ?? 0
                )
            }
            let shown = SpaceFolders.shows(name: str(one, "name"), servers: servers)
            let voice: SpaceFolderShows.Voice = str(one, "voice") == "mine" ? .mine : str(one, "voice") == "others" ? .others : .none
            XCTAssertEqual(shown.title, str(one, "title"), str(one, "about"))
            XCTAssertEqual(shown.mentions, one["mentions"] as? Int, str(one, "about"))
            XCTAssertEqual(shown.unread, one["unread"] as? Bool, str(one, "about"))
            XCTAssertEqual(shown.voice, voice, str(one, "about"))
        }
    }

    func testSync() throws {
        for one in try cases("sync") {
            let own = try XCTUnwrap(one["own"] as? Case)
            let out = SpaceFolders.sync(
                ownAt: try XCTUnwrap(own["at"] as? Int64),
                changed: own["changed"] as? Bool ?? false,
                at: try XCTUnwrap(one["at"] as? Int64),
                ordered: try XCTUnwrap(one["ordered"] as? Bool),
                welcome: try XCTUnwrap(one["welcome"] as? Bool),
                order: try XCTUnwrap(one["order"] as? Bool),
                folders: try XCTUnwrap(one["folders"] as? Bool)
            )
            XCTAssertEqual(out.rawValue, str(one, "out"), str(one, "about"))
        }
    }

    func testOneStepUpOrDown() {
        let items = read("a [k: b c] d")
        XCTAssertEqual(write(SpaceFolders.step(items, .server("a"), up: false)), "[k: b c] a d")
        XCTAssertEqual(write(SpaceFolders.step(items, .server("d"), up: true)), "a d [k: b c]")
        XCTAssertEqual(write(SpaceFolders.step(items, .folder("k"), up: true)), "[k: b c] a d")
        XCTAssertEqual(write(SpaceFolders.step(items, .server("c"), up: true)), "a [k: c b] d")
        // At an end of the list, or of its folder.
        XCTAssertNil(SpaceFolders.step(items, .server("a"), up: true))
        XCTAssertNil(SpaceFolders.step(items, .server("d"), up: false))
        XCTAssertNil(SpaceFolders.step(items, .server("b"), up: true))
        XCTAssertNil(SpaceFolders.step(items, .server("gone"), up: true))
    }

    func testOnlyAFolderJustMadeAsksItsName() throws {
        let items = read("a [k: b c] d")
        func made(_ next: [SpaceRailItem]?) throws -> String? {
            try SpaceFolders.made(from: items, to: XCTUnwrap(next))?.id
        }
        XCTAssertEqual(try made(SpaceFolders.newFolder(with: "a", in: items, newID: "new")), "new")
        XCTAssertEqual(try made(SpaceFolders.newFolder(with: "b", in: items, newID: "new")), "new")
        XCTAssertEqual(try made(SpaceFolders.move(items, .server("a"), .into, .server("d"), newID: "new")), "new")
        XCTAssertNil(try made(SpaceFolders.move(items, .server("a"), .into, .folder("k"))))
        XCTAssertNil(try made(SpaceFolders.step(items, .server("a"), up: false)))
        XCTAssertNil(try made(SpaceFolders.takeOut("b", of: items)))
        XCTAssertNil(try made(SpaceFolders.ungroup("k", in: items)))
    }

    func testLayoutOfTheServer() throws {
        XCTAssertNil(SpaceLayout(json: nil))
        XCTAssertNil(SpaceLayout(json: ["order": ["a"]]))
        let name = " " + String(repeating: "x", count: 40)
        let text = #"{"order":["a",1],"at":7,"folders":[null,3,{"id":"","slugs":[]},{"id":"k"},{"id":"k","slugs":["a",1,""],"color":"red","name":"\#(name)"}]}"#
        let layout = try XCTUnwrap(SpaceLayout(json: try JSONSerialization.jsonObject(with: Data(text.utf8))))
        XCTAssertEqual(layout, SpaceLayout(order: ["a"], folders: [SpaceFolder(id: "k", name: String(repeating: "x", count: 32), slugs: ["a"])], at: 7))
    }

    // MARK: - With the account

    @MainActor
    private final class Phone {
        var disk: KeptSpaceLayout?
        var sent: [[String]] = []
        var orders: [[String]] = []

        func sync() -> SpaceLayoutSync {
            SpaceLayoutSync(
                sendAfter: 50_000_000,
                load: { account in
                    if let disk = self.disk, disk.account == account { return disk }
                    return KeptSpaceLayout(account: account)
                },
                save: { self.disk = $0 },
                send: { order, _ in self.sent.append(order) },
                sendOrder: { self.orders.append($0) }
            )
        }
    }

    private func account(_ at: Int64, _ order: String...) -> SpaceLayout { SpaceLayout(order: order, folders: [], at: at) }
    private func rest() async throws { try await Task.sleep(nanoseconds: 300_000_000) }

    @MainActor
    func testChangesAreSentOnceAndEchoesAreNot() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: account(5, "a", "b"), order: [])
        sync.change([.server("b"), .server("a")])
        // Another device's, while this change waits: the change stays and wins.
        sync.received(account(6, "a", "b", "c"))
        XCTAssertEqual(sync.kept.order, ["b", "a"])
        try await rest()
        XCTAssertEqual(phone.sent, [["b", "a"]])
        sync.received(account(8, "b", "a"))
        XCTAssertFalse(sync.kept.changed)
        sync.received(account(7, "old"))
        XCTAssertEqual(sync.kept.order, ["b", "a"])
        try await rest()
        XCTAssertEqual(phone.sent.count, 1)
    }

    @MainActor
    func testTheAccountAnsweringLeavesTheSettingsOfAFolderJustMadeOpen() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: account(5, "a", "b"), order: [])
        let made = SpaceFolder(id: "new", slugs: ["a", "b"])
        sync.change([.folder(made)])
        var open: OpenFolderSettings? = OpenFolderSettings(folder: made, unsaid: true)
        func follow() { open = open?.after(folders: sync.kept.folders, changed: sync.kept.changed) }
        follow()
        try await rest()
        // Another device's list, sent before the account had this folder.
        sync.received(account(6, "b", "a"))
        follow()
        XCTAssertEqual(open?.folder, made)
        sync.received(SpaceLayout(order: ["a", "b"], folders: [made], at: 7))
        follow()
        XCTAssertEqual(open, OpenFolderSettings(folder: made))
        // Undone on another device: its settings close.
        sync.received(account(8, "a", "b"))
        follow()
        XCTAssertNil(open)
    }

    @MainActor
    func testTheEchoOfAChangeDoesNotUndoTheNextOne() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: account(5, "a", "b", "c"), order: [])
        sync.change([.server("b"), .server("a"), .server("c")])
        try await rest()
        sync.change([.server("c"), .server("b"), .server("a")])
        sync.received(account(6, "b", "a", "c"))
        XCTAssertEqual(sync.kept.order, ["c", "b", "a"])
        XCTAssertEqual(sync.kept.at, 6)
        XCTAssertTrue(sync.kept.changed)
        try await rest()
        XCTAssertEqual(phone.sent, [["b", "a", "c"], ["c", "b", "a"]])
        // Nothing waits any more: what comes back is applied.
        sync.received(account(7, "c", "b"))
        XCTAssertEqual(sync.kept.order, ["c", "b"])
        XCTAssertFalse(sync.kept.changed)
    }

    @MainActor
    func testAChangeKeepsWhatIsNotShownYet() async throws {
        let phone = Phone()
        let sync = phone.sync()
        let folder = SpaceFolder(id: "k", name: "Games", color: "#2EE69C", slugs: ["b", "c"])
        sync.welcome(account: "me", sent: SpaceLayout(order: ["a", "b", "c", "hub"], folders: [folder], at: 5), order: [])
        sync.change([.folder(SpaceFolder(id: "new", slugs: ["hub"]))])
        try await rest()
        XCTAssertEqual(phone.sent, [["a", "b", "c", "hub"]])
        XCTAssertEqual(sync.kept.folders, [folder, SpaceFolder(id: "new", slugs: ["hub"])])
    }

    @MainActor
    func testTheNextAccountIsNotSentTheFoldersOfTheLast() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: SpaceLayout(order: ["a"], folders: [SpaceFolder(id: "k", slugs: ["a"])], at: 5), order: [])
        sync.toggle("k")
        sync.change([.server("b"), .server("a")])
        sync.clear()
        try await rest()
        sync.welcome(account: "other", sent: account(0), order: [])
        try await rest()
        XCTAssertEqual(phone.sent, [])
        XCTAssertEqual(sync.kept, KeptSpaceLayout(account: "other"))
    }

    @MainActor
    func testOfflineChangeGoesOnlyWhenTheAccountHasNotMoved() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: account(5, "a", "b"), order: [])
        sync.disconnected()
        sync.change([.server("b"), .server("a")])
        try await rest()
        XCTAssertEqual(phone.sent, [])
        // The app is closed, then opened again.
        let again = phone.sync()
        again.welcome(account: "me", sent: account(5, "a", "b"), order: [])
        XCTAssertEqual(phone.sent, [["b", "a"]])
        again.welcome(account: "me", sent: account(9, "c"), order: [])
        XCTAssertEqual(again.kept.order, ["c"])
        XCTAssertEqual(phone.sent.count, 1)
    }

    @MainActor
    func testAnOlderServerIsSentTheOrderAloneAndTheFirstThatKnowsGetsAllOnce() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: nil, order: [])
        XCTAssertEqual(sync.kept.order, [])
        sync.change([.server("b"), .server("a")])
        try await rest()
        XCTAssertEqual(phone.sent, [])
        XCTAssertEqual(phone.orders, [["b", "a"]])
        sync.welcome(account: "me", sent: account(0), order: [])
        XCTAssertEqual(phone.sent, [["b", "a"]])
        sync.received(account(3, "b", "a"))
        sync.welcome(account: "me", sent: account(3, "b", "a"), order: [])
        XCTAssertEqual(phone.sent.count, 1)
    }

    @MainActor
    func testAnOlderServerKeepsTheOrderAndThePhoneItsFolders() async throws {
        let phone = Phone()
        let sync = phone.sync()
        let folder = SpaceFolder(id: "k", slugs: ["b", "c"])
        sync.welcome(account: "me", sent: nil, order: ["c", "a", "b"])
        XCTAssertEqual(sync.kept.order, ["c", "a", "b"])
        XCTAssertEqual(phone.orders, [])
        sync.change([.server("a"), .folder(folder)])
        sync.ordered(["c", "a", "b"])
        XCTAssertEqual(sync.kept.order, ["a", "b", "c"])
        try await rest()
        XCTAssertEqual(phone.orders, [["a", "b", "c"]])
        sync.ordered([])
        sync.ordered(["b", "a", "c"])
        XCTAssertEqual(sync.kept.order, ["b", "a", "c"])
        XCTAssertEqual(sync.kept.folders, [folder])
        // Back with nothing said for the account: this phone's order goes, as from the other apps.
        sync.welcome(account: "me", sent: nil, order: [])
        XCTAssertEqual(phone.orders.last, ["b", "a", "c"])
        XCTAssertEqual(phone.sent, [])
    }

    @MainActor
    func testAnOrderTheAccountHadBeforeFoldersStaysAndGetsThisPhonesFolders() {
        let phone = Phone()
        var kept = KeptSpaceLayout(account: "me")
        kept.order = ["a", "b"]
        phone.disk = kept
        phone.sync().welcome(account: "me", sent: account(0, "b", "a"), order: [])
        XCTAssertEqual(phone.disk?.order, ["b", "a"])
        XCTAssertEqual(phone.sent, [])
        kept.folders = [SpaceFolder(id: "k", slugs: ["a"])]
        phone.disk = kept
        phone.sync().welcome(account: "me", sent: account(0, "b", "a"), order: [])
        XCTAssertEqual(phone.sent, [["b", "a"]])
        XCTAssertEqual(phone.disk?.folders.map(\.id), ["k"])
        XCTAssertEqual(phone.orders, [])
    }

    @MainActor
    func testAServerThatKeepsFoldersNeverGetsTheOrderAlone() async throws {
        let phone = Phone()
        let sync = phone.sync()
        sync.welcome(account: "me", sent: account(5, "a", "b"), order: ["a", "b"])
        sync.change([.server("b"), .server("a")])
        try await rest()
        sync.ordered(["a", "b"])
        XCTAssertEqual(sync.kept.order, ["b", "a"])
        XCTAssertEqual(phone.sent.count, 1)
        XCTAssertEqual(phone.orders, [])
    }

    @MainActor
    func testOpenFoldersGoWithTheirFolderAndEverythingAtSignOut() {
        let phone = Phone()
        let sync = phone.sync()
        // Nothing can be changed before the servers are known.
        sync.change([.server("hub")])
        XCTAssertNil(phone.disk)
        sync.welcome(account: "me", sent: SpaceLayout(order: ["a"], folders: [SpaceFolder(id: "k", slugs: ["a"])], at: 4), order: [])
        sync.toggle("k")
        XCTAssertEqual(phone.disk?.openFolders, ["k"])
        sync.received(account(5, "a"))
        XCTAssertEqual(phone.disk?.openFolders, [])
        sync.clear()
        XCTAssertNil(phone.disk)
        XCTAssertEqual(sync.kept, KeptSpaceLayout())
    }

    func testLayoutIsKeptForOneAccount() {
        let suiteName = "gg.rooftop.layout-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let store = SessionStore(defaults: defaults, useKeychain: false)
        var kept = KeptSpaceLayout(account: "me")
        kept.order = ["b", "a"]
        store.setSpaceLayout(kept)
        XCTAssertEqual(store.spaceLayout(for: "me"), kept)
        XCTAssertEqual(store.spaceLayout(for: "other"), KeptSpaceLayout(account: "other"))
        store.setSpaceLayout(nil)
        XCTAssertEqual(store.spaceLayout(for: "me"), KeptSpaceLayout(account: "me"))
    }
}
