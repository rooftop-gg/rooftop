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
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("rooftop-out-\(UUID().uuidString)")

        init(_ data: Data) throws {
            try data.write(to: url, options: .completeFileProtectionUnlessOpen)
        }

        deinit { try? FileManager.default.removeItem(at: url) }
    }

    struct Prepared: Sendable {
        let file: Kept
        let name: String
        let mime: String
        var width = 0
        var height = 0
        /// Written above the message, while it waited.
        var alt: String?
        var spoiler = false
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
        fileprivate(set) var alt = ""
        fileprivate(set) var spoiler = false
        /// Only a picture is described or hidden.
        var isImage: Bool { prepared.map { $0.mime.hasPrefix("image/") } ?? (symbol == "photo") }
        var isRefused: Bool { if case .failed = step { return true }; return false }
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

    func add(name: String, symbol: String, prepare: @escaping Prepare) {
        guard room > 0 else { return }
        items.append(Item(name: name, symbol: symbol, prepare: prepare))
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

    func clear() {
        for item in items { remove(item.id) }
    }

    /// The files for the message leaving now, in the order they were picked.
    func take() -> [Prepared] {
        let ready = items.filter { $0.step == .ready }
        for item in ready { remove(item.id) }
        return ready.compactMap { item in
            guard var one = item.prepared else { return nil }
            if item.isImage { (one.alt, one.spoiler) = (FileNote.cleanAlt(item.alt), item.spoiler) }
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
               let small = await UIImage(contentsOfFile: ready.file.url.path)?.byPreparingThumbnail(ofSize: CGSize(width: 120, height: 120)) {
                change { $0.thumbnail = small }
            }
            change { $0.prepared = ready; $0.step = .ready; $0.progress = 1 }
        } catch {
            change { $0.step = .failed(error.localizedDescription) }
        }
    }

    private func change(_ id: UUID, _ edit: (inout Item) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        edit(&items[index])
    }
}
