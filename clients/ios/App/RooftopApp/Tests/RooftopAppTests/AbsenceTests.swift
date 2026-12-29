import XCTest
@testable import RooftopApp

final class AbsenceTests: XCTestCase {
    func testAnUpdateIsNotToldAsAnErrorAndALongAbsenceIsToldOnce() {
        var absence = Absence()
        for s in 0..<60 { XCTAssertFalse(absence.failed(at: Double(s)), "after \(s) s") }
        XCTAssertTrue(absence.failed(at: 60))
        for s in 61...600 { XCTAssertFalse(absence.failed(at: Double(s)), "told again after \(s) s") }
        absence.over()
        XCTAssertFalse(absence.failed(at: 700))
        // Asleep for an hour after a first failure: the next one is not an hour of absence.
        XCTAssertFalse(absence.failed(at: 4300))
    }
}
