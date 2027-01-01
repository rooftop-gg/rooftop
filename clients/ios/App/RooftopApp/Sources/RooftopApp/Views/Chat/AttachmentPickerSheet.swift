import PhotosUI
import SwiftUI

/// SOTA 2026 unified attachment bottom sheet: inline recent photos/screenshots on iOS 17+ (zero
/// full-library permission needed), thumb-zone bottom action dock (Camera · Files · GIF · Wizz),
/// and a dynamic caption + HD + Send bar as soon as >= 1 photo/video is selected.
struct AttachmentPickerSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    let maxSelection: Int
    let showGif: Bool
    let showWizz: Bool
    let canSendWizz: Bool
    let onCommitPhotos: ([PhotosPickerItem], Bool, String) -> Void
    let onOpenCamera: () -> Void
    let onOpenFiles: () -> Void
    let onOpenGif: () -> Void
    let onSendWizz: () -> Void

    @State private var inlineSelection: [PhotosPickerItem] = []
    @State private var showLegacyPicker = false
    @State private var sendHD = false
    @State private var quickCaption = ""

    var body: some View {
        VStack(spacing: 0) {
            if #available(iOS 17.0, *) {
                PhotosPicker(
                    selection: $inlineSelection,
                    maxSelectionCount: max(1, maxSelection),
                    selectionBehavior: .continuousAndOrdered,
                    matching: .any(of: [.images, .videos]),
                    preferredItemEncoding: .current
                ) {
                    EmptyView()
                }
                .photosPickerStyle(.inline)
                .photosPickerDisabledCapabilities([.stagingArea, .collectionNavigation])
                .photosPickerAccessoryVisibility(.hidden, edges: [.leading, .trailing, .bottom])
                .ignoresSafeArea(.keyboard)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 14) {
                    Spacer(minLength: 12)
                    Button {
                        showLegacyPicker = true
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "photo.on.rectangle.angled")
                                .font(.icon(size: 24, weight: .semibold))
                                .foregroundColor(palette.accent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(app.l10n.t("Photos et vidéos récentes", "Recent photos & videos"))
                                    .font(.ui(.headline, .semibold))
                                    .foregroundColor(palette.textPrimary)
                                Text(app.l10n.t("Jusqu'à 10 médias · Vidéos jusqu'à 1,1 Go", "Up to 10 items · Videos up to 1.1 GB"))
                                    .font(.ui(.caption))
                                    .foregroundColor(palette.textMuted)
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.icon(.footnote, .semibold))
                                .foregroundColor(palette.textMuted)
                        }
                        .padding(16)
                        .frame(minHeight: 68)
                        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 16)
                    Spacer(minLength: 12)
                }
                .photosPicker(
                    isPresented: $showLegacyPicker,
                    selection: $inlineSelection,
                    maxSelectionCount: max(1, maxSelection),
                    matching: .any(of: [.images, .videos])
                )
            }

            Divider().overlay(palette.border)

            if inlineSelection.isEmpty {
                thumbActionDock
            } else {
                selectionActionBar
            }
        }
        .background(palette.surface)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    /// Thumb-zone bottom dock: Camera (photo + video), Files (multi-select), GIF, Wizz (DM-only last).
    private var thumbActionDock: some View {
        HStack(spacing: 10) {
            dockButton(
                title: app.l10n.t("Caméra", "Camera"),
                symbol: "camera.fill",
                tint: palette.accent
            ) {
                dismiss()
                onOpenCamera()
            }
            dockButton(
                title: app.l10n.t("Fichiers", "Files"),
                symbol: "doc.fill",
                tint: palette.success
            ) {
                dismiss()
                onOpenFiles()
            }
            if showGif {
                dockButton(
                    title: "GIF",
                    symbol: "sparkles.rectangle.stack.fill",
                    tint: palette.warning
                ) {
                    dismiss()
                    onOpenGif()
                }
            }
            if showWizz {
                dockButton(
                    title: app.l10n.wizz,
                    symbol: "bolt.fill",
                    tint: palette.accentText,
                    disabled: !canSendWizz
                ) {
                    dismiss()
                    onSendWizz()
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(palette.surface)
    }

    private func dockButton(
        title: String,
        symbol: String,
        tint: Color,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: symbol)
                    .font(.icon(size: 20, weight: .semibold))
                    .foregroundColor(disabled ? palette.textMuted : tint)
                    .frame(width: 44, height: 34)
                Text(title)
                    .font(.ui(.caption, .semibold))
                    .foregroundColor(disabled ? palette.textMuted : palette.textPrimary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, minHeight: 60)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.5 : 1)
    }

    /// Dynamic caption + HD toggle + Send/Attach bar shown as soon as >= 1 photo/video is selected.
    private var selectionActionBar: some View {
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                TextField(
                    app.l10n.t("Ajouter une légende…", "Add a caption…"),
                    text: $quickCaption
                )
                .font(.ui(.body))
                .foregroundColor(palette.textPrimary)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))

                Button {
                    sendHD.toggle()
                } label: {
                    Text("HD")
                        .font(.ui(.caption, .bold))
                        .foregroundColor(sendHD ? .white : palette.textSecondary)
                        .frame(minWidth: 44, minHeight: 40)
                        .background(
                            sendHD ? palette.accent : palette.surfaceElevated,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(sendHD ? palette.accent : palette.border, lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Envoyer en HD · Original", "Send in HD · Original"))
                .accessibilityAddTraits(sendHD ? .isSelected : [])

                Button {
                    let chosen = inlineSelection
                    let hd = sendHD
                    let caption = quickCaption.trimmingCharacters(in: .whitespacesAndNewlines)
                    inlineSelection = []
                    quickCaption = ""
                    dismiss()
                    onCommitPhotos(chosen, hd, caption)
                } label: {
                    HStack(spacing: 5) {
                        Text("\(inlineSelection.count)")
                            .font(.ui(.subheadline, .bold))
                        Image(systemName: "arrow.up")
                            .font(.icon(size: 14, weight: .bold))
                    }
                    .foregroundColor(.white)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 40)
                    .background(palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Ajouter la sélection", "Add selection"))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(palette.surface)
    }
}
