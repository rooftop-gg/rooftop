import Foundation

/// Our own picture before the camera is on: opened and closed one after the other, so that a preview closed while it was
/// still opening leaves no camera lit behind it.
@MainActor
final class PreviewTurns<Picture: Sendable> {
    private let open: @MainActor (CameraWish) async throws -> Picture
    private let close: @MainActor (Picture) async -> Void
    private let shown: (Picture?) -> Void
    private var wanted: CameraWish?
    private var held: (picture: Picture, wish: CameraWish)?
    private var last: Task<Void, Error>?

    init(open: @escaping @MainActor (CameraWish) async throws -> Picture, close: @escaping @MainActor (Picture) async -> Void, shown: @escaping (Picture?) -> Void) {
        self.open = open
        self.close = close
        self.shown = shown
    }

    /// Shows the picture as wished, none when nil. Returns once it is so: a camera asked off is then really off.
    func show(_ wish: CameraWish?) async throws {
        wanted = wish
        let before = last
        let mine = Task {
            _ = await before?.result
            try await settle()
        }
        last = mine
        try await mine.value
    }

    private func settle() async throws {
        guard held?.wish != wanted else { return }
        if let old = held {
            held = nil
            shown(nil)
            await close(old.picture)
        }
        guard let wish = wanted else { return }
        let picture = try await open(wish)
        // Closed, or wished otherwise, while it was opening: whoever asked comes next.
        guard wanted == wish else { return await close(picture) }
        held = (picture, wish)
        shown(picture)
    }
}
