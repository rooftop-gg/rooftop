import CoreImage
import CoreImage.CIFilterBuiltins
import ImageIO
import SwiftUI
import UIKit

/// The scene in use, drawn once, small and already soft: nothing is blurred nor moves while the app is used, and one alone
/// is kept in memory (1.4 MB).
@MainActor
final class AmbiancePictures: ObservableObject {
    static let shared = AmbiancePictures()
    @Published private var drawn: (ambiance: RooftopAmbiance, image: UIImage)?

    func image(of ambiance: RooftopAmbiance) -> UIImage? {
        drawn?.ambiance == ambiance ? drawn?.image : nil
    }

    func show(_ ambiance: RooftopAmbiance) async {
        guard drawn?.ambiance != ambiance else { return }
        let image = await Self.read(ambiance, side: 800, blur: 4)
        guard !Task.isCancelled else { return }
        drawn = image.map { (ambiance: ambiance, image: $0) }
    }

    /// Read at the size asked: the whole picture would take 6 MB.
    nonisolated static func read(_ ambiance: RooftopAmbiance, side: Int, blur: Float = 0) async -> UIImage? {
        guard ambiance != .off, let url = Bundle.module.url(forResource: "ambiance-\(ambiance.rawValue)", withExtension: "webp") else { return nil }
        return await Task.detached(priority: .userInitiated) { () -> UIImage? in
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: side]
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let small = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            guard blur > 0 else { return UIImage(cgImage: small) }
            let picture = CIImage(cgImage: small)
            let soft = CIFilter.gaussianBlur()
            soft.inputImage = picture.clampedToExtent()
            soft.radius = blur
            guard let result = soft.outputImage, let image = CIContext().createCGImage(result, from: picture.extent) else { return nil }
            return UIImage(cgImage: image)
        }.value
    }
}

private struct RooftopAmbianceKey: EnvironmentKey {
    static let defaultValue = RooftopAmbiance.off
}

extension EnvironmentValues {
    /// The one to show: none when the phone reduces transparency.
    var rooftopAmbiance: RooftopAmbiance {
        get { self[RooftopAmbianceKey.self] }
        set { self[RooftopAmbianceKey.self] = newValue }
    }
}

/// What is behind a page: the theme's ground, and the ambiance chosen in the settings.
private struct ScreenGround: View {
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.rooftopAmbiance) private var ambiance
    @ObservedObject private var pictures = AmbiancePictures.shared

    var body: some View {
        palette.bg
            .overlay {
                if let image = pictures.image(of: ambiance) {
                    scene(image)
                }
            }
            .ignoresSafeArea()
            .accessibilityHidden(true)
    }

    private func scene(_ image: UIImage) -> some View {
        GeometryReader { screen in
            let place = RooftopAmbiance.frame(of: image.size, filling: screen.size)
            Image(uiImage: image)
                .resizable()
                .frame(width: place.width, height: place.height)
                .offset(x: place.minX, y: place.minY)
        }
        .overlay {
            LinearGradient(
                stops: ambiance.veil(onLight: palette.isLight).map { Gradient.Stop(color: palette.bg.opacity($0.opacity), location: CGFloat($0.at)) },
                startPoint: .top, endPoint: .bottom
            )
        }
        .clipped()
        // The scene keeps its sides in a language read from the right.
        .environment(\.layoutDirection, .leftToRight)
    }
}

extension View {
    /// For whole pages; a sheet keeps the theme's plain ground.
    func screenGround() -> some View {
        background { ScreenGround() }
    }
}
