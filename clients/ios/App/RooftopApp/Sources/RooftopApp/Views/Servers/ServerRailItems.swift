import SwiftUI
import UIKit

/// The servers of the rail, in the order and folders of the account. A folder opens in place; a long press on a server or
/// a folder opens its menu.
struct ServerRailItems: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    /// The folder whose settings are shown, by the screen.
    @Binding var settingsOf: OpenFolderSettings?
    /// The server about to be left, asked by the screen too.
    @Binding var leaving: PlaceDeparture.Ask?

    var body: some View {
        let spaces = app.orderedSpaces
        let rail = app.spaceRail
        ForEach(rail) { item in
            switch item {
            case .server(let slug):
                serverRow(slug, spaces: spaces, rail: rail)
            case .folder(let folder):
                folderBox(folder, spaces: spaces, rail: rail)
            }
        }
    }

    // MARK: - What a server and a folder have

    private func isSelected(_ slug: String) -> Bool {
        app.selectedSpaceSlug.caseInsensitiveCompare(slug) == .orderedSame
    }

    private func title(of folder: SpaceFolder, spaces: [SpaceEntry]) -> String {
        SpaceFolders.title(name: folder.name, servers: spaces.filter { folder.slugs.contains($0.slug) }.map(\.name))
    }

    private func shows(_ space: SpaceEntry) -> SpaceShows {
        // The server on screen shows no badge of its own.
        let here = isSelected(space.slug)
        let muted = app.isSpaceMuted(space.slug)
        let base = space.baseURL(frontURL: app.api.frontURL)
        var mine = false
        if let session = app.voice.session, !session.isHome { mine = session.serverURL == base }
        let live: Int
        if here && app.serverConnected {
            live = app.members.filter { $0.voice != nil }.count
        } else {
            live = app.catchup.items.filter { $0.serverSlug == space.slug }.reduce(0) { $0 + $1.liveCount }
        }
        return SpaceShows(
            name: space.name,
            mentions: (here || muted) ? 0 : (space.mentions ?? 0),
            unread: !here && !muted && (space.unread ?? 0) > 0,
            mine: mine,
            live: live
        )
    }

    private func change(_ next: [SpaceRailItem]?) {
        guard let next else { return }
        let made = SpaceFolders.made(from: app.spaceRail, to: next)
        withAnimation(.easeInOut(duration: 0.2)) { app.changeSpaceRail(next) }
        // A folder just made opens its settings at once, so it gets a name.
        if let made, app.spaceLayout.folders.contains(where: { $0.id == made.id }) {
            settingsOf = OpenFolderSettings(folder: made, unsaid: true)
        }
    }

    // MARK: - Folder

    @ViewBuilder
    private func folderBox(_ folder: SpaceFolder, spaces: [SpaceEntry], rail: [SpaceRailItem]) -> some View {
        let open = app.spaceLayout.openFolders.contains(folder.id)
        VStack(spacing: 10) {
            folderTile(folder, open: open, spaces: spaces, rail: rail)
            if open {
                ForEach(folder.slugs, id: \.self) { slug in
                    serverRow(slug, spaces: spaces, rail: rail)
                }
            }
        }
        .padding(.bottom, open ? 6 : 0)
        .background {
            if open {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(folderGround(folder))
                    .padding(.horizontal, 5)
            }
        }
    }

    private func folderGround(_ folder: SpaceFolder) -> Color {
        Color(hexString: folder.color)?.opacity(0.22) ?? palette.surfaceElevated
    }

    private func folderTile(_ folder: SpaceFolder, open: Bool, spaces: [SpaceEntry], rail: [SpaceRailItem]) -> some View {
        let inside = folder.slugs.compactMap { slug in spaces.first(where: { $0.slug == slug }) }
        let shown = SpaceFolders.shows(name: folder.name, servers: inside.map { shows($0) })
        let selected = !open && folder.slugs.contains(where: { isSelected($0) })

        return ZStack(alignment: .leading) {
            if selected {
                Capsule()
                    .fill(palette.accent)
                    .frame(width: 6, height: 28)
                    .offset(x: -3)
            } else if !open && shown.unread {
                Capsule()
                    .fill(palette.textPrimary)
                    .frame(width: 6, height: 10)
                    .offset(x: -3)
            }

            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                withAnimation(.easeInOut(duration: 0.2)) { app.toggleSpaceFolder(folder.id) }
            } label: {
                ZStack(alignment: .topTrailing) {
                    folderFace(folder, open: open, inside: inside)
                    if !open {
                        folderBadge(shown)
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if !open && shown.voice != .none {
                        Image(systemName: "speaker.wave.2.fill")
                            .font(.icon(size: 9, weight: .bold))
                            .foregroundColor(shown.voice == .mine ? palette.success : palette.textPrimary)
                            .frame(width: 18, height: 18)
                            .background(palette.surface, in: Circle())
                            .offset(x: 4, y: 4)
                    }
                }
            }
            .buttonStyle(.plain)
            .contextMenu { folderMenu(folder, inside: inside, unread: shown.unread, rail: rail) }
            .frame(maxWidth: .infinity)
            .accessibilityLabel(folderLabel(shown, open: open))
            .accessibilityValue(open ? app.l10n.t("ouvert", "open") : app.l10n.t("fermé", "closed"))
        }
        .frame(width: 68, height: 48)
    }

    @ViewBuilder
    private func folderFace(_ folder: SpaceFolder, open: Bool, inside: [SpaceEntry]) -> some View {
        if open {
            Image(systemName: "folder.fill")
                .font(.icon(size: 20, weight: .semibold))
                .foregroundColor(Color(hexString: folder.color) ?? palette.textSecondary)
                .frame(width: 46, height: 46)
                .contentShape(Rectangle())
        } else {
            LazyVGrid(columns: [GridItem(.fixed(17), spacing: 4), GridItem(.fixed(17), spacing: 4)], alignment: .leading, spacing: 4) {
                ForEach(Array(inside.prefix(4))) { space in
                    ServerPicture(space: space, size: 17, selected: false)
                        .clipShape(Circle())
                }
            }
            .frame(width: 38, height: 38, alignment: .topLeading)
            .frame(width: 46, height: 46)
            .background(folderGround(folder), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    @ViewBuilder
    private func folderBadge(_ shown: SpaceFolderShows) -> some View {
        if shown.mentions > 0 {
            mentionBadge(shown.mentions > 99 ? "99+" : "\(shown.mentions)")
        } else if shown.unread {
            unreadDot
        }
    }

    private func folderLabel(_ shown: SpaceFolderShows, open: Bool) -> String {
        var parts = [app.l10n.folderNamed(shown.title)]
        if !open {
            if shown.mentions > 0 {
                parts.append(app.l10n.mentionCount(shown.mentions))
            } else if shown.unread {
                parts.append(app.l10n.t("non lus", "unread"))
            }
            if shown.voice != .none { parts.append(app.l10n.t("en vocal", "in voice")) }
        }
        return parts.joined(separator: ", ")
    }

    @ViewBuilder
    private func folderMenu(_ folder: SpaceFolder, inside: [SpaceEntry], unread: Bool, rail: [SpaceRailItem]) -> some View {
        Button {
            app.markSpacesRead(inside.filter { ($0.unread ?? 0) > 0 || ($0.mentions ?? 0) > 0 }.map(\.slug))
        } label: {
            Label(app.l10n.t("Marquer comme lu", "Mark as read"), systemImage: "checkmark.circle")
        }
        .disabled(!unread)
        moveButtons(.folder(folder.id), rail: rail)
        Button {
            settingsOf = OpenFolderSettings(folder: folder)
        } label: {
            Label(app.l10n.t("Réglages du dossier", "Folder settings"), systemImage: "gearshape")
        }
        Button {
            change(SpaceFolders.ungroup(folder.id, in: rail))
        } label: {
            Label(app.l10n.t("Dégrouper les serveurs", "Ungroup servers"), systemImage: "folder.badge.minus")
        }
    }

    // MARK: - Server

    @ViewBuilder
    private func serverRow(_ slug: String, spaces: [SpaceEntry], rail: [SpaceRailItem]) -> some View {
        if let space = spaces.first(where: { $0.slug == slug }) {
            serverTile(space)
                .contextMenu { serverMenu(slug, spaces: spaces, rail: rail) }
        }
    }

    private func serverTile(_ space: SpaceEntry) -> some View {
        let selected = isSelected(space.slug)
        let muted = app.isSpaceMuted(space.slug)
        let mentions = (selected || muted) ? 0 : (space.mentions ?? 0)
        let hasUnread = !muted && (space.unread ?? 0) > 0
        let cornerRadius: CGFloat = selected ? 14 : 23

        return ZStack(alignment: .leading) {
            if selected {
                Capsule()
                    .fill(palette.accent)
                    .frame(width: 6, height: 28)
                    .offset(x: -3)
            } else if hasUnread {
                Capsule()
                    .fill(palette.textPrimary)
                    .frame(width: 6, height: 10)
                    .offset(x: -3)
            }

            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                app.selectSpace(slug: space.slug)
            } label: {
                ZStack(alignment: .topTrailing) {
                    ServerPicture(space: space, size: 46, selected: selected)
                        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                        .animation(.spring(response: 0.22, dampingFraction: 0.8), value: selected)

                    if mentions > 0 {
                        mentionBadge("\(min(mentions, 99))")
                    } else if !selected && hasUnread {
                        unreadDot
                    }
                }
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity)
            .accessibilityLabel(serverLabel(space, mentions: mentions, unread: !selected && hasUnread))
            .accessibilityAddTraits(selected ? .isSelected : [])
        }
        .frame(width: 68, height: 48)
    }

    private func serverLabel(_ space: SpaceEntry, mentions: Int, unread: Bool) -> String {
        if mentions > 0 { return "\(space.name), \(app.l10n.mentionCount(mentions))" }
        if unread { return "\(space.name), \(app.l10n.t("non lus", "unread"))" }
        return space.name
    }

    @ViewBuilder
    private func serverMenu(_ slug: String, spaces: [SpaceEntry], rail: [SpaceRailItem]) -> some View {
        // The order and the folders are kept by the Rooftop account.
        if !app.onOwnServersOnly { placeMenu(slug, spaces: spaces, rail: rail) }
        LeaveServerItem(slug: slug, asking: $leaving)
    }

    @ViewBuilder
    private func placeMenu(_ slug: String, spaces: [SpaceEntry], rail: [SpaceRailItem]) -> some View {
        let folders = rail.compactMap(\.folder)
        let inIt = SpaceFolders.holder(of: slug, in: rail)
        Menu {
            if !folders.isEmpty {
                choice(app.l10n.t("Aucun dossier", "No folder"), checked: inIt == nil) {
                    change(SpaceFolders.takeOut(slug, of: rail))
                }
                ForEach(folders) { folder in
                    choice(title(of: folder, spaces: spaces), checked: folder.id == inIt?.id) {
                        change(SpaceFolders.move(rail, .server(slug), .into, .folder(folder.id)))
                    }
                }
                Divider()
            }
            Button {
                change(SpaceFolders.newFolder(with: slug, in: rail, newID: String(UUID().uuidString.prefix(8)).lowercased()))
            } label: {
                Label(app.l10n.t("Nouveau dossier", "New folder"), systemImage: "folder.badge.plus")
            }
            .disabled(inIt?.slugs.count == 1)
        } label: {
            Label(app.l10n.t("Déplacer dans un dossier", "Move to folder"), systemImage: "folder")
        }
        moveButtons(.server(slug), rail: rail)
    }

    private func choice(_ title: String, checked: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            if checked {
                Label(title, systemImage: "checkmark")
            } else {
                Text(title)
            }
        }
    }

    /// « Move up » and « Move down », each off when there is nowhere to go.
    @ViewBuilder
    private func moveButtons(_ ref: SpaceRef, rail: [SpaceRailItem]) -> some View {
        let up = SpaceFolders.step(rail, ref, up: true)
        let down = SpaceFolders.step(rail, ref, up: false)
        Button {
            change(up)
        } label: {
            Label(app.l10n.t("Monter", "Move up"), systemImage: "arrow.up")
        }
        .disabled(up == nil)
        Button {
            change(down)
        } label: {
            Label(app.l10n.t("Descendre", "Move down"), systemImage: "arrow.down")
        }
        .disabled(down == nil)
    }

    // MARK: - Pictures and badges

    private func mentionBadge(_ text: String) -> some View {
        Text(text)
            .font(.ui(size: 9, weight: .black))
            .foregroundColor(.white)
            .padding(.horizontal, 4)
            .frame(minWidth: 16, minHeight: 16)
            .background(palette.danger, in: Capsule())
            .overlay(Capsule().stroke(palette.surface, lineWidth: 2))
            .offset(x: 4, y: -4)
    }

    private var unreadDot: some View {
        Circle()
            .fill(palette.textPrimary)
            .frame(width: 11, height: 11)
            .overlay(Circle().stroke(palette.surface, lineWidth: 2))
            .offset(x: 2, y: -2)
    }
}

/// A server's picture, or Rooftop's own, or else its first letters. Whoever shows it cuts its corners.
struct ServerPicture: View {
    let space: SpaceEntry
    let size: CGFloat
    var selected = false
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        Group {
            if let url = iconURL {
                CachedAsyncImage(url: url) { $0.resizable().scaledToFill() } placeholder: { monogram }
            } else if space.slug == "hub" {
                RooftopLogoMark(size: size)
            } else {
                monogram
            }
        }
        .frame(width: size, height: size)
    }

    private var iconURL: URL? {
        guard let icon = space.icon, !icon.isEmpty else { return nil }
        return RooftopConfig.fileURL(fileID: icon, serverBase: space.baseURL(frontURL: app.api.frontURL), isHome: false)
    }

    private var monogram: some View {
        let letters = String(space.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2)).uppercased()
        return ZStack {
            Rectangle().fill(selected ? palette.accent : (size < 30 ? palette.surfaceHighlight : palette.surfaceElevated))
            Text(letters.isEmpty ? "R" : letters)
                .font(.ui(size: size * 0.3, weight: .bold))
                .foregroundColor(selected ? .white : palette.textPrimary)
        }
    }
}

// MARK: - Folder Settings Sheet

struct FolderSettingsSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    let folder: SpaceFolder

    @State private var name: String
    @State private var color: String
    @FocusState private var nameFocused: Bool

    init(folder: SpaceFolder) {
        self.folder = folder
        _name = State(initialValue: folder.name)
        _color = State(initialValue: folder.color.uppercased())
    }

    /// What it is called without a name.
    private var placeholder: String {
        SpaceFolders.title(name: "", servers: app.orderedSpaces.filter { folder.slugs.contains($0.slug) }.map(\.name))
    }

    private struct Swatch: Identifiable {
        let hex: String
        let label: String
        var id: String { hex }
    }

    /// Those of the custom roles (shared/roles.ts), and none first.
    private var colors: [Swatch] {
        [
            Swatch(hex: "", label: app.l10n.t("Sans couleur", "No color")),
            Swatch(hex: "#1EFF00", label: app.l10n.t("Vert", "Green")),
            Swatch(hex: "#E6CC80", label: app.l10n.t("Beige", "Beige")),
            Swatch(hex: "#00CCFF", label: app.l10n.t("Bleu", "Blue")),
            Swatch(hex: "#FF5468", label: app.l10n.t("Rouge", "Red")),
            Swatch(hex: "#F48CBA", label: app.l10n.t("Rose", "Pink")),
            Swatch(hex: "#FBBF24", label: app.l10n.t("Ambre", "Amber")),
            Swatch(hex: "#2EE69C", label: app.l10n.t("Jade", "Jade")),
            Swatch(hex: "#94A3B8", label: app.l10n.t("Gris", "Gray")),
        ]
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(app.l10n.t("Nom du dossier", "Folder name")) {
                    TextField(placeholder, text: $name)
                        .focused($nameFocused)
                        .submitLabel(.done)
                        .onSubmit { save() }
                        .onChange(of: name) { next in
                            let cut = SpaceFolders.cutName(next)
                            if cut != next { name = cut }
                        }
                        .accessibilityLabel(app.l10n.t("Nom du dossier", "Folder name"))
                }
                Section(app.l10n.t("Couleur", "Color")) {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))], spacing: 8) {
                        ForEach(colors) { one in
                            colorDot(one.hex, label: one.label)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .navigationTitle(app.l10n.t("Réglages du dossier", "Folder settings"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(app.l10n.cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.save) { save() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear { nameFocused = true }
    }

    private func save() {
        app.saveSpaceFolder(folder.id, name: name.trimmingCharacters(in: .whitespacesAndNewlines), color: color)
        dismiss()
    }

    private func colorDot(_ hex: String, label: String) -> some View {
        let chosen = hex == color
        return Button {
            color = hex
        } label: {
            ZStack {
                Circle().fill(Color(hexString: hex) ?? palette.surfaceElevated)
                if hex.isEmpty {
                    Image(systemName: "xmark")
                        .font(.icon(size: 12, weight: .semibold))
                        .foregroundColor(palette.textSecondary)
                }
                Circle().stroke(chosen ? palette.textPrimary : palette.border, lineWidth: chosen ? 3 : 1)
            }
            .frame(width: 32, height: 32)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
