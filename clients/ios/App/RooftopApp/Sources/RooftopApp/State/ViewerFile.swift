import CoreGraphics
import Foundation
import UniformTypeIdentifiers

/// How a file is shown in the viewer.
enum ViewerKind: Equatable {
    case image, video, pdf, text
    /// Word, Excel… drawn by the system, or nothing but its name, to keep or to share.
    case other

    /// The ends of name read as text, the same as on the web (`PREVIEW_TEXT_EXTS`).
    static let textEnds: Set<String> = ["txt", "md", "markdown", "json", "csv", "log", "yaml", "yml", "toml", "xml", "ini"]

    static func of(_ file: FileRef) -> ViewerKind {
        let mime = file.type.lowercased(), end = ((file.name ?? "") as NSString).pathExtension.lowercased()
        if file.isImage { return .image }
        if file.isVideo { return .video }
        if mime == "application/pdf" || end == "pdf" { return .pdf }
        if mime.hasPrefix("text/") || mime == "application/json" || textEnds.contains(end) { return .text }
        return .other
    }

    /// Seen one after the other, in the same message. A document opens alone.
    var inAlbum: Bool { self == .image || self == .video }
}

struct ViewerFile: Identifiable, Equatable {
    let id: String
    let kind: ViewerKind
    let isMarkdown: Bool
    /// The real name, with its end: what is saved and shared is called so.
    let name: String
    /// A picture may come without one: the viewer then says « Image ».
    let named: Bool
    let size: Int64?
    let alt: String?
    let url: URL?
    let poster: URL?
    let encrypted: Bool

    init(_ file: FileRef, url: URL?, poster: URL? = nil, encrypted: Bool = false) {
        id = file.id
        kind = .of(file)
        isMarkdown = MarkdownDoc.isMarkdownFile(name: file.name, mime: file.type)
        name = Self.fileName(file.name, type: file.type)
        named = file.name?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        size = file.size.flatMap { $0 > 0 ? $0 : nil }
        alt = file.alt
        self.url = url
        self.poster = poster
        self.encrypted = encrypted
    }

    /// A name that can be written on the phone: no folder in it, not too long, and an end that says what it is.
    static func fileName(_ said: String?, type: String) -> String {
        var name = (said ?? "").components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)).joined(separator: "_")
        name = String(name.drop { $0 == "." || $0 == " " }).trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { name = type.hasPrefix("image/") ? "image" : type.hasPrefix("video/") ? "video" : "document" }
        var end = (name as NSString).pathExtension
        if end.isEmpty { end = UTType(mimeType: type)?.preferredFilenameExtension ?? "" }
        var stem = (name as NSString).pathExtension.isEmpty ? name : (name as NSString).deletingPathExtension
        while stem.utf8.count > 180 { stem.removeLast() }
        return end.isEmpty ? stem : "\(stem).\(end)"
    }
}

/// What the viewer opens: one file, and those of the same message it goes to.
struct ViewerAlbum: Identifiable, Equatable {
    let id = UUID()
    let files: [ViewerFile]
    let start: Int

    init(files: [ViewerFile], start: Int) {
        self.files = files
        self.start = start
    }

    /// The images and videos of a message, in its order, open on the one touched. A picture still under its spoiler is left
    /// out: a swipe does not lift it.
    init(opening file: FileRef, of message: [FileRef], revealed: Set<String>, as made: (FileRef) -> ViewerFile) {
        let one = made(file)
        guard one.kind.inAlbum else { self.init(files: [one], start: 0); return }
        let all = message.filter { $0.id == file.id || ViewerKind.of($0).inAlbum && ($0.spoiler != true || revealed.contains($0.id)) }
        self.init(files: all.isEmpty ? [one] : all.map(made), start: all.firstIndex { $0.id == file.id } ?? 0)
    }
}

/// What a finger does in the viewer, decided here and drawn by `MediaStageView`.
enum ViewerGesture {
    static let mostZoom: CGFloat = 5, tapZoom: CGFloat = 2.5
    enum Axis { case sideways, vertical }

    static func zoomed(_ zoom: CGFloat) -> Bool { zoom > 1.001 }

    /// One direction for the whole gesture; none while zoomed, where the finger moves the picture.
    static func axis(dx: CGFloat, dy: CGFloat, zoom: CGFloat) -> Axis? {
        guard !zoomed(zoom), dx != 0 || dy != 0 else { return nil }
        return abs(dx) > abs(dy) ? .sideways : .vertical
    }

    static func closes(dy: CGFloat, speed: CGFloat, zoom: CGFloat = 1) -> Bool {
        guard !zoomed(zoom) else { return false }
        return abs(dy) > 120 || (abs(speed) > 800 && dy * speed > 0)
    }

    /// How dark it stays behind a picture pulled away.
    static func dark(dy: CGFloat) -> CGFloat { 1 - min(abs(dy) / 400, 0.8) }

    /// The file shown once the finger lifts: the next one past a quarter of the screen, or on a flick.
    static func next(_ index: Int, of count: Int, dx: CGFloat, speed: CGFloat, width: CGFloat, zoom: CGFloat = 1) -> Int {
        guard !zoomed(zoom), dx != 0 else { return index }
        let flicked = abs(speed) > 500
        // Thrown back the other way: it stays.
        if flicked && dx * speed < 0 { return index }
        guard flicked || abs(dx) > width * 0.25 else { return index }
        return min(max(index + (dx < 0 ? 1 : -1), 0), count - 1)
    }

    /// The finger's way, held back past the first and the last file.
    static func pulled(_ dx: CGFloat, index: Int, count: Int, width: CGFloat) -> CGFloat {
        guard width > 0, (index == 0 && dx > 0) || (index == count - 1 && dx < 0) else { return dx }
        let held = (1 - 1 / (abs(dx) * 0.55 / width + 1)) * width
        return dx < 0 ? -held : held
    }

    /// Where the screen goes on a picture touched twice: that point in its middle, and never past the picture's edges.
    static func offset(around point: CGPoint, of drawn: CGSize, screen: CGSize, zoom: CGFloat = tapZoom) -> CGPoint {
        CGPoint(x: min(max(point.x * zoom - screen.width / 2, 0), max(drawn.width * zoom - screen.width, 0)),
                y: min(max(point.y * zoom - screen.height / 2, 0), max(drawn.height * zoom - screen.height, 0)))
    }
}

/// The files the viewer holds on the phone while it is open, under their real names: what is read, saved and shared. The
/// decrypted ones exist nowhere else in the clear, and all leave with it.
@MainActor
final class ViewerFiles {
    enum Trouble: Error { case unavailable }
    nonisolated static let textMost = 512 * 1024

    let folder: URL
    private let fetch: (URL) async throws -> URL
    private let decrypt: (String) async -> Data?
    private var coming: [String: Task<URL, Error>] = [:]

    init(in base: URL = FileManager.default.temporaryDirectory, fetch: @escaping (URL) async throws -> URL = ViewerFiles.download, decrypt: @escaping (String) async -> Data?) {
        // One viewer at a time: what an app stopped midway left behind goes now.
        for old in (try? FileManager.default.contentsOfDirectory(at: base, includingPropertiesForKeys: nil)) ?? [] where old.lastPathComponent.hasPrefix("rooftop-viewer-") {
            try? FileManager.default.removeItem(at: old)
        }
        folder = base.appendingPathComponent("rooftop-viewer-\(UUID().uuidString)", isDirectory: true)
        self.fetch = fetch
        self.decrypt = decrypt
    }

    /// The file itself, on the phone. Asked twice, it comes once; one that failed is asked again.
    func file(_ one: ViewerFile) async throws -> URL {
        if let task = coming[one.id] { return try await task.value }
        let task = Task { try await bring(one) }
        coming[one.id] = task
        do { return try await task.value } catch { coming[one.id] = nil; throw error }
    }

    private func bring(_ one: ViewerFile) async throws -> URL {
        // Two pictures of a message may have the same name.
        let place = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = place.appendingPathComponent(one.name)
        if one.encrypted {
            guard let data = await decrypt(one.id) else { throw Trouble.unavailable }
            try Task.checkCancellation()
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            try data.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
        } else {
            guard let url = one.url else { throw Trouble.unavailable }
            let came = try await fetch(url)
            guard !Task.isCancelled else { try? FileManager.default.removeItem(at: came); throw CancellationError() }
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: came, to: file)
        }
        return file
    }

    func clear() {
        coming.values.forEach { $0.cancel() }
        coming = [:]
        try? FileManager.default.removeItem(at: folder)
    }

    nonisolated static func download(_ url: URL) async throws -> URL {
        // A picture that comes with the app: a copy, since what is fetched is moved.
        if url.isFileURL {
            let copy = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.copyItem(at: url, to: copy)
            return copy
        }
        let (file, response) = try await URLSession.shared.download(from: url)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            try? FileManager.default.removeItem(at: file)
            throw Trouble.unavailable
        }
        return file
    }

    /// The words of a text file. Nil: too long to be shown.
    nonisolated static func words(of file: URL) throws -> String? {
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= textMost else { return nil }
        let data = try Data(contentsOf: file)
        let wide = data.starts(with: [0xFF, 0xFE]) || data.starts(with: [0xFE, 0xFF])
        return wide ? String(data: data, encoding: .utf16) ?? "" : String(decoding: data, as: UTF8.self)
    }
}
