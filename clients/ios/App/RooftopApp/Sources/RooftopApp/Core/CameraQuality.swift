import Foundation

/// How our camera goes out: the three choices of the web and the desktop (`CAM_PRESETS`, `src/runtime/voice/camera.ts`).
enum CameraQuality: String, CaseIterable, Sendable {
    case eco = "360"
    case hd = "720"
    case fullHd = "1080"

    var preset: (width: Int32, height: Int32, fps: Int, bitrate: Int) {
        switch self {
        case .eco: return (640, 360, 24, 650_000)
        case .hd: return (1280, 720, 30, 2_200_000)
        case .fullHd: return (1920, 1080, 30, 4_000_000)
        }
    }
}

/// Our camera as it is wanted: how it goes out, which side of the phone it looks from, and whether what is behind is blurred.
struct CameraWish: Equatable, Sendable {
    var quality: CameraQuality
    var front: Bool
    var blur = false
}

/// Our camera, one change at a time: on, off, its quality, its side. What is wanted is read again after each change: the
/// last choice wins.
@MainActor
final class CameraTurns {
    private var serving: ObjectIdentifier?

    /// `wanted` is nil for a camera off. Called while a change is under way, it leaves the rest to it. While the way is
    /// being found again (`open` is false) nothing is sent and the choice is kept: this is called once more when it is back.
    func settle(
        _ who: AnyObject,
        wanted: () -> CameraWish?,
        open: () -> Bool = { true },
        put: (CameraWish?) async throws -> Void
    ) async throws {
        let id = ObjectIdentifier(who)
        guard serving != id else { return }
        serving = id
        defer { if serving == id { serving = nil } }
        var done: CameraWish?
        repeat {
            done = wanted()
            guard done == nil || open() else { return }
            do {
                try await put(done)
            } catch {
                // Cut while it was changing: not a failure, it is asked again on the way back.
                guard done == nil || open() else { return }
                throw error
            }
        } while wanted() != done
    }
}
