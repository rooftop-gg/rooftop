import SwiftUI

/// The ambiances side by side, as the themes above them.
struct AmbiancePicker: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.accessibilityReduceTransparency) private var plain
    @State private var pictures: [RooftopAmbiance: UIImage] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(app.l10n.t("Ambiances", "Ambiances")).foregroundColor(palette.textPrimary)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(RooftopAmbiance.allCases) { tile($0) }
                }
                .padding(3)
            }
            if plain, app.ambiance != .off {
                Text(app.l10n.t("Cachée tant que « Réduire la transparence » est activé sur l'iPhone.", "Hidden while “Reduce Transparency” is on in iPhone settings."))
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .task {
            for one in RooftopAmbiance.allCases where pictures[one] == nil {
                pictures[one] = await AmbiancePictures.read(one, side: 240)
            }
        }
    }

    private func tile(_ one: RooftopAmbiance) -> some View {
        let on = app.ambiance == one
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return Button {
            app.updateAmbiance(one)
        } label: {
            VStack(spacing: 5) {
                palette.surfaceElevated
                    .overlay {
                        if let picture = pictures[one] {
                            Image(uiImage: picture).resizable().scaledToFill()
                        }
                    }
                    .frame(width: 64, height: 42)
                    .clipShape(shape)
                    .overlay(shape.stroke(on ? palette.accent : palette.border, lineWidth: on ? 2.5 : 1))
                Text(name(one))
                    .font(.ui(.caption2, on ? .semibold : .regular))
                    .foregroundColor(on ? palette.textPrimary : palette.textMuted)
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name(one))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func name(_ one: RooftopAmbiance) -> String {
        switch one {
        case .off: return app.l10n.ambianceNone
        case .nuit: return app.l10n.t("Nuit", "Night")
        case .crepuscule: return app.l10n.t("Crépuscule", "Dusk")
        case .pluie: return app.l10n.t("Pluie", "Rain")
        case .matin: return app.l10n.t("Matin", "Morning")
        }
    }
}
