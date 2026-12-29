import SwiftUI

/// The files about to leave with the message: how far each one is, one tap to try again, one to take it off.
struct OutgoingFilesTray: View {
    @ObservedObject var files: OutgoingFiles
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @FocusState private var describing: UUID?

    var body: some View {
        Group {
            // One takes the width; several show that there is another.
            if files.items.count == 1 {
                row.frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ScrollView(.horizontal, showsIndicators: false) { row }
            }
        }
        .padding(.top, 8)
    }

    private var row: some View {
        HStack(alignment: .bottom, spacing: 8) {
            ForEach(files.items) { item in
                if item.isImage, !item.isRefused { picture(item) } else { chip(item) }
            }
        }
        .padding(.horizontal, 8)
    }

    /// A picture, with what one says of it beside it, and whether it is hidden until touched.
    private func picture(_ item: OutgoingFiles.Item) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Group {
                if let thumbnail = item.thumbnail {
                    Image(uiImage: thumbnail).resizable().scaledToFill()
                } else {
                    Image(systemName: item.symbol).font(.icon(.title3)).foregroundColor(palette.textSecondary)
                }
            }
            .frame(width: 76, height: 76)
            .background(palette.surface)
            .overlay { if item.spoiler { SpoilerCover() } }
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(alignment: .bottom) {
                if item.step != .ready { ProgressView(value: item.progress).tint(palette.accent).padding(5).accessibilityLabel(label(item)) }
            }

            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 0) {
                    Text(item.name).font(.ui(.footnote, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 6)
                    sign(item.spoiler ? "eye.slash.fill" : "eye.slash", item.spoiler ? palette.accentText : palette.textSecondary,
                         item.spoiler ? app.l10n.t("Retirer le spoiler", "Remove spoiler") : app.l10n.t("Marquer comme spoiler", "Mark as spoiler")) { files.hide(item.id, !item.spoiler) }
                        .accessibilityAddTraits(item.spoiler ? .isSelected : [])
                    sign("xmark", palette.textSecondary, app.l10n.t("Retirer", "Remove")) { files.remove(item.id) }
                }
                .frame(height: 28)
                SheetField(
                    label: app.l10n.t("Décrire l'image", "Describe the image"),
                    text: Binding(get: { item.alt }, set: { files.describe(item.id, $0) }),
                    max: FileNote.altMax, lines: 3, focused: describing == item.id
                )
                .focused($describing, equals: item.id)
                .accessibilityIdentifier("file-alt")
            }
            .frame(width: files.items.count > 1 ? 200 : nil)
        }
        .padding(10)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }

    private func sign(_ symbol: String, _ color: Color, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.icon(.subheadline, .medium)).foregroundColor(color).frame(width: 36, height: 40).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func chip(_ item: OutgoingFiles.Item) -> some View {
        var problem: String?
        if case .failed(let why) = item.step { problem = why }
        return HStack(spacing: 8) {
            Group {
                if let thumbnail = item.thumbnail {
                    Image(uiImage: thumbnail).resizable().scaledToFill()
                } else {
                    Image(systemName: item.symbol).font(.icon(.body)).foregroundColor(palette.textSecondary)
                }
            }
            .frame(width: 40, height: 40)
            .background(palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: 4) {
                Text(item.name)
                    .font(.ui(.caption))
                    .foregroundColor(palette.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let problem {
                    Text(problem).font(.ui(.caption2)).foregroundColor(palette.dangerText).lineLimit(6).fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(label(item)).font(.ui(.caption2)).foregroundColor(palette.textMuted).lineLimit(1)
                    if item.step != .ready {
                        ProgressView(value: item.progress).tint(palette.accent)
                    }
                }
            }
            .frame(width: (problem?.count ?? 0) > 40 ? 200 : 118, alignment: .leading)

            if problem != nil {
                Button { files.retry(item.id) } label: {
                    Image(systemName: "arrow.clockwise.circle.fill").font(.icon(size: 22)).foregroundColor(palette.accent)
                        .frame(width: 32, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Réessayer", "Retry"))
            }
            Button { files.remove(item.id) } label: {
                Image(systemName: "xmark.circle.fill").font(.icon(size: 18)).foregroundColor(palette.textMuted)
                    .frame(width: 32, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
        }
        .padding(.leading, 8)
        .padding(.vertical, 4)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(problem == nil ? palette.border : palette.danger, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
    }

    private func label(_ item: OutgoingFiles.Item) -> String {
        let percent = "\(Int((item.progress * 100).rounded())) %"
        switch item.step {
        case .waiting: return app.l10n.t("En attente", "Waiting")
        case .preparing: return "\(app.l10n.t("Préparation", "Preparing")) \(percent)"
        case .ready: return app.l10n.t("Prêt", "Ready")
        case .failed(let why): return why
        }
    }
}
