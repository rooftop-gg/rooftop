import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Native UIKit camera capture wrapped for SwiftUI `.fullScreenCover`.
internal struct CameraCaptureSheet: UIViewControllerRepresentable {
    let onCapture: (UIImage) -> Void
    let onCancel: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onCapture: onCapture, onCancel: onCancel)
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier]
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        private let onCapture: (UIImage) -> Void
        private let onCancel: () -> Void

        init(onCapture: @escaping (UIImage) -> Void, onCancel: @escaping () -> Void) {
            self.onCapture = onCapture
            self.onCancel = onCancel
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            if let image = info[.originalImage] as? UIImage {
                onCapture(image)
            } else {
                onCancel()
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onCancel()
        }
    }
}

/// Prepares a freshly captured UIImage for upload: bakes sensor orientation into upright pixels
/// and strips all EXIF/GPS/camera/comment metadata before leaving the device.
internal enum CameraPhotoNormalizer {
    static func upright(_ image: UIImage) -> UIImage {
        guard image.imageOrientation != .up, image.size.width > 0, image.size.height > 0 else {
            return image
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: image.size))
        }
    }

    static func prepare(_ image: UIImage, base: String) throws -> OutgoingFiles.Prepared {
        let normalized = upright(image)
        guard let jpeg = normalized.jpegData(compressionQuality: 0.88), !jpeg.isEmpty else {
            throw RooftopAPIError.serverError("Could not encode camera photo")
        }
        let cleaned = ChatView.stripImageMetadata(jpeg, isPNG: false)
        let pixelW = Int(round(normalized.size.width * normalized.scale))
        let pixelH = Int(round(normalized.size.height * normalized.scale))
        return OutgoingFiles.Prepared(
            file: try OutgoingFiles.Kept(cleaned),
            name: "\(base).jpg",
            mime: "image/jpeg",
            width: pixelW,
            height: pixelH
        )
    }
}
