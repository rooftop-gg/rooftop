import SwiftUI

extension CameraQuality {
    func label(_ l10n: L10n) -> String {
        switch self {
        case .eco: return l10n.t("Éco 360p", "Eco 360p")
        case .hd: return l10n.t("HD 720p", "HD 720p")
        case .fullHd: return l10n.t("Full HD 1080p", "Full HD 1080p")
        }
    }
}

/// The choice of our camera's quality, for the settings and the menu of our own picture.
struct CameraQualityPicker: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Picker(app.l10n.t("Qualité caméra", "Camera quality"), selection: Binding(
            get: { app.voice.cameraQuality },
            set: { next in Task { await app.voice.setCameraQuality(next) } }
        )) {
            ForEach(CameraQuality.allCases, id: \.self) { Text($0.label(app.l10n)).tag($0) }
        }
    }
}

/// On our own picture: the quality it goes out in, and the choice of another.
struct CameraQualityMenu: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        let shown = "\(app.voice.cameraQuality.rawValue)p"
        Menu {
            CameraQualityPicker()
        } label: {
            Text(shown)
                .font(.ui(.caption2, .semibold))
                .foregroundColor(palette.accent)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(palette.accentSoft, in: Capsule())
        }
        .accessibilityLabel("\(app.l10n.t("Qualité caméra", "Camera quality")) \(shown)")
    }
}
