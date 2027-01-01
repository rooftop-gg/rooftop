import PhotosUI
import SwiftUI
import UIKit

/// Everything about a server that is set on a phone, on one page: the same parts, in the same order, as Android's
/// (`ServerSettingsScreen.kt`). Each shows with its right alone. Emojis, away room and log are on the web and the desktop.
struct ServerSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var opened: String?
    @State private var writing: Writing?
    @State private var category: RoomWindow?
    @State private var picture: PhotosPickerItem?
    @State private var busy = false
    @StateObject private var hostingStore = HostingSettingsStore()

    private var rights: ServerRights { app.serverRights }
    private var info: ServerInfo { app.serverInfo }

    var body: some View {
        List {
            if rights.general { general }
            if mayShare || rights.resetLink { link }
            if rights.roles { rolesSection }
            if rights.categories { categories }
            if rights.bans { banned }
            if rights.hosting { hosting }
            if rights.elsewhere {
                Section {
                } footer: {
                    Text(app.l10n.t("Émojis et journal se règlent sur le web ou l'ordinateur.", "Emojis and the audit log are set on the web or a computer."))
                }
            }
            if rights.delete { danger }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Paramètres du serveur", "Server settings"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if busy { ProgressView().tint(palette.accent) }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if app.voice.session != nil { Color.clear.frame(height: 64) }
        }
        .sheet(item: $writing) { WritingSheet(writing: $0) }
        .sheet(item: $category) { NewRoomSheet(window: $0) }
        .onAppear { if opened == nil { opened = app.activeServerURL } }
        .onChange(of: app.activeServerURL) { url in if url != opened { dismiss() } }
        // While it connects again its rights are not known: only a server that answered takes the page away.
        .onChange(of: rights.any) { any in if !any { dismiss() } }
        .onChange(of: picture) { item in
            guard let item else { return }
            picture = nil
            say { await app.changeServerLogo(try? await item.loadTransferable(type: Data.self)) }
        }
    }

    private func ask(_ change: ServerChange) { say { await app.changeServer(change) } }

    private func say(_ work: @escaping () async -> String?) {
        busy = true
        Task {
            if let why = await work() { app.showToast(why) }
            busy = false
        }
    }

    // MARK: - Parts

    private var rolesSection: some View {
        Section(app.l10n.t("Rôles", "Roles")) {
            NavigationLink {
                ServerRolesView()
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "shield.lefthalf.filled")
                        .foregroundColor(palette.accent)
                    Text(app.l10n.t("Gérer les rôles et permissions", "Manage roles & permissions"))
                        .foregroundColor(palette.textPrimary)
                    Spacer()
                    Text("\(app.roles.count)")
                        .font(.ui(.subheadline))
                        .foregroundColor(palette.textMuted)
                }
            }
            .listRowBackground(palette.surface)
        }
    }

    private var general: some View {
        Section(app.l10n.t("Général", "General")) {
            HStack(spacing: 12) {
                ServerLogoTile(size: 42)
                Text(app.l10n.t("Logo", "Logo")).foregroundColor(palette.textPrimary)
                Spacer(minLength: 12)
                if info.icon?.isEmpty == false {
                    act(app.l10n.t("Retirer", "Remove")) { ask(.logo(nil)) }
                }
                PhotosPicker(selection: $picture, matching: .images) {
                    Text(app.l10n.t("Changer", "Change")).font(.ui(.subheadline, .semibold)).foregroundColor(palette.accent)
                }
                .buttonStyle(.borderless)
                .disabled(busy)
            }
            value(app.l10n.t("Nom", "Name"), info.name) {
                let was = info.name
                return Writing(title: app.l10n.t("Nom", "Name"), text: was, max: ServerText.nameMax) {
                    let name = ServerText.oneLine($0, ServerText.nameMax)
                    return name == was ? nil : .name(name)
                }
            }
            value(app.l10n.t("Description", "Description"), info.about?.isEmpty == false ? info.about! : aboutHint) {
                let was = info.about ?? ""
                return Writing(title: app.l10n.t("Description", "Description"), text: was, hint: aboutHint + "  [accent:★] [green:GG] [gold:⚡]", max: ServerText.aboutMax, lines: 3, mayBeEmpty: true) {
                    let about = ServerText.oneLine($0, ServerText.aboutMax)
                    return about == was ? nil : .about(about)
                }
            }
            value(app.l10n.t("Règles", "Rules"), info.rules?.isEmpty == false ? "\(info.rules!.count)" : app.l10n.t("Aucune", "None"), arrow: true) {
                let was = info.rules ?? []
                return Writing(
                    title: app.l10n.t("Règles", "Rules"), text: was.joined(separator: "\n"),
                    hint: app.l10n.t("Une règle par ligne", "One rule per line"),
                    about: app.l10n.t("Lues une fois en arrivant, avec « J'ai lu, j'entre ». Sans règles, pas de fenêtre.", "Read once on arrival, with « I've read them, let me in ». No rules, no window."),
                    max: ServerText.rulesMax * (ServerText.ruleMax + 1), lines: 8, mayBeEmpty: true
                ) {
                    let rules = ServerText.rules($0)
                    return rules == was ? nil : .rules(rules)
                }
            }
            if rights.access {
                Toggle(isOn: Binding(get: { info.isPrivate }, set: { ask(.access(isPrivate: $0)) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.l10n.t("Serveur privé", "Private server")).foregroundColor(palette.textPrimary)
                        Text(app.l10n.t("Sur invitation uniquement", "Invite only")).font(.ui(.caption)).foregroundColor(palette.textMuted)
                    }
                }
                .tint(palette.accent)
                .disabled(busy)
            }
        }
        .listRowBackground(palette.surface)
    }

    private var aboutHint: String { app.l10n.t("Une phrase sur ce serveur…", "A short line about this server…") }

    /// As on Android and in the server's menu on the web: a public address, or the key of those who may invite.
    private var mayShare: Bool {
        info.access?.lowercased() == "public" || (app.serverCaps?.createInvite == true && app.serverInviteCode?.isEmpty == false)
    }

    private var link: some View {
        Section(app.l10n.t("Lien d'invitation", "Invite link")) {
            if mayShare {
                HStack {
                    Image(systemName: "link").foregroundColor(palette.accent)
                    Text(app.shareableInviteURL(for: app.selectedSpaceSlug).replacingOccurrences(of: "https://", with: ""))
                        .foregroundColor(palette.textPrimary).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 12)
                    act(app.l10n.t("Copier", "Copy")) {
                        UIPasteboard.general.string = app.shareableInviteURL(for: app.selectedSpaceSlug)
                        app.showToast(app.l10n.t("Lien d'invitation copié", "Invite link copied"))
                    }
                }
            }
            if rights.resetLink {
                row(app.l10n.t("Réinitialiser le lien", "Reset link"), "arrow.counterclockwise") { ask(.newLink(before: app.serverInviteCode)) }
                    .disabled(busy)
            }
        }
        .listRowBackground(palette.surface)
    }

    private var categories: some View {
        Section(app.l10n.t("Catégories", "Categories")) {
            ForEach(app.categories) { one in
                Button { category = RoomWindow(renaming: one) } label: {
                    HStack {
                        Text(one.name).foregroundColor(palette.textPrimary).lineLimit(1)
                        Spacer(minLength: 12)
                        Image(systemName: "pencil").foregroundColor(palette.accent).accessibilityLabel(app.l10n.t("Renommer la catégorie", "Rename category"))
                    }
                }
            }
            row(app.l10n.t("Nouvelle catégorie", "New category"), "plus") { category = RoomWindow(kind: .category) }
        }
        .listRowBackground(palette.surface)
    }

    private var banned: some View {
        let list = app.members.filter { $0.banned == true }.sorted { $0.name.lowercased() < $1.name.lowercased() }
        return Section(app.l10n.t("Membres bannis", "Banned members")) {
            if list.isEmpty {
                Text(app.l10n.t("Aucun bannissement actif sur ce serveur.", "No active bans on this server.")).foregroundColor(palette.textMuted)
            }
            ForEach(list) { member in
                HStack {
                    Text(member.name).foregroundColor(palette.textPrimary).lineLimit(1)
                    Spacer(minLength: 12)
                    act(app.l10n.t("Lever", "Lift")) { ask(.unban(member.id)) }
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    private var hosting: some View {
        Section(app.l10n.t("VPS auto-hébergé", "Self-hosted VPS")) {
            NavigationLink {
                HostingAuthSettingsView(store: hostingStore)
            } label: {
                Label(app.l10n.t("Connexion & SMTP", "Login & SMTP"), systemImage: "lock.shield")
                    .foregroundColor(palette.textPrimary)
            }
            NavigationLink {
                HostingAccountsSettingsView(store: hostingStore)
            } label: {
                HStack {
                    Label(app.l10n.t("Comptes locaux", "Local accounts"), systemImage: "person.2")
                        .foregroundColor(palette.textPrimary)
                    Spacer()
                    if let n = hostingStore.snapshot?.accounts.count {
                        Text("\(n)").font(.ui(.caption, .semibold)).foregroundColor(palette.textMuted)
                    }
                }
            }
            NavigationLink {
                HostingHealthSettingsView(store: hostingStore)
            } label: {
                Label(app.l10n.t("Santé & mise à jour", "Health & update"), systemImage: "server.rack")
                    .foregroundColor(palette.textPrimary)
            }
        }
        .listRowBackground(palette.surface)
    }

    private var danger: some View {
        Section(app.l10n.t("Zone de danger", "Danger zone")) {
            SettingsDanger(
                label: app.l10n.t("Supprimer le serveur", "Delete server"),
                ask: app.l10n.t("Supprimer ce serveur ?", "Delete this server?"),
                about: app.l10n.t("Supprime définitivement ce serveur, ses salons et ses messages pour tout le monde. Cette action est irréversible.", "Permanently deletes this server, its channels, and its messages for everyone. This action cannot be undone.")
            ) { ask(.delete) }
            .disabled(busy)
        }
        .listRowBackground(palette.surface)
    }

    // MARK: - Rows

    private func act(_ label: String, _ action: @escaping () -> Void) -> some View {
        SettingsAct(label: label, action: action).disabled(busy)
    }

    private func row(_ label: String, _ symbol: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Image(systemName: symbol).foregroundColor(palette.accent)
                Text(label).foregroundColor(palette.textPrimary)
            }
        }
    }

    private func value(_ label: String, _ text: String, arrow: Bool = false, _ open: @escaping () -> Writing) -> some View {
        SettingsValue(label: label, text: text, arrow: arrow) { writing = open() }
    }
}

/// What is being written, in a window of its own: what the server tells meanwhile never touches it.
struct Writing: Identifiable {
    let id = UUID()
    let title: String
    var text = ""
    var hint = ""
    var about = ""
    let max: Int
    var lines = 1
    var mayBeEmpty = false
    /// nil when nothing changes.
    let change: (String) -> ServerChange?
}

/// Closes once the server shows the change. Refused, it stays with what was written and says why.
struct WritingSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let writing: Writing

    @State private var text: String
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    init(writing: Writing) {
        self.writing = writing
        _text = State(initialValue: writing.text)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(writing.hint, text: $text, axis: writing.lines > 1 ? .vertical : .horizontal)
                        .lineLimit(writing.lines > 1 ? min(writing.lines, 4)...writing.lines : 1...1)
                        .focused($focused)
                        .disabled(busy)
                        .onChange(of: text) { now in
                            let kept = ServerText.cut(now, writing.max)
                            if kept != now { text = kept }
                        }
                } footer: {
                    if let error {
                        Text(error).foregroundColor(palette.dangerText)
                    } else if !writing.about.isEmpty {
                        Text(writing.about)
                    }
                }
                .listRowBackground(palette.surface)
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .navigationTitle(writing.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(app.l10n.cancel) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView().tint(palette.accent)
                    } else {
                        Button(app.l10n.save) { save() }
                            .disabled(!writing.mayBeEmpty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
        }
        .presentationDetents(writing.lines > 3 ? [.large] : [.medium])
        .interactiveDismissDisabled(busy)
        .onAppear { focused = true }
    }

    private func save() {
        guard let change = writing.change(text) else { return dismiss() }
        busy = true
        error = nil
        Task {
            error = await app.changeServer(change)
            busy = false
            if error == nil { dismiss() }
        }
    }
}
