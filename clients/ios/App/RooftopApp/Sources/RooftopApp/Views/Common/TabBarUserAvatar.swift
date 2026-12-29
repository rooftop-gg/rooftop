import SwiftUI
import UIKit

/// Pure renderer that produces a crisp, full-color `.alwaysOriginal` circular user avatar `UIImage`
/// for native `UITabBar` / SwiftUI `TabView` `.tabItem` slots (preventing UIKit monochrome template tinting).
/// Uses `CGBlendMode.clear` for the ring gap and status-dot notch so it looks seamless on solid dark/light
/// tab bars as well as translucent iOS Liquid Glass bars.
public enum TabBarUserAvatarRenderer {
    public static let defaultPointSize: CGFloat = 28

    private static let renderedCache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 32
        return c
    }()

    /// Computes a center-cropped aspect-fill rect so non-square photos are never stretched.
    public static func aspectFillRect(imageSize: CGSize, targetRect: CGRect) -> CGRect {
        guard imageSize.width > 0, imageSize.height > 0,
              targetRect.width > 0, targetRect.height > 0 else {
            return targetRect
        }
        let scale = max(targetRect.width / imageSize.width, targetRect.height / imageSize.height)
        let w = imageSize.width * scale
        let h = imageSize.height * scale
        return CGRect(
            x: targetRect.midX - w / 2,
            y: targetRect.midY - h / 2,
            width: w,
            height: h
        )
    }

    /// Resolves initials for the final fallback when neither custom photo nor bundled preset is available.
    public static func initials(for name: String) -> String {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return "?" }
        let parts = clean.split(separator: " ")
        if parts.count >= 2, let a = parts[0].first, let b = parts[1].first {
            return String([a, b]).uppercased()
        }
        return String(clean.prefix(2)).uppercased()
    }

    public static func render(
        name: String,
        sourceImage: UIImage?,
        colorHex: String?,
        status: PresenceStatus,
        selected: Bool,
        palette: RooftopPalette,
        pointSize: CGFloat = defaultPointSize,
        scale: CGFloat = 3.0,
        cacheKey: String? = nil
    ) -> UIImage {
        if let cacheKey, let cached = renderedCache.object(forKey: cacheKey as NSString) {
            return cached
        }

        let resolvedScale = max(1.0, scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = resolvedScale
        format.opaque = false

        let canvas = CGRect(origin: .zero, size: CGSize(width: pointSize, height: pointSize))
        let renderer = UIGraphicsImageRenderer(size: canvas.size, format: format)

        let rendered = renderer.image { ctx in
            let cg = ctx.cgContext

            // 1. Outer selection ring (accent when active, subtle hairline when unselected)
            let ringWidth: CGFloat = selected ? 1.75 : 1.0
            let ringColor = selected
                ? UIColor(palette.accent)
                : UIColor(palette.textMuted).withAlphaComponent(0.45)
            let ringRect = canvas.insetBy(dx: ringWidth / 2, dy: ringWidth / 2)
            let ringPath = UIBezierPath(ovalIn: ringRect)
            ringPath.lineWidth = ringWidth
            ringColor.setStroke()
            ringPath.stroke()

            // 2. Inner circular avatar with transparent breathing gap inside the ring
            let avatarInset: CGFloat = selected ? 3.25 : 2.0
            let avatarRect = canvas.insetBy(dx: avatarInset, dy: avatarInset)
            cg.saveGState()
            UIBezierPath(ovalIn: avatarRect).addClip()

            let resolvedImage = sourceImage
                ?? RooftopAssets.avatarImage(slot: RooftopAssets.avatarPresetSlot(for: name))

            if let img = resolvedImage {
                img.draw(in: aspectFillRect(imageSize: img.size, targetRect: avatarRect))
            } else {
                let fill = UIColor(Color(hexString: colorHex) ?? Color.rooftopAvatarColor(seed: name))
                fill.setFill()
                cg.fill(avatarRect)

                let text = initials(for: name) as NSString
                let font = RooftopFont.uiFont(.bold, size: avatarRect.width * 0.42)
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: UIColor.white,
                ]
                let textSize = text.size(withAttributes: attrs)
                let textRect = CGRect(
                    x: avatarRect.midX - textSize.width / 2,
                    y: avatarRect.midY - textSize.height / 2,
                    width: textSize.width,
                    height: textSize.height
                )
                text.draw(in: textRect, withAttributes: attrs)
            }
            cg.restoreGState()

            // 3. Bottom-right live presence dot with a true transparent cutout notch
            let dotDiameter = max(7.5, pointSize * 0.30)
            let dotRect = CGRect(
                x: pointSize - dotDiameter - 0.5,
                y: pointSize - dotDiameter - 0.5,
                width: dotDiameter,
                height: dotDiameter
            )

            cg.saveGState()
            cg.setBlendMode(.clear)
            UIColor.clear.setFill()
            let cutoutRect = dotRect.insetBy(dx: -1.5, dy: -1.5)
            cg.fillEllipse(in: cutoutRect)
            cg.restoreGState()

            switch status {
            case .online:
                UIColor(palette.success).setFill()
                cg.fillEllipse(in: dotRect)
            case .away:
                UIColor(palette.warning).setFill()
                cg.fillEllipse(in: dotRect)
            case .busy:
                UIColor(palette.danger).setFill()
                cg.fillEllipse(in: dotRect)
            case .invisible:
                let hollowStroke: CGFloat = 1.6
                let hollowRect = dotRect.insetBy(dx: hollowStroke / 2, dy: hollowStroke / 2)
                let hollowPath = UIBezierPath(ovalIn: hollowRect)
                hollowPath.lineWidth = hollowStroke
                UIColor(palette.textMuted).setStroke()
                hollowPath.stroke()
            }
        }
        .withRenderingMode(.alwaysOriginal)

        if let cacheKey {
            renderedCache.setObject(rendered, forKey: cacheKey as NSString)
        }
        return rendered
    }

    public static func clearCache() {
        renderedCache.removeAllObjects()
    }
}

/// Reusable `@MainActor` loader bridging SwiftUI state & async avatar downloads into a `.alwaysOriginal` `UIImage`
/// for native `TabView` `.tabItem` slots (instant local preset/cache render + async remote photo refresh).
@MainActor
public final class TabBarUserAvatarLoader: ObservableObject {
    @Published public private(set) var tabBarImage: UIImage

    private var fetchTask: Task<Void, Never>?
    private var lastRenderKey: String = ""

    public init() {
        self.tabBarImage = TabBarUserAvatarRenderer.render(
            name: "Rooftop",
            sourceImage: nil,
            colorHex: nil,
            status: .online,
            selected: false,
            palette: .palette(for: .obsidian)
        )
    }

    deinit {
        fetchTask?.cancel()
    }

    public func update(
        name: String,
        avatarID: String?,
        colorHex: String?,
        status: PresenceStatus,
        selected: Bool,
        palette: RooftopPalette,
        scale: CGFloat = 3.0
    ) {
        let resolvedScale = scale > 0 ? scale : 3.0
        let presetImage: UIImage? = RooftopAssets.presetAvatarIndex(from: avatarID)
            .flatMap { RooftopAssets.avatarImage(slot: $0) }
        let remoteURL: URL? = {
            guard let avatarID, !avatarID.isEmpty, presetImage == nil else { return nil }
            return RooftopConfig.fileURL(fileID: avatarID, serverBase: nil, isHome: true)
        }()
        let cachedRemote = remoteURL.flatMap {
            RooftopImageCache.shared.image(for: $0, maxPixelSize: RooftopImageDecoder.avatarMaxPixelSize)
        }

        let immediateSource = presetImage ?? cachedRemote
        let sourceTag = presetImage != nil
            ? "preset:\(avatarID ?? "")"
            : (cachedRemote != nil ? "remote:\(remoteURL?.absoluteString ?? "")" : "default:\(name)")
        let renderKey = "\(sourceTag)|\(colorHex ?? "")|\(status.rawValue)|\(selected ? 1 : 0)|\(palette.id.rawValue)|\(Int(resolvedScale))"

        if renderKey != lastRenderKey {
            lastRenderKey = renderKey
            tabBarImage = TabBarUserAvatarRenderer.render(
                name: name,
                sourceImage: immediateSource,
                colorHex: colorHex,
                status: status,
                selected: selected,
                palette: palette,
                scale: resolvedScale,
                cacheKey: renderKey
            )
        }

        fetchTask?.cancel()
        fetchTask = nil

        guard let remoteURL, cachedRemote == nil else { return }

        fetchTask = Task { [weak self] in
            do {
                let (data, response) = try await URLSession.shared.data(from: remoteURL)
                guard !Task.isCancelled,
                      let http = response as? HTTPURLResponse,
                      (200..<300).contains(http.statusCode) else { return }
                let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
                    RooftopImageDecoder.downsample(data: data, maxPixelSize: RooftopImageDecoder.avatarMaxPixelSize)
                }.value
                guard !Task.isCancelled, let decoded else { return }
                RooftopImageCache.shared.insert(decoded, for: remoteURL, maxPixelSize: RooftopImageDecoder.avatarMaxPixelSize)
                guard let self, !Task.isCancelled else { return }
                let loadedKey = "remote:\(remoteURL.absoluteString)|\(colorHex ?? "")|\(status.rawValue)|\(selected ? 1 : 0)|\(palette.id.rawValue)|\(Int(resolvedScale))"
                self.lastRenderKey = loadedKey
                self.tabBarImage = TabBarUserAvatarRenderer.render(
                    name: name,
                    sourceImage: decoded,
                    colorHex: colorHex,
                    status: status,
                    selected: selected,
                    palette: palette,
                    scale: resolvedScale,
                    cacheKey: loadedKey
                )
            } catch {
                // Keep deterministic default avatar cleanly on network error.
            }
        }
    }
}
