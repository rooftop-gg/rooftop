import XCTest
@testable import RooftopApp

final class EncryptedFileTests: XCTestCase {
    private func file(spoiler: Bool?) -> FileRef {
        FileRef(decrypted: E2eeAttachmentDescriptor(
            id: "f1", keyB64: "", ivB64: "", sha256Hex: "", name: "a.png", mime: "image/png", size: 12, width: 3, height: 4, spoiler: spoiler, alt: "Un chat"
        ))
    }

    func testAnEncryptedImageStaysASpoiler() {
        XCTAssertEqual(file(spoiler: true).spoiler, true)
        XCTAssertNil(file(spoiler: nil).spoiler)
    }

    func testTheRestIsKept() {
        XCTAssertEqual(file(spoiler: nil), FileRef(id: "f1", type: "image/png", width: 3, height: 4, name: "a.png", size: 12, alt: "Un chat", encrypted: true))
    }
}
