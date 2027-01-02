import Foundation

struct PendingFeedback: Codable, Equatable, Sendable {
    let owner: String
    let id: String
    let text: String
    let shots: [String]
    let video: String?
    let spoken: Bool
    let view: String
    let size: String
    let diagnostics: String

    static func retrySeconds(_ attempt: Int) -> UInt64 {
        min(3600, 60 << max(0, min(6, attempt)))
    }

    static func pass(_ value: String?) throws -> String {
        guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw URLError(.userAuthenticationRequired)
        }
        return value
    }

    static func retry(_ error: Error) -> Bool {
        if let api = error as? RooftopAPIError {
            switch api {
            case .network: return true
            case .http(let code, _): return code == 408 || code == 429 || (500...599).contains(code)
            default: return false
            }
        }
        return (error as NSError).domain == NSURLErrorDomain && (error as NSError).code != NSURLErrorCancelled
    }
}

/// One protected file per report, with no cookies or passes. Keep older submissions on overflow.
actor FeedbackQueue {
    private let folder: URL
    private let maxBytes: Int

    init(folder: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("feedback-pending", isDirectory: true), maxBytes: Int = 32 * 1024 * 1024) {
        self.folder = folder
        self.maxBytes = maxBytes
    }

    private func files() throws -> [URL] {
        guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey, .creationDateKey])
            .filter { $0.pathExtension == "queued" }
            .sorted { a, b in
                let first = (try? a.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
                let second = (try? b.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
                return first < second
            }
    }

    private func url(_ item: PendingFeedback) throws -> URL {
        guard UUID(uuidString: item.id) != nil, !item.owner.isEmpty else { throw CocoaError(.fileWriteInvalidFileName) }
        return folder.appendingPathComponent(item.id + ".queued")
    }

    func save(_ item: PendingFeedback) throws {
        let data = try JSONEncoder().encode(item)
        let kept = try files()
        let used = try kept.reduce(0) { $0 + (try $1.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) }
        guard kept.count < 5, used + data.count <= maxBytes else { throw CocoaError(.fileWriteOutOfSpace) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var dir = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        try data.write(to: url(item), options: [.atomic, .completeFileProtection])
    }

    func next(owner: String) throws -> PendingFeedback? {
        guard !owner.isEmpty else { return nil }
        for file in try files() {
            // Protected files may be temporarily unavailable while the device is locked.
            guard let data = try? Data(contentsOf: file) else { continue }
            guard let item = try? JSONDecoder().decode(PendingFeedback.self, from: data),
                  !item.owner.isEmpty, UUID(uuidString: item.id) != nil,
                  item.id == file.deletingPathExtension().lastPathComponent else {
                try? FileManager.default.moveItem(at: file, to: file.deletingPathExtension().appendingPathExtension("invalid"))
                continue
            }
            if item.owner == owner { return item }
        }
        return nil
    }

    func remove(_ item: PendingFeedback) throws { try FileManager.default.removeItem(at: url(item)) }
    func clear() { try? FileManager.default.removeItem(at: folder) }
}
