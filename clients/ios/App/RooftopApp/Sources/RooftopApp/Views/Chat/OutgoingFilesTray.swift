import SwiftUI

/// Compact SOTA 2026 horizontal thumbnail tray (`68 pt` square tiles) above the composer.
/// Tapping any staged item opens a clean preview/editor sheet (HD · Original, Spoiler, Alt-text, Remove).
struct OutgoingFilesTray: View {
    @ObservedObject var files: OutgoingFiles
    var onAddMore: (() -> Void)? = nil
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var editingItemID: UUID? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(files.items) { item in
                        if item.isRefused {
                            errorChip(item)
                        } else {
                            compactTile(item)
                        }
                    }
                    if let onAddMore, files.room > 0 {
                        Button(action: onAddMore) {
                            VStack(spacing: 4) {
                                Image(systemName: "plus")
                                    .font(.icon(size: 18, weight: .semibold))
                                    .foregroundColor(palette.textSecondary)
                            }
                            .frame(width: 56, height: 68)
                            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .stroke(palette.border, style: StrokeStyle(lineWidth: 1, dash: [4]))
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(app.l10n.t("Ajouter", "Add"))
                    }
                }
                .padding(.horizontal, 12)
            }

            if files.anyHDEligible {
                HStack(spacing: 8) {
                    Button {
                        files.toggleAllHD()
                    } label: {
                        HStack(spacing: 4) {
                            Text(files.allHDEnabled ? "HD · \(app.l10n.t("Original", "Original"))" : "HD")
                                .font(.ui(.caption2, .bold))
                        }
                        .foregroundColor(files.allHDEnabled ? .white : palette.textSecondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(
                            files.allHDEnabled ? palette.accent : palette.surfaceElevated,
                            in: Capsule()
                        )
                        .overlay(Capsule().stroke(files.allHDEnabled ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    Text(app.l10n.t("Touche une miniature pour modifier", "Tap a thumbnail to edit"))
                        .font(.ui(.caption2))
                        .foregroundColor(palette.textMuted)
                    Spacer()
                }
                .padding(.horizontal, 12)
            }
        }
        .padding(.top, 8)
        .sheet(isPresented: Binding(
            get: { editingItemID != nil && files.items.contains(where: { $0.id == editingItemID }) },
            set: { if !$0 { editingItemID = nil } }
        )) {
            if let id = editingItemID, let item = files.items.first(where: { $0.id == id }) {
                StagedAttachmentEditSheet(files: files, item: item)
            }
        }
    }

    private func compactTile(_ item: OutgoingFiles.Item) -> some View {
        ZStack(alignment: .topTrailing) {
            Button {
                editingItemID = item.id
            } label: {
                ZStack {
                    if let thumbnail = item.thumbnail {
                        Image(uiImage: thumbnail)
                            .resizable()
                            .scaledToFill()
                    } else {
                        VStack(spacing: 3) {
                            Image(systemName: item.symbol)
                                .font(.icon(size: 20, weight: .medium))
                                .foregroundColor(palette.textSecondary)
                            Text(fileExtBadge(item.name))
                                .font(.ui(size: 9, weight: .bold))
                                .foregroundColor(palette.textMuted)
                                .lineLimit(1)
                        }
                    }
                    if item.spoiler {
                        SpoilerCover()
                    }
                }
                .frame(width: 68, height: 68)
                .background(palette.surfaceElevated)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(palette.border, lineWidth: 1)
                )
                .overlay(alignment: .topLeading) {
                    if item.hd {
                        Text("HD")
                            .font(.ui(size: 9, weight: .bold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1.5)
                            .background(palette.accent, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            .padding(4)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    if let dur = item.durationSec {
                        Text(formatClock(dur))
                            .font(.ui(size: 9, weight: .bold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1.5)
                            .background(Color.black.opacity(0.72), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            .padding(4)
                    } else if !item.alt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text("ALT")
                            .font(.ui(size: 9, weight: .bold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1.5)
                            .background(Color.black.opacity(0.72), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            .padding(4)
                    }
                }
                .overlay(alignment: .bottom) {
                    if item.step != .ready {
                        ProgressView(value: item.progress)
                            .tint(palette.accent)
                            .padding(4)
                            .background(Color.black.opacity(0.45))
                            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                            .padding(4)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(item.name) · \(app.l10n.t("Toucher pour modifier", "Tap to edit"))")

            Button {
                files.remove(item.id)
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.icon(size: 18))
                    .foregroundColor(.white)
                    .background(Color.black.opacity(0.65), in: Circle())
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .offset(x: 4, y: -4)
            .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
        }
        .padding(.top, 4)
        .padding(.trailing, 4)
    }

    private func errorChip(_ item: OutgoingFiles.Item) -> some View {
        var problem = ""
        if case .failed(let why) = item.step { problem = why }
        return HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name)
                    .font(.ui(.caption, .semibold))
                    .foregroundColor(palette.textPrimary)
                    .lineLimit(1)
                Text(problem)
                    .font(.ui(.caption2))
                    .foregroundColor(palette.dangerText)
                    .lineLimit(3)
            }
            .frame(maxWidth: 180, alignment: .leading)
            Button { files.retry(item.id) } label: {
                Image(systemName: "arrow.clockwise.circle.fill")
                    .font(.icon(size: 22))
                    .foregroundColor(palette.accent)
                    .frame(width: 34, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(app.l10n.t("Réessayer", "Retry"))
            Button { files.remove(item.id) } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.icon(size: 18))
                    .foregroundColor(palette.textMuted)
                    .frame(width: 32, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.danger, lineWidth: 1))
    }

    private func fileExtBadge(_ name: String) -> String {
        let ext = (name as NSString).pathExtension.uppercased()
        return ext.isEmpty ? "FILE" : String(ext.prefix(5))
    }

    private func formatClock(_ sec: Int) -> String {
        String(format: "%d:%02d", sec / 60, sec % 60)
    }
}

/// On-demand preview & metadata editor opened by tapping a staged thumbnail in `OutgoingFilesTray`.
private struct StagedAttachmentEditSheet: View {
    @ObservedObject var files: OutgoingFiles
    let item: OutgoingFiles.Item
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    if let preview = fullPreviewImage ?? item.thumbnail {
                        Image(uiImage: preview)
                            .resizable()
                            .scaledToFit()
                            .frame(maxHeight: 240)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay {
                                if item.spoiler {
                                    SpoilerCover().clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                            }
                    } else {
                        VStack(spacing: 8) {
                            Image(systemName: item.symbol)
                                .font(.icon(size: 36))
                                .foregroundColor(palette.textSecondary)
                            Text(item.name)
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(palette.textPrimary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }

                    Text("\(item.name) · \(ByteCountFormatter.string(fromByteCount: item.activeSizeBytes, countStyle: .file))")
                        .font(.ui(.caption))
                        .foregroundColor(palette.textMuted)

                    VStack(spacing: 10) {
                        if item.canToggleHD {
                            Toggle(isOn: Binding(
                                get: { item.hd },
                                set: { files.setHD(item.id, $0) }
                            )) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(app.l10n.t("Envoyer en HD · Original", "Send in HD · Original"))
                                        .font(.ui(.subheadline, .semibold))
                                        .foregroundColor(palette.textPrimary)
                                    Text(ByteCountFormatter.string(fromByteCount: item.origSizeBytes, countStyle: .file))
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.textMuted)
                                }
                            }
                            .tint(palette.accent)
                            .padding(12)
                            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }

                        Toggle(isOn: Binding(
                            get: { item.spoiler },
                            set: { files.hide(item.id, $0) }
                        )) {
                            Text(app.l10n.t("Marquer comme spoiler", "Mark as spoiler"))
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(palette.textPrimary)
                        }
                        .tint(palette.accent)
                        .padding(12)
                        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                        if item.isImage {
                            SheetField(
                                label: app.l10n.t("Description (alt-text, optionnel)", "Description (alt-text, optional)"),
                                text: Binding(get: { item.alt }, set: { files.describe(item.id, $0) }),
                                max: FileNote.altMax,
                                lines: 3,
                                focused: false
                            )
                            .accessibilityIdentifier("file-alt")
                        }
                    }

                    Button(role: .destructive) {
                        files.remove(item.id)
                        dismiss()
                    } label: {
                        Text(app.l10n.t("Retirer ce fichier", "Remove this file"))
                            .font(.ui(.subheadline, .semibold))
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                }
                .padding(16)
            }
            .background(palette.surface)
            .navigationTitle(app.l10n.t("Modifier la pièce jointe", "Edit attachment"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.t("Terminer", "Done")) { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var fullPreviewImage: UIImage? {
        guard item.isImage, let url = item.previewURL else { return nil }
        return UIImage(contentsOfFile: url.path)
    }
}
