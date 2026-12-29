import XCTest
@testable import RooftopApp

final class SealedStepsTests: XCTestCase {
    /// A microphone wanted, published as « a » and encrypted.
    private func open() -> SealedSteps {
        var steps = SealedSteps()
        steps.wants(.microphone, true)
        _ = steps.begins(.microphone)
        steps.ended(.microphone, "a")
        steps.sealed(.microphone, "a", true)
        return steps
    }

    func testNothingLeavesBeforeTheEncryptionWorks() {
        var steps = SealedSteps()
        steps.wants(.microphone, true)
        XCTAssertTrue(steps.begins(.microphone))
        XCTAssertFalse(steps.begins(.microphone))
        steps.published(.microphone, "a")
        XCTAssertFalse(steps.opens(.microphone))
        steps.ended(.microphone, "a")
        XCTAssertFalse(steps.opens(.microphone))
        steps.sealed(.camera, "a", true)
        XCTAssertFalse(steps.opens(.microphone))
        steps.sealed(.microphone, "a", true)
        XCTAssertTrue(steps.opens(.microphone))
        XCTAssertFalse(steps.opens(.camera))
        steps.sealed(.microphone, "a", false)
        XCTAssertFalse(steps.opens(.microphone))
    }

    func testTheEncryptionSaidBeforeTheTrackCounts() {
        var steps = SealedSteps()
        steps.wants(.camera, true)
        _ = steps.begins(.camera)
        steps.sealed(.camera, "a", true)
        XCTAssertFalse(steps.opens(.camera))
        steps.ended(.camera, "a")
        XCTAssertTrue(steps.opens(.camera))
        // Said again, late: not a second one.
        XCTAssertFalse(steps.published(.camera, "a"))
    }

    func testOneNewTrackShutsWhatWasOpen() {
        var steps = open()
        _ = steps.begins(.microphone)
        XCTAssertFalse(steps.opens(.microphone))
        steps.ended(.microphone, nil)
        XCTAssertTrue(steps.opens(.microphone))
        XCTAssertTrue(steps.published(.microphone, "b"))
        XCTAssertFalse(steps.opens(.microphone))
        steps.unpublished(.microphone, "b")
        XCTAssertTrue(steps.opens(.microphone))
    }

    func testOnlyTheTrackJustOpenedStaysWhicheverIsSaidFirst() {
        for first in ["ours", "library"] {
            var steps = SealedSteps()
            steps.wants(.camera, true)
            _ = steps.begins(.camera)
            XCTAssertFalse(steps.published(.camera, first))
            if first == "ours" { XCTAssertFalse(steps.published(.camera, "library")) }
            XCTAssertEqual(steps.ended(.camera, "ours"), ["library"])
            // Announced after: known already.
            XCTAssertFalse(steps.published(.camera, "ours"))
            steps.sealed(.camera, "ours", true)
            XCTAssertFalse(steps.opens(.camera))
            steps.unpublished(.camera, "library")
            XCTAssertTrue(steps.opens(.camera))
        }
        // One that failed to open leaves a single track too.
        var steps = open()
        _ = steps.begins(.microphone)
        steps.published(.microphone, "b")
        XCTAssertEqual(steps.ended(.microphone, nil), ["b"])
    }

    func testWhoeverIsCutStaysCut() {
        var steps = SealedSteps()
        steps.wants(.microphone, true)
        _ = steps.begins(.microphone)
        steps.wants(.microphone, false)
        steps.ended(.microphone, "a")
        steps.sealed(.microphone, "a", true)
        XCTAssertFalse(steps.opens(.microphone))
        let loss = steps.lost(all: false)
        XCTAssertTrue(steps.found(loss))
        XCTAssertFalse(steps.opens(.microphone))
        steps.inClear = true
        XCTAssertFalse(steps.opens(.microphone))
    }

    func testAShortCutShutsNothingAndPublishesNothing() {
        var steps = open()
        steps.wants(.camera, true)
        let loss = steps.lost(all: false)
        XCTAssertTrue(steps.opens(.microphone))
        XCTAssertFalse(steps.begins(.camera))
        // Cut, then opened again: its track is there.
        steps.wants(.microphone, false)
        XCTAssertFalse(steps.opens(.microphone))
        steps.wants(.microphone, true)
        XCTAssertTrue(steps.begins(.microphone))
        steps.ended(.microphone, "a")
        XCTAssertTrue(steps.opens(.microphone))
        // Its encryption lost meanwhile shuts it, as ever.
        steps.sealed(.microphone, "a", false)
        XCTAssertFalse(steps.opens(.microphone))
        steps.sealed(.microphone, "a", true)
        XCTAssertTrue(steps.found(loss))
        XCTAssertTrue(steps.opens(.microphone))
        XCTAssertTrue(steps.begins(.camera))
    }

    func testATrackOpenedDuringAShortCutWaitsForItsEncryption() {
        var steps = SealedSteps()
        steps.wants(.microphone, true)
        _ = steps.begins(.microphone)
        steps.lost(all: false)
        steps.ended(.microphone, "a")
        XCTAssertFalse(steps.opens(.microphone))
        steps.sealed(.microphone, "a", true)
        XCTAssertTrue(steps.opens(.microphone))
    }

    func testAFullCutStartsOver() {
        var steps = open()
        steps.lost(all: false)
        let loss = steps.lost(all: true)
        XCTAssertEqual(steps.gone, ["a"])
        XCTAssertTrue(steps.anew)
        XCTAssertFalse(steps.opens(.microphone))
        XCTAssertFalse(steps.begins(.microphone))
        XCTAssertTrue(steps.found(loss))
        // Late words about the track of before.
        steps.published(.microphone, "a")
        steps.sealed(.microphone, "a", true)
        steps.unpublished(.microphone, "a")
        steps.sealed(.microphone, "a", true)
        XCTAssertFalse(steps.opens(.microphone))
        XCTAssertTrue(steps.begins(.microphone))
        steps.ended(.microphone, "b")
        XCTAssertFalse(steps.opens(.microphone))
        steps.sealed(.microphone, "b", true)
        XCTAssertTrue(steps.opens(.microphone))
    }

    func testAScreenIsBlackUntilItIsEncryptedAndAgainAfterAFullCut() {
        var steps = SealedSteps()
        steps.wants(.screen, true)
        XCTAssertTrue(steps.begins(.screen))
        XCTAssertFalse(steps.published(.screen, "a"))
        steps.ended(.screen, "a")
        XCTAssertFalse(steps.opens(.screen))
        steps.sealed(.screen, "a", true)
        XCTAssertTrue(steps.opens(.screen))
        // The library sends it again by itself: that new track shows nothing before its own encryption.
        let loss = steps.lost(all: true)
        XCTAssertFalse(steps.opens(.screen))
        XCTAssertFalse(steps.published(.screen, "b"))
        XCTAssertFalse(steps.opens(.screen))
        XCTAssertTrue(steps.found(loss))
        steps.sealed(.screen, "a", true)
        XCTAssertFalse(steps.opens(.screen))
        steps.sealed(.screen, "b", true)
        XCTAssertTrue(steps.opens(.screen))
    }

    func testAScreenStoppedWhileTheLibrarySendsItAgainHasToGo() {
        var steps = SealedSteps()
        steps.wants(.screen, true)
        steps.lost(all: true)
        steps.wants(.screen, false)
        XCTAssertTrue(steps.published(.screen, "b"))
        steps.sealed(.screen, "b", true)
        XCTAssertFalse(steps.opens(.screen))
    }

    func testAnOldWayFoundDoesNotOpenANewCut() {
        var steps = open()
        let before = steps.lost(all: false)
        let now = steps.lost(all: false)
        XCTAssertFalse(steps.found(before))
        XCTAssertTrue(steps.cut)
        XCTAssertTrue(steps.found(now))
        XCTAssertFalse(steps.cut)
    }

    func testASlowWayIsNotAMissingEncryption() {
        var wait = SealedWait()
        func said(_ times: Int, leaves: Bool, cut: Bool = false) -> [SealedWait.Said] {
            (0..<times).compactMap { _ in wait.tick(leaves: leaves, cut: cut) }
        }
        // Said once, and nothing is shut for it.
        XCTAssertEqual(said(300, leaves: false), [.slow])
        XCTAssertEqual(said(SealedWait.long - 1, leaves: true), [])
        // Cut again: counted anew from when it can leave.
        XCTAssertEqual(said(10, leaves: true, cut: true), [])
        XCTAssertEqual(said(SealedWait.long - 1, leaves: true), [])
        XCTAssertEqual(said(1, leaves: true), [.never])
    }

    func testAnEncryptionThatRefusesCounts() {
        var steps = SealedSteps()
        steps.sealed(.camera, "a", false)
        XCTAssertFalse(steps.refused(.camera))
        steps.published(.camera, "a")
        XCTAssertTrue(steps.refused(.camera))
        steps.sealed(.camera, "a", true)
        XCTAssertFalse(steps.refused(.camera))
    }

    func testACallInClearDoesNotWait() {
        var steps = SealedSteps()
        steps.inClear = true
        steps.wants(.microphone, true)
        XCTAssertTrue(steps.opens(.microphone))
        // Encryption that comes later is waited for.
        _ = steps.begins(.microphone)
        steps.ended(.microphone, "a")
        steps.inClear = false
        XCTAssertFalse(steps.opens(.microphone))
        steps.sealed(.microphone, "a", true)
        XCTAssertTrue(steps.opens(.microphone))
    }

    func testACameraTurnedOffLeavesAndComesBackThroughItsEncryption() {
        var steps = SealedSteps()
        steps.wants(.camera, true)
        XCTAssertFalse(steps.closes(.camera), "still wanted")
        XCTAssertTrue(steps.begins(.camera))
        steps.wants(.camera, false)
        XCTAssertFalse(steps.closes(.camera), "still opening: whoever opens it closes it")
        steps.wants(.camera, true)
        steps.ended(.camera, "a")
        steps.sealed(.camera, "a", true)
        XCTAssertTrue(steps.opens(.camera))

        steps.wants(.camera, false)
        XCTAssertTrue(steps.closes(.camera))
        // Turned on again while it leaves: nothing opens before it is gone.
        steps.wants(.camera, true)
        XCTAssertFalse(steps.begins(.camera))
        XCTAssertFalse(steps.opens(.camera))
        steps.unpublished(.camera, "a")
        steps.ended(.camera, nil)
        XCTAssertFalse(steps.opens(.camera))

        XCTAssertTrue(steps.begins(.camera))
        steps.ended(.camera, "b")
        steps.sealed(.camera, "a", true)
        XCTAssertFalse(steps.opens(.camera), "what was said of the old one does not open the new one")
        steps.sealed(.camera, "b", true)
        XCTAssertTrue(steps.opens(.camera))
    }

    func testAMicrophoneCutWhileItOpensStaysShut() {
        var steps = SealedSteps()
        steps.wants(.microphone, true)
        XCTAssertTrue(steps.begins(.microphone))
        steps.published(.microphone, "a")
        steps.wants(.microphone, false)
        steps.ended(.microphone, "a")
        steps.sealed(.microphone, "a", true)
        XCTAssertFalse(steps.opens(.microphone))
        // Wanted again, the same track opens.
        steps.wants(.microphone, true)
        XCTAssertTrue(steps.opens(.microphone))
    }

    func testACameraTurnedOffDuringACutOnlyRests() {
        var steps = SealedSteps()
        steps.wants(.camera, true)
        XCTAssertTrue(steps.begins(.camera))
        steps.ended(.camera, "a")
        steps.wants(.camera, false)
        let loss = steps.lost(all: false)
        XCTAssertFalse(steps.closes(.camera))
        XCTAssertTrue(steps.found(loss))
        XCTAssertTrue(steps.closes(.camera))
    }
}
