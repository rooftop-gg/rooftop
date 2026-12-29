import CryptoKit
import XCTest
@testable import RooftopApp

/// What docs/sending.md promises, with a clock of our own and a server that does as told.
@MainActor
final class OutboxCourierTests: XCTestCase {
    private var now = Date(timeIntervalSince1970: 1_000_000)
    private var connected = true
    private var sealed = false
    /// What the server answers to the next uploads, by name; none: taken.
    private var trouble: [String: OutboxCourier.Failure] = [:]
    /// Files whose upload never ends.
    private var hanging: Set<String> = []
    /// The files of a message leave together: which one is first is not said.
    private var uploads: [String] = []
    private var delivered: [HeldSend] = []
    private var told: [SendPhase?] = []
    private var courier: OutboxCourier!

    override func setUp() async throws {
        courier = make(MessageOutbox(useKeychain: false), OutboxFiles(folder: nil, key: nil))
    }

    override func tearDown() async throws { courier.erase() }

    private func make(_ outbox: MessageOutbox, _ files: OutboxFiles) -> OutboxCourier {
        let made = OutboxCourier(outbox: outbox, files: files, clock: { [unowned self] in now }, chance: { 1 })
        made.hooks = .init(
            connected: { [unowned self] _ in connected },
            sealed: { [unowned self] _ in sealed },
            upload: { [unowned self] _, file, _, _ in
                uploads.append(file.name)
                let turn = uploads.filter { $0 == file.name }.count
                await Task.yield()
                if hanging.contains(file.name) { try await Task.sleep(nanoseconds: 60_000_000_000) }
                if let failure = trouble[file.name] { throw failure }
                return .init(id: "on-server-\(file.name)-\(turn)", sealed: sealed)
            },
            deliver: { [unowned self] in
                delivered.append($0)
                return .left
            },
            tell: { [unowned self] in told.append($1) }
        )
        return made
    }

    private func write(_ nonce: String, _ files: String..., to target: String = "mat") {
        var item = HeldSend(nonce: nonce, serverURL: nil, target: target, text: nonce)
        if !files.isEmpty {
            item.media = files.map { name in
                courier.files.keep(Data(name.utf8), as: "\(nonce)-\(name)")
                return HeldFile(id: "\(nonce)-\(name)", name: name, mime: "text/plain")
            }
        }
        courier.add(item)
    }

    private func phase(_ nonce: String) -> SendPhase? { courier.outbox.items.first { $0.nonce == nonce }.map(courier.phase) }

    private func pass(_ seconds: TimeInterval) async {
        now += seconds
        courier.advance()
        await settle()
    }

    private func settle() async { for _ in 0..<40 { await Task.yield() } }

    private func answer(_ nonce: String, code: String? = nil) {
        courier.answered(SendAnswer(frame: code.map { ["t": "error", "nonce": nonce, "code": $0] } ?? ["t": "taken", "nonce": nonce])!)
    }

    func testAMessageLeavesWithItsFilesAndIsForgottenOnceWritten() async {
        write("a", "one", "two")
        XCTAssertEqual(phase("a"), .sending, "it is on screen at once")
        await settle()
        XCTAssertEqual(delivered.map(\.nonce), ["a"])
        XCTAssertEqual(delivered.first?.files.count, 2)
        XCTAssertEqual(uploads.sorted(), ["one", "two"])
        answer("a")
        XCTAssertNil(phase("a"))
        XCTAssertNil(courier.files.read("a-one"))
        XCTAssertEqual(told, [], "nothing to say of a message that simply left")
    }

    func testOurOutageIsSilentThenOursThenNotSentAndLeavesByItself() async {
        trouble["one"] = .server
        write("a", "one")
        await settle()
        XCTAssertEqual(phase("a"), .sending)
        await pass(5)
        XCTAssertEqual(phase("a"), .sending, "nobody has to know of a short one")
        await pass(6)
        XCTAssertEqual(phase("a"), .ours)
        await pass(50)
        XCTAssertEqual(phase("a"), .notSent)
        XCTAssertTrue(delivered.isEmpty)
        trouble = [:]
        await pass(61)
        XCTAssertEqual(delivered.map(\.nonce), ["a"], "back: it leaves without a tap")
        answer("a")
        XCTAssertNil(phase("a"))
        XCTAssertEqual(told, [.ours, .notSent, nil], "each change said once")
    }

    func testOfflineIsNeverNotSentAndLeavesWhenTheNetworkIsBack() async {
        courier.networkChanged(false)
        write("a", "one")
        await pass(3600)
        XCTAssertEqual(phase("a"), .offline)
        XCTAssertTrue(uploads.isEmpty)
        courier.networkChanged(true)
        await settle()
        XCTAssertEqual(delivered.map(\.nonce), ["a"])
    }

    func testNobodyAnsweringIsNotCalledOurProblem() async {
        connected = false
        write("a")
        XCTAssertEqual(phase("a"), .sending)
        await pass(11)
        XCTAssertEqual(phase("a"), .offline)
        await pass(600)
        XCTAssertEqual(phase("a"), .offline)
        connected = true
        courier.welcomed(home: true)
        XCTAssertEqual(delivered.map(\.nonce), ["a"])
    }

    func testTheWaitsGrowToAMinuteAndAreSpread() {
        XCTAssertEqual([1, 2, 3, 4, 5, 6, 60].map { OutboxCourier.wait(tries: $0, chance: 1) }, [2, 4, 8, 16, 32, 60, 60])
        XCTAssertEqual(OutboxCourier.wait(tries: 3, chance: 0), 4)
    }

    func testATapAsksAgainAtOnce() async {
        trouble["one"] = .server
        write("a", "one")
        for _ in 0..<8 { await pass(60) }
        XCTAssertEqual(phase("a"), .notSent)
        let before = uploads.count
        trouble = [:]
        courier.retry("a")
        XCTAssertEqual(phase("a"), .sending)
        await settle()
        XCTAssertEqual(uploads.count, before + 1)
        XCTAssertEqual(delivered.map(\.nonce), ["a"])
    }

    func testARefusedFileIsNeverAskedAgainAndOnceTakenOffTheRestLeaves() async {
        trouble["virus"] = .refused(.malware)
        write("a", "one", "virus")
        await settle()
        XCTAssertEqual(phase("a"), .refused)
        for _ in 0..<5 { await pass(60) }
        XCTAssertEqual(uploads.sorted(), ["one", "virus"])
        XCTAssertTrue(delivered.isEmpty)
        courier.removeFile("a-virus", from: "a")
        await settle()
        XCTAssertEqual(uploads.sorted(), ["one", "virus"], "the other one is there already")
        XCTAssertEqual(delivered.first?.files, ["on-server-one-1"])
    }

    func testTheOnlyThingInAMessageRefusedThenTakenOffLeavesNothing() async {
        trouble["virus"] = .refused(.malware)
        var item = HeldSend(nonce: "a", serverURL: nil, target: "mat", text: "")
        courier.files.keep(Data([1]), as: "f")
        item.media = [HeldFile(id: "f", name: "virus", mime: "text/plain")]
        courier.add(item)
        await settle()
        courier.removeFile("f", from: "a")
        XCTAssertTrue(courier.outbox.items.isEmpty)
        XCTAssertNil(courier.files.read("f"))
    }

    func testMessagesWithFilesKeepTheirOrderUntilOneIsInTrouble() async {
        trouble["one"] = .server
        write("a", "one")
        write("b", "two")
        write("c", "three", to: "zoe")
        await settle()
        XCTAssertEqual(delivered.map(\.nonce), ["c"], "another conversation does not wait")
        trouble = [:]
        await pass(3)
        XCTAssertEqual(delivered.map(\.nonce), ["c", "a", "b"])

        trouble["four"] = .server
        write("d", "four")
        write("e", "five")
        await settle()
        XCTAssertEqual(delivered.last?.nonce, "b")
        await pass(11)
        XCTAssertEqual(phase("d"), .ours)
        XCTAssertEqual(delivered.last?.nonce, "e", "one in trouble holds nobody")
    }

    func testATextNeverWaitsForAFile() async {
        hanging = ["video"]
        write("a", "video")
        write("b")
        write("c")
        await settle()
        XCTAssertEqual(phase("a"), .sending)
        XCTAssertEqual(delivered.map(\.nonce), ["b", "c"], "texts leave at once, in their order")
    }

    func testAFileThatNoLongerMovesHoldsNobody() async {
        hanging = ["video"]
        write("a", "video")
        write("b", "two")
        await settle()
        await pass(9)
        XCTAssertTrue(delivered.isEmpty)
        await pass(2)
        XCTAssertEqual(delivered.map(\.nonce), ["b"])
        XCTAssertEqual(phase("a"), .sending, "it is still leaving")
    }

    func testNoAnswerIsAskedAgainUnderTheSameNonce() async {
        write("a")
        XCTAssertEqual(delivered.count, 1)
        await pass(14)
        XCTAssertEqual(delivered.count, 1)
        await pass(2)
        await pass(3)
        XCTAssertEqual(delivered.map(\.nonce), ["a", "a"])
        connected = false
        courier.disconnected(home: true)
        connected = true
        courier.welcomed(home: true)
        XCTAssertEqual(delivered.map(\.nonce), ["a", "a", "a"], "what was on its way may be lost with the connection")
    }

    func testWhatTheServerRefusesWaitsForATap() async {
        write("a")
        answer("a", code: "readonly")
        XCTAssertEqual(phase("a"), .notSent)
        for _ in 0..<5 { await pass(60) }
        XCTAssertEqual(delivered.count, 1)
        courier.retry("a")
        XCTAssertEqual(delivered.count, 2)
        answer("a", code: "slow")
        XCTAssertEqual(phase("a"), .sending, "too fast: a little later, by itself")
        await pass(3)
        XCTAssertEqual(delivered.count, 3)
    }

    func testFilesTheServerNoLongerKnowsAreSentOnceMore() async {
        write("a", "one")
        await settle()
        answer("a", code: "bad")
        await settle()
        XCTAssertEqual(uploads, ["one", "one"])
        XCTAssertEqual(delivered.last?.files, ["on-server-one-2"])
        answer("a", code: "bad")
        await settle()
        XCTAssertEqual(uploads.count, 2)
        XCTAssertEqual(phase("a"), .notSent)
    }

    func testYesterdaysMessageDoesNotLeaveAlone() async {
        courier.networkChanged(false)
        write("a")
        await pass(25 * 3600)
        courier.networkChanged(true)
        XCTAssertEqual(phase("a"), .notSent)
        XCTAssertTrue(delivered.isEmpty)
        courier.retry("a")
        XCTAssertEqual(delivered.count, 1)
    }

    func testAFileLeavesAgainWhenTheConversationBecameEncrypted() async {
        trouble["two"] = .server
        write("a", "one", "two")
        await settle()
        trouble = [:]
        sealed = true
        await pass(3)
        XCTAssertEqual(uploads.sorted(), ["one", "one", "two", "two"], "the one sent in clear is sent again, sealed")
        XCTAssertEqual(delivered.count, 1)
    }

    func testARestartLosesNothingAndTheDiskShowsNothing() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("outbox-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let key = SymmetricKey(size: .bits256)
        let first = OutboxFiles(folder: folder, key: key)
        first.keep(Data("my secret picture".utf8), as: "f")
        first.keep(Data("left behind".utf8), as: "old")
        let onDisk = try Data(contentsOf: folder.appendingPathComponent("f"))
        XCTAssertNil(onDisk.range(of: Data("secret".utf8)))

        var item = HeldSend(nonce: "a", serverURL: nil, target: "mat", text: "hi", account: "mia")
        item.media = [HeldFile(id: "f", name: "one", mime: "image/jpeg")]
        let read = try JSONDecoder().decode(HeldSend.self, from: JSONEncoder().encode(item))
        XCTAssertEqual(read, item)

        let again = OutboxFiles(folder: folder, key: key)
        again.forgetAll(but: ["f"])
        XCTAssertNil(again.read("old"))
        XCTAssertEqual(again.read("f"), Data("my secret picture".utf8))
        XCTAssertNil(OutboxFiles(folder: folder, key: SymmetricKey(size: .bits256)).read("f"), "another key opens nothing")
        courier = make(MessageOutbox(useKeychain: false), again)
        courier.add(read)
        await settle()
        XCTAssertEqual(delivered.map(\.nonce), ["a"], "same nonce: written once")
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent("f").path), "kept until the server has written it")
        answer("a")
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.appendingPathComponent("f").path))
    }

    func testAReinstalledAppDropsWhatItCanNoLongerSend() async {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("outbox-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let files = OutboxFiles(folder: folder, key: SymmetricKey(size: .bits256))
        XCTAssertTrue(files.isNew)
        XCTAssertFalse(OutboxFiles(folder: folder, key: nil).isNew)
        let outbox = MessageOutbox(useKeychain: false)
        var gone = HeldSend(nonce: "gone", serverURL: nil, target: "mat", text: "hi")
        gone.media = [HeldFile(id: "f", name: "one", mime: "image/jpeg")]
        outbox.add(gone)
        outbox.add(HeldSend(nonce: "words", serverURL: nil, target: "mat", text: "hi"))
        courier = make(outbox, files)
        courier.settleKept()
        XCTAssertEqual(outbox.items.map(\.nonce), ["words"], "words alone still leave")
    }

    func testEveryStateIsWordedInEveryLanguageWithoutBlamingAnyone() {
        let item = HeldSend(nonce: "a", serverURL: nil, target: "mat", text: "")
        for phase in [SendPhase.sending, .keys, .offline, .ours, .notSent] {
            let english = HeldMessages.words(phase, of: item, L10n(.en))
            for lang in RooftopLang.allCases where lang != .en {
                XCTAssertNotEqual(HeldMessages.words(phase, of: item, L10n(lang)), english, "\(phase) \(lang.rawValue)")
            }
        }
    }
}
