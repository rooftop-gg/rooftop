import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Files fetched into memory, each cut off as soon as it proves larger than its limit rather than once it is all there.
final class CappedDownload: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static let shared = CappedDownload()

    private struct Coming {
        let limit: Int
        let waiting: CheckedContinuation<Data?, Error>
        var data = Data()
        var refused = false
    }

    private let lock = NSLock()
    private var coming: [Int: Coming] = [:]
    private let setup: URLSessionConfiguration
    /// One for all of them, so that they share their connections.
    private lazy var session = URLSession(configuration: setup, delegate: self, delegateQueue: nil)

    init(setup: URLSessionConfiguration = .default) { self.setup = setup }

    /// nil when it is empty, too large, or refused by the site.
    func data(from url: URL, upTo limit: Int) async throws -> Data? {
        let task = lock.withLock { session.dataTask(with: url) }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { waiting in
                lock.withLock { coming[task.taskIdentifier] = Coming(limit: limit, waiting: waiting) }
                task.resume()
                // Cancelled before it was written down, its end may already have come, for nobody. Whoever takes it out of
                // `coming` answers, and nobody else.
                if Task.isCancelled, let one = lock.withLock({ coming.removeValue(forKey: task.taskIdentifier) }) {
                    one.waiting.resume(throwing: URLError(.cancelled))
                }
            }
        } onCancel: {
            task.cancel()
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let goesOn = change(dataTask) { one in
            // Its size is not always told: then it is counted as it comes.
            one.refused = !(200..<300).contains(status) || response.expectedContentLength > Int64(one.limit)
        }
        completionHandler(goesOn ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let goesOn = change(dataTask) { one in
            guard !one.refused, one.data.count + data.count <= one.limit else {
                one.refused = true
                one.data = Data()
                return
            }
            one.data.append(data)
        }
        if !goesOn { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let one = lock.withLock({ coming.removeValue(forKey: task.taskIdentifier) }) else { return }
        if let error, !one.refused {
            one.waiting.resume(throwing: error)
        } else {
            one.waiting.resume(returning: one.refused || one.data.isEmpty ? nil : one.data)
        }
    }

    /// Whether it still goes on after that.
    private func change(_ task: URLSessionTask, _ what: (inout Coming) -> Void) -> Bool {
        lock.withLock {
            guard coming[task.taskIdentifier] != nil else { return false }
            what(&coming[task.taskIdentifier]!)
            return !coming[task.taskIdentifier]!.refused
        }
    }
}
