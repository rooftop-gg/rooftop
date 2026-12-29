import XCTest
@testable import RooftopApp

@MainActor
final class PreviewTurnsTests: XCTestCase {
    private let front = CameraWish(quality: .hd, front: true)

    func testAPreviewClosedWhileItOpensLeavesNoCameraLit() async throws {
        var lit: Set<Int> = [], next = 0, shown: [Int?] = []
        let turns = PreviewTurns<Int>(
            open: { _ in
                next += 1
                lit.insert(next)
                let mine = next
                for _ in 0..<5 { await Task.yield() }
                return mine
            },
            close: { lit.remove($0) },
            shown: { shown.append($0) }
        )
        let opening = Task { try await turns.show(front) }
        while lit.isEmpty { await Task.yield() }
        try await turns.show(nil)
        XCTAssertEqual(lit, [])
        try await opening.value
        XCTAssertEqual(shown, [])

        // Another quality takes the place of the first: never two cameras.
        try await turns.show(front)
        try await turns.show(CameraWish(quality: .eco, front: true))
        XCTAssertEqual(lit, [3])
        try await turns.show(nil)
        XCTAssertEqual(lit, [])
        XCTAssertEqual(shown, [2, nil, 3, nil])
    }

    func testAPreviewThatFailedCanBeAskedAgain() async throws {
        struct Broken: Error {}
        var broken = true, shown: [Int?] = []
        let turns = PreviewTurns<Int>(open: { _ in if broken { throw Broken() } else { return 1 } }, close: { _ in }, shown: { shown.append($0) })
        do {
            try await turns.show(front)
            XCTFail("the failure is said")
        } catch is Broken {}
        broken = false
        try await turns.show(front)
        XCTAssertEqual(shown, [1])
    }
}
