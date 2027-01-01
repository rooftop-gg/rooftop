import AVFoundation
import Foundation
import UIKit

/// The files waiting above the message being written: each is made ready to leave, and one that cannot be stays there to
/// be tried again. They leave with the message (`OutboxCourier`).
@MainActor
final class OutgoingFiles: ObservableObject {
    enum Step: Equatable {
        case waiting
        case preparing
        case ready
        case failed(String)
    }

    /// The bytes as they will leave, on disk since ten videos do not fit in a phone's memory. Gone with its last user.
    final class Kept: Sendable {
        let url: URL
        let byteCount: Int64

        init(_ data: Data) throws {
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent("rooftop-out-\(UUID().uuidString)")
            try data.write(to: dest, options: .completeFileProtectionUnlessOpen)
            self.url = dest
            self.byteCount = Int64(data.count)
        }

        /// Copies a file on disk without loading up to 1100 MiB into RAM.
        init(copyingFileAt sourceURL: URL, ext: String = "") throws {
            let suffix = ext.isEmpty ? "" : ".\(ext)"
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent("rooftop-out-\(UUID().uuidString)\(suffix)")
            try FileManager.default.copyItem(at: sourceURL, to: dest)
            try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: dest.path)
            let attrs = try FileManager.default.attributesOfItem(atPath: dest.path)
            self.url = dest
            self.byteCount = (attrs[.size] as? NSNumber)?.int64Value ?? 0
        }

        deinit { try? FileManager.default.removeItem(at: url) }
    }

    struct Prepared: Sendable {
        let file: Kept
        let name: String
        let mime: String
        var width = 0
        var height = 0
        /// Optional metadata-stripped HD/Original image kept on disk so toggling HD is instant.
        var origFile: Kept? = nil
        var origName: String? = nil
        var origMime: String? = nil
        /// Written above the message, while it waited.
        var alt: String?
        var spoiler = false
        var hd = false
    }

    typealias Progress = @Sendable (Double) -> Void
    typealias Prepare = @MainActor (@escaping Progress) async throws -> Prepared

    struct Item: Identifiable {
        let id = UUID()
        let name: String
        let symbol: String
        fileprivate(set) var step: Step = .waiting
        fileprivate(set) var progress = 0.0
        fileprivate(set) var thumbnail: UIImage?
        fileprivate(set) var durationSec: Int?
        fileprivate(set) var alt = ""
        fileprivate(set) var spoiler = false
        fileprivate(set) var hd = false
        /// Only a picture is described or hidden.
        var isImage: Bool { prepared.map { $0.mime.hasPrefix("image/") } ?? (symbol == "photo") }
        var isVideo: Bool { prepared.map { $0.mime.hasPrefix("video/") } ?? (symbol == "film") }
        var isRefused: Bool { if case .failed = step { return true }; return false }
        var canToggleHD: Bool { isImage && prepared?.origFile != nil }
        var activeSizeBytes: Int64 {
            guard let p = prepared else { return 0 }
            if hd, let orig = p.origFile { return orig.byteCount }
            return p.file.byteCount
        }
        var origSizeBytes: Int64 { prepared?.origFile?.byteCount ?? prepared?.file.byteCount ?? 0 }
        var previewURL: URL? { prepared?.file.url }
        fileprivate var prepared: Prepared?
        fileprivate let prepare: Prepare
    }

    @Published private(set) var items: [Item] = []
    private var running: [UUID: Task<Void, Never>] = [:]
    private let lanes: Int

    init(lanes: Int = 2) {
        self.lanes = lanes
    }

    deinit {
        for task in running.values { task.cancel() }
    }

    var room: Int { max(0, RooftopConfig.filesMax - items.count) }

    var busy: Bool {
        items.contains { $0.step == .waiting || $0.step == .preparing }
    }

    var hasReady: Bool { items.contains { $0.step == .ready } }

    var anyHDEligible: Bool { items.contains { $0.canToggleHD } }

    var allHDEnabled: Bool {
        let eligible = items.filter { $0.canToggleHD }
        return !eligible.isEmpty && eligible.allSatisfy { $0.hd }
    }

    func add(name: String, symbol: String, hd: Bool = false, prepare: @escaping Prepare) {
        guard room > 0 else { return }
        var item = Item(name: name, symbol: symbol, prepare: prepare)
        item.hd = hd
        items.append(item)
        startNext()
    }

    func retry(_ id: UUID) {
        guard case .failed = items.first(where: { $0.id == id })?.step else { return }
        change(id) { $0.step = .waiting; $0.progress = 0 }
        startNext()
    }

    func remove(_ id: UUID) {
        running.removeValue(forKey: id)?.cancel()
        items.removeAll { $0.id == id }
        startNext()
    }

    func describe(_ id: UUID, _ words: String) {
        change(id) { $0.alt = ServerText.cut(words, FileNote.altMax) }
    }

    func hide(_ id: UUID, _ on: Bool) {
        change(id) { $0.spoiler = on }
    }

    func setHD(_ id: UUID, _ on: Bool) {
        change(id) {
            if $0.canToggleHD { $0.hd = on }
        }
    }

    func toggleAllHD() {
        let target = !allHDEnabled
        for idx in items.indices where items[idx].canToggleHD {
            items[idx].hd = target
        }
    }

    func clear() {
        for item in items { remove(item.id) }
    }

    /// The files for the message leaving now, in the order they were picked.
    func take() -> [Prepared] {
        let ready = items.filter { $0.step == .ready }
        for item in ready { remove(item.id) }
        return ready.compactMap { item in
            guard var one = item.prepared else { return nil }
            if item.hd, let origFile = one.origFile {
                one = Prepared(
                    file: origFile,
                    name: one.origName ?? one.name,
                    mime: one.origMime ?? one.mime,
                    width: one.width,
                    height: one.height,
                    alt: one.alt,
                    spoiler: one.spoiler,
                    hd: true
                )
            }
            if item.isImage { (one.alt, one.spoiler) = (FileNote.cleanAlt(item.alt), item.spoiler) }
            else { one.spoiler = item.spoiler }
            return one
        }
    }

    private func startNext() {
        while running.count < lanes, let next = items.first(where: { $0.step == .waiting }) {
            let id = next.id
            change(id) { $0.step = .preparing }
            running[id] = Task { [weak self] in
                await Self.run(next) { edit in self?.change(id, edit) }
                guard !Task.isCancelled else { return }
                self?.running[id] = nil
                self?.startNext()
            }
        }
    }

    private static func run(_ item: Item, change: @escaping @MainActor (@escaping (inout Item) -> Void) -> Void) async {
        do {
            let ready = try await item.prepare { value in
                Task { @MainActor in change { if $0.step == .preparing { $0.progress = max($0.progress, value) } } }
            }
            guard !Task.isCancelled else { return }
            if ready.mime.hasPrefix("image/"),
               let small = await UIImage(contentsOfFile: ready.file.url.path)?.byPreparingThumbnail(ofSize: CGSize(width: 140, height: 140)) {
                change { $0.thumbnail = small }
            } else if ready.mime.hasPrefix("video/") {
                let (thumb, dur) = await extractVideoPreview(url: ready.file.url)
                change {
                    $0.thumbnail = thumb
                    $0.durationSec = dur
                }
            }
            change {
                $0.prepared = ready
                if !$0.canToggleHD { $0.hd = false }
                $0.step = .ready
                $0.progress = 1
            }
        } catch {
            change { $0.step = .failed(error.localizedDescription) }
        }
    }

    private nonisolated static func extractVideoPreview(url: URL) async -> (UIImage?, Int?) {
        let asset = AVURLAsset(url: url)
        let durSec: Int? = await {
            guard let dur = try? await asset.load(.duration) else { return nil }
            let sec = CMTimeGetSeconds(dur)
            return sec.isFinite && sec > 0 ? Int(sec.rounded()) : nil
        }()
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 240, height: 240)
        let t = CMTime(seconds: 0.4, preferredTimescale: 600)
        let thumb: UIImage? = (try? gen.copyCGImage(at: t, actualTime: nil)).map { UIImage(cgImage: $0) }
        return (thumb, durSec)
    }

    private func change(_ id: UUID, _ edit: (inout Item) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        edit(&items[index])
    }
}
