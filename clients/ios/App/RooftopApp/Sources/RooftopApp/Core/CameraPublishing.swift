import AVFoundation
import LiveKit

extension LocalParticipant {
    /// The camera as wished, covered while `line` is shut. Sent anew when the quality changes: the bitrate and the
    /// lighter copies are set when a track is published, never after.
    func putCamera(_ wish: CameraWish, _ line: SealedLine) async throws {
        let preset = wish.quality.preset
        let options = CameraCaptureOptions(wish)
        let (dimensions, position) = (options.dimensions, options.position)
        if let held = firstCameraPublication as? LocalTrackPublication {
            let track = held.track as? LocalVideoTrack
            let capturer = track?.capturer as? CameraCapturer
            let same = capturer?.options.dimensions == dimensions && ((track?.processor as? CameraCover)?.over != nil) == wish.blur
            if let capturer, same, !held.isMuted {
                if capturer.options.position != position { _ = try await capturer.set(cameraPosition: position) }
                return
            }
            // One that rests is opened anew too: turning it would light it before it is asked for.
            if same, capturer?.options.position == position {
                _ = try await setCamera(enabled: true)
                return
            }
            try await unpublish(publication: held)
        }
        try await publish(
            videoTrack: await LocalVideoTrack.camera(wish, line),
            options: VideoPublishOptions(encoding: VideoEncoding(maxBitrate: preset.bitrate, maxFps: preset.fps))
        )
    }
}

extension PreviewTurns where Picture == LocalVideoTrack {
    /// A track of its own, which no room ever holds.
    convenience init(shown: @escaping (LocalVideoTrack?) -> Void) {
        self.init(
            open: { wish in
                let track = await LocalVideoTrack.camera(wish)
                do {
                    try await track.start()
                } catch {
                    try? await track.stop()
                    throw error
                }
                return track
            },
            close: { try? await $0.stop() },
            shown: shown
        )
    }
}

private extension LocalVideoTrack {
    static func camera(_ wish: CameraWish, _ line: SealedLine? = nil) async -> LocalVideoTrack {
        let blur = wish.blur ? CameraBlur() : nil
        let processor: VideoProcessor? = line.map { CameraCover($0, over: blur) } ?? blur
        let track = await createCameraTrack(options: CameraCaptureOptions(wish), processor: processor)
        // The library holds it weakly, and lets the picture through as it is once it is gone.
        objc_setAssociatedObject(track, &CameraBlur.key, processor, .OBJC_ASSOCIATION_RETAIN)
        return track
    }
}

/// The blur of the library, which gives back the picture untouched while it has not found the person yet: that one is not sent.
private final class CameraBlur: NSObject, VideoProcessor, @unchecked Sendable {
    nonisolated(unsafe) static var key: UInt8 = 0
    private let blur = BackgroundBlurVideoProcessor()

    func process(frame: VideoFrame) -> VideoFrame? {
        let done = blur.process(frame: frame)
        return done === frame ? nil : done
    }
}

extension CameraCaptureOptions {
    convenience init(_ wish: CameraWish) {
        let preset = wish.quality.preset
        self.init(position: wish.front ? .front : .back, dimensions: Dimensions(width: preset.width, height: preset.height), fps: preset.fps)
    }
}
