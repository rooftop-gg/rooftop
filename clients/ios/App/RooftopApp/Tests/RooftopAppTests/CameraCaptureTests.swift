import XCTest
import UIKit
@testable import RooftopApp

final class CameraCaptureTests: XCTestCase {

    func testCameraPhotoNormalizerBakesOrientationUprightAndStripsMetadata() throws {
        // Draw a 40x20 raw sensor bitmap and tag it `.right` (portrait 20x40 after rotation).
        let rawSize = CGSize(width: 40, height: 20)
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let baseImg = UIGraphicsImageRenderer(size: rawSize, format: fmt).image { ctx in
            UIColor.systemIndigo.setFill()
            ctx.fill(CGRect(origin: .zero, size: rawSize))
        }
        let cg = try XCTUnwrap(baseImg.cgImage)
        let rotated = UIImage(cgImage: cg, scale: 1, orientation: .right)
        XCTAssertEqual(rotated.size.width, 20, accuracy: 0.5)
        XCTAssertEqual(rotated.size.height, 40, accuracy: 0.5)

        let prepared = try CameraPhotoNormalizer.prepare(rotated, base: "ios-camera-1234")
        XCTAssertEqual(prepared.name, "ios-camera-1234.jpg")
        XCTAssertEqual(prepared.mime, "image/jpeg")
        XCTAssertEqual(prepared.width, 20)
        XCTAssertEqual(prepared.height, 40)

        let data = try Data(contentsOf: prepared.file.url)
        XCTAssertGreaterThan(data.count, 4)
        XCTAssertEqual(data[0], 0xFF)
        XCTAssertEqual(data[1], 0xD8)

        let decoded = try XCTUnwrap(UIImage(data: data))
        XCTAssertEqual(decoded.imageOrientation, .up)
        XCTAssertEqual(Int(round(decoded.size.width * decoded.scale)), 20)
        XCTAssertEqual(Int(round(decoded.size.height * decoded.scale)), 40)

        // Verify zero GPS/EXIF APP1 markers remain in the prepared JPEG.
        let ascii = String(data: data, encoding: .isoLatin1) ?? ""
        XCTAssertFalse(ascii.contains("Exif"))
    }

    func testCameraMenuAndErrorStringsLocalizedAcrossAllLanguages() {
        for lang in RooftopLang.allCases {
            let l10n = L10n(lang)
            XCTAssertFalse(l10n.t("Appareil photo", "Camera").isEmpty, "Missing Camera for \(lang.rawValue)")
            XCTAssertFalse(l10n.t("Appareil photo indisponible", "Camera unavailable").isEmpty, "Missing Camera unavailable for \(lang.rawValue)")
            XCTAssertFalse(
                l10n.t("Autorise l'accès à l'appareil photo dans Réglages", "Allow camera access in Settings").isEmpty,
                "Missing camera permission toast for \(lang.rawValue)"
            )
        }
    }
}
