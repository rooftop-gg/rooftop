import ImageIO
import PDFKit
import UniformTypeIdentifiers
import XCTest
@testable import RooftopApp

@MainActor
final class ViewerTests: XCTestCase {
    private var base: URL!
    override func setUp() async throws {
        base = FileManager.default.temporaryDirectory.appendingPathComponent("viewer-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: base) }

    private func ref(_ id: String, _ type: String, _ name: String? = nil, spoiler: Bool? = nil) -> FileRef { FileRef(id: id, type: type, name: name, size: 12, spoiler: spoiler) }
    private func made(_ file: FileRef) -> ViewerFile { ViewerFile(file, url: URL(string: "https://rooftop.gg/f/\(file.id)")) }
    private func album(_ open: FileRef, of all: [FileRef], revealed: Set<String> = []) -> ViewerAlbum { ViewerAlbum(opening: open, of: all, revealed: revealed, as: made) }
    /// What the server gives: a file under a name of the system.
    private func arrived(_ data: Data) throws -> URL {
        let file = base.appendingPathComponent("CFNetworkDownload_\(UUID().uuidString).tmp")
        try data.write(to: file)
        return file
    }

    // MARK: The files of one message

    func testAnAlbumHoldsTheImagesAndVideosOfTheMessageInItsOrder() {
        let all = [ref("a", "image/png"), ref("d", "application/pdf"), ref("b", "video/mp4"), ref("s", "audio/mpeg"), ref("c", "image/gif")]
        let open = album(all[2], of: all)
        XCTAssertEqual(open.files.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(open.start, 1)
    }

    func testADocumentOpensAlone() {
        let all = [ref("a", "image/png"), ref("d", "application/pdf", "plan.pdf")]
        XCTAssertEqual(album(all[1], of: all).files.map(\.id), ["d"])
    }

    func testASwipeDoesNotLiftASpoiler() {
        let all = [ref("a", "image/png"), ref("b", "image/png", spoiler: true), ref("c", "image/png")]
        XCTAssertEqual(album(all[0], of: all).files.map(\.id), ["a", "c"])
        XCTAssertEqual(album(all[0], of: all, revealed: ["b"]).files.map(\.id), ["a", "b", "c"])
    }

    func testTheKindsFollowTheTypeThenTheEndOfTheName() {
        let said: [(String, String?, ViewerKind)] = [
            ("image/webp", nil, .image), ("video/quicktime", nil, .video), ("application/pdf", nil, .pdf), ("application/octet-stream", "Plan.PDF", .pdf),
            ("text/x-python", nil, .text), ("application/json", nil, .text), ("application/octet-stream", "run.log", .text), ("application/octet-stream", "a.toml", .text),
            ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "a.docx", .other), ("application/zip", "a.zip", .other),
        ]
        for (type, name, kind) in said { XCTAssertEqual(ViewerKind.of(ref("f", type, name)), kind, "\(type) \(name ?? "")") }
    }

    // MARK: The fingers

    func testZoomedTheFingerOnlyMovesThePicture() {
        XCTAssertNil(ViewerGesture.axis(dx: 80, dy: 3, zoom: 1.5))
        XCTAssertNil(ViewerGesture.axis(dx: 3, dy: 80, zoom: 1.01))
        XCTAssertFalse(ViewerGesture.closes(dy: 400, speed: 3000, zoom: 2))
        XCTAssertEqual(ViewerGesture.next(1, of: 3, dx: -300, speed: -3000, width: 390, zoom: 2), 1)
    }

    func testAtRestOneDirectionIsKept() {
        XCTAssertEqual(ViewerGesture.axis(dx: -40, dy: 12, zoom: 1), .sideways)
        XCTAssertEqual(ViewerGesture.axis(dx: 10, dy: 30, zoom: 1), .vertical)
        XCTAssertNil(ViewerGesture.axis(dx: 0, dy: 0, zoom: 1))
    }

    func testItClosesFarEnoughOrThrown() {
        XCTAssertTrue(ViewerGesture.closes(dy: 121, speed: 0))
        XCTAssertTrue(ViewerGesture.closes(dy: -121, speed: 0))
        XCTAssertFalse(ViewerGesture.closes(dy: 119, speed: 700))
        XCTAssertTrue(ViewerGesture.closes(dy: 40, speed: 900))
        XCTAssertFalse(ViewerGesture.closes(dy: 40, speed: -900), "thrown back up: it stays")
    }

    func testTheBlackThinsOutAsItIsPulled() {
        XCTAssertEqual(ViewerGesture.dark(dy: 0), 1)
        XCTAssertEqual(ViewerGesture.dark(dy: -100), 0.75, accuracy: 0.001)
        XCTAssertEqual(ViewerGesture.dark(dy: 2000), 0.2, accuracy: 0.001)
    }

    func testTheNextFileComesPastAQuarterOrOnAFlick() {
        XCTAssertEqual(ViewerGesture.next(1, of: 3, dx: -110, speed: 0, width: 400), 2)
        XCTAssertEqual(ViewerGesture.next(1, of: 3, dx: 110, speed: 0, width: 400), 0)
        XCTAssertEqual(ViewerGesture.next(1, of: 3, dx: -90, speed: -400, width: 400), 1)
        XCTAssertEqual(ViewerGesture.next(1, of: 3, dx: -30, speed: -600, width: 400), 2)
        XCTAssertEqual(ViewerGesture.next(1, of: 3, dx: -200, speed: 600, width: 400), 1, "thrown back: it stays")
        XCTAssertEqual(ViewerGesture.next(2, of: 3, dx: -300, speed: -900, width: 400), 2)
        XCTAssertEqual(ViewerGesture.next(0, of: 3, dx: 300, speed: 900, width: 400), 0)
    }

    func testTheEndsHoldTheFingerBack() {
        XCTAssertEqual(ViewerGesture.pulled(-120, index: 0, count: 3, width: 400), -120)
        let held = ViewerGesture.pulled(200, index: 0, count: 3, width: 400)
        XCTAssertGreaterThan(held, 0); XCTAssertLessThan(held, 110)
        XCTAssertEqual(ViewerGesture.pulled(-200, index: 2, count: 3, width: 400), -held, accuracy: 0.001)
    }

    func testTouchedTwiceThePointComesToTheMiddleWithinTheEdges() {
        let drawn = CGSize(width: 400, height: 300), screen = CGSize(width: 400, height: 800)
        XCTAssertEqual(ViewerGesture.offset(around: CGPoint(x: 200, y: 150), of: drawn, screen: screen), CGPoint(x: 300, y: 0), "less high than the screen: not moved up or down")
        XCTAssertEqual(ViewerGesture.offset(around: .zero, of: drawn, screen: screen), .zero)
        XCTAssertEqual(ViewerGesture.offset(around: CGPoint(x: 400, y: 300), of: drawn, screen: screen).x, 600)
        XCTAssertEqual(ViewerGesture.offset(around: CGPoint(x: 200, y: 400), of: screen, screen: screen), CGPoint(x: 300, y: 600))
    }

    // MARK: The real file

    func testNamesAreRealAndCanBeWritten() {
        XCTAssertEqual(ViewerFile.fileName("toit crépuscule.png", type: "image/png"), "toit crépuscule.png")
        XCTAssertEqual(ViewerFile.fileName(nil, type: "image/png"), "image.png")
        XCTAssertEqual(ViewerFile.fileName("photo", type: "image/gif"), "photo.gif")
        XCTAssertEqual(ViewerFile.fileName("../../etc/passwd.txt", type: "text/plain"), "_.._etc_passwd.txt")
        XCTAssertEqual(ViewerFile.fileName("..", type: "application/pdf"), "document.pdf")
        let long = ViewerFile.fileName(String(repeating: "é", count: 400) + ".pdf", type: "application/pdf")
        XCTAssertLessThan(long.utf8.count, 200); XCTAssertTrue(long.hasSuffix(".pdf"))
    }

    func testAPictureWithNoNameIsSavedUnderOneAndSaidWithout() {
        XCTAssertFalse(made(ref("a", "image/png")).named); XCTAssertEqual(made(ref("a", "image/png")).name, "image.png")
        XCTAssertTrue(made(ref("a", "image/png", "toit.png")).named)
    }

    func testAMessageSaysTheNamesOfItsOwnPictures() {
        XCTAssertEqual(FileRef.meta(["a", "b"], names: ["a": "toit.png", "z": "autre.png"]), ["a": ["name": "toit.png"]])
        XCTAssertNil(FileRef.meta(["b"], names: ["a": "toit.png"]))
    }

    func testATroubleIsToldOnceWithoutTheFile() {
        var told: [String] = []
        let one = made(ref("secret-id", "application/pdf", "contrat.pdf"))
        let model = ViewerModel(album: ViewerAlbum(files: [one], start: 0), files: ViewerFiles(in: base, decrypt: { _ in nil }), inCall: { false }, report: { told.append($0) })
        model.fail(one, .noLook); model.fail(one, .noLook)
        XCTAssertEqual(told, ["show pdf: noLook"])
    }

    func testWhatIsSharedIsTheFileUnderItsNameNeverItsAddress() async throws {
        let bytes = Data("GIF89a and the rest".utf8)
        var asked = 0
        let files = ViewerFiles(in: base, fetch: { [self] _ in asked += 1; return try await MainActor.run { try arrived(bytes) } }, decrypt: { _ in XCTFail("not encrypted"); return nil })
        let one = made(ref("a", "image/gif", "danse.gif")), same = made(ref("b", "image/gif", "danse.gif"))
        let url = try await files.file(one), again = try await files.file(one), other = try await files.file(same)
        XCTAssertTrue(url.isFileURL)
        XCTAssertEqual(url.lastPathComponent, "danse.gif")
        XCTAssertEqual(try Data(contentsOf: url), bytes)
        XCTAssertEqual(url, again); XCTAssertNotEqual(url, other)
        XCTAssertEqual(asked, 2)
    }

    func testAFileThatDidNotComeIsAskedAgain() async throws {
        var asked = 0
        let files = ViewerFiles(in: base, fetch: { [self] _ in
            asked += 1
            if asked == 1 { throw URLError(.notConnectedToInternet) }
            return try await MainActor.run { try arrived(Data("ok".utf8)) }
        }, decrypt: { _ in nil })
        let one = made(ref("a", "text/plain", "a.txt"))
        do { _ = try await files.file(one); XCTFail("the first time fails") } catch {}
        let url = try await files.file(one)
        XCTAssertEqual(try ViewerFiles.words(of: url), "ok")
    }

    func testAnEncryptedDocumentIsReadThenLeavesNothingBehind() async throws {
        let paper = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 200, height: 300)).pdfData { page in page.beginPage(); page.beginPage() }
        let sealed = try E2eeEngine.encryptAttachment(data: paper)
        XCTAssertNil(PDFDocument(data: sealed.ciphertext))
        let old = base.appendingPathComponent("rooftop-viewer-left")
        try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
        let files = ViewerFiles(in: base, fetch: { _ in XCTFail("never fetched as it is"); throw URLError(.badURL) }, decrypt: { id in
            id == "d" ? try? E2eeEngine.decryptAttachment(ciphertext: sealed.ciphertext, keyB64: sealed.meta.keyB64, ivB64: sealed.meta.ivB64, sha256Hex: sealed.meta.sha256Hex) : nil
        })
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.path), "what an app stopped midway left goes")
        let one = ViewerFile(ref("d", "application/pdf", "contrat.pdf"), url: URL(string: "https://rooftop.gg/f/d"), encrypted: true)
        let url = try await files.file(one)
        XCTAssertEqual(url.lastPathComponent, "contrat.pdf")
        XCTAssertEqual(PDFDocument(url: url)?.pageCount, 2)
        files.clear()
        XCTAssertFalse(FileManager.default.fileExists(atPath: files.folder.path))
    }

    func testAnEncryptedFileWithNoKeySaysSo() async {
        let files = ViewerFiles(in: base, decrypt: { _ in nil })
        do {
            _ = try await files.file(ViewerFile(ref("x", "video/mp4", "a.mp4"), url: nil, encrypted: true))
            XCTFail("nothing to open")
        } catch { XCTAssertEqual(error as? ViewerFiles.Trouble, .unavailable) }
    }

    func testATextIsReadUpToHalfAMegabyte() throws {
        XCTAssertNotNil(try ViewerFiles.words(of: arrived(Data(repeating: 97, count: 512 * 1024))))
        XCTAssertNil(try ViewerFiles.words(of: arrived(Data(repeating: 97, count: 512 * 1024 + 1))))
        XCTAssertEqual(try ViewerFiles.words(of: arrived(Data([0x63, 0xE9, 0x21]))), "c\u{FFFD}!", "bytes that are no letter do not stop the reading")
    }

    func testAGifMovesAndIsCopiedAsItIs() throws {
        let data = NSMutableData()
        let into = try XCTUnwrap(CGImageDestinationCreateWithData(data, UTType.gif.identifier as CFString, 2, nil))
        for colour in [UIColor.red, .blue] {
            CGImageDestinationAddImage(into, try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).image { colour.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 8, height: 8)) }.cgImage), nil)
        }
        XCTAssertTrue(CGImageDestinationFinalize(into))
        XCTAssertTrue(MediaPicture.moves(data as Data))
        XCTAssertEqual(ViewerModel.pasted(try arrived(data as Data))?["com.compuserve.gif"], data as Data)
        let still = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).pngData { _ in }
        XCTAssertFalse(MediaPicture.moves(still))
    }
}
