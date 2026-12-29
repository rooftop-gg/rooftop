import SwiftUI

/// Everything about the account on one page: the same parts, in the same order, as on the web
/// (`src/app/settings/page.ts`), the desktop (`native/src/ui/settings/account`) and Android (`AccountScreen.kt`).
struct AccountSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.openURL) private var openURL

    @StateObject private var handle = HandleEdit()
    @FocusState private var writingHandle: Bool
    @State private var showSignOutConfirm = false
    @State private var showDeleteConfirm = false
    @State private var renaming: AccountDevice?
    @State private var newName = ""
    @State private var addingPasskey = false
    @State private var passkeyError: String?

    var body: some View {
        List {
            signIn
            privacy
            E2eeVaultSections()
            passkeys
            devices
            application
            danger
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Compte", "Account"))
        .safeAreaInset(edge: .bottom) {
            if app.voice.session != nil { Color.clear.frame(height: 64) }
        }
        .alert(app.l10n.t("Nom de l'appareil", "Device name"), isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField(app.l10n.t("Nom de l'appareil", "Device name"), text: $newName)
            Button(app.l10n.save) {
                if let id = renaming?.id { Task { await app.renameDevice(id: id, label: newName) } }
            }
            Button(app.l10n.cancel, role: .cancel) {}
        }
        .task { await app.loadAccountDevices() }
        .task { await app.loadPasskeys() }
    }

    private var signIn: some View {
        Section(app.l10n.t("Connexion", "Sign-in")) {
            HStack {
                Text(app.l10n.t("E-mail", "Email")).foregroundColor(palette.textPrimary)
                Spacer(minLength: 12)
                Text(app.account.email ?? "").foregroundColor(palette.textMuted).lineLimit(1)
            }
            if handle.open {
                handleField
            } else {
                HStack {
                    Text(app.l10n.t("@identifiant", "@handle")).foregroundColor(palette.textPrimary)
                    Spacer(minLength: 12)
                    Text("@\(app.account.name ?? "")").foregroundColor(palette.textMuted).lineLimit(1)
                    Button(app.l10n.edit) { handle.start(app.account.name ?? "") }
                        .font(.ui(.subheadline, .semibold))
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("account-handle-edit")
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    /// The @handle, written where it shows. A refusal is said under it, and the field stays.
    private var handleField: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(app.l10n.t("@identifiant", "@handle")).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted)
            ProfileField(
                hint: app.l10n.t("@identifiant", "@handle"), text: $handle.text, max: SignIn.pseudoMax, busy: handle.busy, focus: $writingHandle,
                save: { Task { await handle.save(now: app.account.name ?? "") { try await app.updateAccountName($0) } } },
                cancel: handle.cancel
            )
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            Text(handle.refusal?.why(app.l10n) ?? app.l10n.t("3 à 16 lettres, chiffres, _ . -", "3 to 16 letters, digits, _ . -"))
                .font(.ui(.caption))
                .foregroundColor(handle.refusal == nil ? palette.textMuted : palette.dangerText)
                .accessibilityIdentifier("account-handle-why")
        }
        .padding(.vertical, 4)
    }

    private var privacy: some View {
        Section {
            Picker(selection: Binding(
                get: { app.dmPrivacy },
                set: { mode in
                    guard let mode else { return }
                    app.dmPrivacy = mode
                    app.homeSocket.setDmPrivacy(mode)
                }
            )) {
                Text(app.l10n.t("Amis uniquement", "Friends only")).tag(DmPrivacy?.some(.friends))
                Text(app.l10n.t("Membres d'un même serveur", "Shared server members")).tag(DmPrivacy?.some(.servers))
                Text(app.l10n.t("Tout le monde", "Everyone")).tag(DmPrivacy?.some(.everyone))
            } label: {
                Text(app.l10n.t("Qui peut m'écrire ?", "Who can send you a direct message?")).foregroundColor(palette.textPrimary)
            }
            .pickerStyle(.menu)
            .tint(palette.textSecondary)
            .disabled(app.dmPrivacy == nil)

            if app.blockedUsers.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text(app.l10n.t("Personnes bloquées", "Blocked people")).foregroundColor(palette.textPrimary)
                    Text(app.l10n.t("Personne n'est bloqué.", "No one is blocked.")).font(.ui(.caption)).foregroundColor(palette.textMuted)
                }
            } else {
                Text(app.l10n.t("Personnes bloquées", "Blocked people")).font(.ui(.caption, .semibold)).foregroundColor(palette.textMuted)
                ForEach(app.blockedUsers) { person in
                    HStack {
                        Text(person.name).foregroundColor(palette.textPrimary).lineLimit(1)
                        Spacer(minLength: 12)
                        Button(app.l10n.unblock) {
                            if app.setBlocked(person.id, false) == nil { app.showToast(app.l10n.t("Blocage impossible pour le moment. Réessaie.", "Could not block right now. Try again.")) }
                        }
                            .font(.ui(.subheadline, .semibold))
                            .buttonStyle(.borderless)
                    }
                }
            }
        } header: {
            Text(app.l10n.privacy)
        } footer: {
            Text(app.l10n.t("Les messages des autres arrivent en demande de message.", "Messages from non-friends arrive as message requests."))
        }
        .listRowBackground(palette.surface)
    }

    private var passkeys: some View {
        Section {
            ForEach(app.passkeys) { key in
                HStack {
                    Image(systemName: "key.fill").foregroundColor(palette.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(key.label).foregroundColor(palette.textPrimary)
                        Text(Date(timeIntervalSince1970: key.createdAt / 1000), style: .date).font(.ui(.caption)).foregroundColor(palette.textMuted)
                    }
                    Spacer()
                    Button(role: .destructive) {
                        Task { await app.removePasskey(id: key.id) }
                    } label: {
                        Image(systemName: "trash").foregroundColor(palette.dangerText)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(app.l10n.t("Supprimer", "Delete"))
                }
            }
            Button {
                Task { await addPasskey() }
            } label: {
                HStack {
                    if addingPasskey { ProgressView().tint(palette.accent) } else { Image(systemName: "plus.circle.fill") }
                    Text(app.l10n.addPasskey)
                }
                .foregroundColor(palette.accent)
            }
            .disabled(addingPasskey)
        } header: {
            Text(app.l10n.passkeys)
        } footer: {
            if let passkeyError {
                Text(passkeyError).foregroundColor(palette.dangerText)
            } else if app.passkeys.isEmpty {
                Text(app.l10n.passkeysEmpty)
            }
        }
        .listRowBackground(palette.surface)
    }

    private func addPasskey() async {
        passkeyError = nil
        addingPasskey = true
        defer { addingPasskey = false }
        do {
            try await app.addPasskey()
        } catch PasskeyError.cancelled {
            return
        } catch {
            passkeyError = error.localizedDescription
        }
    }

    private var devices: some View {
        Section(app.l10n.t("Appareils", "Devices")) {
            ForEach(app.accountDevices.filter { $0.kind != "agent" }) { device in
                HStack {
                    Image(systemName: device.kind == "ios" || device.kind == "android" ? "iphone" : "laptopcomputer").foregroundColor(palette.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(device.title).foregroundColor(palette.textPrimary).lineLimit(1)
                        if device.current == true {
                            Text(app.l10n.t("Cet appareil", "This device")).font(.ui(.caption, .semibold)).foregroundColor(palette.accent)
                        } else if let version = device.version, !version.isEmpty {
                            Text("v\(version)").font(.ui(.caption)).foregroundColor(palette.textMuted)
                        }
                    }
                    Spacer(minLength: 12)
                    Menu {
                        Button {
                            newName = device.label ?? ""
                            renaming = device
                        } label: {
                            Label(app.l10n.t("Renommer", "Rename"), systemImage: "pencil")
                        }
                        if device.current != true {
                            Button(role: .destructive) {
                                Task { await app.revokeDevice(id: device.id) }
                            } label: {
                                Label(app.l10n.t("Déconnecter", "Disconnect"), systemImage: "xmark.circle")
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis").foregroundColor(palette.textSecondary).frame(width: 44, height: 32)
                    }
                    .accessibilityLabel(device.title)
                }
            }
            if app.accountDevices.contains(where: { $0.current != true && $0.kind != "agent" }) {
                Button(app.l10n.t("Déconnecter les autres", "Sign out others"), role: .destructive) {
                    Task { await app.revokeOtherDevices() }
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    private var application: some View {
        Section(app.l10n.t("Application", "App")) {
            Button {
                openURL(URL(string: "https://rooftop.gg/rules")!)
            } label: {
                HStack {
                    Text(app.l10n.t("Règles de la communauté", "Community rules")).foregroundColor(palette.textPrimary)
                    Spacer()
                    Image(systemName: "arrow.up.right").foregroundColor(palette.textMuted)
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    /// Deleting the account is offered inside the app (App Store guideline 5.1.1(v)).
    private var danger: some View {
        Section(app.l10n.t("Zone sensible", "Danger zone")) {
            Button(app.l10n.signOut, role: .destructive) { showSignOutConfirm = true }
                .confirmationDialog(app.l10n.t("Se déconnecter de Rooftop ?", "Sign out of Rooftop?"), isPresented: $showSignOutConfirm, titleVisibility: .visible) {
                    Button(app.l10n.signOut, role: .destructive) { Task { await app.signOut() } }
                    Button(app.l10n.cancel, role: .cancel) {}
                }
            Button(app.l10n.deleteAccount, role: .destructive) { showDeleteConfirm = true }
                .confirmationDialog(
                    app.l10n.t("Supprimer définitivement ton compte ?", "Permanently delete your account?"),
                    isPresented: $showDeleteConfirm,
                    titleVisibility: .visible
                ) {
                    Button(app.l10n.deleteAccount, role: .destructive) {
                        Task {
                            do { try await app.deleteAccount() } catch { app.showToast(error.localizedDescription) }
                        }
                    }
                    Button(app.l10n.cancel, role: .cancel) {}
                }
        }
        .listRowBackground(palette.surface)
    }
}
