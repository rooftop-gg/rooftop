import XCTest
@testable import RooftopApp

/// A site that sends 100 bytes by 10, and says how many or not, as its address asks.
private final class SlowSite: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url!.path
        let headers = path == "/told" ? ["Content-Length": "100"] : [:]
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: path == "/gone" ? 404 : 200, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
        for _ in 0..<10 { client?.urlProtocol(self, didLoad: Data(repeating: 1, count: 10)) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class CappedDownloadTests: XCTestCase {
    private func bytes(_ path: String, upTo limit: Int) async throws -> Int? {
        let setup = URLSessionConfiguration.ephemeral
        setup.protocolClasses = [SlowSite.self]
        return try await CappedDownload(setup: setup).data(from: URL(string: "https://site.test/\(path)")!, upTo: limit)?.count
    }

    func testAFileTooLargeIsCutOff() async throws {
        for path in ["told", "untold"] {
            let whole = try await bytes(path, upTo: 100)
            XCTAssertEqual(whole, 100)
            let large = try await bytes(path, upTo: 99)
            XCTAssertNil(large)
        }
        let gone = try await bytes("gone", upTo: 100)
        XCTAssertNil(gone)
    }

    func testOneCancelledBeforeItBeginsStillAnswers() async {
        let asked = Task { () -> Int? in
            while !Task.isCancelled { await Task.yield() }
            return try await bytes("told", upTo: 100)
        }
        asked.cancel()
        do {
            _ = try await asked.value
            XCTFail("It was cancelled")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cancelled)
        }
    }
}
