import AVFoundation
import Foundation

/// A video too heavy for the server, made again at the best picture that fits: same length, H.264 and AAC, which every
/// app and browser plays. The copy carries no place and no camera.
enum VideoFitter {
    struct Plan: Equatable {
        let width: Int
        let height: Int
        let fps: Int
        let videoBitrate: Int
        let audioBitrate: Int
    }

    enum Failure: Error, Equatable {
        case tooLong
        case unreadable
    }

    /// Below this the picture is mush: better to say the video is too long.
    private static let lowestBitrate = 300_000.0

    static func plan(width: Int, height: Int, fps: Double, seconds: Double, hasAudio: Bool, limit: Int) -> Plan? {
        guard width > 0, height > 0, seconds > 0, seconds.isFinite else { return nil }
        // What the encoder overshoots and the file's own tables take.
        let budget = Double(limit) * 8 * 0.9 / seconds
        let audio = hasAudio ? (budget > 1_000_000 ? 128_000 : 64_000) : 0
        let video = min(budget - Double(audio), 8_000_000)
        guard video >= lowestBitrate else { return nil }
        let longest: Double = video >= 5_000_000 ? 1920 : video >= 2_000_000 ? 1280 : video >= 900_000 ? 960 : 640
        let scale = min(1, longest / Double(max(width, height)))
        func even(_ side: Int) -> Int { max(2, Int((Double(side) * scale / 2).rounded()) * 2) }
        let ceiling: Double = video >= 5_000_000 ? 60 : 30
        return Plan(
            width: even(width), height: even(height),
            fps: Int(min(fps > 0 ? fps : 30, ceiling).rounded()),
            videoBitrate: Int(video), audioBitrate: audio
        )
    }

    /// Writes the lighter copy and gives its address; the caller removes it.
    static func fit(_ url: URL, limit: Int, progress: @escaping @Sendable (Double) -> Void) async throws -> URL {
        // The encoder aims at a rate, it does not promise one: a scene that overshoots is made again, lower by as much.
        var share = 1.0
        for _ in 0..<3 {
            let copy = try await encode(url, limit: Int(Double(limit) * share), progress: progress)
            let size = (try? FileManager.default.attributesOfItem(atPath: copy.path)[.size] as? NSNumber)?.intValue ?? 0
            if size > 0, size <= limit { return copy }
            try? FileManager.default.removeItem(at: copy)
            share *= min(0.75, Double(limit) * 0.9 / Double(max(1, size)))
        }
        throw Failure.tooLong
    }

    private static func encode(_ url: URL, limit: Int, progress: @escaping @Sendable (Double) -> Void) async throws -> URL {
        let asset = AVURLAsset(url: url)
        guard let videoTrack = try await asset.loadTracks(withMediaType: .video).first else { throw Failure.unreadable }
        let audioTrack = try await asset.loadTracks(withMediaType: .audio).first
        let seconds = try await asset.load(.duration).seconds
        let fps = try await videoTrack.load(.nominalFrameRate)
        // Turns the picture upright, and an HDR one into the colours every screen shows.
        let composition = try await AVMutableVideoComposition.videoComposition(withPropertiesOf: asset)
        composition.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
        composition.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
        composition.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2
        let upright = composition.renderSize
        guard let plan = plan(
            width: Int(upright.width), height: Int(upright.height), fps: Double(fps),
            seconds: seconds, hasAudio: audioTrack != nil, limit: limit
        ) else { throw seconds > 0 ? Failure.tooLong : Failure.unreadable }
        // Left as it comes, the composition keeps the pace of the source.
        composition.sourceTrackIDForFrameTiming = kCMPersistentTrackID_Invalid
        composition.frameDuration = CMTime(value: 1, timescale: CMTimeScale(plan.fps))

        let reader = try AVAssetReader(asset: asset)
        let pictures = AVAssetReaderVideoCompositionOutput(
            videoTracks: [videoTrack],
            videoSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        )
        pictures.videoComposition = composition
        pictures.alwaysCopiesSampleData = false
        guard reader.canAdd(pictures) else { throw Failure.unreadable }
        reader.add(pictures)

        let out = FileManager.default.temporaryDirectory.appendingPathComponent("rooftop-fit-\(UUID().uuidString).mp4")
        let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true
        let pictureInput = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: plan.width,
            AVVideoHeightKey: plan.height,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: plan.videoBitrate,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoExpectedSourceFrameRateKey: plan.fps,
                AVVideoMaxKeyFrameIntervalDurationKey: 2,
            ] as [String: Any],
        ])
        pictureInput.expectsMediaDataInRealTime = false
        writer.add(pictureInput)
        var lanes: [Lane] = [Lane(output: pictures, input: pictureInput)]

        if let audioTrack {
            let sound = AVAssetReaderAudioMixOutput(audioTracks: [audioTrack], audioSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: 48_000,
                AVNumberOfChannelsKey: 2,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsBigEndianKey: false,
                AVLinearPCMIsNonInterleaved: false,
            ])
            let soundInput = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 48_000,
                AVNumberOfChannelsKey: 2,
                AVEncoderBitRateKey: plan.audioBitrate,
            ])
            soundInput.expectsMediaDataInRealTime = false
            guard reader.canAdd(sound), writer.canAdd(soundInput) else { throw Failure.unreadable }
            reader.add(sound)
            writer.add(soundInput)
            lanes.append(Lane(output: sound, input: soundInput))
        }

        guard reader.startReading(), writer.startWriting() else { throw reader.error ?? writer.error ?? Failure.unreadable }
        writer.startSession(atSourceTime: .zero)
        let run = Run(reader: reader, writer: writer)
        await withTaskCancellationHandler {
            await withTaskGroup(of: Void.self) { group in
                for (index, lane) in lanes.enumerated() {
                    group.addTask {
                        await lane.copy { time in if index == 0 { progress(min(1, max(0, time / seconds))) } }
                    }
                }
            }
        } onCancel: {
            run.reader.cancelReading()
        }
        guard !Task.isCancelled, reader.status == .completed else {
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: out)
            if Task.isCancelled { throw CancellationError() }
            throw reader.error ?? Failure.unreadable
        }
        await run.writer.finishWriting()
        guard writer.status == .completed else {
            try? FileManager.default.removeItem(at: out)
            throw writer.error ?? Failure.unreadable
        }
        return out
    }

    private struct Run: @unchecked Sendable {
        let reader: AVAssetReader
        let writer: AVAssetWriter
    }

    /// The pictures or the sound, from the reader to the writer. Everything it touches stays on its own queue.
    private final class Lane: @unchecked Sendable {
        private let output: AVAssetReaderOutput
        private let input: AVAssetWriterInput
        private let queue = DispatchQueue(label: "gg.rooftop.video-fit")
        private var over = false

        init(output: AVAssetReaderOutput, input: AVAssetWriterInput) {
            self.output = output
            self.input = input
        }

        func copy(at: @escaping @Sendable (Double) -> Void) async {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                input.requestMediaDataWhenReady(on: queue) { [self] in
                    while !over, input.isReadyForMoreMediaData {
                        if let sample = output.copyNextSampleBuffer(), input.append(sample) {
                            at(CMSampleBufferGetPresentationTimeStamp(sample).seconds)
                            continue
                        }
                        over = true
                        input.markAsFinished()
                        done.resume()
                    }
                }
            }
        }
    }
}
