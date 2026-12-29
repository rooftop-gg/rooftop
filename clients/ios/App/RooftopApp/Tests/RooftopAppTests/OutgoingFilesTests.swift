import AVFoundation
import Network
import XCTest
@testable import RooftopApp

@MainActor
final class OutgoingFilesTests: XCTestCase {
    private struct Lost: LocalizedError { var errorDescription: String? { "lost" } }

    private func file(_ name: String) throws -> OutgoingFiles.Prepared {
        .init(file: try .init(Data(name.utf8)), name: name, mime: "text/plain")
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        for _ in 0..<500 {
            if done() { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("never: \(what)")
    }

    func testFilesLeaveInTheOrderTheyWerePicked() async throws {
        let files = OutgoingFiles()
        for (name, wait) in [("a", 60), ("b", 5), ("c", 1)] {
            files.add(name: name, symbol: "doc") { _ in
                try await Task.sleep(nanoseconds: UInt64(wait) * 1_000_000)
                return try self.file(name)
            }
        }
        XCTAssertTrue(files.busy)
        try await until("all ready") { !files.busy }
        XCTAssertEqual(files.take().map(\.name), ["a", "b", "c"])
        XCTAssertTrue(files.items.isEmpty)
    }

    func testAFileThatCouldNotBeReadIsTriedAgainOnce() async throws {
        let files = OutgoingFiles()
        var tries = 0
        files.add(name: "a", symbol: "doc") { _ in
            tries += 1
            if tries == 1 { throw Lost() }
            return try self.file("a")
        }
        try await until("failed") { files.items.first?.step == .failed("lost") }
        XCTAssertFalse(files.busy)
        XCTAssertTrue(files.take().isEmpty, "a file that failed never leaves with the message")
        let id = try XCTUnwrap(files.items.first?.id, "and stays to be tried again")
        files.retry(id)
        files.retry(id)
        try await until("ready") { files.hasReady }
        XCTAssertEqual(tries, 2)
        XCTAssertEqual(files.take().map(\.name), ["a"])
    }

    func testAFileTakenOffNeverLeaves() async throws {
        let files = OutgoingFiles(lanes: 1)
        for name in ["a", "b"] {
            files.add(name: name, symbol: "doc") { _ in
                try await Task.sleep(nanoseconds: 50_000_000)
                return try self.file(name)
            }
        }
        files.remove(files.items[0].id)
        try await until("b ready") { files.hasReady }
        XCTAssertEqual(files.take().map(\.name), ["b"])
    }

    func testNothingStaysOnThePhoneOnceTheFilesAreGone() async throws {
        var files: OutgoingFiles? = OutgoingFiles()
        var urls: [URL] = []
        for name in ["a", "b"] {
            files?.add(name: name, symbol: "doc") { _ in
                let one = try self.file(name)
                urls.append(one.file.url)
                return one
            }
        }
        try await until("ready") { files?.busy == false }
        XCTAssertEqual(urls.filter { FileManager.default.fileExists(atPath: $0.path) }.count, 2)
        _ = files?.items.first.map { files?.remove($0.id) }
        files = nil
        try await until("both removed") { urls.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) } }
    }

    func testNoMoreThanAMessageCarries() async {
        let files = OutgoingFiles()
        for _ in 0..<12 { files.add(name: "a", symbol: "doc") { _ in throw Lost() } }
        XCTAssertEqual(files.items.count, 10)
        XCTAssertEqual(files.room, 0)
    }

    /// A real upload to a server on this machine: the bar moves before the end, and reaches it.
    func testAnUploadTellsHowFarItIs() async throws {
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { connection in
            var got = 0
            func read() {
                connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 18) { data, _, end, _ in
                    got += data?.count ?? 0
                    if got > 8_000_000 {
                        let body = #"{"id":"f1","name":"a.bin","type":"application/octet-stream","size":8000000}"#
                        connection.send(content: Data("HTTP/1.1 200 OK\r\nContent-Length: \(body.utf8.count)\r\n\r\n\(body)".utf8), completion: .idempotent)
                    } else if !end { DispatchQueue.global().asyncAfter(deadline: .now() + 0.02, execute: read) }
                }
            }
            connection.start(queue: .global())
            read()
        }
        let open = expectation(description: "listening")
        listener.stateUpdateHandler = { if $0 == .ready { open.fulfill() } }
        listener.start(queue: .global())
        defer { listener.cancel() }
        await fulfillment(of: [open], timeout: 5)
        let seen = Seen()
        let ref = try await RooftopAPI(store: SessionStore()).uploadFile(
            baseURL: "http://127.0.0.1:\(try XCTUnwrap(listener.port).rawValue)", isHome: true, uploadToken: "t",
            data: Data(count: 8_000_000), filename: "a.bin", mimeType: "application/octet-stream"
        ) { seen.add($0) }
        XCTAssertEqual(ref.id, "f1")
        XCTAssertGreaterThan(seen.all.count, 2)
        XCTAssertEqual(seen.all, seen.all.sorted())
        XCTAssertEqual(seen.all.last ?? 0, 1, accuracy: 0.001)
    }
}

final class Seen: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Double] = []
    var all: [Double] { lock.withLock { values } }
    func add(_ value: Double) { lock.withLock { values.append(value) } }
}

final class VideoFitterTests: XCTestCase {
    private let limit = 25 * 1024 * 1024

    func testThePictureGetsSmallerAsTheVideoGetsLonger() throws {
        func plan(_ seconds: Double) -> VideoFitter.Plan? {
            VideoFitter.plan(width: 2160, height: 3840, fps: 60, seconds: seconds, hasAudio: true, limit: limit)
        }
        XCTAssertEqual(plan(20)?.height, 1920)
        XCTAssertEqual(plan(20)?.fps, 60)
        XCTAssertEqual(plan(60)?.height, 1280)
        XCTAssertEqual(plan(60)?.width, 720)
        XCTAssertEqual(plan(60)?.fps, 30)
        XCTAssertEqual(plan(300)?.height, 640)
        XCTAssertNil(plan(1200), "twenty minutes would be mush: said, not sent")
        for seconds in stride(from: 5.0, through: 500, by: 5) {
            let plan = try XCTUnwrap(plan(seconds))
            XCTAssertLessThan(Double(plan.videoBitrate + plan.audioBitrate) * seconds / 8, Double(limit) * 0.92)
            XCTAssertEqual(plan.width % 2 + plan.height % 2, 0)
        }
    }

    func testASmallPictureIsNeverMadeBigger() {
        let plan = VideoFitter.plan(width: 640, height: 360, fps: 24, seconds: 30, hasAudio: false, limit: limit)
        XCTAssertEqual([plan?.width, plan?.height, plan?.fps], [640, 360, 24])
        XCTAssertNil(VideoFitter.plan(width: 0, height: 0, fps: 30, seconds: 3, hasAudio: false, limit: limit))
    }

    /// A real video held sideways, as the phone films, with sound: lighter, upright, whole.
    func testAHeavyVideoComesOutLighterUprightAndWhole() async throws {
        let source = try await noisyVideo(seconds: 4, fps: 60)
        defer { try? FileManager.default.removeItem(at: source) }
        let before = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: source.path)[.size] as? Int)
        let limit = 700_000
        XCTAssertGreaterThan(before, limit * 2)
        let seen = Seen()
        let copy = try await VideoFitter.fit(source, limit: limit) { seen.add($0) }
        defer { try? FileManager.default.removeItem(at: copy) }
        let after = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: copy.path)[.size] as? Int)
        XCTAssertLessThanOrEqual(after, limit)
        let asset = AVURLAsset(url: copy)
        let duration = try await asset.load(.duration).seconds
        XCTAssertEqual(duration, 4, accuracy: 0.2)
        let pictures = try await asset.loadTracks(withMediaType: .video)
        let size = try await XCTUnwrap(pictures.first).load(.naturalSize)
        XCTAssertGreaterThan(size.height, size.width)
        let rate = try await XCTUnwrap(pictures.first).load(.nominalFrameRate)
        XCTAssertEqual(rate, 30, accuracy: 1, "half the pictures, each twice as good")
        let sounds = try await asset.loadTracks(withMediaType: .audio)
        XCTAssertEqual(sounds.count, 1)
        XCTAssertGreaterThan(seen.all.last ?? 0, 0.9)
        do {
            _ = try await VideoFitter.fit(source, limit: 60_000) { _ in }
            XCTFail("too small a room must be said")
        } catch { XCTAssertEqual(error as? VideoFitter.Failure, .tooLong) }
    }

    private func noisyVideo(seconds: Int, fps: Int) async throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("noise-\(UUID().uuidString).mov")
        let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        let (width, height) = (1280, 720)
        let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 12_000_000],
        ])
        video.transform = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: CGFloat(height), ty: 0)
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
        ])
        let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64_000,
        ])
        writer.add(video)
        writer.add(audio)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 44_100, channels: 1, interleaved: true))
        for frame in 0..<(seconds * fps) {
            while !video.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 2_000_000) }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, try XCTUnwrap(adaptor.pixelBufferPool), &buffer)
            let pixels = try XCTUnwrap(buffer)
            CVPixelBufferLockBaseAddress(pixels, [])
            arc4random_buf(CVPixelBufferGetBaseAddress(pixels), CVPixelBufferGetDataSize(pixels))
            CVPixelBufferUnlockBaseAddress(pixels, [])
            XCTAssertTrue(adaptor.append(pixels, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: CMTimeScale(fps))))
            if frame % fps == 0 {
                while !audio.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 2_000_000) }
                XCTAssertTrue(audio.append(try second(frame / fps, format)))
            }
        }
        video.markAsFinished()
        audio.markAsFinished()
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed)
        return url
    }

    private func second(_ index: Int, _ format: AVAudioFormat) throws -> CMSampleBuffer {
        let count = 44_100
        let samples = (0..<count).map { Int16(8000 * sin(Double($0) * 440 * 2 * .pi / 44_100)) }
        var block: CMBlockBuffer?
        CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: count * 2, blockAllocator: nil,
                                           customBlockSource: nil, offsetToData: 0, dataLength: count * 2, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
        let bytes = try XCTUnwrap(block)
        CMBlockBufferReplaceDataBytes(with: samples, blockBuffer: bytes, offsetIntoDestination: 0, dataLength: count * 2)
        var sample: CMSampleBuffer?
        CMAudioSampleBufferCreateReadyWithPacketDescriptions(allocator: nil, dataBuffer: bytes, formatDescription: format.formatDescription,
                                                             sampleCount: count, presentationTimeStamp: CMTime(value: CMTimeValue(index), timescale: 1),
                                                             packetDescriptions: nil, sampleBufferOut: &sample)
        return try XCTUnwrap(sample)
    }
}
