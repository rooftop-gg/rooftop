import XCTest
@testable import RooftopApp

@MainActor
final class CameraQualityTests: XCTestCase {
    private let hd = CameraWish(quality: .hd, front: true)

    func testTheLastChoiceWinsAndACameraCutMeanwhileStaysCut() async throws {
        let turns = CameraTurns(), who = NSObject()
        var wanted: CameraWish? = hd
        var done: [CameraWish?] = []
        // Flipped, then another quality at once: one change after the other, and both hold.
        let last = CameraWish(quality: .fullHd, front: false)
        try await turns.settle(who, wanted: { wanted }) { wish in
            done.append(wish)
            guard done.count == 1 else { return }
            wanted?.front = false
            try await turns.settle(who, wanted: { wanted }) { _ in XCTFail("two changes at once") }
            wanted?.quality = .fullHd
            try await turns.settle(who, wanted: { wanted }) { _ in XCTFail("two changes at once") }
        }
        XCTAssertEqual(done, [hd, last])
        try await turns.settle(who, wanted: { wanted }) { wish in
            done.append(wish)
            wanted = nil
        }
        XCTAssertEqual(done, [hd, last, last, nil])
    }

    func testAChoiceMadeDuringACutHoldsOnTheWayBack() async throws {
        let turns = CameraTurns(), who = NSObject()
        struct Cut: Error {}
        var open = false
        var done: [CameraWish?] = []
        try await turns.settle(who, wanted: { hd }, open: { open }) { done.append($0) }
        XCTAssertEqual(done, [])
        open = true
        // Cut while it opens: not a failure.
        try await turns.settle(who, wanted: { hd }, open: { open }) { _ in
            open = false
            throw Cut()
        }
        // Turned off, it closes at once, cut or not.
        try await turns.settle(who, wanted: { nil }, open: { open }) { done.append($0) }
        open = true
        try await turns.settle(who, wanted: { hd }, open: { open }) { done.append($0) }
        XCTAssertEqual(done, [nil, hd])
    }

    func testACameraThatFailedCanBeAskedAgain() async throws {
        let turns = CameraTurns(), who = NSObject()
        struct Broken: Error {}
        do {
            try await turns.settle(who, wanted: { hd }) { _ in throw Broken() }
            XCTFail("the failure is said")
        } catch is Broken {}
        var opened = false
        try await turns.settle(who, wanted: { hd }) { _ in opened = true }
        XCTAssertTrue(opened)
    }
}
